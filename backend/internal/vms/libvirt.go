package vms

import (
	"context"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type libvirtDriver struct {
	mediaFiles func(context.Context, string) ([]libvirtISO, error)
}

// Never follow virsh's default connection. It might name a different server.
const qemuSystem = "qemu:///system"

var vmUUID = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func (libvirtDriver) info() Provider {
	return Provider{ID: "libvirt", Name: "Libvirt / KVM", Tool: "virsh", Scope: "System QEMU connection (qemu:///system)", Create: "clone"}
}

func virsh(ctx context.Context, r runner, args ...string) ([]byte, error) {
	return r.run(ctx, "virsh", append([]string{"--connect", qemuSystem}, args...)...)
}

func (libvirtDriver) list(ctx context.Context, r runner) ([]Machine, error) {
	out, err := virsh(ctx, r, "list", "--all", "--uuid", "--name")
	if err != nil {
		return nil, err
	}
	var list []Machine
	for line := range strings.SplitSeq(string(out), "\n") {
		if line == "" {
			continue
		}
		id, name, ok := strings.Cut(line, " ")
		if !ok || !vmUUID.MatchString(id) || name == "" {
			return nil, errUnavailable
		}
		list = append(list, Machine{ID: id, Name: name, State: "unknown"})
	}
	if len(list) == 0 {
		return list, nil
	}

	// Two calls for the fleet, regardless of guest count. Unlike a domain's
	// transient numeric ID, the UUID remains valid after shutdown.
	stats, err := virsh(ctx, r, "domstats", "--state", "--vcpu", "--balloon", "--raw", "--nowait")
	if err != nil {
		for i := range list {
			list[i].Note = "Open this machine for its current state. Libvirt did not return fleet statistics."
		}
		return list, nil
	}
	byName := make(map[string]*Machine, len(list))
	for i := range list {
		byName[list[i].Name] = &list[i]
	}
	canClone := r.available(ctx, "virt-clone")
	var m *Machine
	for line := range strings.SplitSeq(string(stats), "\n") {
		if name, ok := strings.CutPrefix(line, "Domain: '"); ok {
			m = byName[strings.TrimSuffix(name, "'")]
		} else if m != nil {
			key, value, _ := strings.Cut(strings.TrimSpace(line), "=")
			switch key {
			case "state.state":
				m.State = libvirtState(value)
				if m.State == "stopped" && canClone {
					m.Actions = []string{"clone"}
				}
			case "vcpu.current":
				m.CPUs, _ = strconv.Atoi(value)
			case "balloon.maximum":
				kib, _ := strconv.Atoi(value)
				m.MemoryMiB = kib / 1024
			}
		}
	}
	return list, nil
}

func libvirtState(state string) string {
	switch state {
	case "1", "2", "running", "idle", "blocked":
		return "running"
	case "3", "paused":
		return "paused"
	case "5", "shut off":
		return "stopped"
	case "7", "pmsuspended":
		return "suspended"
	default:
		return "unknown"
	}
}

func (libvirtDriver) detail(ctx context.Context, r runner, m Machine) (Machine, error) {
	if !vmUUID.MatchString(m.ID) {
		return Machine{}, errInvalid
	}
	out, err := virsh(ctx, r, "dominfo", m.ID)
	if err != nil {
		return Machine{}, err
	}
	info := make(map[string]string)
	for line := range strings.SplitSeq(string(out), "\n") {
		key, value, _ := strings.Cut(line, ":")
		info[key] = strings.TrimSpace(value)
	}
	if info["UUID"] != m.ID {
		return Machine{}, errConflict
	}
	dom, err := libvirtDomainXML(ctx, r, m.ID)
	if err != nil {
		return Machine{}, err
	}
	if dom.Name != m.Name {
		return Machine{}, errConflict
	}
	m.State, m.Note, m.Actions, m.Display = libvirtState(info["State"]), "", nil, ""
	m.CPUs, _ = strconv.Atoi(info["CPU(s)"])
	mem, _ := strconv.Atoi(strings.TrimSuffix(info["Max memory"], " KiB"))
	m.MemoryMiB = mem / 1024
	if info["Managed save"] == "yes" && m.State == "stopped" {
		m.State = "suspended"
	}
	dom.devices(ctx, r, &m)
	m.dependencyRevision = dom.storageRevision()
	snapshots, snapErr := libvirtSnapshots(ctx, r, m.ID)
	m.Snapshots = snapshots
	if snapErr != nil {
		m.Note = "Libvirt could not list snapshots."
	}
	if m.State == "running" && dom.Console != nil && dom.Console.Type == "pty" {
		m.Console = "serial"
	}
	if info["State"] == "running" && libvirtDisplayID(m.ID) && dom.hasVNC() {
		if libvirtDisplayAvailable(ctx, r) {
			m.Display = "vnc"
		} else {
			m.Note = strings.TrimSpace(m.Note + " Check the server’s Python 3 libvirt bindings to use this VNC display.")
		}
	}
	if info["Persistent"] != "yes" {
		// Stopping a transient domain also removes its definition.
		m.Note = "This is a transient domain. Manage its lifetime in libvirt."
		return m, nil
	}
	switch m.State {
	case "running":
		// The installer, for example, uses destroy-on-reboot so the next
		// manual start boots the installed system.
		if dom.OnPoweroff == "" || dom.OnPoweroff == "destroy" {
			m.Actions = append(m.Actions, "shutdown")
		}
		if dom.OnReboot == "" || dom.OnReboot == "restart" {
			m.Actions = append(m.Actions, "restart")
		}
		m.Actions = append(m.Actions, "pause", "force-stop")
	case "paused":
		m.Actions = []string{"resume", "force-stop"}
	case "suspended":
		if info["Managed save"] == "yes" {
			m.Actions = []string{"start"}
		}
	case "stopped":
		m.Actions = []string{"start"}
		if info["Managed save"] == "no" {
			if len(m.Snapshots) == 0 && snapErr == nil && dom.NVRAM == nil && dom.TPM == nil {
				m.Actions = append(m.Actions, "undefine")
			}
			if dom.cloneable() && r.available(ctx, "virt-clone") {
				m.Actions = append(m.Actions, "clone")
			}
			if dom.resizable() && r.available(ctx, "virt-xml") {
				m.Actions = append(m.Actions, "resize")
			}
		}
	}
	if info["Autostart"] == "enable" || info["Autostart"] == "disable" {
		enabled := info["Autostart"] == "enable"
		m.Autostart = &enabled
		if enabled {
			m.Actions = append(m.Actions, "disable-autostart")
		} else {
			m.Actions = append(m.Actions, "enable-autostart")
		}
	}
	if snapErr == nil && (m.State == "running" || m.State == "stopped") {
		if dom.canSnapshot() {
			m.Actions = append(m.Actions, "snapshot")
		}
		if slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool { return s.Created == "" }) {
			m.Note = strings.TrimSpace(m.Note + " Libvirt could not verify snapshot creation times. Restore or delete snapshots in libvirt.")
		} else if len(m.Snapshots) != 0 {
			m.Actions = append(m.Actions, "delete-snapshot")
			if m.State == "stopped" && slices.ContainsFunc(m.Snapshots, func(s Snapshot) bool { return !s.NoRestore }) {
				m.Actions = append(m.Actions, "restore")
			}
		}
	}
	return m, nil
}

func (libvirtDriver) create(ctx context.Context, r runner, req CreateRequest) error {
	if !vmUUID.MatchString(req.Source) || !validName(req.Name) {
		return errInvalid
	}
	// virt-clone looks up --original by name only. Resolve the selected
	// UUID again and let virt-clone also check the domain is still off.
	dom, err := libvirtDomainXML(ctx, r, req.Source)
	if err != nil {
		return err
	}
	if !dom.cloneable() {
		return fail("Choose a stopped libvirt machine with independent local disk images and no shared host devices.")
	}
	if dom.storageRevision() != req.sourceDependencyRevision {
		return errConflict
	}
	_, err = r.run(ctx, "virt-clone", "--connect", qemuSystem, "--original="+dom.Name, "--name", req.Name, "--auto-clone")
	return err
}

func (libvirtDriver) change(ctx context.Context, r runner, m Machine, c Change) error {
	if !vmUUID.MatchString(m.ID) {
		return errInvalid
	}
	var args []string
	switch c.Action {
	case "start", "shutdown", "resume", "undefine":
		args = []string{c.Action, m.ID}
	case "restart":
		args = []string{"reboot", m.ID}
	case "pause":
		args = []string{"suspend", m.ID}
	case "force-stop":
		args = []string{"destroy", m.ID}
	case "enable-autostart":
		args = []string{"autostart", m.ID}
	case "disable-autostart":
		args = []string{"autostart", m.ID, "--disable"}
	case "snapshot":
		args = []string{"snapshot-create-as", m.ID, "--name=" + c.Snapshot, "--atomic"}
	case "restore", "delete-snapshot":
		if err := libvirtCheckSnapshot(ctx, r, m, c); err != nil {
			return err
		}
		verb := "snapshot-delete"
		if c.Action == "restore" {
			verb = "snapshot-revert"
		}
		args = []string{verb, m.ID, "--snapshotname=" + c.Snapshot}
	case "resize":
		if !libvirtEditName(m.Name) || !validResources(c.CPUs, c.MemoryMiB) {
			return errInvalid
		}
		// One define, so failure cannot leave memory changed but CPUs
		// unchanged. virt-xml preserves the rest of the secure XML internally.
		kib := strconv.Itoa(c.MemoryMiB * 1024)
		_, err := r.run(ctx, "virt-xml", "--connect", qemuSystem, m.Name, "--edit",
			"--xml", "./vcpu="+strconv.Itoa(c.CPUs), "--xml", "./memory="+kib, "--xml", "./currentMemory="+kib)
		return err
	default:
		return errUnsupported
	}
	_, err := virsh(ctx, r, args...)
	return err
}

func (libvirtDriver) console(m Machine) ([]string, error) {
	if !vmUUID.MatchString(m.ID) || m.Console != "serial" || m.State != "running" {
		return nil, errUnsupported
	}
	return []string{"virsh", "--connect", qemuSystem, "console", m.ID, "--safe"}, nil
}

// Both a guest agent and a DHCP lease can report stale or malformed data.
// Keep only addresses from a NIC present in the hypervisor's own config.
func addNICAddress(m *Machine, mac, address string) {
	ip, err := netip.ParseAddr(address)
	if err != nil || len(m.Addresses) >= 256 || !ip.IsGlobalUnicast() || ip.Zone() != "" || mac == "" {
		return
	}
	addr := ip.Unmap().String()
	for i := range m.Networks {
		n := &m.Networks[i]
		if strings.EqualFold(n.MAC, mac) {
			if !slices.Contains(n.Addresses, addr) {
				n.Addresses = append(n.Addresses, addr)
			}
			if !slices.Contains(m.Addresses, addr) {
				m.Addresses = append(m.Addresses, addr)
			}
			return
		}
	}
}
