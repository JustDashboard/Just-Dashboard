package vms

import (
	"context"
	"encoding/json"
	"net/http"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
)

const hetznerAPI = "https://api.hetzner.cloud/v1"

type hetznerDriver struct{}

func (hetznerDriver) info() Provider {
	return Provider{
		ID: "hetzner", Name: "Hetzner Cloud", Tool: "API", Cloud: true, Create: "cloud",
		Scope:    "Servers in one Hetzner Cloud project",
		SetupURL: "https://docs.hetzner.com/cloud/api/getting-started/generating-api-token/",
		Fields: []CloudField{{
			Key: "token", Label: "Project API token", Secret: true,
			Help: "Use a read-only token for discovery or a read/write token to create and manage servers.",
		}},
	}
}

var hetznerToken = regexp.MustCompile(`^[a-zA-Z0-9]{64}$`)

func (hetznerDriver) validate(credentials CloudCredentials) error {
	if !hetznerToken.MatchString(credentials["token"]) {
		return errInvalid
	}
	return nil
}

type hetznerResource struct {
	ID   int64
	Name string
}

func (r hetznerResource) hetznerID() int64 { return r.ID }

func hetznerID(value string) (int64, bool) {
	id, err := strconv.ParseInt(value, 10, 64)
	return id, err == nil && id > 0 && strconv.FormatInt(id, 10) == value
}

type hetznerPagination struct {
	Page    int
	PerPage int             `json:"per_page"`
	Next    json.RawMessage `json:"next_page"`
	Last    *int            `json:"last_page"`
	Total   *int            `json:"total_entries"`
}

// Hetzner can omit counts (null total_entries and last_page). An explicit
// next_page of null still marks the end. Never follow the HTTP Link header.
func hetznerPages[T interface{ hetznerID() int64 }](ctx context.Context, c cloudClient, path, field string) ([]T, error) {
	const perPage, maxPages = 50, 100
	separator := "?"
	if strings.Contains(path, "?") {
		separator = "&"
	}
	var all []T
	seen := make(map[int64]bool)
	total, last, size := -1, -1, 0
	incomplete := fail("Hetzner returned an incomplete or changing list. Refresh and try again.")
	for page := 1; page <= maxPages; page++ {
		url := hetznerAPI + path + separator + "sort=id&per_page=" + strconv.Itoa(perPage) + "&page=" + strconv.Itoa(page)
		var response map[string]json.RawMessage
		if err := c.json(ctx, http.MethodGet, url, nil, &response); err != nil {
			return nil, err
		}
		var rows []T
		var meta struct{ Pagination hetznerPagination }
		if json.Unmarshal(response[field], &rows) != nil || rows == nil || json.Unmarshal(response["meta"], &meta) != nil {
			return nil, incomplete
		}
		p := meta.Pagination
		var next *int
		if json.Unmarshal(p.Next, &next) != nil || p.Page != page || p.PerPage < 1 || p.PerPage > perPage ||
			len(rows) > p.PerPage || (page > 1 && (len(rows) == 0 || size != p.PerPage)) {
			return nil, incomplete
		}
		size = p.PerPage
		if p.Total != nil {
			if *p.Total < 0 || (total >= 0 && total != *p.Total) {
				return nil, incomplete
			}
			total = *p.Total
		}
		if p.Last != nil {
			if *p.Last < 0 || (last >= 0 && last != *p.Last) {
				return nil, incomplete
			}
			last = *p.Last
		}
		if last > maxPages || total > maxPages*size {
			return nil, fail("The Hetzner collection is too large to read safely. Manage it in the Hetzner Console.")
		}
		for _, row := range rows {
			id := row.hetznerID()
			if id <= 0 || seen[id] {
				return nil, fail("Hetzner returned missing or ambiguous identifiers.")
			}
			seen[id] = true
		}
		all = append(all, rows...)
		if next == nil {
			if (total >= 0 && total != len(all)) || (last >= 0 && last != page && !(last == 0 && len(all) == 0)) {
				return nil, incomplete
			}
			return all, nil
		}
		if *next != page+1 || len(rows) == 0 || (last >= 0 && page >= last) || (total >= 0 && len(all) >= total) {
			return nil, incomplete
		}
	}
	return nil, incomplete
}

type hetznerServer struct {
	hetznerResource
	Status      string
	Locked      *bool
	Location    hetznerResource
	ServerType  hetznerServerType `json:"server_type"`
	PrimaryDisk float64           `json:"primary_disk_size"`
	Image       hetznerImage
	Protection  struct{ Delete, Rebuild *bool }
	Public      struct {
		IPv4, IPv6 struct{ IP string }
	} `json:"public_net"`
	Private []struct {
		Network int64
		IP      string
		Aliases []string `json:"alias_ips"`
		MAC     string   `json:"mac_address"`
	} `json:"private_net"`
}

func (s hetznerServer) machine() Machine {
	plan := s.ServerType
	m := Machine{
		ID: strconv.FormatInt(s.ID, 10), Name: s.Name, State: "unknown", Project: s.Location.Name,
		CPUs: plan.Cores, MemoryMiB: int(plan.Memory * 1024), DiskGiB: s.PrimaryDisk, OS: s.Image.Description,
	}
	// Bind the current family without including transient catalogue availability.
	m.dependencyRevision = cloudDependencyRevision(plan.ID, plan.Name, plan.Architecture, plan.CPUType, plan.StorageType, s.PrimaryDisk, s.Image.ID)
	if m.OS == "" {
		m.OS = s.Image.Name
	}
	// A type change can leave the original, smaller boot disk in place.
	if m.DiskGiB <= 0 {
		m.DiskGiB = plan.Disk
	}
	if m.DiskGiB > 0 {
		m.Disks = []Disk{{Name: "Primary disk", SizeGiB: m.DiskGiB, Format: plan.StorageType}}
	}
	ipv6 := s.Public.IPv6.IP
	// The API gives the routed prefix. Hetzner assigns its first host
	// address by default, not the network address itself.
	if prefix, err := netip.ParsePrefix(ipv6); err == nil && prefix.Bits() == 64 && prefix.Addr().Is6() {
		ipv6 = prefix.Masked().Addr().Next().String()
	}
	hetznerNetwork(&m, Network{Name: "Public"}, true, s.Public.IPv4.IP, ipv6)
	for _, iface := range s.Private {
		n := Network{Name: "Private", MAC: iface.MAC, Network: strconv.FormatInt(iface.Network, 10)}
		hetznerNetwork(&m, n, false, append([]string{iface.IP}, iface.Aliases...)...)
	}
	switch s.Status {
	case "running":
		m.State = "running"
		m.Actions = []string{"shutdown", "restart", "force-stop"}
	case "off":
		m.State = "stopped"
		m.Actions = []string{"start"}
		if s.canResize() {
			m.Actions = append(m.Actions, "resize")
		}
		if s.Protection.Delete != nil && !*s.Protection.Delete {
			m.Actions = append(m.Actions, "delete")
		} else {
			m.Note = "Check deletion protection in the Hetzner Console to remove this server."
		}
	default:
		m.Note = "Hetzner did not report a stable power state."
	}
	if s.Locked == nil {
		m.Actions = nil
		m.Note = "Hetzner did not confirm whether this server is locked."
	} else if *s.Locked {
		m.Actions = nil
		m.Note = "Hetzner has locked this server. Wait for the current operation to finish."
	}
	return m
}

func hetznerNetwork(m *Machine, n Network, external bool, addresses ...string) {
	for _, raw := range addresses {
		addCloudNICAddress(m, &n, raw, external)
	}
	if len(n.Addresses) > 0 || n.MAC != "" {
		m.Networks = append(m.Networks, n)
	}
}

func (hetznerDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	servers, err := hetznerPages[hetznerServer](ctx, c, "/servers", "servers")
	if err != nil {
		return nil, err
	}
	result := make([]Machine, 0, len(servers))
	for _, s := range servers {
		if s.Name == "" {
			return nil, errCommand
		}
		result = append(result, s.machine())
	}
	return result, nil
}
