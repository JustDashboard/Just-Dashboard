package vms

import (
	"context"
	"encoding/xml"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Decode the public domain XML into an allowlist. A disk's source, graphics
// settings, cloud-init data and arbitrary metadata never enter the API.
type libvirtDomain struct {
	XMLName     xml.Name  `xml:"domain"`
	Name        string    `xml:"name"`
	UUID        string    `xml:"uuid"`
	OnPoweroff  string    `xml:"on_poweroff"`
	OnReboot    string    `xml:"on_reboot"`
	NVRAM       *struct{} `xml:"os>nvram"`
	TPM         *struct{} `xml:"devices>tpm"`
	HostDevice  *struct{} `xml:"devices>hostdev"`
	Share       *struct{} `xml:"devices>filesystem"`
	CommandLine *struct{} `xml:"commandline"`
	Topology    *struct{} `xml:"cpu>topology"`
	NUMA        *struct{} `xml:"cpu>numa"`
	CPUTune     *struct{} `xml:"cputune"`
	CPUList     *struct{} `xml:"vcpus"`
	Hotplug     *struct{} `xml:"maxMemory"`
	VCPU        struct {
		Current string `xml:"current,attr"`
	} `xml:"vcpu"`
	Console *struct {
		Type string `xml:"type,attr"`
	} `xml:"devices>console"`
	Graphics []struct {
		Type string `xml:"type,attr"`
	} `xml:"devices>graphics"`
	Channels []struct {
		Target struct {
			Name  string `xml:"name,attr"`
			State string `xml:"state,attr"`
		} `xml:"target"`
	} `xml:"devices>channel"`
	Disks      []libvirtDisk `xml:"devices>disk"`
	Interfaces []struct {
		Type string `xml:"type,attr"`
		MAC  struct {
			Address string `xml:"address,attr"`
		} `xml:"mac"`
		Target struct {
			Dev string `xml:"dev,attr"`
		} `xml:"target"`
		Source struct {
			Network string `xml:"network,attr"`
			Bridge  string `xml:"bridge,attr"`
		} `xml:"source"`
	} `xml:"devices>interface"`
}

type libvirtDisk struct {
	Device   string    `xml:"device,attr"`
	Type     string    `xml:"type,attr"`
	Snapshot string    `xml:"snapshot,attr"`
	Shared   *struct{} `xml:"shareable"`
	ReadOnly *struct{} `xml:"readonly"`
	Backing  struct {
		Type     string `xml:"type,attr"`
		Contents string `xml:",innerxml"`
	} `xml:"backingStore"`
	Driver struct {
		Type string `xml:"type,attr"`
	} `xml:"driver"`
	Target struct {
		Dev string `xml:"dev,attr"`
	} `xml:"target"`
	// A source can identify a device, pool volume or network endpoint.
	// Keep the full reference private to the storage revision.
	Source struct {
		File       string     `xml:"file,attr"`
		Attributes []xml.Attr `xml:",any,attr"`
		Contents   string     `xml:",innerxml"`
		DataStore  *struct{}  `xml:"dataStore"`
	} `xml:"source"`
}

func libvirtDomainXML(ctx context.Context, r runner, id string) (libvirtDomain, error) {
	out, err := virsh(ctx, r, "dumpxml", id)
	if err != nil {
		return libvirtDomain{}, err
	}
	var dom libvirtDomain
	if xml.Unmarshal(out, &dom) != nil || dom.Name == "" || dom.UUID != id {
		return libvirtDomain{}, errConflict
	}
	return dom, nil
}

// Name reuse must not redirect a delete or restore after the detail read.
// A revert also defaults to the saved guest's power state.
func libvirtCheckSnapshot(ctx context.Context, r runner, m Machine, c Change) error {
	name := c.Snapshot
	if name == "" || strings.ContainsAny(name, "\x00\r\n") {
		return errInvalid
	}
	var reviewed Snapshot
	for _, snap := range m.Snapshots {
		if snap.ID == name {
			if reviewed.ID != "" {
				return errConflict
			}
			reviewed = snap
		}
	}
	if reviewed.Name != name || reviewed.Created == "" || c.Action == "restore" && (m.State != "stopped" || reviewed.NoRestore) {
		return errConflict
	}
	out, err := virsh(ctx, r, "snapshot-dumpxml", m.ID, "--snapshotname="+name)
	if err != nil {
		return err
	}
	var snapshot struct {
		XMLName xml.Name `xml:"domainsnapshot"`
		Name    string   `xml:"name"`
		UUID    string   `xml:"domain>uuid"`
		Created int64    `xml:"creationTime"`
		State   string   `xml:"state"`
		Memory  *struct {
			Kind string `xml:"snapshot,attr"`
		} `xml:"memory"`
	}
	if xml.Unmarshal(out, &snapshot) != nil || snapshot.Name != name || snapshot.UUID != m.ID ||
		snapshot.Created <= 0 || time.Unix(snapshot.Created, 0).UTC().Format(time.RFC3339) != reviewed.Created ||
		snapshot.State == "" || libvirtOfflineSnapshot(snapshot.State) == reviewed.NoRestore {
		return errConflict
	}
	if c.Action == "restore" && snapshot.Memory != nil && snapshot.Memory.Kind != "no" {
		return errConflict
	}
	return nil
}

// virt-clone operates on the domain name and the files behind each target.
// A replacement image may have the same format and capacity as the old one.
func (d libvirtDomain) storageRevision() string {
	disks := slices.Clone(d.Disks)
	slices.SortFunc(disks, func(a, b libvirtDisk) int { return strings.Compare(a.Target.Dev, b.Target.Dev) })
	return cloudDependencyRevision(d.Name, disks)
}

func (d libvirtDomain) cloneable() bool {
	// virt-clone skips shared disks, preserves host-device assignments and
	// can reuse an existing NVRAM file. Leave those cases to the operator.
	if d.HostDevice != nil || d.Share != nil || d.NVRAM != nil || d.TPM != nil || d.CommandLine != nil {
		return false
	}
	for _, nic := range d.Interfaces {
		if nic.Type == "hostdev" {
			return false
		}
	}
	found := false
	for _, disk := range d.Disks {
		if disk.Device == "cdrom" && disk.ReadOnly != nil {
			continue
		}
		// An empty backingStore marks the end of the chain. A separate
		// data file would leave the copy dependent on the original.
		if disk.Device != "disk" || disk.Type != "file" || disk.Shared != nil || disk.ReadOnly != nil ||
			disk.Backing.Type != "" || strings.TrimSpace(disk.Backing.Contents) != "" ||
			disk.Source.DataStore != nil || !strings.HasPrefix(disk.Source.File, "/") {
			return false
		}
		found = true
	}
	return found
}

func (d libvirtDomain) canSnapshot() bool {
	if d.NVRAM != nil || d.TPM != nil {
		return false
	}
	found := false
	for _, disk := range d.Disks {
		if disk.Device != "disk" || disk.ReadOnly != nil {
			continue
		}
		if disk.Driver.Type != "qcow2" || disk.Shared != nil || disk.Source.DataStore != nil ||
			(disk.Snapshot != "" && disk.Snapshot != "internal") {
			return false
		}
		found = true
	}
	return found
}

func (d libvirtDomain) resizable() bool {
	// virt-xml also accepts numeric IDs and UUIDs if a guest disappears
	// between inspection and editing. Avoid names it could reinterpret.
	return libvirtEditName(d.Name) &&
		d.Topology == nil && d.NUMA == nil && d.CPUTune == nil && d.CPUList == nil &&
		d.Hotplug == nil && d.VCPU.Current == ""
}

func libvirtEditName(name string) bool {
	// Python's int() accepts underscores between digits as well.
	return simpleID.MatchString(name) && strings.Trim(name, "0123456789_") != "" && !vmUUID.MatchString(name)
}

func (d libvirtDomain) devices(ctx context.Context, r runner, m *Machine) {
	sizes := make(map[string]float64)
	if out, err := virsh(ctx, r, "domblkinfo", m.ID, "--all"); err == nil {
		for line := range strings.SplitSeq(string(out), "\n") {
			if cols := strings.Fields(line); len(cols) == 4 {
				if size, err := strconv.ParseUint(cols[1], 10, 64); err == nil {
					sizes[cols[0]] = float64(size) / (1 << 30)
				}
			}
		}
	}
	for _, disk := range d.Disks {
		if disk.Device == "disk" {
			size := sizes[disk.Target.Dev]
			m.Disks = append(m.Disks, Disk{Name: disk.Target.Dev, Format: disk.Driver.Type, SizeGiB: size})
			m.DiskGiB += size
		}
	}
	for i, nic := range d.Interfaces {
		name := nic.Target.Dev
		if name == "" {
			name = "NIC " + strconv.Itoa(i+1)
		}
		network := nic.Source.Network
		if network == "" {
			network = nic.Source.Bridge
		}
		if network == "" {
			network = nic.Type
		}
		m.Networks = append(m.Networks, Network{Name: name, MAC: nic.MAC.Address, Network: network})
	}
	if m.State != "running" || len(m.Networks) == 0 {
		return
	}
	libvirtAddresses(ctx, r, m, "lease")
	// Bridged networks often use an external DHCP server. Only probe an
	// attached guest agent, and bound the wait even when it stops replying.
	for _, channel := range d.Channels {
		if channel.Target.Name == "org.qemu.guest_agent.0" && channel.Target.State == "connected" {
			agent, cancel := context.WithTimeout(ctx, 2*time.Second)
			defer cancel()
			libvirtAddresses(agent, r, m, "agent")
			return
		}
	}
}

func libvirtAddresses(ctx context.Context, r runner, m *Machine, source string) {
	out, err := virsh(ctx, r, "domifaddr", m.ID, "--source", source, "--full")
	if err != nil {
		return
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		if cols := strings.Fields(line); len(cols) == 4 {
			ip, _, _ := strings.Cut(cols[3], "/")
			addNICAddress(m, cols[1], ip)
		}
	}
}
