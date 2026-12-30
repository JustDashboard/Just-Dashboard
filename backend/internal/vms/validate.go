package vms

import (
	"cmp"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

var (
	newName  = regexp.MustCompile(`^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`)
	simpleID = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}$`)
)

func validName(name string) bool { return newName.MatchString(name) }

// Keep common IDs legible. Other IDs (including a project/name pair) get a
// distinct prefix. Nothing from a URL is decoded into a command argument:
// every selection compares with an ID from a fresh provider read.
func routeID(id string) string {
	if simpleID.MatchString(id) && id != "setup" && id != "install" && id != "choices" && id != "connection" {
		return id
	}
	return "~" + base64.RawURLEncoding.EncodeToString([]byte(id))
}

// targetToken detects a stale page, not a permission grant. Some providers
// reuse names or numeric slots. Bind the reviewed selection to the identity
// and recovery points that were actually read, including their creation
// times, and compare again after a fresh lookup just before dispatch.
func targetToken(provider, revision string, m Machine) string {
	snapshots := slices.Clone(m.Snapshots)
	slices.SortFunc(snapshots, func(a, b Snapshot) int {
		return cmp.Or(cmp.Compare(a.ID, b.ID), cmp.Compare(a.Created, b.Created), cmp.Compare(a.Name, b.Name))
	})
	// Device order is often arbitrary. Review the resources a clone,
	// restore or removal could affect, including providers that have
	// additional private device identifiers in dependencyRevision.
	disks := slices.Clone(m.Disks)
	slices.SortFunc(disks, func(a, b Disk) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.Format, b.Format), cmp.Compare(a.SizeGiB, b.SizeGiB))
	})
	networks := slices.Clone(m.Networks)
	for i := range networks {
		networks[i].Addresses = slices.Clone(networks[i].Addresses)
		slices.Sort(networks[i].Addresses)
	}
	slices.SortFunc(networks, func(a, b Network) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.MAC, b.MAC), cmp.Compare(a.Network, b.Network), slices.Compare(a.Addresses, b.Addresses))
	})
	data, err := json.Marshal([]any{provider, revision, m.ID, m.identity, m.dependencyRevision, m.vmxStorage,
		m.Name, m.Project, m.State, m.CPUs, m.MemoryMiB, m.DiskGiB, m.Autostart, m.Display, snapshots, disks, networks})
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func validResources(cpus, memory int) bool {
	return cpus >= 1 && cpus <= 128 && memory >= 512 && memory <= 524288
}

func fromMedia(name string, req CreateRequest) bool {
	return name == "libvirt" && strings.HasPrefix(req.Source, "iso-")
}

func validateCreate(p Provider, req CreateRequest) error {
	if req.Revision != "" || len(req.Options) > 0 || !validName(req.Name) || req.Source == "" || len(req.Source) > 1+base64.RawURLEncoding.EncodedLen(maxNativeID) || strings.ContainsAny(req.Source, "\x00\n\r") {
		return errInvalid
	}
	kind := p.Create
	if kind == "clone" && fromMedia(p.ID, req) {
		kind = "image"
	}
	switch kind {
	case "clone":
		if len(req.SourceToken) != 43 || req.CPUs != 0 || req.MemoryMiB != 0 || req.DiskGiB != 0 {
			return errInvalid
		}
		if p.ID == "proxmox" {
			if req.VMID < 100 || req.VMID > 999999999 {
				return errInvalid
			}
		} else if req.VMID != 0 {
			return errInvalid
		}
	case "image":
		if req.SourceToken != "" || req.VMID != 0 || !validResources(req.CPUs, req.MemoryMiB) || req.DiskGiB < 2 || req.DiskGiB > 4096 {
			return errInvalid
		}
	default:
		return errUnsupported
	}
	return nil
}

func validateChange(m Machine, change Change) error {
	if !slices.Contains(m.Actions, change.Action) {
		return errConflict
	}
	if change.Action != "resize" && (change.CPUs != 0 || change.MemoryMiB != 0) {
		return errInvalid
	}
	switch change.Action {
	case "snapshot":
		if !validName(change.Snapshot) {
			return errInvalid
		}
		for _, snap := range m.Snapshots {
			if snap.Name == change.Snapshot {
				return fail("That snapshot name is already in use. Choose a different name.")
			}
		}
	case "restore", "delete-snapshot":
		found := 0
		for _, snap := range m.Snapshots {
			if change.Snapshot != "" && snap.ID == change.Snapshot {
				if (change.Action == "restore" && snap.NoRestore) || (change.Action == "delete-snapshot" && snap.NoDelete) {
					return errConflict
				}
				found++
			}
		}
		if found != 1 {
			return errConflict
		}
	case "resize":
		if !validResources(change.CPUs, change.MemoryMiB) || change.Snapshot != "" {
			return errInvalid
		}
	case "start", "shutdown", "restart", "pause", "resume", "force-stop", "enable-autostart", "disable-autostart", "delete", "undefine":
		if change.Snapshot != "" {
			return errInvalid
		}
		if (change.Action == "delete" || change.Action == "undefine") && m.State != "stopped" {
			return errConflict
		}
	default:
		return errUnsupported
	}
	return nil
}
