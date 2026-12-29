package vms

import (
	"context"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
)

type xenDriver struct{}

// xl prints the name without escaping spaces, and appends a security label
// after the UUID. Shutdown/reboot reasons occupy the fifth state position.
var xenRow = regexp.MustCompile(`^(.+?)\s+([0-9]+)\s+([0-9]+)\s+([0-9]+)\s+([r-][b-][p-][s-][rscwS?-][d-])\s+[0-9.]+\s+([a-fA-F0-9-]{36})(?:\s|$)`)

const xenZeroUUID = "00000000-0000-0000-0000-000000000000"

func (xenDriver) info() Provider {
	return Provider{ID: "xen", Name: "Xen", Tool: "xl", Scope: "Active guest domains on this host, excluding domain 0"}
}

func (xenDriver) list(ctx context.Context, r runner) ([]Machine, error) {
	out, err := r.run(ctx, "xl", "list", "--verbose")
	if err != nil {
		return nil, err
	}
	return xenDomains(out)
}

func xenDomains(out []byte) ([]Machine, error) {
	seen := make(map[string]bool)
	var list []Machine
	header := false
	for line := range strings.SplitSeq(string(out), "\n") {
		if line == "" {
			continue
		}
		if !header && strings.HasPrefix(line, "Name ") && strings.Contains(line, "UUID") {
			header = true
			continue
		}
		fields := xenRow.FindStringSubmatch(line)
		if !header || fields == nil || !vmUUID.MatchString(fields[6]) {
			return nil, errUnavailable
		}
		name := fields[1]
		if seen[name] {
			return nil, errConflict
		}
		seen[name] = true
		id, err := strconv.ParseUint(fields[2], 10, 32)
		if err != nil {
			return nil, errUnavailable
		}
		if id == 0 || fields[6] == xenZeroUUID || strings.EqualFold(name, "Domain-0") || strings.EqualFold(name, "dom0") {
			continue
		}
		m := Machine{ID: fields[6], Name: name, State: "unknown"}
		m.MemoryMiB, _ = strconv.Atoi(fields[3])
		m.CPUs, _ = strconv.Atoi(fields[4])
		if fields[5][3:] == "---" {
			m.State = "running"
			if fields[5][2] == 'p' {
				m.State = "paused"
			}
		}
		list = append(list, m)
	}
	if !header {
		return nil, errUnavailable
	}
	return list, nil
}

// libxl interprets all-digit input as a domain number, including names
// such as 000. Never send a number, which Xen could already have reused.
func xenTarget(m Machine) bool {
	name := strings.ToLower(m.Name)
	return vmUUID.MatchString(m.ID) && m.ID != xenZeroUUID && simpleID.MatchString(m.Name) &&
		strings.Trim(m.Name, "0123456789") != "" && name != "dom0" && name != "domain-0" &&
		name != "xenstore" && name != "xenstored" && !strings.HasSuffix(name, "-dm") && !strings.HasSuffix(name, "-stubdom")
}

type xenDomain struct {
	ID     int `json:"domid"`
	Config struct {
		OnReboot   string `json:"on_reboot"`
		OnPoweroff string `json:"on_poweroff"`
		Info       struct {
			Name   string          `json:"name"`
			UUID   string          `json:"uuid"`
			Driver json.RawMessage `json:"driver_domain"`
		} `json:"c_info"`
		Disks []struct {
			Name   string `json:"vdev"`
			Format string `json:"format"`
			CDROM  int    `json:"is_cdrom"`
		} `json:"disks"`
		NICs []struct {
			ID     int    `json:"devid"`
			MAC    string `json:"mac"`
			IP     string `json:"ip"`
			Bridge string `json:"bridge"`
		} `json:"nics"`
	} `json:"config"`
}

func (xenDriver) detail(ctx context.Context, r runner, m Machine) (Machine, error) {
	if !xenTarget(m) {
		m.Note = "This Xen domain cannot be safely controlled by name. Manage it directly on the host."
		return m, nil
	}
	// xl resolves a name or numeric ID, never a UUID. Check the domain the
	// name resolves to before offering commands, even if it was just listed.
	out, err := r.run(ctx, "xl", "list", "--long", m.Name)
	var domains []xenDomain
	if err != nil || json.Unmarshal(out, &domains) != nil || len(domains) != 1 {
		m.Note = "Xen could not confirm this domain’s configuration. Controls are unavailable."
		return m, nil
	}
	c := domains[0].Config
	if domains[0].ID <= 0 || c.Info.UUID != m.ID || c.Info.Name != m.Name {
		return Machine{}, errConflict
	}
	switch strings.ToLower(strings.Trim(string(c.Info.Driver), `"`)) {
	case "", "default", "false", "0":
	default:
		m.Note = "This domain supplies drivers to the host. Manage it directly in Xen."
		return m, nil
	}
	for _, disk := range c.Disks {
		if disk.Name != "" && disk.CDROM == 0 {
			m.Disks = append(m.Disks, Disk{Name: disk.Name, Format: disk.Format})
		}
	}
	for _, nic := range c.NICs {
		m.Networks = append(m.Networks, Network{Name: "NIC " + strconv.Itoa(nic.ID), MAC: nic.MAC, Network: nic.Bridge})
		ip, _, _ := strings.Cut(nic.IP, "/")
		addNICAddress(&m, nic.MAC, ip)
	}
	m.Note = "Xen lists active domains only. After shutdown, start the domain from its configuration on the host."
	switch m.State {
	case "running":
		m.Console = "serial"
		m.Actions = []string{"pause", "force-stop"}
		// An xl reboot can mean destroy or preserve, depending on the
		// domain policy. Offer each verb only for its expected outcome.
		if c.OnReboot == "" || c.OnReboot == "restart" {
			m.Actions = append(m.Actions, "restart")
		}
		if c.OnPoweroff == "" || c.OnPoweroff == "destroy" {
			m.Actions = append(m.Actions, "shutdown")
		}
	case "paused":
		m.Actions = []string{"resume", "force-stop"}
	default:
		m.Note = "Xen reports a domain that is shutting down or changing state."
	}
	return m, nil
}

func (xenDriver) create(context.Context, runner, CreateRequest) error { return errUnsupported }

func (xenDriver) change(ctx context.Context, r runner, m Machine, c Change) error {
	if !xenTarget(m) {
		return errInvalid
	}
	verb := map[string]string{"pause": "pause", "resume": "unpause", "shutdown": "shutdown", "restart": "reboot", "force-stop": "destroy"}[c.Action]
	if verb == "" {
		return errUnsupported
	}
	_, err := r.run(ctx, "xl", verb, m.Name)
	if err != nil || (verb != "pause" && verb != "unpause") {
		return err
	}
	// Some versions of xl return success even if libxl rejected pause.
	out, err := r.run(ctx, "xl", "list", "--verbose", m.Name)
	if err != nil {
		return err
	}
	list, err := xenDomains(out)
	if err != nil || len(list) != 1 || list[0].ID != m.ID || list[0].Name != m.Name {
		return errConflict
	}
	if (verb == "pause" && list[0].State != "paused") || (verb == "unpause" && list[0].State != "running") {
		return errCommand
	}
	return nil
}

func (xenDriver) console(m Machine) ([]string, error) {
	if !xenTarget(m) || m.Console != "serial" || m.State != "running" {
		return nil, errUnsupported
	}
	return []string{"xl", "console", m.Name}, nil
}
