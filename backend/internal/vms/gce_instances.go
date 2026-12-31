package vms

import (
	"context"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

var gceZone = regexp.MustCompile(`^[a-z][a-z0-9-]{1,58}[0-9]-[a-z]$`)

// The created-by key identifies managed VMs. Never request metadata values,
// including startup scripts, credentials or SSH keys.
const gceInstanceFields = "id,name,zone,status,machineType,deletionProtection,metadata/items/key," +
	"confidentialInstanceConfig(enableConfidentialCompute),scheduling(provisioningModel),guestAccelerators(acceleratorCount)," +
	"disks(deviceName,type,source,boot,licenses,diskSizeGb,autoDelete,diskEncryptionKey(sha256,kmsKeyName))," +
	"networkInterfaces(name,network,networkIP,ipv6Address,accessConfigs(natIP),ipv6AccessConfigs(externalIpv6))"

type gceDiskKey struct{ SHA256, KMSKeyName string }

func (key gceDiskKey) customerSupplied() bool {
	return key.SHA256 != "" && key.KMSKeyName == ""
}

type gceInstance struct {
	ID, Name, Zone, Status, MachineType string
	DeletionProtection                  bool
	Metadata                            struct{ Items []struct{ Key string } }
	ConfidentialInstanceConfig          struct{ EnableConfidentialCompute bool }
	Scheduling                          struct{ ProvisioningModel string }
	GuestAccelerators                   []struct{ AcceleratorCount int }
	Disks                               []struct {
		DeviceName, Type, Source, DiskSizeGb string
		Boot, AutoDelete                     bool
		Licenses                             []string
		DiskEncryptionKey                    gceDiskKey
	}
	NetworkInterfaces []struct {
		Name, Network, NetworkIP, IPv6Address string
		AccessConfigs                         []struct{ NATIP string }
		IPv6AccessConfigs                     []struct{ ExternalIPv6 string }
	}
}

func (vm gceInstance) managed() bool {
	for _, item := range vm.Metadata.Items {
		if strings.EqualFold(item.Key, "created-by") {
			return true
		}
	}
	return false
}

func gceResource(ref string) string {
	if name := path.Base(ref); validName(name) {
		return name
	}
	return ""
}

func (api gceAPI) machine(vm gceInstance, zone string) (Machine, error) {
	if !gceZone.MatchString(zone) || !gceNumericID(vm.ID) || !validName(vm.Name) ||
		!api.matches(vm.Zone, "/zones/"+zone) {
		return Machine{}, fail("Google returned an invalid or out-of-scope instance identifier.")
	}
	kind := gceResource(vm.MachineType)
	if kind == "" || !api.matches(vm.MachineType, "/zones/"+zone+"/machineTypes/"+kind) {
		return Machine{}, errCommand
	}
	m := Machine{ID: vm.ID, identity: vm.ID, Name: vm.Name, Project: zone, State: "unknown", Note: "Machine type " + kind + "."}
	m.dependencyRevision = cloudDependencyRevision(vm.MachineType, vm.Disks, vm.DeletionProtection, vm.managed())
	var localSSD, customerKey, autoDelete, unknownDeleteScope bool
	for _, d := range vm.Disks {
		localSSD = localSSD || d.Type == "SCRATCH"
		customerKey = customerKey || d.DiskEncryptionKey.customerSupplied()
		if d.AutoDelete && d.Type != "SCRATCH" {
			autoDelete = true
			if scope, _ := api.diskScope(zone, d.Source); d.Type != "PERSISTENT" || scope == "" {
				unknownDeleteScope = true
			}
		}
		if d.Boot && len(d.Licenses) > 0 {
			m.OS = gceResource(d.Licenses[0])
		}
		size, err := strconv.ParseUint(d.DiskSizeGb, 10, 40)
		if err != nil && d.DiskSizeGb != "" {
			return Machine{}, errCommand
		}
		disk := Disk{Name: d.DeviceName, SizeGiB: float64(size)}
		switch d.Type {
		case "PERSISTENT":
			disk.Format = "Persistent"
		case "SCRATCH":
			disk.Format = "Local SSD"
		}
		m.Disks = append(m.Disks, disk)
		m.DiskGiB += disk.SizeGiB
	}
	if unknownDeleteScope {
		m.Note += " Deletion requires every automatically deleted disk to be in this project."
	} else if autoDelete {
		m.Note += " Deleting this VM also deletes disks marked for automatic deletion."
	}
	for _, nic := range vm.NetworkInterfaces {
		network := Network{Name: nic.Name, Network: gceResource(nic.Network)}
		addCloudNICAddress(&m, &network, nic.NetworkIP, false)
		addCloudNICAddress(&m, &network, nic.IPv6Address, false)
		for _, external := range nic.AccessConfigs {
			addCloudNICAddress(&m, &network, external.NATIP, true)
		}
		for _, external := range nic.IPv6AccessConfigs {
			addCloudNICAddress(&m, &network, external.ExternalIPv6, true)
		}
		m.Networks = append(m.Networks, network)
	}
	switch vm.Status {
	case "RUNNING":
		m.State = "running"
		// The v1 reset operation is a hard reset. A separate stop and
		// start could leave the VM off if the client disconnected.
		m.Actions = []string{"shutdown", "force-stop"}
		if !customerKey && len(vm.GuestAccelerators) == 0 && !vm.ConfidentialInstanceConfig.EnableConfidentialCompute &&
			vm.Scheduling.ProvisioningModel != "FLEX_START" && !strings.Contains(kind, "-metal") {
			m.Actions = append(m.Actions, "pause")
		}
	case "TERMINATED":
		m.State = "stopped"
		if !customerKey {
			m.Actions = append(m.Actions, "start")
		}
		if vm.DeletionProtection {
			m.Note += " Deletion protection is on."
		} else if !unknownDeleteScope {
			m.Actions = append(m.Actions, "delete")
		}
		if !localSSD && len(vm.GuestAccelerators) == 0 && gceCustomPrefix(kind) != "" {
			m.Actions = append(m.Actions, "resize")
		}
	case "SUSPENDED":
		m.State = "suspended"
		if !customerKey {
			m.Actions = []string{"resume"}
		}
	default:
		m.Note += " Google did not report a stable power state."
	}
	if customerKey {
		m.Note += " Use Google Cloud for operations that require a disk encryption key."
	}
	if vm.managed() {
		m.Actions = nil
		m.noGuestAccess, m.ConsoleDisabled = true, true
		m.Note += " Manage this VM through its instance group. Direct changes can trigger replacement and disk loss."
	}
	return m, nil
}

func (gceDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	api, err := gceOpen(ctx, c)
	if err != nil {
		return nil, err
	}
	type group struct {
		Warning   gceWarning
		Instances []gceInstance
	}
	params := url.Values{"fields": {"kind,nextPageToken,unreachables,warning/code,items/*/warning/code,items/*/instances(" + gceInstanceFields + ")"}}
	seen := map[string]bool{}
	var result []Machine
	err = gcePages(ctx, api, "/aggregated/instances", params, func(groups map[string]group) error {
		for scope, group := range groups {
			if group.Warning.incomplete() || (group.Instances == nil && group.Warning.Code == "") {
				return fail("Google could not list every zone in this project. Check the connection and retry.")
			}
			zone, ok := strings.CutPrefix(scope, "zones/")
			for _, vm := range group.Instances {
				if !ok || seen[vm.ID] || seen[scope+"/"+vm.Name] {
					return errConflict
				}
				m, err := api.machine(vm, zone)
				if err != nil {
					return err
				}
				// The aggregate response cannot prove the identity of
				// auto-delete disks. Only detail can offer deletion.
				m.Actions = slices.DeleteFunc(m.Actions, func(action string) bool { return action == "delete" })
				seen[vm.ID], seen[scope+"/"+vm.Name] = true, true
				result = append(result, m)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(result, func(a, b Machine) int {
		return strings.Compare(a.Project+"/"+a.Name, b.Project+"/"+b.Name)
	})
	return result, nil
}

func gceInstancePath(m Machine) string {
	return "/zones/" + m.Project + "/instances/" + m.Name
}

func (api gceAPI) instance(ctx context.Context, m Machine) (gceInstance, Machine, error) {
	var vm gceInstance
	if !gceZone.MatchString(m.Project) || !validName(m.Name) || !gceNumericID(m.ID) {
		return vm, Machine{}, errInvalid
	}
	target := api.base() + gceInstancePath(m) + "?fields=" + url.QueryEscape(gceInstanceFields)
	if err := api.json(ctx, http.MethodGet, target, nil, &vm); err != nil {
		return vm, Machine{}, err
	}
	if m.identity != m.ID || vm.ID != m.identity || vm.Name != m.Name {
		return vm, Machine{}, errConflict
	}
	current, err := api.machine(vm, m.Project)
	return vm, current, err
}

func (gceDriver) detail(ctx context.Context, c cloudClient, m Machine) (Machine, error) {
	api, err := gceOpen(ctx, c)
	if err != nil {
		return Machine{}, err
	}
	vm, current, err := api.instance(ctx, m)
	if err != nil {
		return Machine{}, err
	}
	var shape struct {
		Name                string
		GuestCPUs, MemoryMB int
	}
	kind := gceResource(vm.MachineType)
	target := api.base() + "/zones/" + m.Project + "/machineTypes/" + kind + "?fields=name,guestCpus,memoryMb"
	if err := api.json(ctx, http.MethodGet, target, nil, &shape); err == nil && shape.Name == kind && shape.GuestCPUs > 0 && shape.MemoryMB > 0 {
		current.CPUs, current.MemoryMiB = shape.GuestCPUs, shape.MemoryMB
	} else {
		current.Note += " Google did not return CPU and memory details."
	}
	if current.MemoryMiB == 0 || current.MemoryMiB > 208*1024 {
		current.Actions = slices.DeleteFunc(current.Actions, func(a string) bool { return a == "pause" })
	}
	if current.State == "unknown" || vm.managed() {
		return current, nil
	}
	snaps, err := api.images(ctx, current)
	if err != nil {
		// Image access is optional for accounts granted power controls only.
		current.Note += " Machine images are unavailable. Check machine image read access."
	}
	current.Snapshots = snaps
	api.reviewDisks(ctx, vm, &current, err == nil)
	if len(snaps) > 0 {
		current.Actions = append(current.Actions, "delete-snapshot")
	}
	return current, nil
}
