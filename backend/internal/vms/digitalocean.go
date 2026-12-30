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

	"github.com/Wayy01/Just-Dashboard/backend/internal/publicnet"
)

const digitaloceanAPI = "https://api.digitalocean.com/v2"

type digitaloceanDriver struct{}

func (digitaloceanDriver) info() Provider {
	return Provider{
		ID: "digitalocean", Name: "DigitalOcean Droplets", Tool: "API", Cloud: true, Create: "cloud",
		Scope:    "Team Droplets, including GPUs. DigitalOcean Kubernetes workers are read-only.",
		SetupURL: "https://docs.digitalocean.com/reference/api/create-personal-access-token/",
		Fields: []CloudField{{
			Key: "token", Label: "Personal access token", Secret: true,
			Help: "Grant droplet:read for discovery and tag:read to identify standalone Droplets for actions and SSH. Creation also needs droplet:create and ssh_key:read. Grant only the write scopes you use.",
		}},
	}
}

var digitaloceanToken = regexp.MustCompile(`^(do[po]_v1_)?[0-9a-fA-F]{64}$`)

func (digitaloceanDriver) validate(credentials CloudCredentials) error {
	if !digitaloceanToken.MatchString(credentials["token"]) {
		return errInvalid
	}
	return nil
}

// Never send a token to a URL from links.pages. Count the rows against the
// original total and request each page ourselves, preserving the same filters.
func digitaloceanPages[T any](ctx context.Context, c cloudClient, path, field string) ([]T, error) {
	const perPage, maxPages = 200, 50
	separator := "?"
	if strings.Contains(path, "?") {
		separator = "&"
	}
	var all []T
	total := -1
	incomplete := fail("DigitalOcean returned an incomplete or changing list. Refresh and try again.")
	for page := 1; page <= maxPages; page++ {
		url := digitaloceanAPI + path + separator + "per_page=" + strconv.Itoa(perPage) + "&page=" + strconv.Itoa(page)
		var response map[string]json.RawMessage
		if err := c.json(ctx, http.MethodGet, url, nil, &response); err != nil {
			return nil, err
		}
		var rows []T
		var meta struct{ Total *int }
		var links struct{ Pages struct{ Next string } }
		if json.Unmarshal(response[field], &rows) != nil || rows == nil || len(rows) > perPage ||
			json.Unmarshal(response["meta"], &meta) != nil || meta.Total == nil ||
			(response["links"] != nil && json.Unmarshal(response["links"], &links) != nil) {
			return nil, incomplete
		}
		if page == 1 {
			total = *meta.Total
			if total > perPage*maxPages {
				return nil, fail("DigitalOcean returned more than 10,000 items. Manage this collection in DigitalOcean.")
			}
		}
		all = append(all, rows...)
		if total != *meta.Total || len(all) > total || (len(rows) == 0 && page != 1) {
			return nil, incomplete
		}
		if links.Pages.Next == "" {
			if len(all) != total {
				return nil, incomplete
			}
			return all, nil
		}
		if len(all) == total || len(rows) == 0 {
			return nil, incomplete
		}
	}
	return nil, incomplete
}

type digitaloceanAddress struct {
	IP   string `json:"ip_address"`
	Type string
}

type digitaloceanDroplet struct {
	ID                  int64
	Name, Status        string
	Locked              *bool
	Tags                []string
	VCPUs, Memory, Disk int
	Region              struct{ Slug string }
	Image               digitaloceanImage
	Networks            struct{ V4, V6 []digitaloceanAddress }
	SizeSlug            string              `json:"size_slug"`
	GPU                 struct{ Count int } `json:"gpu_info"`
	VPC                 string              `json:"vpc_uuid"`
	DiskInfo            []struct {
		Type      string
		Ephemeral bool
		Size      struct {
			Amount int
			Unit   string
		}
	} `json:"disk_info"`
}

const digitaloceanUnverifiedTags = "DigitalOcean could not verify this Droplet's tags. Check the token's tag:read scope to enable actions and SSH for standalone Droplets."

// DigitalOcean marks Kubernetes nodes with k8s:worker. Missing tags
// cannot establish that a Droplet is standalone.
func (d digitaloceanDroplet) accessNote() string {
	if d.Tags == nil || slices.Contains(d.Tags, "") {
		return digitaloceanUnverifiedTags
	}
	for _, tag := range d.Tags {
		if strings.EqualFold(tag, "k8s:worker") {
			return "Manage this worker through its DigitalOcean Kubernetes cluster. Worker nodes do not support SSH."
		}
	}
	return ""
}

func (d digitaloceanDroplet) machine() Machine {
	m := Machine{
		ID: strconv.FormatInt(d.ID, 10), Name: d.Name, Project: d.Region.Slug, State: "unknown",
		CPUs: d.VCPUs, MemoryMiB: d.Memory, DiskGiB: float64(d.Disk), OS: d.Image.label(),
	}
	// Different processor families can have identical public allocations.
	m.dependencyRevision = cloudDependencyRevision(d.SizeSlug, d.Disk, d.Image.ID, d.GPU.Count)
	switch d.Status {
	case "active":
		m.State = "running"
		m.Actions = []string{"shutdown", "restart", "force-stop"}
	case "off":
		m.State = "stopped"
		m.Actions = []string{"start", "delete"}
		if d.canResize() {
			m.Actions = append(m.Actions, "resize")
		}
	default:
		m.Note = "DigitalOcean did not report a stable power state."
	}
	if note := d.accessNote(); note != "" {
		m.Actions, m.noGuestAccess, m.Note = nil, true, note
	} else if d.Locked == nil {
		m.Actions = nil
		m.Note = "DigitalOcean did not confirm whether this Droplet is locked."
	} else if *d.Locked {
		m.Actions = nil
		m.Note = "DigitalOcean has locked this Droplet. Wait for the current operation to finish."
	}
	var disks float64
	for _, item := range d.DiskInfo {
		if item.Size.Amount <= 0 || !strings.EqualFold(item.Size.Unit, "gib") {
			continue
		}
		disk := Disk{Name: item.Type, SizeGiB: float64(item.Size.Amount)}
		if item.Ephemeral {
			disk.Format = "Ephemeral"
		}
		m.Disks = append(m.Disks, disk)
		disks += disk.SizeGiB
	}
	if disks > 0 {
		m.DiskGiB = disks
	} else if d.Disk > 0 {
		m.Disks = []Disk{{Name: "Root disk", SizeGiB: m.DiskGiB}}
	}
	d.addNetworks(&m)
	return m
}

func (d digitaloceanDroplet) addNetworks(m *Machine) {
	public, private := Network{Name: "Public"}, Network{Name: "Private", Network: d.VPC}
	add := func(addresses []digitaloceanAddress, v6 bool) {
		for _, address := range addresses {
			var n *Network
			switch address.Type {
			case "public":
				n = &public
			case "private":
				n = &private
			default:
				continue
			}
			ip, err := netip.ParseAddr(address.IP)
			if err != nil || ip.Zone() != "" || ip.Is4In6() || ip.Is6() != v6 || !ip.IsGlobalUnicast() || len(n.Addresses) >= 256 {
				continue
			}
			if value := ip.String(); !slices.Contains(n.Addresses, value) {
				n.Addresses = append(n.Addresses, value)
				if address.Type == "public" && publicnet.IsPublic(ip) {
					m.Addresses = append(m.Addresses, value)
				}
			}
		}
	}
	add(d.Networks.V4, false)
	add(d.Networks.V6, true)
	if len(public.Addresses) != 0 {
		m.Networks = append(m.Networks, public)
	}
	if len(private.Addresses) != 0 {
		m.Networks = append(m.Networks, private)
		// A publicly routable IP may still be private to the VPC. A
		// contradictory classification cannot confirm a login destination.
		m.Addresses = slices.DeleteFunc(m.Addresses, func(ip string) bool {
			return slices.Contains(private.Addresses, ip)
		})
	}
}

func (digitaloceanDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	// The default collection excludes GPU Droplets. Each collection has
	// its own pagination and total, but Droplet IDs must be unique across both.
	result := []Machine{}
	seen := make(map[int64]bool)
	var tagged, untagged bool
	for _, path := range []string{"/droplets", "/droplets?type=gpus"} {
		droplets, err := digitaloceanPages[digitaloceanDroplet](ctx, c, path, "droplets")
		if err != nil {
			return nil, err
		}
		for _, d := range droplets {
			if d.ID <= 0 || seen[d.ID] || d.Name == "" {
				return nil, fail("DigitalOcean returned missing or ambiguous Droplet identifiers.")
			}
			seen[d.ID] = true
			tagged = tagged || len(d.Tags) > 0 && !slices.Contains(d.Tags, "")
			untagged = untagged || d.Tags != nil && len(d.Tags) == 0
			result = append(result, d.machine())
		}
	}
	// Seeing a tag proves the token has tag:read. When all arrays are
	// empty, check the scope once without relying on how the API redacts
	// inaccessible tags. Discovery still works with droplet:read alone.
	if untagged && !tagged {
		var probe struct{ Tags []struct{} }
		if err := c.json(ctx, http.MethodGet, digitaloceanAPI+"/tags?per_page=1", nil, &probe); err != nil || probe.Tags == nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			for i := range result {
				result[i].Actions, result[i].noGuestAccess, result[i].Note = nil, true, digitaloceanUnverifiedTags
			}
		}
	}
	return result, nil
}

func digitaloceanID(value string) (int64, bool) {
	id, err := strconv.ParseInt(value, 10, 64)
	return id, err == nil && id > 0 && strconv.FormatInt(id, 10) == value
}

type digitaloceanSnapshot struct {
	ID         int64
	Name, Type string
	Created    string `json:"created_at"`
}

func (digitaloceanDriver) detail(ctx context.Context, c cloudClient, m Machine) (Machine, error) {
	if _, ok := digitaloceanID(m.ID); !ok {
		return Machine{}, errInvalid
	}
	// The list was just refreshed for this request. A restricted Droplet
	// needs no snapshot lookup and a later read must not restore access.
	if m.noGuestAccess {
		return m, nil
	}
	// This endpoint scopes the image IDs to one Droplet. The team-wide
	// /snapshots list also contains volume snapshots and other guests' disks.
	rows, err := digitaloceanPages[digitaloceanSnapshot](ctx, c, "/droplets/"+m.ID+"/snapshots", "snapshots")
	if err != nil {
		return Machine{}, err
	}
	// Refresh the target after all the snapshot pages. A power or lock
	// change during pagination must be reflected in the permitted actions.
	var current struct{ Droplet digitaloceanDroplet }
	if err := c.json(ctx, http.MethodGet, digitaloceanAPI+"/droplets/"+m.ID, nil, &current); err != nil {
		return Machine{}, err
	}
	if strconv.FormatInt(current.Droplet.ID, 10) != m.ID || current.Droplet.Name == "" {
		return Machine{}, errConflict
	}
	m = current.Droplet.machine()
	if m.noGuestAccess {
		return m, nil
	}
	seen := make(map[int64]bool, len(rows))
	for _, row := range rows {
		if row.ID <= 0 || seen[row.ID] || row.Type != "snapshot" {
			return Machine{}, fail("DigitalOcean returned an invalid Droplet snapshot list.")
		}
		seen[row.ID] = true
		m.Snapshots = append(m.Snapshots, Snapshot{ID: strconv.FormatInt(row.ID, 10), Name: row.Name, Created: row.Created})
	}
	if len(m.Actions) != 0 {
		m.Actions = append(m.Actions, "snapshot")
		if len(m.Snapshots) > 0 {
			m.Actions = append(m.Actions, "delete-snapshot")
			if m.State == "stopped" {
				m.Actions = append(m.Actions, "restore")
			}
		}
	}
	return m, nil
}

func (digitaloceanDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if _, ok := digitaloceanID(m.ID); !ok {
		return errInvalid
	}
	if m.noGuestAccess {
		return errConflict
	}
	if err := validateChange(m, change); err != nil {
		return err
	}
	url := digitaloceanAPI + "/droplets/" + m.ID
	body := make(map[string]any)
	switch change.Action {
	case "start":
		body["type"] = "power_on"
	case "shutdown":
		body["type"] = "shutdown"
	case "restart":
		body["type"] = "reboot"
	case "force-stop":
		body["type"] = "power_off"
	case "delete":
		return c.json(ctx, http.MethodDelete, url, nil, nil)
	case "resize":
		size, err := digitaloceanResize(ctx, c, m, change)
		if err != nil {
			return err
		}
		body["type"], body["size"], body["disk"] = "resize", size, false
	case "snapshot":
		body["type"], body["name"] = "snapshot", change.Snapshot
	case "restore", "delete-snapshot":
		image, ok := digitaloceanID(change.Snapshot)
		if !ok {
			return errInvalid
		}
		if change.Action == "delete-snapshot" {
			return c.json(ctx, http.MethodDelete, digitaloceanAPI+"/snapshots/"+change.Snapshot, nil, nil)
		}
		if m.State != "stopped" {
			return errConflict
		}
		body["type"], body["image"] = "restore", image
	default:
		return errUnsupported
	}
	var response struct{ Action struct{ Status string } }
	if err := c.json(ctx, http.MethodPost, url+"/actions", body, &response); err != nil {
		return err
	}
	if response.Action.Status != "in-progress" && response.Action.Status != "completed" {
		return fail("DigitalOcean did not confirm the action. Check the Droplet before retrying.")
	}
	return nil
}
