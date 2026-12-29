package vms

import (
	"context"
	"net/http"
)

// A Nanode is the entry-level shared CPU plan. Never infer a move to a
// specialized accelerator or from a shared to a dedicated CPU from size alone.
func (p linodePlan) cpuClass() string {
	switch p.Class {
	case "nanode", "standard":
		return "standard"
	case "dedicated", "premium", "highmem":
		return p.Class
	}
	return ""
}

func linodeResize(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if !validResources(change.CPUs, change.MemoryMiB) || change.CPUs < m.CPUs || change.MemoryMiB < m.MemoryMiB ||
		(change.CPUs == m.CPUs && change.MemoryMiB == m.MemoryMiB) {
		return fail("Choose a larger Linode plan without reducing CPU or memory.")
	}
	plans, err := linodeList[linodePlan](ctx, c, "linode/types")
	if err != nil {
		return err
	}
	// The public Machine has no plan ID. Get the source plan from Linode
	// again and refuse a changed allocation or power state.
	base := linodeInstances + "/" + m.ID
	v, err := linodeCheckStopped(ctx, c, m, change.Action)
	if err != nil {
		return err
	}
	var class string
	for _, p := range plans {
		if p.ID == v.Type {
			class = p.cpuClass()
			break
		}
	}
	if class == "" {
		return fail("Choose a replacement plan for this Linode in Cloud Manager.")
	}
	var target string
	for _, p := range plans {
		if p.cpuClass() != class || p.Successor != "" || p.ID == v.Type || p.VCPUs != change.CPUs ||
			p.Memory != change.MemoryMiB || p.Disk < v.Specs.Disk {
			continue
		}
		if target != "" || !simpleID.MatchString(p.ID) {
			return fail("Pick the exact upgrade plan in Cloud Manager. CPU and memory alone do not identify it.")
		}
		target = p.ID
	}
	if target == "" {
		return fail("No larger Linode plan in this CPU class matches that allocation. Check the available plans in Cloud Manager.")
	}
	if err := linodeCheckPlan(ctx, c, v.Region, target); err != nil {
		return err
	}
	if _, err := linodeCheckStopped(ctx, c, m, change.Action); err != nil {
		return err
	}
	return c.json(ctx, http.MethodPost, base+"/resize", map[string]any{
		"type": target, "allow_auto_disk_resize": false, "migration_type": "cold",
	}, nil)
}
