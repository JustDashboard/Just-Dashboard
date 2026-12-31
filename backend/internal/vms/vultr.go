package vms

import (
	"context"
	"encoding/json"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

type vultrDriver struct{}

const vultrAPI = "https://api.vultr.com/v2/"

var (
	vultrUUID   = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	vultrToken  = regexp.MustCompile(`^[a-zA-Z0-9._~+/-]{1,512}={0,2}$`)
	vultrCursor = regexp.MustCompile(`^[a-zA-Z0-9_+/-]{1,1000}={0,2}$`)
)

func (vultrDriver) info() Provider {
	return Provider{
		ID: "vultr", Name: "Vultr", Tool: "API", Cloud: true, Create: "cloud",
		Scope:    "Cloud Compute instances in all regions",
		SetupURL: "https://docs.vultr.com/platform/api/enable-user-api-access",
		Fields: []CloudField{{Key: "token", Label: "API key", Secret: true,
			Help: "Allow this server’s outbound IP address in Vultr’s API access list. Creation needs permission to list and read SSH keys."}},
	}
}

func (vultrDriver) validate(credentials CloudCredentials) error {
	if !vultrToken.MatchString(credentials["token"]) {
		return errInvalid
	}
	return nil
}

// Vultr names the array after the resource. links.next is an opaque cursor,
// never a destination. A missing page must not look like an empty account.
func vultrList[T any](ctx context.Context, c cloudClient, resource, instance string) ([]T, error) {
	if resource == "backups" && !vultrUUID.MatchString(instance) {
		return nil, errInvalid
	}
	var all []T
	total := -1
	key := strings.ReplaceAll(resource, "-", "_")
	cursor := ""
	seen := make(map[string]bool)
	for range 25 {
		endpoint := vultrAPI + resource + "?per_page=200"
		if instance != "" {
			endpoint += "&instance_id=" + url.QueryEscape(instance)
		}
		if cursor != "" {
			endpoint += "&cursor=" + url.QueryEscape(cursor)
		}
		var page map[string]json.RawMessage
		if err := c.json(ctx, http.MethodGet, endpoint, nil, &page); err != nil {
			return nil, err
		}
		var items []T
		var meta struct {
			Total *int
			Links struct{ Next *string }
		}
		if json.Unmarshal(page["meta"], &meta) != nil || meta.Total == nil || meta.Links.Next == nil ||
			json.Unmarshal(page[key], &items) != nil || items == nil {
			return nil, fail("Vultr returned an incomplete page of results. Refresh and try again.")
		}
		if total == -1 {
			total = *meta.Total
		}
		if *meta.Total != total || total < 0 || total > 5000 || len(items) > 200 || len(all)+len(items) > total {
			return nil, fail("Vultr’s result count changed or exceeded the limit of 5,000 items.")
		}
		all = append(all, items...)
		cursor = *meta.Links.Next
		if cursor == "" && len(all) == total {
			return all, nil
		}
		if len(items) == 0 || len(all) == total || !vultrCursor.MatchString(cursor) || seen[cursor] {
			break
		}
		seen[cursor] = true
	}
	return nil, fail("Vultr did not return all pages of results. Refresh and try again.")
}

type vultrInstance struct {
	ID, Label, Hostname, Region, OS, Status string
	Plan                                    string
	Created                                 string `json:"date_created"`
	Power                                   string `json:"power_status"`
	Server                                  string `json:"server_status"`
	Cluster                                 string `json:"vke_cluster_id"`
	Preempted                               bool
	CPUs                                    int `json:"vcpu_count"`
	RAM, Disk                               int
	IPv4                                    string `json:"main_ip"`
	IPv6                                    string `json:"v6_main_ip"`
	Internal                                string `json:"internal_ip"`
	VPCs                                    []struct{ ID, Subnet string }
	Features                                []string
}

func (v vultrInstance) machine(detail bool) Machine {
	m := Machine{ID: v.ID, Name: v.Label, Project: v.Region, State: "unknown",
		CPUs: v.CPUs, MemoryMiB: v.RAM, DiskGiB: float64(v.Disk), OS: v.OS, identity: v.Created}
	m.dependencyRevision = cloudDependencyRevision(v.Plan, v.Disk, v.OS, slices.Contains(v.Features, "auto_backups"))
	if m.Name == "" {
		m.Name = v.Hostname
	}
	if m.Name == "" {
		m.Name = v.ID
	}
	switch {
	case v.Status == "suspended":
		m.State = "suspended"
	case v.Status != "active" || v.Preempted || (v.Server != "ok" && v.Server != "none"):
		m.Note = "Vultr is not ready for changes. Check the instance status in Vultr."
	case v.Power == "running":
		// The Compute API's reboot is a hard reset.
		m.State, m.Actions = "running", []string{"shutdown", "snapshot"}
	case v.Power == "stopped":
		m.State, m.Actions = "stopped", []string{"start", "snapshot", "resize", "delete"}
	}
	if v.Cluster != "" {
		m.Actions = nil
		m.noGuestAccess = true
		m.Note = "Manage this node through its Vultr Kubernetes Engine cluster."
	}
	if detail && m.Note == "" {
		// Account snapshots do not identify their source instance. Never
		// let a description or a previous deployment select a restore.
		m.Note = "Manage manual snapshots in Vultr. Stopped instances continue to incur charges."
	}
	if detail && v.Disk > 0 {
		m.Disks = []Disk{{Name: "Instance storage", SizeGiB: m.DiskGiB}}
	}
	primary := Network{Name: "Primary"}
	for _, value := range []string{v.IPv4, v.IPv6} {
		ip, err := netip.ParseAddr(value)
		if err == nil && !ip.Unmap().IsPrivate() {
			addCloudNICAddress(&m, &primary, value, true)
		}
	}
	if !detail {
		return m
	}
	if len(primary.Addresses) != 0 {
		m.Networks = append(m.Networks, primary)
	}
	// Even a globally routable address on a private NIC is display-only.
	if len(v.VPCs) == 0 {
		n := Network{Name: "Private"}
		addCloudNICAddress(&m, &n, v.Internal, false)
		if len(n.Addresses) > 0 {
			m.Networks = append(m.Networks, n)
		}
	}
	for _, vpc := range v.VPCs {
		if len(m.Networks) >= 256 {
			break
		}
		n := Network{Name: "VPC", Network: vpc.ID}
		addCloudNICAddress(&m, &n, vpc.Subnet, false)
		if len(n.Addresses) > 0 {
			m.Networks = append(m.Networks, n)
		}
	}
	return m
}

func (vultrDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	items, err := vultrList[vultrInstance](ctx, c, "instances", "")
	if err != nil {
		return nil, err
	}
	machines := make([]Machine, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, item := range items {
		if !vultrUUID.MatchString(item.ID) || seen[item.ID] {
			return nil, fail("Vultr returned missing or ambiguous instance identifiers.")
		}
		seen[item.ID] = true
		machines = append(machines, item.machine(false))
	}
	return machines, nil
}

type vultrBackup struct {
	ID, Description, Status string
	InstanceID              string `json:"instance_id"`
	Created                 string `json:"date_created"`
}

func vultrRead(ctx context.Context, c cloudClient, id string) (vultrInstance, error) {
	if !vultrUUID.MatchString(id) {
		return vultrInstance{}, errInvalid
	}
	var response struct{ Instance vultrInstance }
	if err := c.json(ctx, http.MethodGet, vultrAPI+"instances/"+id, nil, &response); err != nil {
		return vultrInstance{}, err
	}
	if response.Instance.ID != id {
		return vultrInstance{}, errConflict
	}
	return response.Instance, nil
}

func (vultrDriver) detail(ctx context.Context, c cloudClient, m Machine) (Machine, error) {
	v, err := vultrRead(ctx, c, m.ID)
	if err != nil {
		return Machine{}, err
	}
	m = v.machine(true)
	if len(m.Actions) == 0 || !slices.Contains(v.Features, "auto_backups") {
		return m, nil
	}
	// Automatic backups, unlike manual snapshots, have a documented
	// instance filter. Keep it on every page and offer only complete ones.
	backups, err := vultrList[vultrBackup](ctx, c, "backups", m.ID)
	if err != nil {
		return Machine{}, err
	}
	seen := make(map[string]bool, len(backups))
	for _, b := range backups {
		if !vultrUUID.MatchString(b.ID) || seen[b.ID] || (b.InstanceID != "" && b.InstanceID != m.ID) {
			return Machine{}, fail("Vultr returned ambiguous backup identifiers.")
		}
		seen[b.ID] = true
		if b.Status == "complete" {
			name := "Automatic backup"
			if b.Description != "" {
				name += " · " + b.Description
			}
			m.Snapshots = append(m.Snapshots, Snapshot{ID: b.ID, Name: name, Created: b.Created})
		}
	}
	if m.State == "stopped" && len(m.Snapshots) > 0 {
		m.Actions = append(m.Actions, "restore")
	}
	return m, nil
}

// A backup or plan lookup can outlast the shutdown the operator reviewed.
// Recheck the instance itself as the last read before a stopped-only write.
func vultrCheckStopped(ctx context.Context, c cloudClient, m Machine, action string) error {
	v, err := vultrRead(ctx, c, m.ID)
	if err != nil {
		return err
	}
	fresh := v.machine(false)
	if fresh.State != "stopped" || len(fresh.Actions) == 0 || fresh.identity != m.identity ||
		fresh.Name != m.Name || fresh.Project != m.Project || fresh.CPUs != m.CPUs ||
		fresh.MemoryMiB != m.MemoryMiB || fresh.dependencyRevision != m.dependencyRevision {
		return errConflict
	}
	if action == "restore" && !slices.Contains(v.Features, "auto_backups") {
		return errConflict
	}
	return nil
}

func (vultrDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if !vultrUUID.MatchString(m.ID) {
		return errInvalid
	}
	if err := validateChange(m, change); err != nil {
		return err
	}
	base := vultrAPI + "instances/" + m.ID
	switch change.Action {
	case "start":
		if m.State != "stopped" {
			return errConflict
		}
		return c.json(ctx, http.MethodPost, base+"/start", nil, nil)
	case "shutdown":
		if m.State != "running" {
			return errConflict
		}
		return c.json(ctx, http.MethodPost, base+"/halt", nil, nil)
	case "delete":
		if err := vultrCheckStopped(ctx, c, m, change.Action); err != nil {
			return err
		}
		return c.json(ctx, http.MethodDelete, base, nil, nil)
	case "snapshot":
		if m.State != "running" && m.State != "stopped" {
			return errInvalid
		}
		var reply struct{ Snapshot vultrBackup }
		if err := c.json(ctx, http.MethodPost, vultrAPI+"snapshots",
			map[string]string{"instance_id": m.ID, "description": change.Snapshot}, &reply); err != nil {
			return err
		}
		s := reply.Snapshot
		if !vultrUUID.MatchString(s.ID) || s.Description != change.Snapshot || (s.InstanceID != "" && s.InstanceID != m.ID) ||
			(s.Status != "pending" && s.Status != "complete") {
			return fail("Vultr did not confirm the requested snapshot. Check your snapshots in Vultr before retrying.")
		}
		return nil
	case "restore":
		if !vultrUUID.MatchString(change.Snapshot) {
			return errInvalid
		}
		if m.State != "stopped" {
			return errConflict
		}
		if err := vultrCheckStopped(ctx, c, m, change.Action); err != nil {
			return err
		}
		var reply struct {
			Status struct {
				Type   string `json:"restore_type"`
				ID     string `json:"restore_id"`
				Status string
			}
		}
		if err := c.json(ctx, http.MethodPost, base+"/restore", map[string]string{"backup_id": change.Snapshot}, &reply); err != nil {
			return err
		}
		if reply.Status.Type != "backup_id" || reply.Status.ID != change.Snapshot || reply.Status.Status != "inprogress" {
			return fail("Vultr did not confirm the requested backup restore. Check the instance in Vultr before retrying.")
		}
		return nil
	case "resize":
		if m.State != "stopped" {
			return errConflict
		}
		return vultrResize(ctx, c, base, m, change)
	default:
		return errUnsupported
	}
}
