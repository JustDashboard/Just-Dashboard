package vms

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"
)

type upcloudStorage struct {
	upcloudResource
	Access, Type, Created, Origin string
	Template                      string `json:"template_type"`
	Size                          int
	Servers                       struct{ Server []string }
	Backups                       struct{ Backup []string }
}

// UpCloud backs up a single storage device. Never present a partial backup
// of a multi-disk machine as a restorable VM snapshot.
func (s upcloudServer) singleDisk() string {
	id := ""
	for _, disk := range s.Storage.Disks {
		if disk.Type == "cdrom" && disk.Storage == "" {
			continue
		}
		if id != "" || disk.Type != "disk" || !upcloudUUID.MatchString(disk.Storage) || upcloudCount(disk.Size) == 0 {
			return ""
		}
		id = disk.Storage
	}
	return id
}

func upcloudReadStorage(ctx context.Context, c cloudClient, id, zone string) (upcloudStorage, error) {
	if !upcloudUUID.MatchString(id) {
		return upcloudStorage{}, errInvalid
	}
	var res struct{ Storage upcloudStorage }
	if err := c.json(ctx, http.MethodGet, upcloudAPI+"/storage/"+id, nil, &res); err != nil {
		return upcloudStorage{}, err
	}
	s := res.Storage
	if s.UUID != id || s.Access != "private" || s.Zone != zone || s.State != "online" {
		return upcloudStorage{}, errConflict
	}
	return s, nil
}

func upcloudSource(ctx context.Context, c cloudClient, m Machine, id string) (upcloudStorage, error) {
	disk, err := upcloudReadStorage(ctx, c, id, m.Project)
	if err != nil {
		return upcloudStorage{}, err
	}
	if disk.Type != "normal" || !slices.Equal(disk.Servers.Server, []string{m.ID}) ||
		disk.Size <= 0 || float64(disk.Size) != m.DiskGiB || disk.Backups.Backup == nil {
		return upcloudStorage{}, errConflict
	}
	return disk, nil
}

func upcloudBackups(ctx context.Context, c cloudClient, m *Machine, id string) error {
	disk, err := upcloudSource(ctx, c, *m, id)
	if err != nil {
		return err
	}
	wanted := make(map[string]bool, len(disk.Backups.Backup))
	for _, ref := range disk.Backups.Backup {
		if !upcloudUUID.MatchString(ref) || wanted[ref] || ref == id {
			return errConflict
		}
		wanted[ref] = true
	}
	var snapshots []Snapshot
	if len(wanted) > 0 {
		items, err := upcloudPages[upcloudStorage](ctx, c, "/storage/backup")
		if err != nil {
			return err
		}
		for _, b := range items {
			if !wanted[b.UUID] {
				continue
			}
			if b.Type != "backup" || b.Access != "private" || b.Zone != m.Project || b.Origin != id {
				return errConflict
			}
			delete(wanted, b.UUID)
			if b.State == "online" && b.Size == disk.Size {
				if _, err := time.Parse(time.RFC3339, b.Created); err != nil {
					return errConflict
				}
				snapshots = append(snapshots, Snapshot{ID: b.UUID, Name: b.Title, Created: b.Created})
			}
		}
		if len(wanted) != 0 {
			return errConflict
		}
	}
	m.Note = strings.TrimSpace(m.Note + " Snapshots are UpCloud backups of the single disk. Only ready backups of the same size are shown.")
	m.Actions = append(m.Actions, "snapshot")
	if len(snapshots) != 0 {
		m.Snapshots = snapshots
		m.Actions = append(m.Actions, "delete-snapshot")
		if m.State == "stopped" {
			m.Actions = append(m.Actions, "restore")
		}
	}
	return nil
}

func upcloudReviewedSource(ctx context.Context, c cloudClient, m Machine) (upcloudStorage, error) {
	s, err := upcloudReviewedServer(ctx, c, m)
	if err != nil {
		return upcloudStorage{}, err
	}
	id := s.singleDisk()
	if id == "" {
		return upcloudStorage{}, errConflict
	}
	return upcloudSource(ctx, c, m, id)
}

func upcloudChangeBackup(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if (m.State != "running" && m.State != "stopped") || (change.Action == "restore" && m.State != "stopped") {
		return errConflict
	}
	disk, err := upcloudReviewedSource(ctx, c, m)
	if err != nil {
		return err
	}
	if change.Action == "snapshot" {
		body := map[string]any{"storage": map[string]string{"title": change.Snapshot}}
		var res struct{ Storage upcloudStorage }
		if err := c.json(ctx, http.MethodPost, upcloudAPI+"/storage/"+disk.UUID+"/backup", body, &res); err != nil {
			return err
		}
		b := res.Storage
		if !upcloudUUID.MatchString(b.UUID) || b.UUID == disk.UUID || b.Origin != disk.UUID || b.Type != "backup" ||
			b.Zone != disk.Zone || b.Size != disk.Size || b.Title != change.Snapshot || b.Access != "private" ||
			slices.Contains(disk.Backups.Backup, b.UUID) || (b.State != "maintenance" && b.State != "backuping" && b.State != "online") {
			return fail("UpCloud did not confirm the backup. Check the disk before retrying.")
		}
		return nil
	}
	// Restore targets the backup's origin. Check the relationship from
	// both ends so neither an unattached disk nor a sibling can be changed.
	if !slices.Contains(disk.Backups.Backup, change.Snapshot) || change.Snapshot == disk.UUID {
		return errConflict
	}
	b, err := upcloudReadStorage(ctx, c, change.Snapshot, m.Project)
	if err != nil {
		return err
	}
	if b.Type != "backup" || b.Origin != disk.UUID || b.Size != disk.Size || b.Servers.Server == nil || len(b.Servers.Server) != 0 ||
		!slices.ContainsFunc(m.Snapshots, func(snapshot Snapshot) bool {
			return snapshot.ID == b.UUID && snapshot.Name == b.Title && snapshot.Created != "" && snapshot.Created == b.Created
		}) {
		return errConflict
	}
	base := upcloudAPI + "/storage/" + b.UUID
	if change.Action == "restore" {
		// UpCloud restores to the origin even after it has been detached.
		// Recheck both ends of the attachment after looking up the backup.
		latest, err := upcloudReviewedSource(ctx, c, m)
		if err != nil {
			return err
		}
		if latest.UUID != b.Origin || !slices.Contains(latest.Backups.Backup, b.UUID) {
			return errConflict
		}
		return c.json(ctx, http.MethodPost, base+"/restore", nil, nil)
	}
	if change.Action == "delete-snapshot" {
		return c.json(ctx, http.MethodDelete, base, nil, nil)
	}
	return errUnsupported
}
