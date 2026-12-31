package vms

import (
	"context"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

func (azureDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if err := validateChange(m, change); err != nil {
		return err
	}
	api, err := azureOpen(ctx, c)
	if err != nil {
		return err
	}
	vm, current, err := api.reviewedInstance(ctx, m)
	if err != nil {
		return err
	}
	switch change.Action {
	case "delete":
		return api.deleteVM(ctx, vm, current, m)
	case "resize":
		return api.resize(ctx, vm, current, change)
	case "snapshot", "delete-snapshot":
		if !slices.Contains(current.Actions, "snapshot") {
			return errConflict
		}
		return api.changeRestorePoint(ctx, current, change)
	}
	if !slices.Contains(current.Actions, change.Action) {
		return errConflict
	}
	path := azureVMs + "/" + current.Name
	post := func(action, query string) error {
		return api.write(ctx, http.MethodPost, api.endpoint(path+"/"+action)+query, nil, "")
	}
	switch change.Action {
	case "start", "resume":
		return post("start", "")
	case "pause":
		return post("deallocate", "&hibernate=true")
	case "restart":
		// Azure owns the graceful reboot even if this request is cancelled.
		return post("restart", "")
	case "shutdown", "force-stop":
		return post("powerOff", "&skipShutdown="+strconv.FormatBool(change.Action == "force-stop"))
	}
	return errUnsupported
}

// A VM read covers the first component. Cascading deletion must also
// match the NIC and public IP versions checked in deleteVM.
func (api azureAPI) reviewedInstance(ctx context.Context, m Machine) (azureVM, Machine, error) {
	vm, current, err := api.instance(ctx, m)
	if err != nil {
		return azureVM{}, Machine{}, err
	}
	revision, _, _ := strings.Cut(m.dependencyRevision, ".")
	if current.Project != m.Project || current.State != m.State || current.dependencyRevision != revision {
		return azureVM{}, Machine{}, errConflict
	}
	return vm, current, nil
}

func (api azureAPI) deleteVM(ctx context.Context, vm azureVM, current, reviewed Machine) error {
	cascades := slices.ContainsFunc(vm.Properties.NetworkProfile.NetworkInterfaces, azureNICRef.autoDelete)
	if cascades {
		api.networks(ctx, vm, &current, true)
	}
	if !slices.Contains(current.Actions, "delete") || current.dependencyRevision != reviewed.dependencyRevision {
		return errConflict
	}
	if cascades {
		// The VM could have changed during the network reads. In particular,
		// do not let a new interface bypass the checks just performed.
		if _, _, err := api.reviewedInstance(ctx, reviewed); err != nil {
			return err
		}
	}
	return api.write(ctx, http.MethodDelete, api.endpoint(azureVMs+"/"+current.Name), nil, "")
}

func (api azureAPI) resize(ctx context.Context, vm azureVM, m Machine, change Change) error {
	if m.State != "stopped" || !azureCanResize(vm) {
		return errConflict
	}
	sizes, err := api.sizes(ctx, vm)
	if err != nil {
		return err
	}
	family := azureFamily(vm.Properties.HardwareProfile.VMSize)
	chosen := ""
	for _, size := range sizes {
		if family == "" || azureFamily(size.Name) != family || size.NumberOfCores != change.CPUs || size.MemoryInMB != change.MemoryMiB {
			continue
		}
		if chosen != "" || size.Name == vm.Properties.HardwareProfile.VMSize {
			return errConflict
		}
		chosen = size.Name
	}
	if chosen == "" {
		return fail("Choose the CPU and memory of an available size in the VM's current Azure series.")
	}
	if _, _, err := api.reviewedInstance(ctx, m); err != nil {
		return err
	}
	body := map[string]any{"properties": map[string]any{"hardwareProfile": map[string]string{"vmSize": chosen}}}
	return api.write(ctx, http.MethodPatch, api.endpoint(azureVMs+"/"+m.Name), body, vm.ETag)
}

type azureCollection struct {
	azureResource
	Properties struct {
		Source            azureRef
		ProvisioningState string
		RestorePoints     []struct {
			ID, Name   string
			Properties struct {
				ProvisioningState, TimeCreated string
				SourceMetadata                 struct{ VMID string }
			}
		}
	}
}

// Each VM has one dashboard collection. Check its resource path and each
// point's source VM ID, including after a VM name is recycled.
func (api azureAPI) restorePoints(ctx context.Context, m Machine) (bool, []Snapshot, error) {
	name := "jd-" + m.ID
	collections, err := azurePages[azureResource](ctx, api, azureCollections)
	if err != nil {
		return false, nil, err
	}
	found := false
	for _, item := range collections {
		if !strings.EqualFold(name, item.Name) {
			continue
		}
		if found || !api.matches(item, azureCollections) {
			return false, nil, errConflict
		}
		found = true
	}
	if !found {
		return false, nil, nil
	}
	points, err := api.readCollection(ctx, m)
	return true, points, err
}

func (api azureAPI) readCollection(ctx context.Context, m Machine) ([]Snapshot, error) {
	path := azureCollections + "/jd-" + m.ID
	var collection azureCollection
	if err := api.json(ctx, http.MethodGet, api.endpoint(path)+"&$expand=restorePoints", nil, &collection); err != nil {
		return nil, err
	}
	if !strings.EqualFold(collection.ID, api.root+path) || azureRegion(collection.Location) != m.Project ||
		!strings.EqualFold(collection.Properties.Source.ID, api.root+azureVMs+"/"+m.Name) ||
		!strings.EqualFold(collection.Properties.ProvisioningState, "Succeeded") {
		return nil, errConflict
	}
	seen := map[string]bool{}
	var snapshots []Snapshot
	for _, point := range collection.Properties.RestorePoints {
		p := point.Properties
		if !strings.EqualFold(p.SourceMetadata.VMID, m.ID) || !strings.EqualFold(p.ProvisioningState, "Succeeded") {
			continue
		}
		if !validName(point.Name) || api.name(point.ID, path+"/restorePoints") != point.Name || seen[point.Name] {
			return nil, errConflict
		}
		if _, err := time.Parse(time.RFC3339Nano, p.TimeCreated); err != nil {
			return nil, errCommand
		}
		seen[point.Name] = true
		snapshots = append(snapshots, Snapshot{ID: point.Name + "@" + p.TimeCreated, Name: point.Name, Created: p.TimeCreated})
	}
	return snapshots, nil
}

func (api azureAPI) changeRestorePoint(ctx context.Context, m Machine, change Change) error {
	exists, snapshots, err := api.restorePoints(ctx, m)
	if err != nil {
		return err
	}
	path := azureCollections + "/jd-" + m.ID
	for _, snapshot := range snapshots {
		if change.Action == "delete-snapshot" && snapshot.ID == change.Snapshot {
			if _, _, err := api.reviewedInstance(ctx, m); err != nil {
				return err
			}
			return api.write(ctx, http.MethodDelete, api.endpoint(path+"/restorePoints/"+snapshot.Name), nil, "")
		}
		if change.Action == "snapshot" && snapshot.Name == change.Snapshot {
			return errConflict
		}
	}
	if change.Action != "snapshot" || !validName(change.Snapshot) {
		return errConflict
	}
	// Listing collections can span pages. The source path can name a
	// replacement by the time we create the collection or the point.
	if _, _, err := api.reviewedInstance(ctx, m); err != nil {
		return err
	}
	if !exists {
		body := map[string]any{"location": m.Project, "properties": map[string]any{
			"source": map[string]string{"id": api.root + azureVMs + "/" + m.Name},
		}}
		if err := api.write(ctx, http.MethodPut, api.endpoint(path), body, "*"); err != nil {
			return err
		}
		// A collection PUT can also target an existing collection. Confirm
		// the source and location before requesting a billable restore point.
		if points, err := api.readCollection(ctx, m); err != nil || len(points) != 0 {
			return fail("Azure could not confirm the new restore point collection. Refresh before trying again.")
		}
		if _, _, err := api.reviewedInstance(ctx, m); err != nil {
			return err
		}
	}
	body := map[string]any{"properties": map[string]string{"consistencyMode": "CrashConsistent"}}
	return api.write(ctx, http.MethodPut, api.endpoint(path+"/restorePoints/"+change.Snapshot), body, "*")
}
