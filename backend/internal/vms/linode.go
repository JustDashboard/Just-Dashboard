package vms

import (
	"cmp"
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type linodeDriver struct{}

const (
	linodeAPI           = "https://api.linode.com/v4/"
	linodeInstances     = linodeAPI + "linode/instances"
	linodeBetaInstances = "https://api.linode.com/v4beta/linode/instances"
)

var linodeToken = regexp.MustCompile(`^[a-zA-Z0-9._~+/-]{1,512}={0,2}$`)

func (linodeDriver) info() Provider {
	return Provider{
		ID: "linode", Name: "Linode (Akamai)", Tool: "API", Cloud: true, Create: "cloud",
		Scope:    "Linodes in all regions",
		SetupURL: "https://techdocs.akamai.com/cloud-computing/docs/manage-personal-access-tokens",
		Fields: []CloudField{{Key: "token", Label: "Personal access token", Secret: true,
			Help: "Allow Linodes read access for inventory or read/write for changes. Creation also needs Account read access for profile SSH keys, backup charges and network settings."}},
	}
}

func (linodeDriver) validate(credentials CloudCredentials) error {
	if !linodeToken.MatchString(credentials["token"]) {
		return errInvalid
	}
	return nil
}

func linodeID(value string) (int, bool) {
	id, err := strconv.Atoi(value)
	return id, err == nil && id > 0 && strconv.Itoa(id) == value
}

func linodeList[T any](ctx context.Context, c cloudClient, path string) ([]T, error) {
	var all []T
	var pages, results int
	for n := 1; n <= 25; n++ {
		var page struct {
			Data           []T
			Page           int
			Pages, Results *int
		}
		endpoint := linodeAPI + path + "?page_size=200&page=" + strconv.Itoa(n)
		if path == "images" {
			// Anonymous requests list only public distribution images and
			// do not require access to the account's private images.
			data, err := c.send(ctx, http.MethodGet, endpoint, nil, nil)
			if err != nil {
				return nil, err
			}
			if json.Unmarshal(data, &page) != nil {
				return nil, fail("Linode did not return a readable image list.")
			}
		} else if err := c.json(ctx, http.MethodGet, endpoint, nil, &page); err != nil {
			return nil, err
		}
		if page.Page != n || page.Pages == nil || page.Results == nil || page.Data == nil {
			return nil, fail("Linode returned an incomplete page of results. Refresh and try again.")
		}
		if n == 1 {
			pages, results = *page.Pages, *page.Results
			if len(page.Data) == 0 && results == 0 && (pages == 0 || pages == 1) {
				return page.Data, nil
			}
			if pages > 25 || results > 5000 {
				return nil, fail("Linode returned more than 25 pages or 5,000 items.")
			}
		}
		if pages != *page.Pages || results != *page.Results || pages < n || len(page.Data) == 0 || len(page.Data) > 200 {
			break
		}
		all = append(all, page.Data...)
		if n == pages && len(all) == results {
			return all, nil
		}
		if n == pages || len(all) >= results {
			break
		}
	}
	return nil, fail("Linode did not return a complete, consistent list. Refresh and try again.")
}

type linodeInstance struct {
	ID                                 int
	Label, Region, Status, Image, Type string
	Created                            string
	IPv4                               []string
	IPv6                               string
	Specs                              struct{ VCPUs, Memory, Disk int }
	Backups                            struct{ Enabled, Available bool }
	Cluster                            int `json:"lke_cluster_id"`
	Locks                              []string
}

// Only v4beta returns locks. The absence of the array on v4, or an
// incomplete beta response, cannot establish that a Linode is unlocked.
func (v linodeInstance) unlocked() bool {
	return v.Locks != nil && len(v.Locks) == 0
}

func (v linodeInstance) machine() Machine {
	m := Machine{ID: strconv.Itoa(v.ID), Name: v.Label, Project: v.Region, State: "unknown",
		CPUs: v.Specs.VCPUs, MemoryMiB: v.Specs.Memory, DiskGiB: float64(v.Specs.Disk) / 1024, OS: strings.TrimPrefix(v.Image, "linode/"),
		identity: v.Created}
	m.dependencyRevision = cloudDependencyRevision(v.Type, v.Specs.Disk, v.Image, v.Backups.Enabled)
	if m.Name == "" {
		m.Name = m.ID
	}
	switch v.Status {
	case "running":
		m.State, m.Actions = "running", []string{"shutdown"}
	case "offline":
		m.State, m.Actions = "stopped", []string{"start"}
		if v.unlocked() {
			if simpleID.MatchString(v.Type) && m.CPUs > 0 && m.MemoryMiB > 0 && m.DiskGiB > 0 {
				m.Actions = append(m.Actions, "resize")
			}
			m.Actions = append(m.Actions, "delete")
		}
	case "billing_suspension":
		m.State = "suspended"
	case "stopped":
		// Only offline is an operator shutdown. Linode also has a
		// maintenance state called stopped that must never allow deletion.
		m.Note = "Linode reports a managed stop. Check Cloud Manager for maintenance."
	default:
		m.Note = "Linode is not ready for changes. Check the instance status in Cloud Manager."
	}
	if v.Cluster != 0 {
		m.Actions = nil
		m.noGuestAccess = true
		m.Note = "Manage this node through its Linode Kubernetes Engine cluster."
	}
	return m
}

func (linodeDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	items, err := linodeList[linodeInstance](ctx, c, "linode/instances")
	if err != nil {
		return nil, err
	}
	machines := make([]Machine, 0, len(items))
	seen := make(map[int]bool, len(items))
	for _, item := range items {
		if item.ID <= 0 || seen[item.ID] {
			return nil, fail("Linode returned missing or ambiguous instance identifiers.")
		}
		seen[item.ID] = true
		machines = append(machines, item.machine())
	}
	return machines, nil
}

type linodeDisk struct {
	ID                int
	Created, Status   string
	Label, Filesystem string
	Size              int
}

// Deletion removes every disk and a backup restore uses overwrite=true.
// A label and plan capacity alone cannot distinguish a replacement disk.
func linodeDiskRevision(disks []linodeDisk) string {
	ordered := slices.Clone(disks)
	slices.SortFunc(ordered, func(a, b linodeDisk) int { return cmp.Compare(a.ID, b.ID) })
	for i, d := range ordered {
		if d.ID <= 0 || d.Size <= 0 || (d.Status != "" && d.Status != "ready") || (i > 0 && d.ID == ordered[i-1].ID) {
			return ""
		}
	}
	return cloudDependencyRevision(ordered)
}

func linodeRead(ctx context.Context, c cloudClient, selected string, withLocks bool) (linodeInstance, error) {
	id, ok := linodeID(selected)
	if !ok {
		return linodeInstance{}, errInvalid
	}
	base := linodeInstances
	if withLocks {
		base = linodeBetaInstances
	}
	var v linodeInstance
	if err := c.json(ctx, http.MethodGet, base+"/"+selected, nil, &v); err != nil {
		return linodeInstance{}, err
	}
	if v.ID != id {
		return linodeInstance{}, errConflict
	}
	return v, nil
}

func (linodeDriver) detail(ctx context.Context, c cloudClient, m Machine) (Machine, error) {
	withLocks := m.State == "stopped"
	v, err := linodeRead(ctx, c, m.ID, withLocks)
	// The beta endpoint can be unavailable independently of v4. Retain
	// inspection and power controls, without granting destructive actions.
	if withLocks && err != nil && err != errConflict && err != errInvalid && ctx.Err() == nil {
		v, err = linodeRead(ctx, c, m.ID, false)
		v.Locks = nil
	}
	if err != nil {
		return Machine{}, err
	}
	m = v.machine()
	if len(m.Actions) == 0 {
		return m, nil
	}
	disks, err := linodeList[linodeDisk](ctx, c, "linode/instances/"+m.ID+"/disks")
	if err != nil {
		return Machine{}, err
	}
	for _, disk := range disks {
		m.Disks = append(m.Disks, Disk{Name: disk.Label, Format: disk.Filesystem, SizeGiB: float64(disk.Size) / 1024})
	}
	diskRevision := linodeDiskRevision(disks)
	if diskRevision == "" {
		m.Actions = slices.DeleteFunc(m.Actions, func(action string) bool { return action == "delete" })
		m.Note = "Linode could not confirm the identity and readiness of every disk. Check them in Cloud Manager before restoring or deleting."
	} else {
		m.dependencyRevision += "." + diskRevision
	}
	if v.Backups.Enabled {
		if err := linodeSnapshots(ctx, c, &m, v.Backups.Available && v.unlocked() && diskRevision != ""); err != nil {
			return Machine{}, err
		}
	}
	if m.State == "stopped" && !v.unlocked() {
		m.Note = strings.TrimSpace(m.Note + " Check resource locks in Cloud Manager before deleting, restoring or resizing this Linode.")
	}
	v.networks(ctx, c, &m)
	return m, nil
}

// Never carry a pre-pagination power or protection check past the disk,
// backup, network or plan lookups. Only an explicit offline state is safe.
func linodeCheckStopped(ctx context.Context, c cloudClient, m Machine, action string) (linodeInstance, error) {
	instanceRevision, diskRevision, _ := strings.Cut(m.dependencyRevision, ".")
	if action == "delete" || action == "restore" {
		if diskRevision == "" {
			return linodeInstance{}, errConflict
		}
		disks, err := linodeList[linodeDisk](ctx, c, "linode/instances/"+m.ID+"/disks")
		if err != nil {
			return linodeInstance{}, err
		}
		if linodeDiskRevision(disks) != diskRevision {
			return linodeInstance{}, errConflict
		}
	}
	v, err := linodeRead(ctx, c, m.ID, true)
	if err != nil {
		return linodeInstance{}, err
	}
	fresh := v.machine()
	if fresh.State != "stopped" || !v.unlocked() || v.Cluster != 0 || fresh.identity != m.identity ||
		fresh.Name != m.Name || fresh.Project != m.Project || fresh.CPUs != m.CPUs ||
		fresh.MemoryMiB != m.MemoryMiB || fresh.dependencyRevision != instanceRevision ||
		(action == "restore" && (!v.Backups.Enabled || !v.Backups.Available)) {
		return linodeInstance{}, errConflict
	}
	return v, nil
}

func (linodeDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	id, ok := linodeID(m.ID)
	if !ok {
		return errInvalid
	}
	if err := validateChange(m, change); err != nil {
		return err
	}
	base := linodeInstances + "/" + m.ID
	switch change.Action {
	case "start":
		if m.State != "stopped" {
			return errConflict
		}
		return c.json(ctx, http.MethodPost, base+"/boot", struct{}{}, nil)
	case "shutdown":
		if m.State != "running" {
			return errConflict
		}
		return c.json(ctx, http.MethodPost, base+"/shutdown", nil, nil)
	case "delete":
		if _, err := linodeCheckStopped(ctx, c, m, change.Action); err != nil {
			return err
		}
		return c.json(ctx, http.MethodDelete, base, nil, nil)
	case "resize":
		if m.State != "stopped" {
			return errConflict
		}
		return linodeResize(ctx, c, m, change)
	case "snapshot":
		return linodeSnapshot(ctx, c, m, change.Snapshot)
	case "restore":
		if _, valid := linodeID(change.Snapshot); !valid {
			return errInvalid
		}
		if m.State != "stopped" {
			return errConflict
		}
		if _, err := linodeCheckStopped(ctx, c, m, change.Action); err != nil {
			return err
		}
		var reply map[string]json.RawMessage
		if err := c.json(ctx, http.MethodPost, base+"/backups/"+change.Snapshot+"/restore",
			map[string]any{"linode_id": id, "overwrite": true}, &reply); err != nil {
			return err
		}
		// Linode returns an empty JSON object on an accepted restore.
		if len(reply) != 0 {
			return fail("Linode did not confirm the requested restore. Check the instance in Cloud Manager before retrying.")
		}
		return nil
	default:
		return errUnsupported
	}
}
