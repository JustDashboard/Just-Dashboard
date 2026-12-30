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

// A VM can use a zonal disk or a regional disk in its own region.
// A name alone cannot prove the project or placement of either one.
func (api gceAPI) diskScope(zone, source string) (string, string) {
	name := gceResource(source)
	if name != "" && gceZone.MatchString(zone) {
		for _, scope := range []string{"/zones/" + zone, "/regions/" + zone[:len(zone)-2]} {
			if api.matches(source, scope+"/disks/"+name) {
				return scope, name
			}
		}
	}
	return "", ""
}

type gceDisk struct {
	ID, Name, SelfLink, Type, Status, SizeGb string
	Users                                    []string
	DiskEncryptionKey                        gceDiskKey
}

func (vm gceInstance) supportsImages(m Machine) bool {
	if vm.managed() || (m.State != "running" && m.State != "stopped") || m.DiskGiB > 200*1024 {
		return false
	}
	kind := gceResource(vm.MachineType)
	series, _, _ := strings.Cut(kind, "-")
	switch series {
	case "z4d", "z4m", "z3", "c3d", "h3", "a3":
		return kind == "z3-highmem-192-highlssd-metal"
	}
	return true
}

// A disk URL names a reusable slot. Pin immutable IDs for every disk the
// operation affects. A machine image includes retained disks too and has
// stricter storage limits than deletion. Share reads only within one review.
func (api gceAPI) diskRevision(ctx context.Context, vm gceInstance, m Machine, image bool, cache map[string]gceDisk) (string, error) {
	unsupported := fail("Google machine images are unavailable for this machine type or disk configuration.")
	unverified := fail("Google could not verify every disk marked for automatic deletion. Check disk read access in this project.")
	if image {
		if !vm.supportsImages(m) {
			return "", unsupported
		}
		unverified = fail("Google could not verify every attached disk for a machine image. Check disk read access in this project.")
	}
	if len(vm.Disks) == 0 || len(vm.Disks) > 128 {
		return "", unverified
	}
	var total uint64
	seen := map[string]bool{}
	var disks []string
	for _, d := range vm.Disks {
		if !image && (!d.AutoDelete || d.Type == "SCRATCH") {
			continue
		}
		if d.Type != "PERSISTENT" || image && d.DiskEncryptionKey.customerSupplied() {
			if image {
				return "", unsupported
			}
			return "", unverified
		}
		scope, name := api.diskScope(m.Project, d.Source)
		path := scope + "/disks/" + name
		if name == "" || seen[path] {
			return "", unverified
		}
		seen[path] = true
		disk, ok := cache[path]
		if !ok {
			const fields = "id,name,selfLink,type,status,sizeGb,users,diskEncryptionKey(sha256,kmsKeyName)"
			if err := api.json(ctx, http.MethodGet, api.base()+path+"?fields="+url.QueryEscape(fields), nil, &disk); err != nil {
				cache[path] = gceDisk{}
				return "", unverified
			}
			cache[path] = disk
		}
		diskType := gceResource(disk.Type)
		size, err := strconv.ParseUint(disk.SizeGb, 10, 40)
		if err != nil || size == 0 || (d.DiskSizeGb != "" && d.DiskSizeGb != disk.SizeGb) || !gceNumericID(disk.ID) || seen[disk.ID] ||
			disk.Name != name || disk.Status != "READY" || !api.matches(disk.SelfLink, path) ||
			diskType == "" || !api.matches(disk.Type, scope+"/diskTypes/"+diskType) ||
			!slices.ContainsFunc(disk.Users, func(user string) bool { return api.matches(user, gceInstancePath(m)) }) {
			return "", unverified
		}
		if image {
			total += size
			if total > 200*1024 || disk.DiskEncryptionKey.customerSupplied() {
				return "", unsupported
			}
			// A Hyperdisk also reports PERSISTENT on the attachment.
			switch diskType {
			case "pd-standard", "pd-balanced", "pd-ssd", "pd-extreme":
			default:
				return "", unsupported
			}
		}
		seen[disk.ID] = true
		disks = append(disks, disk.ID, diskType, disk.SizeGb)
	}
	return cloudDependencyRevision(disks), nil
}

func (api gceAPI) reviewDisks(ctx context.Context, vm gceInstance, m *Machine, images bool) {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cache := make(map[string]gceDisk)
	var deletion, image string
	if slices.Contains(m.Actions, "delete") {
		var err error
		deletion, err = api.diskRevision(ctx, vm, *m, false, cache)
		if err != nil {
			m.Actions = slices.DeleteFunc(m.Actions, func(a string) bool { return a == "delete" })
			m.Note += " " + err.Error()
		}
	}
	if images && (m.State == "running" || m.State == "stopped") {
		var err error
		image, err = api.diskRevision(ctx, vm, *m, true, cache)
		if err == nil {
			m.Actions = append(m.Actions, "snapshot")
			m.Note += " Snapshots use Google machine images."
		} else {
			m.Note += " " + err.Error()
		}
	}
	m.dependencyRevision += "." + deletion + "." + image
}

// Checking many disks can take time. Reject a new group marker or a
// different set of attachments before an instance-wide operation.
func (api gceAPI) checkDisks(ctx context.Context, vm gceInstance, current Machine, revisions string, image bool) error {
	deletion, snapshot, ok := strings.Cut(revisions, ".")
	reviewed := deletion
	if image {
		reviewed = snapshot
	}
	if !ok || reviewed == "" {
		return errConflict
	}
	diskCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	revision, err := api.diskRevision(diskCtx, vm, current, image, make(map[string]gceDisk))
	if err != nil {
		return err
	}
	if revision != reviewed {
		return errConflict
	}
	_, latest, err := api.instance(ctx, current)
	if err != nil {
		return err
	}
	if latest.State != current.State || latest.dependencyRevision != current.dependencyRevision {
		return errConflict
	}
	return nil
}
