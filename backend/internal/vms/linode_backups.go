package vms

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"time"
)

type linodeBackup struct {
	ID                     int
	Label, Created, Status string
	Type, Region           string
	Available              bool
}

func linodeSnapshot(ctx context.Context, c cloudClient, m Machine, label string) error {
	// Detail still has a network lookup after reading backups. Recheck
	// the single slot immediately before a POST that can overwrite it.
	current := Machine{ID: m.ID}
	if err := linodeSnapshots(ctx, c, &current, false); err != nil {
		return err
	}
	if err := validateChange(current, Change{Action: "snapshot", Snapshot: label}); err != nil {
		return err
	}
	var reply linodeBackup
	if err := c.json(ctx, http.MethodPost, linodeInstances+"/"+m.ID+"/backups", map[string]string{"label": label}, &reply); err != nil {
		return err
	}
	if reply.ID > 0 && reply.Type == "snapshot" && reply.Label == label && (reply.Region == "" || reply.Region == m.Project) {
		switch reply.Status {
		case "pending", "running", "needsPostProcessing", "successful":
			return nil
		}
	}
	return fail("Linode did not confirm the requested snapshot. Check the backups in Cloud Manager before retrying.")
}

func linodeSnapshots(ctx context.Context, c cloudClient, m *Machine, available bool) error {
	var backups struct {
		Automatic []linodeBackup
		Snapshot  struct {
			Current    json.RawMessage
			InProgress json.RawMessage `json:"in_progress"`
		}
	}
	if err := c.json(ctx, http.MethodGet, linodeInstances+"/"+m.ID+"/backups", nil, &backups); err != nil {
		return err
	}
	// POST replaces the single existing snapshot. A missing property is
	// never evidence of an empty slot. Require two explicit nulls.
	slot := backups.Snapshot
	if backups.Automatic == nil || len(slot.Current) == 0 || len(slot.InProgress) == 0 {
		return fail("Linode returned an incomplete backup list. Check the snapshots in Cloud Manager.")
	}
	empty := string(slot.Current) == "null"
	busy := string(slot.InProgress) != "null"
	items := backups.Automatic
	if !empty {
		var current linodeBackup
		if json.Unmarshal(slot.Current, &current) != nil {
			return fail("Linode returned an unreadable snapshot. Check it in Cloud Manager.")
		}
		items = append(items, current)
	}
	seen := make(map[int]bool)
	for _, item := range items {
		if item.ID <= 0 || seen[item.ID] {
			return fail("Linode returned missing or ambiguous backup identifiers.")
		}
		seen[item.ID] = true
		switch item.Status {
		case "failed", "userAborted":
			continue
		case "successful":
			if !item.Available {
				continue
			}
		default:
			busy = true
			continue
		}
		id := strconv.Itoa(item.ID)
		name := item.Label
		if name == "" {
			name = "Backup " + id
		}
		created := item.Created
		if when, err := time.Parse("2006-01-02T15:04:05", created); err == nil {
			created = when.Format(time.RFC3339)
		}
		m.Snapshots = append(m.Snapshots, Snapshot{ID: id, Name: name, Created: created})
	}
	if busy {
		m.Note = "Linode has a backup in progress. Wait for it to finish before changing snapshots."
		return nil
	}
	if empty {
		m.Actions = append(m.Actions, "snapshot")
		m.Note = "Linode stores backups and snapshots unencrypted. Only one manual snapshot is available."
	} else {
		m.Note = "Linode stores one manual snapshot. Replace it in Cloud Manager."
	}
	if m.State == "stopped" && available && len(m.Snapshots) > 0 {
		m.Actions = append(m.Actions, "restore")
		m.Note += " Restoring replaces all disks and configuration profiles."
	}
	return nil
}
