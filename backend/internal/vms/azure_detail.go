package vms

import (
	"context"
	"net"
	"net/http"
	"regexp"
	"slices"
	"strings"
)

type azureNIC struct {
	azureResource
	Properties struct {
		MACAddress, ProvisioningState, ResourceGUID string
		VirtualMachine, PrivateEndpoint             azureRef
		IPConfigurations                            []struct {
			ID         string
			Properties *struct {
				PrivateIPAddress string
				PublicIPAddress  *azureRef
				Subnet           azureRef
			}
		}
	}
}

type azurePublicIP struct {
	azureResource
	Properties struct {
		IPAddress, DeleteOption, ProvisioningState, ResourceGUID string
		IPConfiguration                                          azureRef
	}
}

type azureNetworkRead struct {
	NIC       azureNIC
	PublicIPs []azurePublicIP
}

func azureVersioned(r azureResource, guid, state string) bool {
	return strings.EqualFold(state, "Succeeded") && (azureGUID.MatchString(guid) || azureHasVersion(r.ETag))
}

func (n azureNetworkRead) stable() bool {
	p := n.NIC.Properties
	if !azureVersioned(n.NIC.azureResource, p.ResourceGUID, p.ProvisioningState) {
		return false
	}
	for _, ip := range n.PublicIPs {
		if !azureVersioned(ip.azureResource, ip.Properties.ResourceGUID, ip.Properties.ProvisioningState) {
			return false
		}
	}
	return true
}

// Both ends must agree on each attachment. Rebuild every request under
// the connected resource group, even for an IP referenced by a local NIC.
func (api azureAPI) readNetwork(ctx context.Context, vmID, nicID string, remaining *int) (azureNetworkRead, bool) {
	name := api.name(nicID, azureNICs)
	var nic azureNIC
	if name == "" || api.json(ctx, http.MethodGet, api.endpoint(azureNICs+"/"+name), nil, &nic) != nil ||
		!api.matches(nic.azureResource, azureNICs) || !strings.EqualFold(nic.ID, nicID) ||
		!strings.EqualFold(nic.Properties.VirtualMachine.ID, vmID) || nic.Properties.PrivateEndpoint.ID != "" {
		return azureNetworkRead{}, false
	}
	result := azureNetworkRead{NIC: nic}
	complete := len(nic.Properties.IPConfigurations) > 0
	seen := map[string]bool{}
	for _, config := range nic.Properties.IPConfigurations {
		key := strings.ToLower(config.ID)
		if config.Properties == nil || api.name(config.ID, azureNICs+"/"+name+"/ipConfigurations") == "" || seen[key] {
			complete = false
			continue
		}
		seen[key] = true
		ref := config.Properties.PublicIPAddress
		if ref == nil {
			continue
		}
		ipName := api.name(ref.ID, azureIPs)
		if ipName == "" || *remaining == 0 {
			complete = false
			continue
		}
		(*remaining)--
		var ip azurePublicIP
		if api.json(ctx, http.MethodGet, api.endpoint(azureIPs+"/"+ipName), nil, &ip) != nil ||
			!api.matches(ip.azureResource, azureIPs) || !strings.EqualFold(ip.ID, ref.ID) ||
			!strings.EqualFold(ip.Properties.IPConfiguration.ID, config.ID) {
			complete = false
			continue
		}
		result.PublicIPs = append(result.PublicIPs, ip)
	}
	return result, complete
}

func (n azureNetworkRead) describe(m *Machine) {
	if n.NIC.Name == "" {
		return
	}
	network := Network{Name: n.NIC.Name}
	if mac, err := net.ParseMAC(n.NIC.Properties.MACAddress); err == nil {
		network.MAC = mac.String()
	}
	for _, config := range n.NIC.Properties.IPConfigurations {
		if config.Properties != nil {
			addCloudNICAddress(m, &network, config.Properties.PrivateIPAddress, false)
		}
	}
	for _, ip := range n.PublicIPs {
		addCloudNICAddress(m, &network, ip.Properties.IPAddress, true)
	}
	m.Networks = append(m.Networks, network)
}

func (api azureAPI) networks(ctx context.Context, vm azureVM, m *Machine, deleting bool) {
	incomplete, verified := false, true
	remaining := 16
	var affected []azureNetworkRead
	seen := map[string]bool{}
	for i, ref := range vm.Properties.NetworkProfile.NetworkInterfaces {
		if i >= 16 {
			incomplete, verified = true, false
			break
		}
		if deleting && !ref.autoDelete() {
			continue
		}
		id := strings.ToLower(ref.ID)
		if seen[id] {
			incomplete, verified = true, false
			continue
		}
		seen[id] = true
		network, ok := api.readNetwork(ctx, vm.ID, ref.ID, &remaining)
		incomplete = incomplete || !ok
		if !deleting {
			network.describe(m)
		}
		if ref.autoDelete() {
			verified = verified && ok && network.stable()
			affected = append(affected, network)
		}
	}
	if incomplete {
		m.Note += " Some network details are outside the connected group or unavailable."
	}
	if m.State == "stopped" && len(affected) > 0 {
		if !verified {
			m.Note += " Deletion requires verified interfaces and public IPs in this resource group."
			return
		}
		m.dependencyRevision += "." + cloudDependencyRevision(affected)
		api.offerDelete(vm, m, true)
	}
}

type azureSize struct {
	Name                      string
	NumberOfCores, MemoryInMB int
}

// A CPU/memory pair can match many SKUs with different processors and
// storage. Only permit a unique match in the current family and generation.
var azureSKU = regexp.MustCompile(`^((?:Standard|Basic)_[A-Za-z]+)[0-9]+([A-Za-z]*(?:_v[0-9]+)?)$`)

func azureFamily(size string) string {
	parts := azureSKU.FindStringSubmatch(size)
	if parts == nil {
		return ""
	}
	return parts[1] + "#" + parts[2]
}

func (api azureAPI) sizes(ctx context.Context, vm azureVM) ([]azureSize, error) {
	return azurePages[azureSize](ctx, api, azureVMs+"/"+vm.Name+"/vmSizes")
}

func azureCanResize(vm azureVM) bool {
	return vm.Properties.InstanceView.power() == "powerstate/deallocated" && azureHasVersion(vm.ETag) &&
		vm.Properties.VirtualMachineScaleSet.ID == "" && vm.Properties.StorageProfile.OSDisk.DiffDiskSettings.Option == ""
}

func (azureDriver) detail(ctx context.Context, c cloudClient, m Machine) (Machine, error) {
	api, err := azureOpen(ctx, c)
	if err != nil {
		return Machine{}, err
	}
	vm, current, err := api.instance(ctx, m)
	if err != nil {
		return Machine{}, err
	}
	api.networks(ctx, vm, &current, false)
	sizes, err := api.sizes(ctx, vm)
	kind := vm.Properties.HardwareProfile.VMSize
	family := azureFamily(kind)
	resizable := false
	if err == nil {
		for _, size := range sizes {
			if size.Name == kind {
				current.CPUs, current.MemoryMiB = size.NumberOfCores, size.MemoryInMB
			} else if family != "" && azureFamily(size.Name) == family && validResources(size.NumberOfCores, size.MemoryInMB) {
				resizable = true
			}
		}
	}
	if resizable && current.State == "stopped" && azureCanResize(vm) {
		current.Actions = append(current.Actions, "resize")
	}
	if slices.Contains(current.Actions, "snapshot") {
		_, snapshots, err := api.restorePoints(ctx, current)
		if err != nil {
			current.Actions = slices.DeleteFunc(current.Actions, func(a string) bool { return a == "snapshot" })
			current.Note += " Restore points are unavailable. Check access to the VM's restore point collection."
		} else {
			current.Snapshots = snapshots
			if len(snapshots) > 0 {
				current.Actions = append(current.Actions, "delete-snapshot")
			}
		}
	}
	return current, nil
}
