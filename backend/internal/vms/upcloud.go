package vms

import (
	"context"
	"encoding/json"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const upcloudAPI = "https://api.upcloud.com/1.3"

type upcloudDriver struct{}

var (
	upcloudToken = regexp.MustCompile(`^ucat_[A-Za-z0-9._~-]{20,512}$`)
	upcloudUUID  = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	upcloudZone  = regexp.MustCompile(`^[a-z][a-z0-9-]{0,13}[a-z0-9]$`)
)

func (upcloudDriver) info() Provider {
	return Provider{
		ID: "upcloud", Name: "UpCloud", Tool: "API", Cloud: true, Create: "cloud",
		Scope:    "Cloud Servers visible to this account across all zones",
		SetupURL: "https://developers.upcloud.com/api/1.3/getting-started",
		Fields: []CloudField{{Key: "token", Label: "API token", Secret: true,
			Help: "Use a token with access to your Cloud Servers. Storage access is needed for backups."}},
	}
}

func (upcloudDriver) validate(creds CloudCredentials) error {
	if !upcloudToken.MatchString(creds["token"]) {
		return errInvalid
	}
	return nil
}

type upcloudResource struct {
	UUID, Title, Zone, State string
}

func (r upcloudResource) upcloudID() string { return r.UUID }

// These list endpoints have a limit and an offset, but no next link or
// total count. A full page always needs a successor, even an empty one.
func upcloudPages[T interface{ upcloudID() string }](ctx context.Context, c cloudClient, path string) ([]T, error) {
	const limit = 100
	seen := map[string]bool{}
	var all []T
	for offset := 0; offset <= 5000; offset += limit {
		var page struct {
			Servers  struct{ Server []T }
			Storages struct{ Storage []T }
		}
		url := upcloudAPI + path + "?limit=100&order_by=asc&sort_by=title&offset=" + strconv.Itoa(offset)
		if err := c.json(ctx, http.MethodGet, url, nil, &page); err != nil {
			return nil, err
		}
		items := page.Storages.Storage
		if path == "/server" {
			items = page.Servers.Server
		}
		if items == nil || len(items) > limit {
			return nil, fail("UpCloud returned an incomplete page. Refresh and try again.")
		}
		if len(all)+len(items) > 5000 {
			return nil, fail("This UpCloud list exceeds the limit of 5,000 items.")
		}
		for _, item := range items {
			id := item.upcloudID()
			if !upcloudUUID.MatchString(id) || seen[id] {
				return nil, fail("UpCloud returned missing or ambiguous identifiers. Refresh and try again.")
			}
			seen[id] = true
		}
		all = append(all, items...)
		if len(items) < limit {
			return all, nil
		}
	}
	return nil, errOutput
}

type upcloudIP struct {
	Server, Access, Address, Zone string
}

type upcloudAddresses struct {
	IPs []upcloudIP `json:"ip_address"`
}

type upcloudDisk struct {
	Type, Storage, Address string
	Title                  string      `json:"storage_title"`
	Size                   json.Number `json:"storage_size"`
	Tier                   string      `json:"storage_tier"`
	Boot                   json.Number `json:"boot_disk"`
}

// Do not decode the server's one-time password, remote access credentials
// or initialization data, including on a successful create or power action.
type upcloudServer struct {
	upcloudResource
	Hostname, Plan string
	Cores          json.Number      `json:"core_number"`
	Memory         json.Number      `json:"memory_amount"`
	Addresses      upcloudAddresses `json:"ip_addresses"`
	Networking     struct {
		Interfaces struct {
			Interface []struct {
				Type, MAC, Network string
				Addresses          upcloudAddresses `json:"ip_addresses"`
			}
		}
	}
	Storage struct {
		Disks []upcloudDisk `json:"storage_device"`
	} `json:"storage_devices"`
	Devices struct {
		Device []struct{ UUID, Address, Type string }
	}
}

// Some v1.3 endpoints encode numbers as strings, others as integers.
func upcloudCount(n json.Number) int {
	v, err := strconv.Atoi(n.String())
	if err != nil || v < 0 {
		return 0
	}
	return v
}

func (s upcloudServer) machine() (Machine, error) {
	m := Machine{ID: s.UUID, Name: s.Title, Project: s.Zone, State: "unknown", CPUs: upcloudCount(s.Cores), MemoryMiB: upcloudCount(s.Memory)}
	if m.Name == "" {
		m.Name = s.Hostname
	}
	if !upcloudZone.MatchString(s.Zone) || m.Name == "" || m.CPUs == 0 || m.MemoryMiB == 0 {
		return Machine{}, fail("UpCloud returned incomplete server details. Refresh and try again.")
	}
	// Plans can have identical CPU and RAM, and replacing a disk need not
	// change its size. Bind the actual attachments to the reviewed server.
	m.dependencyRevision = cloudDependencyRevision(s.Plan, m.CPUs, m.MemoryMiB, s.Storage.Disks, s.Devices.Device)
	attached := false
	for _, disk := range s.Storage.Disks {
		if (disk.Type == "disk" || disk.Type == "cdrom") && upcloudUUID.MatchString(disk.Storage) {
			attached = true
		}
		if disk.Type != "disk" {
			continue
		}
		name := disk.Title
		if name == "" {
			name = disk.Address
		}
		size := float64(upcloudCount(disk.Size))
		m.Disks = append(m.Disks, Disk{Name: name, SizeGiB: size, Format: disk.Tier})
		m.DiskGiB += size
	}
	s.networks(&m)
	switch s.State {
	case "started":
		m.State, m.Actions = "running", []string{"shutdown", "restart", "force-stop"}
	case "stopped":
		m.State = "stopped"
		if attached {
			m.Actions = append(m.Actions, "start")
		}
		m.Actions = append(m.Actions, "delete")
		m.Note = "Deleting the server keeps its disks and backups, which may still incur charges. Public IPv4 addresses set to keep remain as billed floating IPs."
		if s.canResize() {
			m.Actions = append(m.Actions, "resize")
		}
	default:
		m.Note = "UpCloud did not report a stable power state. Check the server in the control panel."
	}
	return m, nil
}

func (s upcloudServer) networks(m *Machine) {
	// Interface records carry type. Standalone address records carry access.
	// A conflicting record must veto SSH regardless of which appeared first.
	external := map[string]bool{}
	add := func(n Network, ips []upcloudIP, standalone bool) {
		for _, ip := range ips {
			if (ip.Server != "" && ip.Server != m.ID) || (ip.Zone != "" && ip.Zone != m.Project) {
				continue
			}
			addr, err := netip.ParseAddr(ip.Address)
			if err != nil || addr.Zone() != "" || !addr.Unmap().IsGlobalUnicast() {
				continue
			}
			addr = addr.Unmap()
			key := addr.String()
			previous, seen := external[key]
			if !seen && len(external) >= 256 {
				continue
			}
			public := n.Name == "public" && (ip.Access == "" || ip.Access == "public") && !addr.IsPrivate()
			external[key] = public && (!seen || previous)
			if seen && standalone {
				continue
			}
			addCloudNICAddress(m, &n, key, external[key])
		}
		if len(n.Addresses) != 0 || n.MAC != "" {
			m.Networks = append(m.Networks, n)
		}
	}
	for _, nic := range s.Networking.Interfaces.Interface {
		add(Network{Name: nic.Type, MAC: nic.MAC, Network: nic.Network}, nic.Addresses.IPs, false)
	}
	for _, ip := range s.Addresses.IPs {
		add(Network{Name: ip.Access}, []upcloudIP{ip}, true)
	}
	m.Addresses = slices.DeleteFunc(m.Addresses, func(ip string) bool { return !external[ip] })
}

func (d upcloudDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	if err := d.validate(c.credentials); err != nil {
		return nil, err
	}
	servers, err := upcloudPages[upcloudServer](ctx, c, "/server")
	if err != nil {
		return nil, err
	}
	// The summary omits addresses. One account-wide IP read avoids
	// requesting credentials-bearing server details for every machine.
	addresses := map[string][]upcloudIP{}
	unavailable := false
	if len(servers) != 0 {
		var result struct {
			Addresses upcloudAddresses `json:"ip_addresses"`
		}
		if err := c.json(ctx, http.MethodGet, upcloudAPI+"/ip_address", nil, &result); err != nil || result.Addresses.IPs == nil {
			unavailable = true
		} else {
			for _, ip := range result.Addresses.IPs {
				addresses[ip.Server] = append(addresses[ip.Server], ip)
			}
		}
	}
	machines := make([]Machine, len(servers))
	for i, s := range servers {
		s.Addresses.IPs = append(s.Addresses.IPs, addresses[s.UUID]...)
		machines[i], err = s.machine()
		if err != nil {
			return nil, err
		}
		if unavailable {
			machines[i].Note = strings.TrimSpace(machines[i].Note + " Addresses could not be checked. Open the server for network details.")
		}
	}
	return machines, nil
}

func upcloudReadServer(ctx context.Context, c cloudClient, m Machine) (upcloudServer, error) {
	if !upcloudUUID.MatchString(m.ID) {
		return upcloudServer{}, errInvalid
	}
	var res struct{ Server upcloudServer }
	if err := c.json(ctx, http.MethodGet, upcloudAPI+"/server/"+m.ID, nil, &res); err != nil {
		return upcloudServer{}, err
	}
	if res.Server.UUID != m.ID || res.Server.Zone != m.Project {
		return upcloudServer{}, errConflict
	}
	return res.Server, nil
}

func upcloudReviewedServer(ctx context.Context, c cloudClient, m Machine) (upcloudServer, error) {
	s, err := upcloudReadServer(ctx, c, m)
	if err != nil {
		return upcloudServer{}, err
	}
	current, err := s.machine()
	if err != nil || current.State != m.State || current.Name != m.Name || current.dependencyRevision != m.dependencyRevision {
		return upcloudServer{}, errConflict
	}
	return s, nil
}

func (upcloudDriver) detail(ctx context.Context, c cloudClient, selected Machine) (Machine, error) {
	s, err := upcloudReadServer(ctx, c, selected)
	if err != nil {
		return Machine{}, err
	}
	m, err := s.machine()
	if err != nil {
		return m, err
	}
	// Reconcile an explicit denial from the account-wide address list with
	// the server's own interfaces. Neither read can override a private label.
	m.Addresses = slices.DeleteFunc(m.Addresses, func(addr string) bool {
		return !slices.Contains(selected.Addresses, addr) && slices.ContainsFunc(selected.Networks, func(nic Network) bool {
			return slices.Contains(nic.Addresses, addr)
		})
	})
	if len(m.Actions) == 0 {
		return m, nil
	}
	if m.State == "stopped" && !slices.Contains(m.Actions, "start") {
		m.Note = "Attach storage in UpCloud before starting this server. " + m.Note
	}
	if id := s.singleDisk(); id != "" {
		if err := upcloudBackups(ctx, c, &m, id); err != nil {
			m.Note = strings.TrimSpace(m.Note + " Disk backups could not be checked. Manage them in UpCloud.")
		}
	}
	return m, nil
}

func (upcloudDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if !upcloudUUID.MatchString(m.ID) {
		return errInvalid
	}
	if err := validateChange(m, change); err != nil {
		return err
	}
	base := upcloudAPI + "/server/" + m.ID
	var request map[string]map[string]string
	action := change.Action
	switch action {
	case "start", "delete":
		if m.State != "stopped" {
			return errConflict
		}
		if action == "start" {
			request = map[string]map[string]string{"server": {"start_type": "async"}}
		}
	case "shutdown", "restart", "force-stop":
		if m.State != "running" {
			return errConflict
		}
		// A timeout on a soft stop causes a hard stop on expiry. Only
		// restart requires a timeout, and it can explicitly abandon it.
		if action == "restart" {
			request = map[string]map[string]string{"restart_server": {"stop_type": "soft", "timeout": "60", "timeout_action": "ignore"}}
		} else {
			mode := "soft"
			if action == "force-stop" {
				mode = "hard"
			}
			action = "stop"
			request = map[string]map[string]string{"stop_server": {"stop_type": mode}}
		}
	case "resize":
		return upcloudResize(ctx, c, m, change)
	case "snapshot", "restore", "delete-snapshot":
		return upcloudChangeBackup(ctx, c, m, change)
	default:
		return errUnsupported
	}
	// Paging through backups can outlast the original power or disk
	// checks, including when a replacement disk has the same size.
	if _, err := upcloudReviewedServer(ctx, c, m); err != nil {
		return err
	}
	if action == "delete" {
		return c.json(ctx, http.MethodDelete, base+"?storages=no&backups=keep", nil, nil)
	}
	var response struct{ Server struct{ UUID string } }
	if err := c.json(ctx, http.MethodPost, base+"/"+action, request, &response); err != nil {
		return err
	}
	if response.Server.UUID != m.ID {
		return fail("UpCloud did not confirm the requested action. Check the server before retrying.")
	}
	return nil
}
