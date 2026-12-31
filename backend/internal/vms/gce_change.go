package vms

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

type gceOperation struct {
	Name, Status, TargetID string
	HTTPErrorStatusCode    int
	Error                  *struct{}
}

// Use the operation's name under the original project and scope. Polling
// selfLink would let a response choose where to send the next bearer token.
func (api gceAPI) operate(ctx context.Context, method, path, scope, targetID string, body any) error {
	var operation gceOperation
	if err := api.json(ctx, method, api.base()+path, body, &operation); err != nil {
		return err
	}
	name := operation.Name
	for attempt := 0; ; attempt++ {
		if operation.Error != nil || operation.HTTPErrorStatusCode != 0 {
			return fail("Google could not complete the operation. Check the operation in Google Cloud before retrying.")
		}
		if operation.Name != name || (targetID != "" && operation.TargetID != "" && operation.TargetID != targetID) {
			return errConflict
		}
		switch operation.Status {
		case "DONE":
			return nil
		case "PENDING", "RUNNING":
			if !simpleID.MatchString(name) {
				return errCommand
			}
		default:
			return errCommand
		}
		if attempt >= 200 {
			return errTimeout
		}
		if attempt != 0 {
			select {
			case <-ctx.Done():
				return errTimeout
			case <-time.After(time.Duration(min(attempt, 5)) * time.Second):
			}
		}
		operation = gceOperation{}
		if err := api.json(ctx, http.MethodGet, api.base()+scope+"/operations/"+name, nil, &operation); err != nil {
			return err
		}
	}
}

func (gceDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if err := validateChange(m, change); err != nil {
		return err
	}
	api, err := gceOpen(ctx, c)
	if err != nil {
		return err
	}
	vm, current, err := api.instance(ctx, m)
	if err != nil {
		return err
	}
	// The first component binds the VM and attachments. Only operations
	// affecting the disks need to re-read the separate disk resources.
	revision, disks, _ := strings.Cut(m.dependencyRevision, ".")
	if current.State != m.State || vm.managed() || current.dependencyRevision != revision {
		return errConflict
	}
	if change.Action == "delete-snapshot" {
		return api.deleteImage(ctx, current, change.Snapshot)
	}
	if change.Action != "snapshot" && !slices.Contains(current.Actions, change.Action) {
		return errConflict
	}
	if change.Action == "snapshot" || change.Action == "delete" {
		if err := api.checkDisks(ctx, vm, current, disks, change.Action == "snapshot"); err != nil {
			return err
		}
	}
	scope, path := "/zones/"+m.Project, gceInstancePath(m)
	post := func(verb string, body any) error {
		return api.operate(ctx, http.MethodPost, path+"/"+verb, scope, m.ID, body)
	}
	switch change.Action {
	case "start", "resume":
		return post(change.Action, nil)
	case "pause", "shutdown", "force-stop":
		params := url.Values{}
		for _, disk := range vm.Disks {
			if disk.Type == "SCRATCH" {
				params.Set("discardLocalSsd", "false")
			}
		}
		if change.Action == "pause" {
			return post("suspend"+gceQuery(params), nil)
		}
		params.Set("noGracefulShutdown", strconv.FormatBool(change.Action == "force-stop"))
		return post("stop"+gceQuery(params), nil)
	case "delete":
		return api.operate(ctx, http.MethodDelete, path, scope, m.ID, nil)
	case "snapshot":
		source := url.QueryEscape(api.base() + path)
		return api.operate(ctx, http.MethodPost, "/global/machineImages?sourceInstance="+source, "/global", "",
			map[string]string{"name": change.Snapshot, "description": gceImageMarker(m)})
	case "resize":
		name := gceCustomType(gceResource(vm.MachineType), change.CPUs, change.MemoryMiB)
		if name == "" {
			return fail("Choose a supported CPU count and memory in 256 MiB steps for this Google machine series.")
		}
		return post("setMachineType", map[string]string{"machineType": "zones/" + m.Project + "/machineTypes/" + name})
	}
	return errUnsupported
}

func gceQuery(params url.Values) string {
	if len(params) == 0 {
		return ""
	}
	return "?" + params.Encode()
}

// A machine image captures the attached persistent disks together. Its
// source path alone is insufficient because an instance name can be reused.
func gceImageMarker(m Machine) string {
	return "Just Dashboard instance " + m.ID
}

func (api gceAPI) images(ctx context.Context, m Machine) ([]Snapshot, error) {
	type image struct {
		ID, Name, CreationTimestamp, SourceInstance, Status, Description string
	}
	params := url.Values{
		"fields": {"kind,nextPageToken,warning/code,items(id,name,creationTimestamp,sourceInstance,status,description)"},
		"filter": {`description = "` + gceImageMarker(m) + `"`},
	}
	var snapshots []Snapshot
	seen := map[string]bool{}
	err := gcePages(ctx, api, "/global/machineImages", params, func(images []image) error {
		for _, img := range images {
			if img.Description != gceImageMarker(m) || !api.matches(img.SourceInstance, gceInstancePath(m)) || img.Status != "READY" {
				continue
			}
			if !gceNumericID(img.ID) || !validName(img.Name) || seen[img.ID] || seen[img.Name] {
				return errConflict
			}
			if _, err := time.Parse(time.RFC3339Nano, img.CreationTimestamp); err != nil {
				return errCommand
			}
			seen[img.ID], seen[img.Name] = true, true
			snapshots = append(snapshots, Snapshot{ID: img.ID, Name: img.Name, Created: img.CreationTimestamp})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return snapshots, nil
}

func (api gceAPI) deleteImage(ctx context.Context, m Machine, id string) error {
	images, err := api.images(ctx, m)
	if err != nil {
		return err
	}
	for _, img := range images {
		if img.ID == id {
			vm, latest, err := api.instance(ctx, m)
			if err != nil {
				return err
			}
			if vm.managed() || latest.State != m.State || latest.dependencyRevision != m.dependencyRevision {
				return errConflict
			}
			return api.operate(ctx, http.MethodDelete, "/global/machineImages/"+img.Name, "/global", id, nil)
		}
	}
	return errConflict
}

// Keep the existing CPU series. Never substitute a different architecture,
// attach accelerators or bill for an extended-memory configuration.
func gceCustomPrefix(kind string) string {
	series, _, _ := strings.Cut(kind, "-")
	switch series {
	case "n1", "custom":
		return "custom"
	case "e2", "n2", "n2d", "n4", "n4a", "n4d":
		return series + "-custom"
	}
	return ""
}

func gceCustomType(kind string, cpus, memory int) string {
	if !validResources(cpus, memory) || memory%256 != 0 || memory < cpus*512 || memory > cpus*8192 {
		return ""
	}
	prefix := gceCustomPrefix(kind)
	var ok bool
	switch prefix {
	case "custom":
		ok = (cpus == 1 || cpus%2 == 0) && cpus <= 96 && memory*10 >= cpus*9*1024 && memory <= cpus*6656
	case "e2-custom":
		ok = cpus%2 == 0 && cpus <= 32
	case "n2-custom":
		ok = cpus%2 == 0 && (cpus <= 32 || (cpus%4 == 0 && cpus <= 80))
	case "n2d-custom", "n4d-custom":
		ok = slices.Contains([]int{2, 4, 8, 16, 32, 48, 64, 80, 96}, cpus)
	case "n4-custom":
		ok = cpus%2 == 0 && cpus <= 80 && memory >= cpus*2048
	case "n4a-custom":
		ok = cpus <= 64 && memory >= cpus*2048
	}
	if !ok {
		return ""
	}
	return prefix + "-" + strconv.Itoa(cpus) + "-" + strconv.Itoa(memory)
}
