package vms

import (
	"context"
	"net/http"
	"strings"
)

// An Instance snapshot covers one volume. A restore would require creating
// and swapping volumes, with no atomic in-place operation in either API.
func (s scalewayServer) snapshotVolume() (scalewayVolume, bool) {
	v := s.Volumes["0"]
	return v, s.State == "stopped" && s.Protected != nil && !*s.Protected && len(s.Volumes) == 1 &&
		len(s.Filesystems) == 0 && scalewayID(v.ID) && (v.Project == "" || v.Project == s.Project) &&
		(v.Zone == "" || v.Zone == s.Zone) && (v.State == "available" || (v.State == "" && v.Type == "sbs_volume")) &&
		(v.Type == "l_ssd" || v.Type == "sbs_volume")
}

type scalewaySnapshot struct {
	scalewayResource
	State, Status string
	Created       string              `json:"creation_date"`
	Base          struct{ ID string } `json:"base_volume"`
	Type          string              `json:"volume_type"`
	// Block Storage has its own resource schema and pagination.
	ProjectID  string              `json:"project_id"`
	Parent     struct{ ID string } `json:"parent_volume"`
	CreatedAt  string              `json:"created_at"`
	References []struct{}
	Public     *bool
}

func (v scalewayVolume) snapshots(c cloudClient) string {
	if v.Type == "sbs_volume" {
		return "/block/v1/zones/" + c.credentials["zone"] + "/snapshots"
	}
	return scalewayRoot(c) + "/snapshots"
}

func (s scalewaySnapshot) belongsTo(c cloudClient, v scalewayVolume) bool {
	if s.Zone != c.credentials["zone"] || !scalewayID(s.ID) || s.ID == v.ID {
		return false
	}
	if v.Type == "sbs_volume" {
		return s.ProjectID == c.credentials["project"] && s.Parent.ID == v.ID
	}
	return s.Project == c.credentials["project"] && s.Base.ID == v.ID && s.Type == v.Type
}

func (s scalewaySnapshot) privateBlockSnapshot() bool {
	return s.Status == "available" && s.Public != nil && !*s.Public && s.References != nil && len(s.References) == 0
}

func scalewaySnapshots(ctx context.Context, c cloudClient, m *Machine, v scalewayVolume) error {
	query := "?project=" + c.credentials["project"] + "&base_volume_id=" + v.ID
	if v.Type == "sbs_volume" {
		query = "?project_id=" + c.credentials["project"] + "&volume_id=" + v.ID + "&include_deleted=false"
	}
	rows, err := scalewayList[scalewaySnapshot](ctx, c, v.snapshots(c)+query, "snapshots")
	if err != nil {
		return err
	}
	var snaps []Snapshot
	for _, s := range rows {
		if !s.belongsTo(c, v) {
			return errConflict
		}
		created := s.Created
		if v.Type == "sbs_volume" {
			if !s.privateBlockSnapshot() {
				continue
			}
			created = s.CreatedAt
		} else if s.State != "available" {
			continue
		}
		snaps = append(snaps, Snapshot{ID: s.ID, Name: s.Name, Created: created})
	}
	m.Snapshots = snaps
	m.Actions = append(m.Actions, "snapshot")
	// Only Block Storage exposes references. A local snapshot may still
	// belong to an image, so leave its removal to the provider.
	if v.Type == "sbs_volume" && len(snaps) != 0 {
		m.Actions = append(m.Actions, "delete-snapshot")
	}
	m.Note = strings.TrimSpace(m.Note + " Snapshots cover the single disk. Restore from a snapshot in Scaleway.")
	return nil
}

func scalewayChangeSnapshot(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if m.State != "stopped" {
		return errConflict
	}
	server, err := scalewayRecheckServer(ctx, c, m)
	if err != nil {
		return err
	}
	v, ok := server.snapshotVolume()
	if !ok || float64(v.Size)/(1<<30) != m.DiskGiB {
		return errConflict
	}
	base := v.snapshots(c)
	var snapshot scalewaySnapshot
	if change.Action == "delete-snapshot" {
		if v.Type != "sbs_volume" || !scalewayID(change.Snapshot) {
			return errInvalid
		}
		url := base + "/" + change.Snapshot
		if _, err := scalewayCall(ctx, c, http.MethodGet, url, nil, &snapshot); err != nil {
			return err
		}
		if snapshot.ID != change.Snapshot || !snapshot.belongsTo(c, v) || !snapshot.privateBlockSnapshot() {
			return errConflict
		}
		if _, err := scalewayRecheckServer(ctx, c, m); err != nil {
			return err
		}
		_, err := scalewayCall(ctx, c, http.MethodDelete, url, nil, nil)
		return err
	}
	body := map[string]any{"volume_id": v.ID, "name": change.Snapshot}
	if v.Type == "sbs_volume" {
		body["project_id"], body["public"] = server.Project, false
		_, err = scalewayCall(ctx, c, http.MethodPost, base, body, &snapshot)
	} else {
		body["project"] = server.Project
		var res struct{ Snapshot scalewaySnapshot }
		_, err = scalewayCall(ctx, c, http.MethodPost, base, body, &res)
		snapshot = res.Snapshot
	}
	if err != nil {
		return err
	}
	accepted := snapshot.State == "snapshotting" || snapshot.State == "available"
	if v.Type == "sbs_volume" {
		accepted = snapshot.Public != nil && !*snapshot.Public && (snapshot.Status == "creating" || snapshot.Status == "available")
	}
	if !accepted || !snapshot.belongsTo(c, v) || snapshot.Name != change.Snapshot {
		return fail("Scaleway did not confirm the snapshot. Check the volume before retrying.")
	}
	return nil
}
