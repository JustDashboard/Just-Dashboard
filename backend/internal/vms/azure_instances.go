package vms

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

type azureDisk struct {
	Name, OSType, DeleteOption string
	DiskSizeGB                 int
	WriteAcceleratorEnabled    bool
	ManagedDisk                struct {
		ID                       string
		AdditionalDiskProperties struct {
			ManagedDiskProperties struct{ MaxShares int }
		}
	}
	DiffDiskSettings struct{ Option string }
}

type azureView struct {
	Statuses []struct{ Code string }
}

type azureNICRef struct {
	ID         string
	Properties struct{ DeleteOption string }
}

func (nic azureNICRef) autoDelete() bool {
	return strings.EqualFold(nic.Properties.DeleteOption, "Delete")
}

type azureVM struct {
	azureResource
	Properties struct {
		VMID, ProvisioningState string
		VirtualMachineScaleSet  azureRef
		AdditionalCapabilities  struct{ HibernationEnabled bool }
		HardwareProfile         struct{ VMSize string }
		InstanceView            azureView
		StorageProfile          struct {
			DiskControllerType string
			OSDisk             azureDisk
			DataDisks          []azureDisk
		}
		NetworkProfile struct {
			NetworkInterfaces []azureNICRef
		}
	}
}

func azureRegion(location string) string {
	location = strings.ToLower(strings.ReplaceAll(location, " ", ""))
	if !azureLocation.MatchString(location) {
		return ""
	}
	return location
}

func (view azureView) power() string {
	var power string
	hibernated := false
	for _, status := range view.Statuses {
		code := strings.ToLower(status.Code)
		switch {
		case strings.HasPrefix(code, "powerstate/"):
			if power != "" {
				return ""
			}
			power = code
		case code == "hibernationstate/hibernated":
			hibernated = true
		case strings.HasPrefix(code, "provisioningstate/") && code != "provisioningstate/succeeded":
			return ""
		}
	}
	if hibernated {
		if power == "powerstate/deallocated" {
			return "hibernated"
		}
		return ""
	}
	return power
}

func (api azureAPI) machine(vm azureVM) (Machine, error) {
	p := vm.Properties
	region := azureRegion(vm.Location)
	if !api.matches(vm.azureResource, azureVMs) || len(vm.Name) > 64 || !azureGUID.MatchString(p.VMID) || region == "" {
		return Machine{}, fail("Azure returned an invalid or out-of-scope virtual machine identifier.")
	}
	m := Machine{ID: strings.ToLower(p.VMID), Name: vm.Name, Project: region, State: "unknown"}
	m.identity = m.ID
	if size := p.HardwareProfile.VMSize; azureName.MatchString(size) {
		m.Note = "Size " + size + ". "
	}
	if os := p.StorageProfile.OSDisk.OSType; os == "Linux" || os == "Windows" {
		m.OS = os
	}
	canSnapshot := !strings.EqualFold(p.StorageProfile.DiskControllerType, "NVMe")
	for _, disk := range append([]azureDisk{p.StorageProfile.OSDisk}, p.StorageProfile.DataDisks...) {
		inGroup := api.name(disk.ManagedDisk.ID, "Microsoft.Compute/disks") != ""
		canSnapshot = canSnapshot && inGroup && disk.DiffDiskSettings.Option == "" && !disk.WriteAcceleratorEnabled &&
			disk.ManagedDisk.AdditionalDiskProperties.ManagedDiskProperties.MaxShares <= 1
		if azureName.MatchString(disk.Name) && disk.DiskSizeGB >= 0 {
			m.Disks = append(m.Disks, Disk{Name: disk.Name, SizeGiB: float64(disk.DiskSizeGB)})
			m.DiskGiB += float64(disk.DiskSizeGB)
		}
	}
	if p.ProvisioningState != "" && !strings.EqualFold(p.ProvisioningState, "Succeeded") {
		m.Note += "Azure has not confirmed successful provisioning."
		return m, nil
	}
	power := p.InstanceView.power()
	m.dependencyRevision = cloudDependencyRevision(vm.ETag, power, p.VirtualMachineScaleSet, p.HardwareProfile,
		p.AdditionalCapabilities, p.StorageProfile, p.NetworkProfile)
	switch power {
	case "powerstate/running":
		m.State = "running"
		m.Actions = []string{"shutdown", "restart", "force-stop"}
		if p.AdditionalCapabilities.HibernationEnabled {
			m.Actions = append(m.Actions, "pause")
		}
		m.Note += "Powering off keeps the VM allocated and billed."
	case "powerstate/stopped", "powerstate/deallocated":
		m.State = "stopped"
		m.Actions = []string{"start"}
		if power == "powerstate/stopped" {
			m.Note += "This stopped VM remains allocated and billed by Azure."
		} else {
			m.Note += "This VM is deallocated."
		}
		api.offerDelete(vm, &m, false)
	case "hibernated":
		m.State, m.Actions = "suspended", []string{"resume"}
	default:
		m.Note += "Azure did not report a stable power state."
	}
	if canSnapshot && (m.State == "running" || m.State == "stopped") {
		m.Actions = append(m.Actions, "snapshot")
		m.Note += " Snapshots use crash-consistent Azure restore points."
	}
	if p.VirtualMachineScaleSet.ID != "" {
		m.Actions = nil
		m.Note += " Manage this machine through its scale set."
	}
	return m, nil
}

// Azure can cascade deletion through an interface to its public IPs.
// The fleet list has only NIC references. Wait for their verified detail
// before offering deletion of any VM that would remove an interface.
func (api azureAPI) offerDelete(vm azureVM, m *Machine, networksVerified bool) {
	p := vm.Properties
	if m.State != "stopped" || p.VirtualMachineScaleSet.ID != "" || slices.Contains(m.Actions, "delete") {
		return
	}
	if len(p.NetworkProfile.NetworkInterfaces) == 0 || p.StorageProfile.OSDisk.Name == "" {
		if !networksVerified {
			m.Note += " Azure did not report enough network and disk information to verify deletion."
		}
		return
	}
	automatic := false
	for _, disk := range append([]azureDisk{p.StorageProfile.OSDisk}, p.StorageProfile.DataDisks...) {
		switch strings.ToLower(disk.DeleteOption) {
		case "", "detach":
		case "delete":
			if api.name(disk.ManagedDisk.ID, "Microsoft.Compute/disks") == "" {
				return
			}
			automatic = true
		default:
			return
		}
	}
	for _, nic := range p.NetworkProfile.NetworkInterfaces {
		if nic.ID == "" {
			return
		}
		switch strings.ToLower(nic.Properties.DeleteOption) {
		case "", "detach":
		case "delete":
			if !networksVerified || api.name(nic.ID, azureNICs) == "" {
				return
			}
			automatic = true
		default:
			return
		}
	}
	m.Actions = append(m.Actions, "delete")
	if automatic {
		m.Note += " Deleting this VM also removes resources marked for automatic deletion."
	}
}

func (api azureAPI) instance(ctx context.Context, m Machine) (azureVM, Machine, error) {
	var vm azureVM
	if !azureName.MatchString(m.Name) || len(m.Name) > 64 || !azureGUID.MatchString(m.ID) {
		return vm, Machine{}, errInvalid
	}
	endpoint := api.endpoint(azureVMs+"/"+m.Name) + "&$expand=instanceView"
	if err := api.json(ctx, http.MethodGet, endpoint, nil, &vm); err != nil {
		return vm, Machine{}, err
	}
	if m.identity != m.ID || !strings.EqualFold(vm.Properties.VMID, m.identity) || !strings.EqualFold(vm.Name, m.Name) {
		return vm, Machine{}, errConflict
	}
	current, err := api.machine(vm)
	return vm, current, err
}

func (azureDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	api, err := azureOpen(ctx, c)
	if err != nil {
		return nil, err
	}
	instances, err := azurePages[azureVM](ctx, api, azureVMs)
	if err != nil {
		return nil, err
	}
	machines := make([]Machine, 0, len(instances))
	seen := map[string]bool{}
	for _, vm := range instances {
		m, err := api.machine(vm)
		if err != nil {
			return nil, err
		}
		name := strings.ToLower(m.Name)
		if seen["name:"+name] || seen[m.ID] {
			return nil, errConflict
		}
		seen["name:"+name], seen[m.ID] = true, true
		machines = append(machines, m)
	}
	// Resource-group lists normally omit power state. The subscription-wide
	// status endpoint would exceed this connection's scope. Bound optional
	// reads here and always expand the selected VM in detail and before writes.
	viewCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	for worker := range min(4, len(machines)) {
		wg.Go(func() {
			defer safego.Recover(nil, "Azure VM power states")
			for i := worker; i < min(32, len(machines)) && viewCtx.Err() == nil; i += 4 {
				if len(instances[i].Properties.InstanceView.Statuses) == 0 {
					if _, m, err := api.instance(viewCtx, machines[i]); err == nil {
						machines[i] = m
					}
				}
			}
		})
	}
	wg.Wait()
	return machines, nil
}
