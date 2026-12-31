package vms

import (
	"context"
	"net/http"
	"strconv"
	"strings"
)

type hetznerImage struct {
	hetznerResource
	Description, Type, Status, Created, Architecture string
	CreatedFrom                                      hetznerResource `json:"created_from"`
	DiskSize                                         float64         `json:"disk_size"`
	Protection                                       struct{ Delete *bool }
	Deprecation                                      *struct{}
}

func (img hetznerImage) snapshotOf(id int64) bool {
	// bound_to is only supported for backups. A snapshot survives server
	// deletion and must be matched by its immutable source ID, not a name.
	return img.Type == "snapshot" && img.Status == "available" && img.CreatedFrom.ID == id
}

func (img hetznerImage) deletable() bool {
	return img.Protection.Delete != nil && !*img.Protection.Delete
}

func (hetznerDriver) detail(ctx context.Context, c cloudClient, selected Machine) (Machine, error) {
	id, ok := hetznerID(selected.ID)
	if !ok {
		return Machine{}, errInvalid
	}
	images, err := hetznerPages[hetznerImage](ctx, c, "/images?type=snapshot&status=available", "images")
	if err != nil {
		return Machine{}, err
	}
	var response struct{ Server hetznerServer }
	if err := c.json(ctx, http.MethodGet, hetznerAPI+"/servers/"+selected.ID, nil, &response); err != nil {
		return Machine{}, err
	}
	s := response.Server
	if s.ID != id || s.Name == "" {
		return Machine{}, errConflict
	}
	m := s.machine()
	deletable := false
	for _, img := range images {
		if !img.snapshotOf(id) {
			continue
		}
		snapshot := Snapshot{ID: strconv.FormatInt(img.ID, 10), Name: img.Description, Created: img.Created, NoDelete: !img.deletable()}
		if snapshot.Name == "" {
			snapshot.Name = "Snapshot " + snapshot.ID
		}
		m.Snapshots = append(m.Snapshots, snapshot)
		deletable = deletable || !snapshot.NoDelete
	}
	if len(m.Actions) == 0 {
		return m, nil
	}
	if s.canResize() {
		m.Note = strings.TrimSpace(m.Note + " Hetzner may start the server after resizing it.")
	}
	m.Actions = append(m.Actions, "snapshot")
	if deletable {
		m.Actions = append(m.Actions, "delete-snapshot")
	}
	if m.State == "stopped" && len(m.Snapshots) > 0 {
		if s.Protection.Rebuild != nil && !*s.Protection.Rebuild {
			m.Actions = append(m.Actions, "restore")
		} else {
			m.Note = strings.TrimSpace(m.Note + " Check rebuild protection in the Hetzner Console to restore a snapshot.")
		}
	}
	return m, nil
}

// This response deliberately omits root_password, including on rebuild.
type hetznerActionResult struct {
	Action struct{ Status string }
}

func (a hetznerActionResult) accepted() error {
	if a.Action.Status != "running" && a.Action.Status != "success" {
		return fail("Hetzner did not confirm the action. Check the server before retrying.")
	}
	return nil
}

func (hetznerDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	id, ok := hetznerID(m.ID)
	if !ok {
		return errInvalid
	}
	if err := validateChange(m, change); err != nil {
		return err
	}
	server := hetznerAPI + "/servers/" + m.ID
	var response hetznerActionResult
	var action string
	var body any
	switch change.Action {
	case "start":
		action = "poweron"
	case "shutdown":
		action = "shutdown"
	case "restart":
		action = "reboot"
	case "force-stop":
		action = "poweroff"
	case "delete":
		if err := c.json(ctx, http.MethodDelete, server, nil, &response); err != nil {
			return err
		}
		return response.accepted()
	case "resize":
		plan, err := hetznerResize(ctx, c, m, change)
		if err != nil {
			return err
		}
		action = "change_type"
		body = map[string]any{"server_type": plan, "upgrade_disk": false}
	case "snapshot":
		action = "create_image"
		body = map[string]string{"type": "snapshot", "description": change.Snapshot}
	case "restore", "delete-snapshot":
		image, ok := hetznerID(change.Snapshot)
		if !ok {
			return errInvalid
		}
		if change.Action == "delete-snapshot" {
			// Protection is per image, while the page exposes one action
			// for the whole server. Check the selected image individually.
			url := hetznerAPI + "/images/" + change.Snapshot
			var current struct{ Image hetznerImage }
			if err := c.json(ctx, http.MethodGet, url, nil, &current); err != nil {
				return err
			}
			if current.Image.ID != image || !current.Image.snapshotOf(id) {
				return errConflict
			}
			if !current.Image.deletable() {
				return fail("This snapshot is protected against deletion in Hetzner.")
			}
			return c.json(ctx, http.MethodDelete, url, nil, nil)
		}
		if m.State != "stopped" {
			return errConflict
		}
		action = "rebuild"
		body = map[string]string{"image": change.Snapshot}
	default:
		return errUnsupported
	}
	if err := c.json(ctx, http.MethodPost, server+"/actions/"+action, body, &response); err != nil {
		return err
	}
	return response.accepted()
}
