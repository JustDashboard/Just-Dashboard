package vms

import (
	"context"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

var (
	awsSnapshotID = regexp.MustCompile(`^snap-` + awsIDPart)
	awsAccountID  = regexp.MustCompile(`^[0-9]{12}$`)
)

// A snapshot is one recovery point in the dashboard. Never silently omit
// a data disk or let an instance-wide request pick up a newly attached disk.
type awsSnapshotSource struct {
	owner, instance, volume string
}

func (inst awsInstance) regional(region string) bool {
	zone, ok := strings.CutPrefix(inst.Zone, region)
	return ok && len(zone) == 1 && zone[0] >= 'a' && zone[0] <= 'z' && inst.Outpost == ""
}

func (inst awsInstance) snapshotSource(region string, volumes map[string]awsVolume) (awsSnapshotSource, bool) {
	var none awsSnapshotSource
	if !inst.regional(region) || !awsAccountID.MatchString(inst.Owner) || inst.Root != "ebs" ||
		inst.RootName == "" || len(inst.Devices) != 1 || len(volumes) != 1 {
		return none, false
	}
	d := inst.Devices[0]
	id := d.ID.only()
	v := volumes[id]
	// EC2 can report ownership on the block mapping or the volume. An
	// attachment alone does not prove that the account owns the volume.
	if !awsVolumeID.MatchString(id) || id != v.ID.only() || d.Name != inst.RootName ||
		d.State != "attached" || d.Managed || d.Resource != "" ||
		(len(d.Owner) == 0 && len(v.Owner) == 0) || (len(d.Owner) > 0 && d.Owner.only() != inst.Owner) ||
		(len(v.Owner) > 0 && v.Owner.only() != inst.Owner) || v.Zone != inst.Zone || v.State != "in-use" ||
		v.Managed || v.Multi || len(v.Attachments) != 1 {
		return none, false
	}
	a := v.Attachments[0]
	if a.Instance.only() != inst.ID || a.Volume.only() != id || a.Device != d.Name ||
		a.State != "attached" || a.Resource != "" || a.Service != "" {
		return none, false
	}
	return awsSnapshotSource{inst.Owner, inst.ID, id}, true
}

type awsSnapshot struct {
	ID          awsValues `xml:"snapshotId"`
	Volume      awsValues `xml:"volumeId"`
	Owner       awsValues `xml:"ownerId"`
	Description awsValues `xml:"description"`
	State       awsValues `xml:"status"`
	Created     awsValues `xml:"startTime"`
}

// The immutable description scopes snapshots to this instance even if
// somebody subsequently reattaches its disk to a different instance.
func (s awsSnapshotSource) prefix() string {
	return "Just Dashboard root snapshot for " + s.instance + " "
}

func (s awsSnapshotSource) check(row awsSnapshot) (Snapshot, bool) {
	id, created := row.ID.only(), row.Created.only()
	if !awsSnapshotID.MatchString(id) || row.Volume.only() != s.volume || row.Owner.only() != s.owner {
		return Snapshot{}, false
	}
	name, marked := strings.CutPrefix(row.Description.only(), s.prefix())
	if !marked || !validName(name) {
		return Snapshot{}, false
	}
	switch row.State.only() {
	case "completed", "pending":
		if _, err := time.Parse(time.RFC3339Nano, created); err != nil {
			return Snapshot{}, false
		}
	case "error", "recoverable", "recovering":
		// These records identify a snapshot but cannot be used as recovery
		// points. A failed operation can lack a creation time.
	default:
		return Snapshot{}, false
	}
	return Snapshot{ID: id, Name: name, Created: created}, true
}

type awsSnapshotList struct {
	completed []Snapshot
	pending   bool
	ids       map[string]bool
	inactive  map[string]bool
}

func (s awsSnapshotSource) read(ctx context.Context, c cloudClient, id string) (awsSnapshotList, error) {
	params := url.Values{
		"Owner.1":       {"self"},
		"Filter.1.Name": {"volume-id"}, "Filter.1.Value.1": {s.volume},
		"Filter.2.Name": {"description"}, "Filter.2.Value.1": {s.prefix() + "*"},
	}
	if id != "" {
		params.Set("Filter.3.Name", "snapshot-id")
		params.Set("Filter.3.Value.1", id)
	}
	rows, err := awsPages(ctx, c, "DescribeSnapshots", params, func(p awsResponse) *awsSet[awsSnapshot] { return p.Snapshots })
	if err != nil {
		return awsSnapshotList{}, err
	}
	list := awsSnapshotList{ids: make(map[string]bool), inactive: make(map[string]bool)}
	names := make(map[string]bool)
	for _, row := range rows {
		snap, ok := s.check(row)
		state := row.State.only()
		if !ok || list.ids[snap.ID] || (id != "" && (snap.ID != id || state != "completed")) {
			return awsSnapshotList{}, errConflict
		}
		list.ids[snap.ID] = true
		if state != "completed" && state != "pending" {
			// A previous failed or recycled snapshot can share a name with
			// a healthy one. Keep the healthy ID visible and independently usable.
			list.inactive[snap.Name] = true
			continue
		}
		if names[snap.Name] {
			return awsSnapshotList{}, errConflict
		}
		names[snap.Name] = true
		if state == "pending" {
			list.pending = true
		} else {
			list.completed = append(list.completed, snap)
		}
	}
	slices.SortFunc(list.completed, func(a, b Snapshot) int { return strings.Compare(b.Created, a.Created) })
	return list, nil
}

// Reading the EBS root does not depend on whether power controls are safe.
func (inst awsInstance) canInspectSnapshots() bool {
	return !inst.managed() && inst.Root == "ebs" && (inst.State == "running" || inst.State == "stopped")
}

func awsSnapshotDetail(ctx context.Context, c cloudClient, inst awsInstance, volumes map[string]awsVolume, m *Machine) string {
	if len(inst.Devices) > 1 {
		return "Use EC2 to snapshot instances with multiple EBS volumes."
	}
	source, ok := inst.snapshotSource(c.credentials["region"], volumes)
	if !ok {
		return "EC2 could not confirm a single, account-owned EBS root volume for snapshots."
	}
	list, err := source.read(ctx, c, "")
	if err != nil {
		return "Could not verify EBS snapshots. Check DescribeSnapshots access and the snapshots in EC2."
	}
	m.Snapshots = list.completed
	note := "Only completed dashboard snapshots of the current EBS root volume appear here. Restore them in EC2."
	if len(list.inactive) != 0 {
		note += " Check failed or recovering snapshots in EC2."
	}
	if list.pending {
		note += " An EBS snapshot is pending."
	} else if m.State == "stopped" {
		m.Actions = append(m.Actions, "snapshot")
	} else {
		note += " New snapshots require a stopped instance."
	}
	if len(list.completed) > 0 {
		m.Actions = append(m.Actions, "delete-snapshot")
	}
	return note
}

func awsCurrentRoot(ctx context.Context, c cloudClient, m Machine) (awsSnapshotSource, error) {
	inst, err := awsReadInstance(ctx, c, m.ID)
	if err != nil {
		return awsSnapshotSource{}, err
	}
	region := c.credentials["region"]
	current := inst.machine(region)
	if !inst.canInspectSnapshots() || current.State != m.State || (m.identity != "" && current.identity != m.identity) || len(m.Disks) != 1 ||
		len(current.Disks) != 1 || current.Disks[0].Name != m.Disks[0].Name {
		return awsSnapshotSource{}, errConflict
	}
	source, ok := inst.snapshotSource(region, awsVolumeSizes(ctx, c, &current, inst))
	if !ok {
		return awsSnapshotSource{}, errConflict
	}
	return source, nil
}

func awsChangeSnapshot(ctx context.Context, c cloudClient, m Machine, change Change) error {
	var id string
	if change.Action == "delete-snapshot" {
		id = change.Snapshot
		if !awsSnapshotID.MatchString(id) {
			return errInvalid
		}
	} else if m.State != "stopped" {
		return errConflict
	}
	source, err := awsCurrentRoot(ctx, c, m)
	if err != nil {
		return err
	}
	list, err := source.read(ctx, c, id)
	if err != nil {
		return err
	}
	m.Snapshots = list.completed
	if list.pending || validateChange(m, change) != nil {
		return errConflict
	}
	if id == "" && list.inactive[change.Snapshot] {
		return fail("An unavailable EBS snapshot already uses that name. Choose a different name.")
	}
	// The instance can restart or have its root replaced while EC2
	// paginates. Never redirect the operation to the replacement volume.
	latest, err := awsCurrentRoot(ctx, c, m)
	if err != nil {
		return err
	}
	if latest != source {
		return errConflict
	}
	if id != "" {
		page, err := awsQuery(ctx, c, "DeleteSnapshot", url.Values{"SnapshotId": {id}})
		if err != nil {
			return err
		}
		if !page.confirmed() {
			return fail("EC2 did not confirm deletion of the EBS snapshot. Refresh before retrying.")
		}
		return nil
	}
	page, err := awsQuery(ctx, c, "CreateSnapshot", url.Values{
		"VolumeId": {source.volume}, "Description": {source.prefix() + change.Snapshot},
		"TagSpecification.1.ResourceType": {"snapshot"},
		"TagSpecification.1.Tag.1.Key":    {"Name"},
		"TagSpecification.1.Tag.1.Value":  {change.Snapshot},
	})
	if err != nil {
		return err
	}
	snap, ok := source.check(page.awsSnapshot)
	state := page.State.only()
	if !ok || (state != "completed" && state != "pending") || page.NextToken != "" ||
		snap.Name != change.Snapshot || list.ids[snap.ID] {
		return fail("EC2 did not confirm a new snapshot of this root volume. Check EC2 before retrying.")
	}
	return nil
}
