package vms

import (
	"context"
	"net/http"
	"strings"
)

func (s hetznerServer) canResize() bool {
	p := s.ServerType
	return s.Status == "off" && s.Locked != nil && !*s.Locked && s.Location.Name != "" && p.Cores > 0 && p.Memory > 0 &&
		p.Name != "" && p.Architecture != "" && p.StorageType != "" && p.CPUType != "" && s.PrimaryDisk > 0
}

func hetznerResize(ctx context.Context, c cloudClient, m Machine, change Change) (string, error) {
	if m.State != "stopped" || (change.CPUs == m.CPUs && change.MemoryMiB == m.MemoryMiB) {
		return "", errConflict
	}
	// The server can start or change type while the catalogue paginates.
	plans, err := hetznerPages[hetznerServerType](ctx, c, "/server_types", "server_types")
	if err != nil {
		return "", err
	}
	var current struct{ Server hetznerServer }
	if err := c.json(ctx, http.MethodGet, hetznerAPI+"/servers/"+m.ID, nil, &current); err != nil {
		return "", err
	}
	s := current.Server
	now := s.ServerType
	fresh := s.machine()
	if fresh.ID != m.ID || fresh.Name != m.Name || fresh.dependencyRevision != m.dependencyRevision ||
		!s.canResize() || s.Location.Name != m.Project ||
		now.Cores != m.CPUs || now.Memory*1024 != float64(m.MemoryMiB) || s.PrimaryDisk != m.DiskGiB {
		return "", errConflict
	}
	// A request for CPU and RAM does not authorize a different processor
	// family, a dedicated/shared switch or an irreversible disk upgrade.
	series := strings.TrimRight(now.Name, "0123456789")
	var selected string
	for _, p := range plans {
		if p.Cores != change.CPUs || p.Memory*1024 != float64(change.MemoryMiB) || p.Disk < s.PrimaryDisk ||
			p.Architecture != now.Architecture || p.StorageType != now.StorageType || p.CPUType != now.CPUType ||
			p.Name == now.Name || strings.TrimRight(p.Name, "0123456789") != series || !p.availableAt(s.Location.Name) {
			continue
		}
		if selected != "" || !simpleID.MatchString(p.Name) {
			return "", fail("More than one server type matches. Choose the exact type in the Hetzner Console.")
		}
		selected = p.Name
	}
	if selected == "" {
		return "", fail("No available server type in this series matches that CPU and memory allocation and fits the disk.")
	}
	return selected, nil
}
