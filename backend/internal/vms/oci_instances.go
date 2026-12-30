package vms

import (
	"cmp"
	"context"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/Wayy01/Just-Dashboard/backend/internal/publicnet"
)

var (
	ociVMShape = regexp.MustCompile(`^VM\.[a-zA-Z0-9][a-zA-Z0-9.-]{0,96}$`)
	ociAD      = regexp.MustCompile(`^[a-zA-Z0-9]{1,32}:[A-Z0-9-]{1,64}-AD-[1-9][0-9]?$`)
	ociETag    = regexp.MustCompile(`^("[a-zA-Z0-9+./:_=-]+"|[a-zA-Z0-9+./:_=-]+)$`)
)

// Keep user data, tags and all other metadata out of the dashboard.
type ociInstance struct {
	ID, CompartmentID, Region, AvailabilityDomain string
	DisplayName, Shape, LifecycleState, ImageID   string
	PreemptibleInstanceConfig                     *struct{}
	ShapeConfig                                   struct {
		VCPUs                    int
		LocalDisks               *int
		LocalDiskDescription     string
		LocalDisksTotalSizeInGBs float64
		LocalVolumeSizeInGBs     int
		OCPUs, MemoryInGBs       float64
		BaselineOcpuUtilization  string
	}
}

func ociLabel(value, fallback string) string {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 1024 || strings.IndexFunc(value, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return fallback
	}
	return value
}

func (api ociAPI) inScope(vm ociInstance) bool {
	return api.region.validID("instance", vm.ID) && vm.CompartmentID == api.credentials["compartment"] &&
		(vm.Region == api.region.name || vm.Region == api.region.key) && ociAD.MatchString(vm.AvailabilityDomain)
}

func (vm ociInstance) activeVM() bool {
	return ociVMShape.MatchString(vm.Shape) && vm.LifecycleState != "TERMINATED" && vm.LifecycleState != "TERMINATING"
}

// Preserving boot and block volumes does not preserve local NVMe data.
// DenseLV reports its capacity separately from the physical disk count.
// https://docs.oracle.com/en-us/iaas/tools/python/latest/api/core/models/oci.core.models.InstanceShapeConfig.html
func (vm ociInstance) blockStorageOnly() bool {
	c := vm.ShapeConfig
	shape := strings.ToLower(vm.Shape)
	return c.LocalDisks != nil && *c.LocalDisks == 0 && c.LocalDiskDescription == "" &&
		c.LocalDisksTotalSizeInGBs == 0 && c.LocalVolumeSizeInGBs == 0 &&
		!strings.Contains(shape, "denseio") && !strings.Contains(shape, "denselv")
}

func (api ociAPI) machine(vm ociInstance) Machine {
	m := Machine{ID: vm.ID, Name: ociLabel(vm.DisplayName, vm.ID), State: "unknown", Project: vm.AvailabilityDomain + " · " + vm.Shape}
	// If-Match guards the interval after the final read. Bind the reviewed
	// instance fields, including its boot image, across the earlier reads.
	m.dependencyRevision = cloudDependencyRevision(vm)
	config := vm.ShapeConfig
	threads := ociThreads(vm.Shape)
	expected := config.OCPUs * float64(threads)
	if config.VCPUs > 0 && config.VCPUs <= 4096 {
		m.CPUs = config.VCPUs
	} else if config.VCPUs == 0 && expected > 0 && expected <= 4096 && expected == float64(int(expected)) {
		m.CPUs = int(expected)
	}
	if config.MemoryInGBs > 0 && config.MemoryInGBs <= 1<<20 {
		m.MemoryMiB = int(config.MemoryInGBs * 1024)
	}
	switch vm.LifecycleState {
	case "RUNNING":
		m.State = "running"
		// SOFTSTOP and SOFTRESET both force power off after 15 minutes.
		m.Actions = []string{"force-stop"}
		m.Note = "For a graceful shutdown or restart, use the guest operating system."
	case "STOPPED":
		m.State = "stopped"
		m.Actions = []string{"start"}
		if vm.blockStorageOnly() {
			m.Actions = append(m.Actions, "delete")
			m.Note = "Deleting this VM keeps its boot and block volumes. OCI may continue to charge for storage."
		} else {
			m.Note = "Deletion requires confirmation that this VM has no local storage. Terminating it in OCI erases local disks."
		}
		if api.region.validID("image", vm.ImageID) && m.CPUs > 0 && float64(m.CPUs) == expected && m.MemoryMiB > 0 &&
			(config.BaselineOcpuUtilization == "" || config.BaselineOcpuUtilization == "BASELINE_1_1") {
			m.Actions = append(m.Actions, "resize")
		}
	default:
		m.Note = "OCI did not report a stable power state. Refresh to check again."
	}
	if vm.PreemptibleInstanceConfig != nil {
		m.Note = "OCI does not allow power changes or resizing on preemptible instances."
		m.Actions = nil
	}
	return m
}

func (ociDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	api, err := ociOpen(c)
	if err != nil {
		return nil, err
	}
	instances, err := ociPages[ociInstance](ctx, api, "/instances", url.Values{})
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var machines []Machine
	for _, vm := range instances {
		if !api.inScope(vm) || seen[vm.ID] || vm.Shape == "" || vm.LifecycleState == "" {
			return nil, fail("OCI returned incomplete or conflicting instances for this compartment.")
		}
		seen[vm.ID] = true
		if vm.activeVM() {
			machines = append(machines, api.machine(vm))
		}
	}
	slices.SortFunc(machines, func(a, b Machine) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
	return machines, nil
}

func (api ociAPI) read(ctx context.Context, id string) (ociInstance, string, error) {
	if !api.region.validID("instance", id) {
		return ociInstance{}, "", errInvalid
	}
	var vm ociInstance
	headers, err := api.request(ctx, http.MethodGet, "/instances/"+id, nil, nil, "", &vm)
	if err != nil {
		return ociInstance{}, "", err
	}
	if vm.ID != id || !api.inScope(vm) || !vm.activeVM() {
		return ociInstance{}, "", errConflict
	}
	tags := headers.Values("ETag")
	if len(tags) != 1 || len(tags[0]) > 1024 || !ociETag.MatchString(tags[0]) {
		return vm, "", nil
	}
	return vm, tags[0], nil
}

func (ociDriver) detail(ctx context.Context, c cloudClient, m Machine) (Machine, error) {
	api, err := ociOpen(c)
	if err != nil {
		return Machine{}, err
	}
	vm, etag, err := api.read(ctx, m.ID)
	if err != nil {
		return Machine{}, err
	}
	m = api.machine(vm)
	if etag == "" {
		m.Actions = nil
		m.Note = "OCI did not return an instance version. Refresh before making changes."
	}
	if api.region.validID("image", vm.ImageID) {
		var image ociImage
		if _, err := api.request(ctx, http.MethodGet, "/images/"+vm.ImageID, nil, nil, "", &image); err == nil && image.ID == vm.ImageID {
			m.OS = ociLabel(image.OperatingSystem+" "+image.OperatingSystemVersion, "")
		}
	}
	// VNIC read access is independent of instance access. Do not retain
	// partial SSH destinations if a page or a referenced VNIC is unavailable.
	if err := api.networks(ctx, vm, &m); err != nil {
		m.Networks, m.Addresses = nil, nil
		m.Note = strings.TrimSpace(m.Note + " OCI could not confirm the network interfaces. Check VNIC read access.")
	}
	if ctx.Err() != nil {
		return Machine{}, errTimeout
	}
	return m, nil
}

func (api ociAPI) networks(ctx context.Context, vm ociInstance, m *Machine) error {
	type attachment struct{ InstanceID, CompartmentID, AvailabilityDomain, VnicID, LifecycleState string }
	items, err := ociPages[attachment](ctx, api, "/vnicAttachments", url.Values{"instanceId": {vm.ID}})
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	for _, item := range items {
		if item.LifecycleState != "ATTACHED" {
			continue
		}
		if item.CompartmentID != vm.CompartmentID || item.InstanceID != vm.ID || item.AvailabilityDomain != vm.AvailabilityDomain ||
			!api.region.validID("vnic", item.VnicID) || seen[item.VnicID] || len(seen) >= 32 {
			return errConflict
		}
		seen[item.VnicID] = true
		var nic struct {
			ID, CompartmentID, AvailabilityDomain, LifecycleState  string
			DisplayName, SubnetID, MacAddress, PublicIP, PrivateIP string
			IPv6Addresses                                          []string
		}
		if _, err := api.request(ctx, http.MethodGet, "/vnics/"+item.VnicID, nil, nil, "", &nic); err != nil {
			return err
		}
		if nic.ID != item.VnicID || nic.CompartmentID != vm.CompartmentID || nic.AvailabilityDomain != vm.AvailabilityDomain || nic.LifecycleState != "AVAILABLE" {
			return errConflict
		}
		n := Network{Name: ociLabel(nic.DisplayName, nic.ID), MAC: ociLabel(nic.MacAddress, "")}
		if api.region.validID("subnet", nic.SubnetID) {
			n.Network = nic.SubnetID
		}
		// A private subnet can use a publicly routable CIDR. Only addresses
		// from the public IP and IPv6 fields can become SSH destinations.
		add := func(raw string, public, v6 bool) {
			ip, err := netip.ParseAddr(raw)
			if err != nil || ip.Zone() != "" || ip.Is4In6() || ip.Is6() != v6 || !ip.IsGlobalUnicast() || len(n.Addresses) >= 64 {
				return
			}
			if addr := ip.String(); !slices.Contains(n.Addresses, addr) {
				n.Addresses = append(n.Addresses, addr)
				if public && publicnet.IsPublic(ip) && !slices.Contains(m.Addresses, addr) {
					m.Addresses = append(m.Addresses, addr)
				}
			}
		}
		add(nic.PublicIP, true, false)
		add(nic.PrivateIP, false, false)
		for _, address := range nic.IPv6Addresses {
			add(address, true, true)
		}
		m.Networks = append(m.Networks, n)
	}
	return nil
}
