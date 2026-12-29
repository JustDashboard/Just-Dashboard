package vms

import (
	"context"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type virtualboxDriver struct{}

const vbox = "VBoxManage"

var (
	vboxNIC      = regexp.MustCompile(`^nic([1-9][0-9]?)$`)
	vboxMAC      = regexp.MustCompile(`(?i)^[0-9a-f]{12}$`)
	vboxMedium   = regexp.MustCompile(`^(.+)-ImageUUID-([0-9]+)-([0-9]+)$`)
	vboxSlot     = regexp.MustCompile(`^.+-[0-9]+-[0-9]+$`)
	vboxSnapshot = regexp.MustCompile(`^SnapshotUUID((-\d+)*)$`)
	vboxProperty = regexp.MustCompile(`^Name: /VirtualBox/GuestInfo/Net/([0-9]+)/(MAC|V[46]/IP), value: ([0-9A-Fa-f:.]+),`)
)

func (virtualboxDriver) info() Provider {
	return Provider{ID: "virtualbox", Name: "VirtualBox", Tool: vbox, Scope: "Machines registered to the server’s root account", Create: "clone"}
}

func (virtualboxDriver) list(ctx context.Context, r runner) ([]Machine, error) {
	out, err := r.run(ctx, vbox, "list", "vms")
	if err != nil {
		return nil, err
	}
	var list []Machine
	index := make(map[string]int)
	for line := range strings.SplitSeq(string(out), "\n") {
		if line == "" {
			continue
		}
		// Quotes are *not* escaped here, unlike showvminfo.
		split := strings.LastIndex(line, `" {`)
		if !strings.HasPrefix(line, `"`) || split < 2 || !strings.HasSuffix(line, "}") {
			return nil, errUnavailable
		}
		id := line[split+3 : len(line)-1]
		if !vmUUID.MatchString(id) {
			return nil, errUnavailable
		}
		index[id] = len(list)
		list = append(list, Machine{ID: id, Name: line[1:split], State: "unknown"})
	}
	if len(list) == 0 {
		return list, nil
	}

	// A single additional call avoids starting a client per registered VM.
	// This human-readable summary never authorizes a mutation.
	summaryCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	out, err = r.run(summaryCtx, vbox, "list", "--long", "vms")
	if err != nil {
		for i := range list {
			list[i].Note = "Open this machine for its current state. VirtualBox did not return a summary."
		}
		return list, nil
	}
	var name string
	var m *Machine
	for line := range strings.SplitSeq(string(out), "\n") {
		key, val, _ := strings.Cut(line, ":")
		val = strings.TrimSpace(val)
		switch key {
		case "Name":
			name, m = val, nil
		case "UUID":
			if i, ok := index[val]; ok && list[i].Name == name {
				m = &list[i]
			}
		}
		if m == nil {
			continue
		}
		switch key {
		case "Memory size":
			m.MemoryMiB, _ = strconv.Atoi(strings.TrimSuffix(val, "MB"))
		case "Number of CPUs":
			m.CPUs, _ = strconv.Atoi(val)
		case "State":
			state, _, _ := strings.Cut(val, " (")
			m.State = vboxState(state)
			if m.State == "stopped" {
				m.Actions = []string{"clone"}
			}
			m = nil
		}
	}
	return list, nil
}

func vboxState(state string) string {
	switch state {
	case "running", "paused":
		return state
	case "powered off", "poweroff", "aborted":
		return "stopped"
	case "saved":
		return "suspended"
	}
	return "unknown"
}

func vboxConfig(ctx context.Context, r runner, id string) (map[string]string, error) {
	if !vmUUID.MatchString(id) {
		return nil, errInvalid
	}
	out, err := r.run(ctx, vbox, "showvminfo", id, "--machinereadable")
	if err != nil {
		return nil, err
	}
	data := make(map[string]string)
	for line := range strings.SplitSeq(string(out), "\n") {
		key, value, ok := strings.Cut(line, "=")
		// A quoted controller name can itself contain an equals sign.
		if strings.HasPrefix(line, `"`) {
			quoted, err := strconv.QuotedPrefix(line)
			if err != nil {
				return nil, errConflict
			}
			key, _ = strconv.Unquote(quoted)
			value, ok = strings.CutPrefix(line[len(quoted):], "=")
		}
		if !ok {
			continue
		}
		if s, err := strconv.Unquote(value); err == nil {
			value = s
		}
		if _, seen := data[key]; seen && (key == "name" || key == "UUID" || key == "VMState" ||
			vboxSnapshot.MatchString(key) || vboxSlot.MatchString(key) || strings.HasPrefix(key, "storagecontroller")) {
			return nil, errConflict
		}
		data[key] = value
	}
	if data["UUID"] != id || data["name"] == "" {
		return nil, errConflict
	}
	return data, nil
}

// The hard disk registry supplies capacity, not identity. Bind every
// controller slot and image UUID even when that optional lookup fails.
func vboxStorageRevision(data map[string]string) string {
	storage := make(map[string]string)
	for key, value := range data {
		if vboxMedium.MatchString(key) || strings.HasPrefix(key, "storagecontroller") ||
			(strings.HasPrefix(value, "/") && vboxSlot.MatchString(key)) {
			storage[key] = value
		}
	}
	return cloudDependencyRevision(data["name"], storage)
}

func vboxCheckStorage(ctx context.Context, r runner, id, revision string) error {
	if revision == "" {
		return errConflict
	}
	data, err := vboxConfig(ctx, r, id)
	if err != nil {
		return err
	}
	if vboxState(data["VMState"]) != "stopped" || vboxStorageRevision(data) != revision {
		return errConflict
	}
	return nil
}

func (virtualboxDriver) detail(ctx context.Context, r runner, m Machine) (Machine, error) {
	data, err := vboxConfig(ctx, r, m.ID)
	if err != nil {
		return Machine{}, err
	}
	if data["name"] != m.Name {
		return Machine{}, errConflict
	}
	m.dependencyRevision = vboxStorageRevision(data)
	m.MemoryMiB, _ = strconv.Atoi(data["memory"])
	m.CPUs, _ = strconv.Atoi(data["cpus"])
	m.State, m.OS, m.Actions, m.Note = vboxState(data["VMState"]), data["ostype"], nil, ""
	vboxDevices(ctx, r, &m, data)
	switch m.State {
	case "running":
		m.Actions = []string{"shutdown", "pause", "force-stop", "snapshot"}
		if level, _ := strconv.Atoi(data["GuestAdditionsRunLevel"]); level > 0 {
			m.Actions = append(m.Actions, "restart")
		}
		vboxAddresses(ctx, r, &m)
	case "paused":
		m.Actions = []string{"resume", "force-stop"}
	case "suspended":
		m.Actions = []string{"start"}
	case "stopped":
		m.Actions = []string{"start", "clone", "resize", "snapshot", "delete"}
		if len(m.Snapshots) > 0 {
			m.Actions = append(m.Actions, "restore", "delete-snapshot")
		}
	default:
		m.Note = "VirtualBox did not report a stable power state."
	}
	if data["autostart-enabled"] != "" {
		enabled := data["autostart-enabled"] == "on"
		m.Autostart = &enabled
		if m.State == "stopped" && vboxHasAutostart(ctx, r) {
			if enabled {
				m.Actions = append(m.Actions, "disable-autostart")
			} else {
				m.Actions = append(m.Actions, "enable-autostart")
			}
		}
	}
	return m, nil
}

func vboxHasAutostart(ctx context.Context, r runner) bool {
	out, err := r.run(ctx, vbox, "list", "systemproperties")
	if err != nil {
		return false
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		if value, ok := strings.CutPrefix(line, "Autostart database path:"); ok {
			return strings.HasPrefix(strings.TrimSpace(value), "/")
		}
	}
	return false
}

func vboxDevices(ctx context.Context, r runner, m *Machine, data map[string]string) {
	var media map[string]Disk
	for _, key := range slices.Sorted(maps.Keys(data)) {
		value := data[key]
		if suffix := vboxSnapshot.FindStringSubmatch(key); suffix != nil && vmUUID.MatchString(value) {
			if name := data["SnapshotName"+suffix[1]]; name != "" {
				m.Snapshots = append(m.Snapshots, Snapshot{ID: value, Name: name})
			}
		}
		if nic := vboxNIC.FindStringSubmatch(key); nic != nil && value != "none" {
			m.Networks = append(m.Networks, Network{Name: "NIC " + nic[1], Network: value, MAC: vboxMACAddress(data["macaddress"+nic[1]])})
		}
		if device := vboxMedium.FindStringSubmatch(key); device != nil && vmUUID.MatchString(value) {
			if media == nil {
				media = vboxDisks(ctx, r)
			}
			// showvminfo lists DVD media too. Only entries present in the
			// hard disk registry are counted towards disk capacity.
			if disk, ok := media[value]; ok {
				disk.Name = device[1] + " " + device[2] + ":" + device[3]
				m.Disks = append(m.Disks, disk)
				m.DiskGiB += disk.SizeGiB
			}
		}
	}
}

func vboxDisks(ctx context.Context, r runner) map[string]Disk {
	media := make(map[string]Disk)
	out, err := r.run(ctx, vbox, "list", "hdds")
	if err != nil {
		return media
	}
	var id string
	for line := range strings.SplitSeq(string(out), "\n") {
		key, value, _ := strings.Cut(line, ":")
		value = strings.TrimSpace(value)
		if key == "UUID" {
			id = ""
			if vmUUID.MatchString(value) {
				id = value
				media[id] = Disk{}
			}
		}
		if id == "" {
			continue
		}
		disk := media[id]
		switch key {
		case "Storage format":
			disk.Format = value
		case "Capacity":
			size, _ := strconv.ParseUint(strings.TrimSuffix(value, " MBytes"), 10, 64)
			disk.SizeGiB = float64(size) / 1024
		}
		media[id] = disk
	}
	return media
}

func vboxMACAddress(value string) string {
	if !vboxMAC.MatchString(value) {
		return ""
	}
	return strings.ToLower(strings.Join([]string{value[0:2], value[2:4], value[4:6], value[6:8], value[8:10], value[10:12]}, ":"))
}

func vboxAddresses(ctx context.Context, r runner, m *Machine) {
	out, err := r.run(ctx, vbox, "guestproperty", "enumerate", m.ID, "--old-format", "/VirtualBox/GuestInfo/Net/*")
	if err != nil {
		return
	}
	macs := make(map[string]string)
	var ips [][2]string
	for line := range strings.SplitSeq(string(out), "\n") {
		if match := vboxProperty.FindStringSubmatch(line); match != nil {
			if match[2] == "MAC" {
				macs[match[1]] = vboxMACAddress(match[3])
			} else {
				ips = append(ips, [2]string{match[1], match[3]})
			}
		}
	}
	for _, ip := range ips {
		addNICAddress(m, macs[ip[0]], ip[1])
	}
}

func (virtualboxDriver) create(ctx context.Context, r runner, req CreateRequest) error {
	if !vmUUID.MatchString(req.Source) || !validName(req.Name) {
		return errInvalid
	}
	if err := vboxCheckStorage(ctx, r, req.Source, req.sourceDependencyRevision); err != nil {
		return err
	}
	_, err := r.run(ctx, vbox, "clonevm", req.Source, "--name="+req.Name, "--register")
	return err
}

func (virtualboxDriver) change(ctx context.Context, r runner, m Machine, c Change) error {
	if !vmUUID.MatchString(m.ID) {
		return errInvalid
	}
	var args []string
	switch c.Action {
	case "start":
		args = []string{"startvm", m.ID, "--type=headless"}
	case "restart":
		args = []string{"controlvm", m.ID, "reboot"}
	case "shutdown":
		args = []string{"controlvm", m.ID, "acpipowerbutton"}
	case "pause", "resume":
		args = []string{"controlvm", m.ID, c.Action}
	case "force-stop":
		args = []string{"controlvm", m.ID, "poweroff"}
	case "resize":
		if !validResources(c.CPUs, c.MemoryMiB) {
			return errInvalid
		}
		args = []string{"modifyvm", m.ID, "--cpus=" + strconv.Itoa(c.CPUs), "--memory=" + strconv.Itoa(c.MemoryMiB)}
	case "enable-autostart":
		args = []string{"modifyvm", m.ID, "--autostart-enabled=on"}
	case "disable-autostart":
		args = []string{"modifyvm", m.ID, "--autostart-enabled=off"}
	case "snapshot":
		if !validName(c.Snapshot) {
			return errInvalid
		}
		args = []string{"snapshot", m.ID, "take", c.Snapshot}
		if m.State == "running" {
			args = append(args, "--live")
		}
	case "restore", "delete-snapshot":
		if !vmUUID.MatchString(c.Snapshot) {
			return errInvalid
		}
		verb := "restore"
		if c.Action == "delete-snapshot" {
			verb = "delete"
		}
		args = []string{"snapshot", m.ID, verb, c.Snapshot}
	case "delete":
		if err := vboxCheckStorage(ctx, r, m.ID, m.dependencyRevision); err != nil {
			return err
		}
		args = []string{"unregistervm", m.ID, "--delete"}
	default:
		return errUnsupported
	}
	_, err := r.run(ctx, vbox, args...)
	return err
}

func (virtualboxDriver) console(Machine) ([]string, error) { return nil, errUnsupported }
