package vms

import (
	"cmp"
	"encoding/json"
	"maps"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The API includes cloud-init, host paths, environment variables, backups
// and other private properties. Project only the fields the page displays.
type incusInstance struct {
	Name, Project, Location, Type, Status string
	Ephemeral, Stateful                   bool
	Created                               string `json:"created_at"`
	Config                                map[string]string
	ExpandedConfig                        map[string]string            `json:"expanded_config"`
	Devices                               map[string]map[string]string `json:"expanded_devices"`
	LocalDevices                          map[string]map[string]string `json:"devices"`
	State                                 struct {
		Disk    map[string]struct{ Total int64 }
		Network map[string]struct {
			Hwaddr    string
			Addresses []struct{ Address string }
		}
	}
	Snapshots []struct {
		Name         string
		Created      json.RawMessage              `json:"created_at"`
		Devices      map[string]map[string]string `json:"expanded_devices"`
		LocalDevices map[string]map[string]string `json:"devices"`
	}
}

// A device name and capacity can survive a volume swap. Bind disk sources,
// pools and attachment settings without returning host paths to the browser.
func incusDisks(devices map[string]map[string]string) map[string]map[string]string {
	disks := make(map[string]map[string]string)
	for name, dev := range devices {
		if dev["type"] == "disk" {
			disks[name] = dev
		}
	}
	return disks
}

// These CLIs address snapshots by reusable names. Preserve all available
// timestamp precision and keep unverified entries visible but read-only.
func guestSnapshotTime(raw json.RawMessage, layouts ...string) string {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, value); err == nil && t.Unix() > 0 && t.UTC().Year() <= 9999 {
			return t.UTC().Format(time.RFC3339Nano)
		}
	}
	return ""
}

func addGuestSnapshot(m *Machine, name, created string, validName bool) {
	id := name
	if !validName {
		id = "~snapshot-" + strconv.Itoa(len(m.Snapshots)+1)
		if name == "" || len(name) > 255 || strings.ContainsAny(name, "\x00\r\n") {
			name = "Unnamed snapshot"
		}
	}
	locked := !validName || created == ""
	m.Snapshots = append(m.Snapshots, Snapshot{ID: id, Name: name, Created: created, NoRestore: locked, NoDelete: locked})
}

func verifiedGuestSnapshots(m *Machine) bool {
	if slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool { return s.NoDelete }) {
		m.Note = strings.TrimSpace(m.Note + " Snapshots without a verifiable name and creation time are read-only.")
	}
	return slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool { return !s.NoDelete && !s.NoRestore })
}

// volatile.uuid identifies the instance across restores. The generation
// UUID changes on restore, and the base image is shared by many guests.
// Older daemons may report only the original instance creation timestamp.
func (inst *incusInstance) identity() string {
	local, expanded := inst.Config["volatile.uuid"], inst.ExpandedConfig["volatile.uuid"]
	if local != "" && expanded != "" && !strings.EqualFold(local, expanded) {
		return ""
	}
	if uuid := cmp.Or(local, expanded); uuid != "" {
		return guestUUID(uuid)
	}
	if created, err := time.Parse(time.RFC3339Nano, inst.Created); err == nil && created.Unix() > 0 {
		return "created:" + created.UTC().Format(time.RFC3339Nano)
	}
	return ""
}

func (inst *incusInstance) machine() Machine {
	cfg := inst.ExpandedConfig
	if cfg == nil {
		cfg = inst.Config
	}
	m := Machine{ID: inst.Project + "/" + inst.Name, Project: inst.Project, Name: inst.Name, State: "unknown"}
	// A new guest under yesterday's name must not inherit yesterday's link.
	m.identity = inst.identity()
	if m.identity != "" {
		if strings.HasPrefix(m.identity, "created:") {
			// Older daemons report creation time instead of a UUID. Bind
			// it to links too, while keeping the copied ID readable.
			m.ExternalID = m.ID
		}
		m.ID += "/" + m.identity
	}
	switch strings.ToLower(inst.Status) {
	case "running":
		m.State = "running"
	case "stopped":
		m.State = "stopped"
		if inst.Stateful {
			m.State = "suspended"
		}
	case "frozen", "paused":
		m.State = "paused"
	}
	m.OS = strings.TrimSpace(cfg["image.os"] + " " + cfg["image.release"])
	if cfg != nil {
		// The providers default VMs to one virtual CPU and one GiB.
		m.CPUs = incusCPUCount(cfg["limits.cpu"])
		m.MemoryMiB = int(instanceBytes(cmp.Or(cfg["limits.memory"], "1GiB")) / (1 << 20))
	}
	for _, name := range slices.Sorted(maps.Keys(inst.Devices)) {
		dev := inst.Devices[name]
		switch dev["type"] {
		case "disk":
			if dev["path"] != "/" && dev["pool"] == "" {
				continue // A directory shared from the host is not an allocated disk.
			}
			size := instanceBytes(dev["size"])
			if size == 0 && inst.State.Disk[name].Total > 0 {
				size = float64(inst.State.Disk[name].Total)
			}
			m.Disks = append(m.Disks, Disk{Name: name, SizeGiB: size / (1 << 30)})
			m.DiskGiB += size / (1 << 30)
		case "nic":
			mac := cmp.Or(dev["hwaddr"], cfg["volatile."+name+".hwaddr"])
			m.Networks = append(m.Networks, Network{Name: name, MAC: mac, Network: cmp.Or(dev["network"], dev["parent"])})
		}
	}
	// Interface names inside a guest need not match its device names.
	if m.State == "running" || m.State == "paused" {
		for _, iface := range slices.Sorted(maps.Keys(inst.State.Network)) {
			nic := inst.State.Network[iface]
			for _, addr := range nic.Addresses {
				addNICAddress(&m, nic.Hwaddr, addr.Address)
			}
		}
	}
	counts := make(map[string]int)
	for _, snap := range inst.Snapshots {
		counts[snap.Name]++
	}
	snapshotDisks := make(map[string]string)
	for _, snap := range inst.Snapshots {
		addGuestSnapshot(&m, snap.Name, guestSnapshotTime(snap.Created, time.RFC3339Nano),
			counts[snap.Name] == 1 && simpleID.MatchString(snap.Name))
		snapshotDisks[snap.Name] = cloudDependencyRevision(incusDisks(snap.Devices), incusDisks(snap.LocalDevices))
	}
	m.dependencyRevision = cloudDependencyRevision(inst.Location, cfg["volatile.uuid.generation"],
		incusDisks(inst.Devices), incusDisks(inst.LocalDevices), snapshotDisks)
	if !incusTarget(m) || cfg == nil {
		m.Note = "The machine's name, project or configuration cannot be used safely. Manage it in the provider."
		return m
	}
	if m.identity == "" {
		m.ConsoleDisabled = true
		m.Note = "This machine is read-only because the provider could not confirm its UUID or creation time."
		return m
	}
	if m.State == "running" {
		m.Console = "shell"
	}
	if inst.Ephemeral {
		// A normal shutdown of an ephemeral guest also deletes its disk.
		m.Note = "This machine is ephemeral. Stopping it in the provider deletes it."
		return m
	}
	incusActions(&m, cfg)
	return m
}

func incusActions(m *Machine, cfg map[string]string) {
	startProtected := incusEnabled(cfg["security.protection.start"])
	deleteProtected := incusEnabled(cfg["security.protection.delete"])
	hasSnapshots := verifiedGuestSnapshots(m)
	switch m.State {
	case "running":
		m.Actions = []string{"shutdown", "pause", "force-stop", "snapshot"}
		if !startProtected {
			m.Actions = append(m.Actions, "restart")
		}
	case "stopped":
		m.Actions = []string{"snapshot"}
		if !startProtected {
			m.Actions = append(m.Actions, "start")
		}
		if !deleteProtected {
			m.Actions = append(m.Actions, "delete")
		}
		// Replacing a CPU set or explicit topology with a count silently
		// changes placement. Keep such configurations with the provider.
		if m.CPUs > 0 && m.MemoryMiB > 0 && !strings.ContainsAny(cfg["limits.cpu"], ",-=") {
			m.Actions = append(m.Actions, "resize")
		}
		if hasSnapshots && !deleteProtected && !startProtected {
			m.Actions = append(m.Actions, "restore")
		}
	case "paused", "suspended":
		if !startProtected {
			m.Actions = []string{"resume"}
		}
		return
	default:
		return
	}
	if hasSnapshots && !deleteProtected {
		m.Actions = append(m.Actions, "delete-snapshot")
	}
	// An unset policy restores the last state, distinct from always on
	// and always off. Either explicit setting is available from that state.
	if policy := cfg["boot.autostart"]; policy != "" {
		enabled := incusEnabled(policy)
		m.Autostart = &enabled
	}
	if !startProtected && (m.Autostart == nil || !*m.Autostart) {
		m.Actions = append(m.Actions, "enable-autostart")
	}
	if m.Autostart == nil || *m.Autostart {
		m.Actions = append(m.Actions, "disable-autostart")
	}
}

// limits.cpu can be a count, an explicit topology or a list of physical
// CPU IDs and ranges. Keep parsing bounded even for malformed ranges.
func incusCPUCount(value string) int {
	if value == "" {
		return 1
	}
	if n, err := strconv.ParseUint(value, 10, 16); err == nil {
		return int(n)
	}
	if strings.Contains(value, "=") {
		count := 1
		seen := make(map[string]bool)
		for part := range strings.SplitSeq(value, ",") {
			key, raw, _ := strings.Cut(part, "=")
			n, err := strconv.ParseUint(raw, 10, 16)
			if err != nil || n == 0 || seen[key] || (key != "sockets" && key != "cores" && key != "threads") {
				return 0
			}
			seen[key] = true
			count *= int(n)
			if count > 4096 {
				return 0
			}
		}
		return count
	}
	if !strings.ContainsAny(value, ",-") {
		return 0
	}
	type span struct{ start, end uint64 }
	var pinned []span
	for part := range strings.SplitSeq(value, ",") {
		first, last, interval := strings.Cut(part, "-")
		if !interval {
			last = first
		}
		start, firstErr := strconv.ParseUint(first, 10, 32)
		end, lastErr := strconv.ParseUint(last, 10, 32)
		if firstErr != nil || lastErr != nil || start > end || len(pinned) >= 4096 {
			return 0
		}
		pinned = append(pinned, span{start, end})
	}
	slices.SortFunc(pinned, func(a, b span) int { return cmp.Compare(a.start, b.start) })
	var count uint64
	for i, cpus := range pinned {
		count += cpus.end - cpus.start + 1
		if count > 4096 || (i > 0 && cpus.start <= pinned[i-1].end) {
			return 0
		}
	}
	return int(count)
}

func incusEnabled(value string) bool {
	switch strings.ToLower(value) {
	case "true", "1", "yes", "on":
		return true
	}
	return false
}

// Incus and LXD use both decimal and binary suffixes. Multipass setting
// reads use the same binary suffixes, including a decimal point.
var instanceSize = regexp.MustCompile(`(?i)^([0-9]{1,18}(?:\.[0-9]{1,6})?)\s*(?:([KMGT])(i?))?B?$`)

func instanceBytes(value string) float64 {
	parts := instanceSize.FindStringSubmatch(strings.TrimSpace(value))
	if parts == nil {
		return 0
	}
	n, _ := strconv.ParseFloat(parts[1], 64)
	if parts[2] != "" {
		base := 1000.0
		if parts[3] != "" {
			base = 1024
		}
		n *= math.Pow(base, float64(1+strings.Index("KMGT", strings.ToUpper(parts[2]))))
	}
	if n > math.MaxInt64 {
		return 0
	}
	return n
}
