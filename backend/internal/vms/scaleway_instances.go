package vms

import (
	"context"
	"maps"
	"net/http"
	"slices"
	"strings"
)

type scalewayVolume struct {
	scalewayResource
	Type  string `json:"volume_type"`
	Size  int64
	State string
}

type scalewayIP struct {
	scalewayResource
	Address, Prefix, Type, State string
	Server                       *struct{ ID string }
}

type scalewayServer struct {
	scalewayResource
	State, Arch string
	Plan        string   `json:"commercial_type"`
	Allowed     []string `json:"allowed_actions"`
	Protected   *bool
	Placement   *struct{} `json:"placement_group"`
	Image       struct{ Name string }
	Volumes     map[string]scalewayVolume
	Filesystems []struct{}
	MAC         string       `json:"mac_address"`
	Public      []scalewayIP `json:"public_ips"`
	Legacy      scalewayIP   `json:"public_ip"`
	IPv6        scalewayIP
	Private     string `json:"private_ip"`
	NICs        []struct {
		MAC     string `json:"mac_address"`
		Network string `json:"private_network_id"`
	} `json:"private_nics"`
}

func (s scalewayServer) inScope(c cloudClient) bool {
	return s.Project == c.credentials["project"] && s.Zone == c.credentials["zone"] && s.Name != "" && simpleID.MatchString(s.Plan)
}

// Termination can erase local disks. Hash the slot map itself so adding a
// disk or swapping one for another of the same size invalidates the review.
func (s scalewayServer) revision() string {
	return cloudDependencyRevision(s.State, s.Plan, s.Arch, s.Protected, s.Placement, s.Volumes, len(s.Filesystems))
}

func (s scalewayServer) machine(p scalewayPlan) Machine {
	m := Machine{ID: s.ID, Name: s.Name, Project: s.Zone, OS: s.Image.Name, State: "unknown", CPUs: p.CPUs, MemoryMiB: p.memoryMiB()}
	m.dependencyRevision = s.revision()
	knownStorage, scratch := s.Volumes != nil, false
	for _, slot := range slices.Sorted(maps.Keys(s.Volumes)) {
		v := s.Volumes[slot]
		if !scalewayID(v.ID) || v.Size <= 0 || (v.Project != "" && v.Project != s.Project) || (v.Zone != "" && v.Zone != s.Zone) {
			knownStorage = false
		}
		switch v.Type {
		case "scratch":
			scratch = true
		case "l_ssd", "b_ssd", "sbs_volume":
		default:
			knownStorage = false
		}
		name := v.Name
		if name == "" {
			name = "Volume " + slot
		}
		size := float64(v.Size) / (1 << 30)
		m.DiskGiB += size
		m.Disks = append(m.Disks, Disk{Name: name, SizeGiB: size, Format: v.Type})
	}
	n := Network{Name: "Public", MAC: s.MAC}
	// Deprecated fields can lag a detach. Use them only on older responses
	// that omit the current list of attached public IPs.
	public := s.Public
	if public == nil {
		public = []scalewayIP{s.Legacy, s.IPv6}
	}
	for _, ip := range public {
		if (ip.State != "" && ip.State != "attached") || (ip.Server != nil && ip.Server.ID != s.ID) ||
			(ip.Project != "" && ip.Project != s.Project) || (ip.Zone != "" && ip.Zone != s.Zone) {
			continue
		}
		addCloudNICAddress(&m, &n, ip.Address, true)
	}
	if len(n.Addresses) != 0 || n.MAC != "" {
		m.Networks = append(m.Networks, n)
	}
	n = Network{Name: "Private"}
	addCloudNICAddress(&m, &n, s.Private, false)
	if len(n.Addresses) != 0 {
		m.Networks = append(m.Networks, n)
	}
	for _, nic := range s.NICs {
		m.Networks = append(m.Networks, Network{Name: "Private", MAC: nic.MAC, Network: nic.Network})
	}
	switch s.State {
	case "running":
		m.State = "running"
	case "stopped", "stopped in place":
		m.State = "stopped"
		if slices.Contains(s.Allowed, "poweron") {
			m.Actions = []string{"start"}
		}
	default:
		m.Note = "Scaleway did not report a stable power state."
		return m
	}
	if s.Protected == nil || *s.Protected {
		m.Note = "Check Instance protection in Scaleway before making changes."
		return m
	}
	// A full poweroff releases the hypervisor and erases scratch volumes.
	if s.State == "running" && scratch {
		m.Note = "Powering off erases scratch storage. Use standby in Scaleway to keep the data. Compute charges continue in standby."
	} else if !knownStorage {
		m.Note = "Scaleway did not confirm the attached volumes. Check storage in Scaleway before powering off or deleting this Instance."
	} else if s.State == "running" && slices.Contains(s.Allowed, "poweroff") {
		m.Actions = []string{"force-stop"}
		m.Note = "For a graceful shutdown, shut down the guest OS before powering off in Scaleway."
	}
	if s.State == "stopped in place" {
		m.Note = "This Instance is stopped in place and can still incur compute charges."
	}
	if s.State == "stopped" {
		if s.Placement == nil && p.usable() && p.Arch == s.Arch {
			m.Actions = append(m.Actions, "resize")
		}
		if knownStorage && slices.Contains(s.Allowed, "terminate") {
			m.Actions = append(m.Actions, "delete")
			m.Note = "Deleting this Instance removes local and scratch volumes. Block Storage volumes and reserved IPs may continue to incur charges."
		}
	}
	return m
}

func (scalewayDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	path := scalewayRoot(c) + "/servers?project=" + c.credentials["project"] + "&order=creation_date_asc"
	servers, err := scalewayList[scalewayServer](ctx, c, path, "servers")
	if err != nil || len(servers) == 0 {
		return nil, err
	}
	plans, err := scalewayProducts(ctx, c, false)
	if err != nil {
		return nil, err
	}
	machines := make([]Machine, 0, len(servers))
	for _, s := range servers {
		if !s.inScope(c) {
			return nil, fail("Scaleway returned incomplete Instances or a different project or zone.")
		}
		machines = append(machines, s.machine(plans[s.Plan]))
	}
	return machines, nil
}

func scalewayReadServer(ctx context.Context, c cloudClient, id string) (scalewayServer, error) {
	if !scalewayID(id) {
		return scalewayServer{}, errInvalid
	}
	var reply struct{ Server scalewayServer }
	if _, err := scalewayCall(ctx, c, http.MethodGet, scalewayRoot(c)+"/servers/"+id, nil, &reply); err != nil {
		return scalewayServer{}, err
	}
	if reply.Server.ID != id || !reply.Server.inScope(c) {
		return scalewayServer{}, errConflict
	}
	return reply.Server, nil
}

// Product, compatibility and snapshot lookups can span multiple requests.
// Check the Instance again after them, immediately before the write.
func scalewayRecheckServer(ctx context.Context, c cloudClient, m Machine) (scalewayServer, error) {
	server, err := scalewayReadServer(ctx, c, m.ID)
	if err != nil {
		return scalewayServer{}, err
	}
	if server.Name != m.Name || server.revision() != m.dependencyRevision {
		return scalewayServer{}, errConflict
	}
	return server, nil
}

func (scalewayDriver) detail(ctx context.Context, c cloudClient, selected Machine) (Machine, error) {
	s, err := scalewayReadServer(ctx, c, selected.ID)
	if err != nil {
		return Machine{}, err
	}
	plans, err := scalewayProducts(ctx, c, false)
	if err != nil {
		return Machine{}, err
	}
	m := s.machine(plans[s.Plan])
	if v, ok := s.snapshotVolume(); ok {
		if err := scalewaySnapshots(ctx, c, &m, v); err != nil {
			m.Note = strings.TrimSpace(m.Note + " Volume snapshots could not be checked. Manage them in Scaleway.")
		}
	}
	return m, nil
}

func (scalewayDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if !scalewayID(m.ID) || m.Project != c.credentials["zone"] {
		return errInvalid
	}
	if err := validateChange(m, change); err != nil {
		return err
	}
	var action string
	switch change.Action {
	case "start":
		if m.State != "stopped" {
			return errConflict
		}
		action = "poweron"
	case "force-stop":
		if m.State != "running" {
			return errConflict
		}
		action = "poweroff"
	case "delete":
		action = "terminate"
	case "resize":
		return scalewayResize(ctx, c, m, change)
	case "snapshot", "delete-snapshot":
		return scalewayChangeSnapshot(ctx, c, m, change)
	default:
		return errUnsupported
	}
	current, err := scalewayRecheckServer(ctx, c, m)
	if err != nil {
		return err
	}
	if !slices.Contains(current.machine(scalewayPlan{}).Actions, change.Action) {
		return errConflict
	}
	var result struct{ Task *struct{ Status string } }
	_, err = scalewayCall(ctx, c, http.MethodPost, scalewayRoot(c)+"/servers/"+m.ID+"/action", map[string]string{"action": action}, &result)
	if err != nil {
		return err
	}
	// Status is deprecated. The task object still confirms acceptance.
	if result.Task == nil || !slices.Contains([]string{"", "pending", "started", "success", "retry"}, result.Task.Status) {
		return fail("Scaleway did not confirm this action. Check the Instance before retrying.")
	}
	return nil
}

func scalewayResize(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if m.State != "stopped" || (m.CPUs == change.CPUs && m.MemoryMiB == change.MemoryMiB) {
		return errConflict
	}
	plans, err := scalewayPlansWithStock(ctx, c)
	if err != nil {
		return err
	}
	base := scalewayRoot(c) + "/servers/" + m.ID
	var eligible struct {
		Types []string `json:"compatible_types"`
	}
	if _, err := scalewayCall(ctx, c, http.MethodGet, base+"/compatible-types", nil, &eligible); err != nil {
		return err
	}
	s, err := scalewayRecheckServer(ctx, c, m)
	if err != nil {
		return err
	}
	current := plans[s.Plan]
	if s.State != "stopped" || s.Protected == nil || *s.Protected || s.Placement != nil ||
		!current.usable() || current.Arch != s.Arch || current.CPUs != m.CPUs || current.memoryMiB() != m.MemoryMiB {
		return errConflict
	}
	// The provider checks OS and local storage constraints. Keep the
	// processor family as well, and never resolve an ambiguous size by price.
	family, _, ok := strings.Cut(s.Plan, "-")
	var target string
	for _, name := range eligible.Types {
		p := plans[name]
		if !ok || !p.offered() || name == s.Plan || !strings.HasPrefix(name, family+"-") || p.Arch != s.Arch ||
			p.CPUs != change.CPUs || p.memoryMiB() != change.MemoryMiB {
			continue
		}
		if target != "" {
			return fail("More than one Scaleway Instance type matches. Choose the exact type in Scaleway.")
		}
		target = name
	}
	if target == "" {
		return fail("No compatible Scaleway Instance type in this family matches that allocation.")
	}
	var result struct{ Server scalewayServer }
	if _, err := scalewayCall(ctx, c, http.MethodPatch, base, map[string]string{"commercial_type": target}, &result); err != nil {
		return err
	}
	if result.Server.ID != m.ID || !result.Server.inScope(c) || result.Server.Plan != target {
		return fail("Scaleway did not confirm the new Instance type. Check the Instance before retrying.")
	}
	return nil
}
