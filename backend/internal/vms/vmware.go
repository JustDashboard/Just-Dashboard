package vms

import (
	"context"
	"errors"
	"maps"
	"net/netip"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
)

type vmwareDriver struct {
	read func(string) ([]byte, error)
}

func (vmwareDriver) info() Provider {
	return Provider{ID: "vmware", Name: "VMware Workstation", Tool: "vmrun", Scope: "Root’s Workstation library and running machines on this host"}
}

func (d vmwareDriver) file(path string) ([]byte, error) {
	if d.read != nil {
		return d.read(path)
	}
	return readVMwareFile(path)
}

func (d vmwareDriver) list(ctx context.Context, r runner) ([]Machine, error) {
	out, err := r.run(ctx, "vmrun", "-T", "ws", "list")
	if err != nil {
		return nil, err
	}
	active, ok := vmwareCountedList(out, "Total running VMs: ")
	if !ok {
		return nil, errUnavailable
	}
	paths := make(map[string]bool)
	for _, path := range active {
		if !vmwareConfigPath(path) || paths[path] {
			return nil, errUnavailable
		}
		paths[path] = true
	}
	// vmrun list leaves out powered-off guests. Follow only the local
	// registry, without scanning homes or accepting remote server entries.
	raw, err := d.file(vmwareInventory)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fail("Workstation’s root inventory could not be read safely. Check its file ownership and permissions.")
	}
	for key, path := range vmwareFields(raw) {
		if vmwareEntry.MatchString(key) && vmwareConfigPath(path) && !paths[path] {
			paths[path] = false
		}
	}
	list := make([]Machine, 0, len(paths))
	total := 0
	for _, path := range slices.Sorted(maps.Keys(paths)) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		data, err := d.file(path)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) && !paths[path] {
				continue
			}
			data = nil
		}
		total += len(data)
		if total > maxOutput {
			return nil, errOutput
		}
		list = append(list, vmwareMachine(path, vmwareFields(data), paths[path]))
	}
	return list, nil
}

func vmwareCountedList(data []byte, prefix string) ([]string, bool) {
	heading, lines, _ := strings.Cut(strings.TrimRight(string(data), "\r\n"), "\n")
	number, ok := strings.CutPrefix(heading, prefix)
	if !ok {
		return nil, false
	}
	n, err := strconv.Atoi(strings.TrimSpace(number))
	if err != nil || n < 0 {
		return nil, false
	}
	if n == 0 && lines == "" {
		return nil, true
	}
	items := strings.Split(lines, "\n")
	for i := range items {
		items[i] = strings.TrimSuffix(items[i], "\r")
	}
	return items, len(items) == n
}

func (d vmwareDriver) checked(ctx context.Context, m Machine) (map[string]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !vmwareConfigPath(m.vmxPath) {
		return nil, errUnsupported
	}
	raw, err := d.file(m.vmxPath)
	if err != nil {
		return nil, errConflict
	}
	data := vmwareFields(raw)
	got := vmwareMachine(m.vmxPath, data, m.State == "running")
	if got.vmxPath == "" || got.ID != m.ID || got.identity != m.identity || got.Name != m.Name ||
		got.State != m.State || got.vmxStorage != m.vmxStorage {
		return nil, errConflict
	}
	return data, nil
}

func (d vmwareDriver) detail(ctx context.Context, r runner, m Machine) (Machine, error) {
	if m.vmxPath == "" {
		return m, nil
	}
	data, err := d.checked(ctx, m)
	if err != nil {
		return Machine{}, err
	}
	for _, key := range slices.Sorted(maps.Keys(data)) {
		name, ok := strings.CutSuffix(key, ".present")
		if !ok || !strings.EqualFold(data[key], "true") {
			continue
		}
		switch {
		case vmwareDisk.MatchString(name) && strings.HasSuffix(strings.ToLower(data[name+".filename"]), ".vmdk"):
			m.Disks = append(m.Disks, Disk{Name: name, Format: "VMDK"})
		case vmwareNIC.MatchString(name):
			mac := data[name+".address"]
			if mac == "" {
				mac = data[name+".generatedaddress"]
			}
			m.Networks = append(m.Networks, Network{Name: name, MAC: mac, Network: data[name+".connectiontype"]})
		}
	}
	switch m.State {
	case "running":
		m.Actions = []string{"shutdown", "restart", "force-stop"}
		guest, cancel := context.WithTimeout(ctx, 2*time.Second)
		ip, err := r.run(guest, "vmrun", "-T", "ws", "getGuestIPAddress", m.vmxPath)
		cancel()
		if addr, parseErr := netip.ParseAddr(strings.TrimSpace(string(ip))); err == nil && parseErr == nil && addr.IsGlobalUnicast() && addr.Zone() == "" {
			m.Addresses = []string{addr.Unmap().String()}
		}
	case "stopped", "suspended":
		m.Actions = []string{"start"}
	}
	snapshots, err := r.run(ctx, "vmrun", "-T", "ws", "listSnapshots", m.vmxPath)
	items, ok := vmwareCountedList(snapshots, "Total snapshots: ")
	if err != nil || !ok {
		m.Note = "Workstation could not list snapshots."
		return m, nil
	}
	seen := make(map[string]bool)
	for _, name := range items {
		key := strings.ToLower(name)
		if !vmwareSnapshotName(name) || seen[key] {
			m.Note = "Some snapshots have ambiguous names. Manage snapshots directly in Workstation."
			m.Snapshots = nil
			return m, nil
		}
		seen[key] = true
		m.Snapshots = append(m.Snapshots, Snapshot{ID: name, Name: name})
	}
	if m.State == "stopped" || m.State == "running" {
		m.Actions = append(m.Actions, "snapshot")
	}
	if m.State == "stopped" && len(items) > 0 {
		m.dependencyRevision = d.snapshotRevision(m, data)
		if m.dependencyRevision != "" {
			m.Actions = append(m.Actions, "restore", "delete-snapshot")
		} else {
			m.Note = "Workstation’s snapshot metadata could not be verified. Restore or delete snapshots in Workstation."
		}
	}
	return m, nil
}

func vmwareSnapshotName(name string) bool {
	return name != "" && len(name) <= 255 && strings.TrimSpace(name) == name && name[0] != '-' && name[0] != '@' &&
		!strings.ContainsAny(name, "/\\\r\n\x00")
}

func (vmwareDriver) create(context.Context, runner, CreateRequest) error { return errUnsupported }
func (vmwareDriver) console(Machine) ([]string, error)                   { return nil, errUnsupported }

func (d vmwareDriver) change(ctx context.Context, r runner, m Machine, c Change) error {
	if !vmwareConfigPath(m.vmxPath) {
		return errUnsupported
	}
	var verb, option string
	switch c.Action {
	case "start":
		verb, option = "start", "nogui"
	case "shutdown":
		verb, option = "stop", "soft"
	case "restart":
		verb, option = "reset", "soft"
	case "force-stop":
		verb, option = "stop", "hard"
	case "snapshot", "restore", "delete-snapshot":
		if !vmwareSnapshotName(c.Snapshot) {
			return errInvalid
		}
		if c.Action == "snapshot" && slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool {
			return strings.EqualFold(s.Name, c.Snapshot)
		}) {
			return errConflict
		}
		verb = map[string]string{"snapshot": "snapshot", "restore": "revertToSnapshot", "delete-snapshot": "deleteSnapshot"}[c.Action]
		option = c.Snapshot
	default:
		return errUnsupported
	}
	// A VMX is present whether a machine is powered on or off. The live
	// list can change while vmrun is reading VMware Tools and snapshots.
	fresh, err := d.list(ctx, r)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(fresh, func(candidate Machine) bool {
		return candidate.ID == m.ID && candidate.identity == m.identity && candidate.Name == m.Name &&
			candidate.vmxPath == m.vmxPath && candidate.vmxStorage == m.vmxStorage && candidate.State == m.State
	}) {
		return errConflict
	}
	if c.Action == "restore" || c.Action == "delete-snapshot" {
		if m.State != "stopped" || m.dependencyRevision == "" || !slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool {
			return s.ID == c.Snapshot && s.Name == c.Snapshot
		}) {
			return errConflict
		}
		config, err := d.checked(ctx, m)
		if err != nil || d.snapshotRevision(m, config) != m.dependencyRevision {
			return errConflict
		}
	}
	_, err = r.run(ctx, "vmrun", "-T", "ws", verb, m.vmxPath, option)
	return err
}
