package vms

import (
	"context"
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type proxmoxDriver struct{}

var (
	pveVMID     = regexp.MustCompile(`^[1-9][0-9]{2,8}$`)
	pveSnapshot = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{1,39}$`)
	pveDisk     = regexp.MustCompile(`^(scsi|ide|sata|virtio)[0-9]+$`)
	pveNet      = regexp.MustCompile(`^net[0-9]+$`)
	pveSerial   = regexp.MustCompile(`^serial[0-3]$`)
)

func (proxmoxDriver) info() Provider {
	return Provider{ID: "proxmox", Name: "Proxmox VE", Tool: "qm", Scope: "QEMU guests and templates on this node", Create: "clone"}
}

// qm list prints a table that omits templates' flags and can split names.
// pvesh exposes the same inventory as JSON. Never proxy a request to another
// cluster node, even when this server is part of a cluster.
func pveRead(ctx context.Context, r runner, path string, dest any, flags ...string) error {
	args := []string{"--noproxy", "get", "/nodes/localhost/qemu" + path, "--output-format", "json"}
	out, err := r.run(ctx, "pvesh", append(args, flags...)...)
	if err != nil {
		return err
	}
	if len(out) == 0 || strings.TrimSpace(string(out)) == "null" || json.Unmarshal(out, dest) != nil {
		return errUnavailable
	}
	return nil
}

func (proxmoxDriver) list(ctx context.Context, r runner) ([]Machine, error) {
	if !r.available(ctx, "pvesh") {
		return nil, fail("Proxmox VE needs pvesh as well as qm to read local virtual machines.")
	}
	var rows []struct {
		VMID      json.Number     `json:"vmid"`
		Name      string          `json:"name"`
		Status    string          `json:"status"`
		QMPStatus string          `json:"qmpstatus"`
		MaxMemory json.Number     `json:"maxmem"`
		MaxDisk   json.Number     `json:"maxdisk"`
		CPUs      json.Number     `json:"cpus"`
		Template  json.RawMessage `json:"template"`
		Lock      string          `json:"lock"`
	}
	if err := pveRead(ctx, r, "", &rows, "--full", "1"); err != nil {
		return nil, err
	}
	list := make([]Machine, 0, len(rows))
	for _, item := range rows {
		if !pveVMID.MatchString(item.VMID.String()) {
			return nil, errUnavailable
		}
		m := Machine{ID: item.VMID.String(), Name: item.Name, State: "unknown"}
		if m.Name == "" {
			m.Name = "VM " + m.ID
		}
		mem, _ := item.MaxMemory.Int64()
		disk, _ := item.MaxDisk.Int64()
		m.MemoryMiB = int(mem >> 20)
		m.DiskGiB = float64(disk) / (1 << 30)
		m.CPUs, _ = strconv.Atoi(item.CPUs.String())
		switch {
		case item.Lock == "suspended":
			m.State = "suspended"
		case string(item.Template) == "1" || string(item.Template) == `"1"` || string(item.Template) == "true":
			m.State = "template"
		case item.Status == "stopped":
			m.State = "stopped"
		case item.QMPStatus == "paused":
			m.State = "paused"
		case item.QMPStatus == "suspended":
			m.State = "suspended"
		case item.Status == "running" && (item.QMPStatus == "" || item.QMPStatus == "running"):
			m.State = "running"
		}
		if (m.State == "stopped" || m.State == "template") && item.Lock == "" {
			m.Actions = []string{"clone"}
		}
		list = append(list, m)
	}
	slices.SortFunc(list, func(a, b Machine) int { return strings.Compare(a.ID, b.ID) })
	return list, nil
}

func (proxmoxDriver) detail(ctx context.Context, r runner, m Machine) (Machine, error) {
	config, err := pveConfig(ctx, r, m.ID)
	if err != nil {
		return Machine{}, err
	}
	if config["name"] != "" && config["name"] != m.Name {
		return Machine{}, errConflict
	}
	pveDevices(&m, config)
	m.Actions = nil
	m.identity = pveIdentity(config)
	m.dependencyRevision = pveStorageRevision(config)
	if m.identity == "" {
		m.Console, m.ConsoleDisabled = "", true
		m.Note = "Proxmox VE needs a guest UUID or a VM generation ID to distinguish this machine from another using its number."
		return m, nil
	}
	if config["lock"] == "suspended" {
		m.State, m.Actions = "suspended", []string{"resume"}
		return m, nil
	}
	if config["lock"] != "" {
		m.Note = "Proxmox VE has locked this machine. Wait for the current operation to finish."
		return m, nil
	}
	if config["template"] == "1" || m.State == "template" {
		m.State, m.Actions = "template", []string{"clone"}
		return m, nil
	}
	switch m.State {
	case "running":
		m.Actions = []string{"shutdown", "restart", "pause", "force-stop"}
		if agent, _, _ := strings.Cut(config["agent"], ","); agent == "1" || agent == "enabled=1" {
			pveAddresses(ctx, r, &m)
		}
	case "paused", "suspended":
		m.Actions = []string{"resume", "force-stop"}
	case "stopped":
		m.Actions = []string{"start", "clone"}
		if config["protection"] != "1" {
			m.Actions = append(m.Actions, "delete")
		}
		// Preserve multi-socket, hotplug, NUMA and ballooning settings.
		if (config["sockets"] == "" || config["sockets"] == "1") && config["vcpus"] == "" &&
			config["numa"] != "1" && !strings.Contains(config["memory"], ",") &&
			(config["balloon"] == "" || config["balloon"] == "0") {
			m.Actions = append(m.Actions, "resize")
		}
	default:
		m.Note = "Proxmox VE did not report a stable power state."
		return m, nil
	}
	enabled := config["onboot"] == "1"
	m.Autostart = &enabled
	if enabled {
		m.Actions = append(m.Actions, "disable-autostart")
	} else {
		m.Actions = append(m.Actions, "enable-autostart")
	}
	var stopped bool
	m.Snapshots, stopped, err = pveSnapshots(ctx, r, m.ID)
	if err != nil {
		m.Note = "Proxmox VE could not list snapshots."
		return m, nil
	}
	if m.State == "running" || m.State == "stopped" {
		m.Actions = append(m.Actions, "snapshot")
		if slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool { return s.NoDelete }) {
			m.Note = "Some snapshot creation times could not be verified. Manage those snapshots in Proxmox VE."
		}
		if slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool { return !s.NoDelete }) {
			m.Actions = append(m.Actions, "delete-snapshot")
			if m.State == "stopped" && stopped && slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool { return !s.NoRestore }) {
				m.Actions = append(m.Actions, "restore")
			}
		}
	}
	return m, nil
}

func pveSnapshots(ctx context.Context, r runner, id string) ([]Snapshot, bool, error) {
	var entries []struct {
		Name    string          `json:"name"`
		Time    json.RawMessage `json:"snaptime"`
		State   string          `json:"snapstate"`
		Memory  json.RawMessage `json:"vmstate"`
		Running json.RawMessage `json:"running"`
	}
	if err := pveRead(ctx, r, "/"+id+"/snapshot", &entries); err != nil {
		return nil, false, err
	}
	var snapshots []Snapshot
	var stopped bool
	seen := make(map[string]bool)
	for _, entry := range entries {
		if seen[entry.Name] {
			return nil, false, errConflict
		}
		seen[entry.Name] = true
		if entry.Name == "current" {
			stopped = pveExplicitFalse(entry.Running)
			continue
		}
		if entry.State != "" || !pveSnapshot.MatchString(entry.Name) {
			continue
		}
		// Proxmox always restarts a VM when rolling back a RAM snapshot,
		// including with --start 0. An omitted vmstate cannot prove safety.
		created := pveSnapshotCreated(entry.Time)
		snap := Snapshot{ID: entry.Name, Name: entry.Name, Created: created,
			NoDelete: created == "", NoRestore: created == "" || !pveExplicitFalse(entry.Memory)}
		snapshots = append(snapshots, snap)
	}
	slices.SortFunc(snapshots, func(a, b Snapshot) int { return strings.Compare(b.Created, a.Created) })
	return snapshots, stopped, nil
}

// PVE reports zero when snapshot metadata lacks a timestamp. Keep such
// entries visible without allowing a name alone to identify a mutation.
func pveSnapshotCreated(raw json.RawMessage) string {
	var value json.Number
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	seconds, err := value.Int64()
	if err != nil || seconds <= 0 || seconds > 253402300799 { // Last representable RFC 3339 second.
		return ""
	}
	return time.Unix(seconds, 0).UTC().Format(time.RFC3339)
}

func pveCheckSnapshot(ctx context.Context, r runner, m Machine, c Change) error {
	var reviewed Snapshot
	for _, snap := range m.Snapshots {
		if snap.ID == c.Snapshot {
			if reviewed.ID != "" {
				return errConflict
			}
			reviewed = snap
		}
	}
	if reviewed.Name != c.Snapshot || reviewed.Created == "" || reviewed.NoDelete ||
		(c.Action == "restore" && (m.State != "stopped" || reviewed.NoRestore)) {
		return errConflict
	}
	current, stopped, err := pveSnapshots(ctx, r, m.ID)
	if err != nil {
		return err
	}
	if (c.Action == "restore" && !stopped) || !slices.Contains(current, reviewed) {
		return errConflict
	}
	return nil
}

func pveExplicitFalse(v json.RawMessage) bool {
	return string(v) == "0" || string(v) == "false" || string(v) == `"0"`
}

func pveDevices(m *Machine, config map[string]string) {
	m.OS = config["ostype"]
	var total float64
	for _, key := range slices.Sorted(maps.Keys(config)) {
		value := config[key]
		switch {
		case pveSerial.MatchString(key) && value == "socket" && m.State == "running" && config["lock"] == "" && config["template"] != "1":
			m.Console = "serial"
		case pveNet.MatchString(key):
			nic := Network{Name: key}
			for field := range strings.SplitSeq(value, ",") {
				tag, v, _ := strings.Cut(field, "=")
				switch tag {
				case "bridge":
					nic.Network = v
				case "macaddr", "virtio", "e1000", "e1000e", "rtl8139", "vmxnet3", "ne2k_pci", "i82551", "i82557b", "i82559er":
					nic.MAC = v
				}
			}
			m.Networks = append(m.Networks, nic)
		case pveDisk.MatchString(key) && !strings.Contains(value, "media=cdrom") && !strings.HasPrefix(value, "none"):
			disk := Disk{Name: key}
			for field := range strings.SplitSeq(value, ",") {
				tag, v, _ := strings.Cut(field, "=")
				switch tag {
				case "size":
					disk.SizeGiB = pveDiskGiB(v)
				case "format":
					disk.Format = v
				}
			}
			m.Disks = append(m.Disks, disk)
			total += disk.SizeGiB
		}
	}
	if total > 0 {
		m.DiskGiB = total
	}
}

func pveDiskGiB(value string) float64 {
	if len(value) < 2 {
		return 0
	}
	power := strings.IndexByte("KMGT", value[len(value)-1])
	if power < 0 {
		return 0
	}
	size, err := strconv.ParseFloat(value[:len(value)-1], 64)
	if err != nil || !(size > 0 && size < 1<<50) {
		return 0
	}
	return size * float64(int64(1)<<(10*power)) / (1 << 20)
}

func pveAddresses(ctx context.Context, r runner, m *Machine) {
	// A configured agent may not be running. It must not delay power
	// controls or leave the host waiting for the guest indefinitely.
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := r.run(ctx, "qm", "guest", "cmd", m.ID, "network-get-interfaces")
	var nics []struct {
		MAC string `json:"hardware-address"`
		IPs []struct {
			Address string `json:"ip-address"`
		} `json:"ip-addresses"`
	}
	if err != nil || json.Unmarshal(out, &nics) != nil {
		return
	}
	for _, nic := range nics {
		for _, ip := range nic.IPs {
			addNICAddress(m, nic.MAC, ip.Address)
		}
	}
}

func (proxmoxDriver) create(ctx context.Context, r runner, req CreateRequest) error {
	if !pveVMID.MatchString(req.Source) || !validName(req.Name) || req.VMID < 100 || req.VMID > 999999999 {
		return errInvalid
	}
	if err := pveCheckTarget(ctx, r, req.Source, req.sourceIdentity, req.sourceDependencyRevision, "clone"); err != nil {
		return err
	}
	_, err := r.run(ctx, "qm", "clone", req.Source, strconv.Itoa(req.VMID), "--name", req.Name, "--full", "1")
	return err
}

func (proxmoxDriver) change(ctx context.Context, r runner, m Machine, c Change) error {
	if !pveVMID.MatchString(m.ID) {
		return errInvalid
	}
	var args []string
	switch c.Action {
	case "start", "shutdown", "resume":
		args = []string{c.Action, m.ID}
	case "restart":
		args = []string{"reboot", m.ID}
	case "pause":
		args = []string{"suspend", m.ID}
	case "force-stop":
		args = []string{"stop", m.ID}
	case "delete":
		args = []string{"destroy", m.ID}
	case "enable-autostart":
		args = []string{"set", m.ID, "--onboot", "1"}
	case "disable-autostart":
		args = []string{"set", m.ID, "--onboot", "0"}
	case "resize":
		if !validResources(c.CPUs, c.MemoryMiB) {
			return errInvalid
		}
		args = []string{"set", m.ID, "--cores", strconv.Itoa(c.CPUs), "--memory", strconv.Itoa(c.MemoryMiB)}
	case "snapshot", "restore", "delete-snapshot":
		if !pveSnapshot.MatchString(c.Snapshot) || c.Snapshot == "current" {
			return fail("Use 2 to 40 letters, digits, underscores or hyphens. Start with a letter and avoid the reserved name “current”.")
		}
		if c.Action == "restore" || c.Action == "delete-snapshot" {
			if err := pveCheckSnapshot(ctx, r, m, c); err != nil {
				return err
			}
		}
		verb := map[string]string{"snapshot": "snapshot", "restore": "rollback", "delete-snapshot": "delsnapshot"}[c.Action]
		args = []string{verb, m.ID, c.Snapshot}
	default:
		return errUnsupported
	}
	if err := pveCheckTarget(ctx, r, m.ID, m.identity, m.dependencyRevision, c.Action); err != nil {
		return err
	}
	_, err := r.run(ctx, "qm", args...)
	return err
}

func (proxmoxDriver) console(m Machine) ([]string, error) {
	if m.Console != "serial" || m.State != "running" || !pveVMID.MatchString(m.ID) || m.identity == "" {
		return nil, errUnsupported
	}
	return []string{"qm", "terminal", m.ID}, nil
}
