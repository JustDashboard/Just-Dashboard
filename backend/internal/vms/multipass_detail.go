package vms

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Multipass reports CPU counts and disk sizes as strings, memory as a
// number, and unavailable measurements as either absent or empty strings.
type multipassInfo struct {
	State, Release string
	IPv4           []string
	CPUs           json.RawMessage `json:"cpu_count"`
	SnapshotCount  json.RawMessage `json:"snapshot_count"`
	Disks          map[string]struct{ Total json.RawMessage }
	Memory         struct{ Total json.RawMessage }
	Snapshots      map[string]struct{ Created json.RawMessage }
}

func readMultipassInfo(ctx context.Context, r runner, name string, snapshots bool) (multipassInfo, error) {
	args := []string{"info", "--format", "json"}
	if snapshots {
		args = append(args, "--snapshots")
	}
	out, err := r.run(ctx, "multipass", append(args, name)...)
	if err != nil {
		return multipassInfo{}, err
	}
	var report struct {
		Info   map[string]multipassInfo
		Errors []json.RawMessage
	}
	if json.Unmarshal(out, &report) != nil || len(report.Errors) != 0 {
		return multipassInfo{}, errUnavailable
	}
	info, ok := report.Info[name]
	if !ok || len(report.Info) != 1 {
		return multipassInfo{}, errConflict
	}
	return info, nil
}

func multipassNumber(n json.RawMessage) int64 {
	v, err := strconv.ParseInt(strings.Trim(string(n), `"`), 10, 64)
	if v < 0 || err != nil {
		return 0
	}
	return v
}

func (d multipassDriver) detail(ctx context.Context, r runner, m Machine) (Machine, error) {
	if !multipassName.MatchString(m.Name) {
		return Machine{}, errInvalid
	}
	if m.State == "unknown" {
		if m.Note == "" {
			m.Note = "Multipass could not confirm a stable power state. Refresh to check again."
		}
		return m, nil
	}
	m.identity = d.identity(ctx, r, m.Name)
	info, err := readMultipassInfo(ctx, r, m.Name, false)
	if err != nil {
		return Machine{}, err
	}
	if multipassState(info.State) != m.State {
		return Machine{}, errConflict
	}
	if info.Release != "" && info.Release != "Not Available" {
		m.OS = info.Release
	}
	if m.State == "running" {
		if info.IPv4 != nil {
			m.Addresses = multipassAddresses(info.IPv4)
		}
		m.Actions = []string{"shutdown", "restart", "pause", "force-stop"}
	}
	if m.identity != "" {
		// exec can call start after a concurrent shutdown. If the primary
		// is then missing, start can create it and mount the host home.
		primary, err := multipassPrimary(ctx, r, m.Name)
		if ctx.Err() != nil {
			return Machine{}, ctx.Err()
		} else if m.State == "running" && (err != nil || primary) {
			m.Note = "Use SSH or Multipass to connect. The Multipass shell can recreate a primary instance and share the host home directory."
		} else if err != nil {
			m.Note = "Multipass could not confirm the primary instance. Start this machine in Multipass."
		} else if primary {
			m.Note = "Start the primary instance in Multipass. Its client can recreate it and share the host home directory."
		} else if m.State == "running" {
			m.Console = "shell"
		} else if m.State == "suspended" {
			m.Actions = []string{"resume"}
		} else {
			m.Actions = []string{"start"}
		}
	}
	multipassResources(ctx, r, &m, info)
	// Stopped instances can report device names without capacities. The
	// displayed fallback size then has a generic label, so keep the actual
	// device names in the review even when no sizes are available.
	count := multipassNumber(info.SnapshotCount)
	m.dependencyRevision = cloudDependencyRevision(slices.Sorted(maps.Keys(info.Disks)), count)
	if m.State == "stopped" {
		m.Actions = append(m.Actions, "delete")
		if m.CPUs > 0 && m.MemoryMiB > 0 {
			m.Actions = append(m.Actions, "resize")
		}
		if len(info.SnapshotCount) > 0 {
			m.Actions = append(m.Actions, "snapshot")
		}
	}
	if count > 0 {
		snaps, err := readMultipassInfo(ctx, r, m.Name, true)
		if err != nil || len(snaps.Snapshots) == 0 {
			m.Note = strings.TrimSpace(m.Note + " Multipass could not list snapshots.")
		} else {
			for _, name := range slices.Sorted(maps.Keys(snaps.Snapshots)) {
				// 1.17 renders dates in the CLI locale, even in JSON.
				// The host runner sets LC_ALL=C and TZ=UTC.
				created := guestSnapshotTime(snaps.Snapshots[name].Created, time.RFC3339Nano, "Mon Jan _2 15:04:05 2006 UTC")
				addGuestSnapshot(&m, name, created, count == int64(len(snaps.Snapshots)) && multipassName.MatchString(name))
			}
			if verifiedGuestSnapshots(&m) && m.State == "stopped" {
				m.Actions = append(m.Actions, "restore", "delete-snapshot")
			}
		}
	}
	if ctx.Err() != nil {
		return Machine{}, ctx.Err()
	}
	if m.identity == "" {
		m.Actions, m.Console, m.ConsoleDisabled = nil, "", true
		m.Note = "This instance is read-only because its identity could not be verified in the Multipass snap’s default QEMU storage."
	} else if !d.sameInstance(m) {
		return Machine{}, errConflict
	}
	return m, nil
}

func multipassResources(ctx context.Context, r runner, m *Machine, info multipassInfo) {
	m.CPUs = int(multipassNumber(info.CPUs))
	m.MemoryMiB = int(multipassNumber(info.Memory.Total) >> 20)
	for _, name := range slices.Sorted(maps.Keys(info.Disks)) {
		size := float64(multipassNumber(info.Disks[name].Total)) / (1 << 30)
		if size > 0 {
			m.Disks = append(m.Disks, Disk{Name: name, SizeGiB: size})
			m.DiskGiB += size
		}
	}
	// An idle guest has no agent to report its resources. The daemon
	// still exposes the configured CPU, memory and disk allocations.
	if m.State == "running" {
		return
	}
	get := func(key string) string {
		out, err := r.run(ctx, "multipass", "get", "--raw", "local."+m.Name+"."+key)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	}
	if m.CPUs == 0 {
		if cpus, err := strconv.Atoi(get("cpus")); err == nil && cpus > 0 {
			m.CPUs = cpus
		}
	}
	if m.MemoryMiB == 0 {
		m.MemoryMiB = int(instanceBytes(get("memory")) / (1 << 20))
	}
	if m.DiskGiB == 0 {
		m.DiskGiB = instanceBytes(get("disk")) / (1 << 30)
		if m.DiskGiB > 0 {
			m.Disks = []Disk{{Name: "Root disk", SizeGiB: m.DiskGiB}}
		}
	}
}
