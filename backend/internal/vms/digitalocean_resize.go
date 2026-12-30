package vms

import (
	"context"
	"net/http"
	"regexp"
	"slices"
)

// The allocation form does not select a plan family or processor. Only
// resize a known bundled plan within its series and keep the boot disk fixed.
var digitaloceanSizeSlug = regexp.MustCompile(`^([a-z][a-z0-9_]{0,11})-[1-9][0-9]*vcpu-[1-9][0-9]*(?:gb|mb)(-amd|-intel)?$`)

func digitaloceanSeries(slug string) string {
	parts := digitaloceanSizeSlug.FindStringSubmatch(slug)
	if parts == nil || parts[1] == "gpu" || parts[1] == "v5" {
		return ""
	}
	return parts[1] + parts[2]
}

func (d digitaloceanDroplet) canResize() bool {
	return d.Status == "off" && d.Locked != nil && !*d.Locked && d.GPU.Count == 0 && d.Disk > 0 && d.Memory > 0 && d.VCPUs > 0 &&
		d.Region.Slug != "" && digitaloceanSeries(d.SizeSlug) != ""
}

func digitaloceanResize(ctx context.Context, c cloudClient, m Machine, change Change) (string, error) {
	if m.State != "stopped" || (change.CPUs == m.CPUs && change.MemoryMiB == m.MemoryMiB) {
		return "", errConflict
	}
	sizes, err := digitaloceanPages[digitaloceanSize](ctx, c, "/sizes", "sizes")
	if err != nil {
		return "", err
	}
	// Size pagination can outlive the previous check of the Droplet's
	// tags, lock and power state. Apply the same restrictions as discovery.
	var current struct{ Droplet digitaloceanDroplet }
	if err := c.json(ctx, http.MethodGet, digitaloceanAPI+"/droplets/"+m.ID, nil, &current); err != nil {
		return "", err
	}
	d := current.Droplet
	fresh := d.machine()
	if fresh.ID != m.ID || fresh.Name != m.Name || fresh.dependencyRevision != m.dependencyRevision ||
		!slices.Contains(fresh.Actions, "resize") ||
		d.VCPUs != m.CPUs || d.Memory != m.MemoryMiB || d.Region.Slug != m.Project {
		return "", errConflict
	}
	series := digitaloceanSeries(d.SizeSlug)
	var selected string
	for _, size := range sizes {
		if !size.Available || size.VCPUs != change.CPUs || size.Memory != change.MemoryMiB || size.Disk < d.Disk ||
			!slices.Contains(size.Regions, d.Region.Slug) || digitaloceanSeries(size.Slug) != series || size.Slug == d.SizeSlug {
			continue
		}
		if selected != "" {
			return "", fail("More than one Droplet size matches. Choose the exact size in DigitalOcean.")
		}
		selected = size.Slug
	}
	if selected == "" {
		return "", fail("No available size in this Droplet series matches that CPU and memory allocation and fits the disk.")
	}
	return selected, nil
}
