package api

import (
	"encoding/json"
	"slices"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// auditNamesNetworkEvent is auditNames for a network's events, which a name
// alone cannot match: every entry about a network names it, so an attach
// pressed here would otherwise claim the joins compose made in the same
// minute, and a network made here every container that joined it since. The
// entry has to be the act the event is — a create for a create, a removal
// or a prune for a destroy — and, for a join or a leave, about the container
// the event moved.
func auditNamesNetworkEvent(entry *audit.Entry, ev *dockerx.Event) bool {
	target := strings.TrimSpace(entry.Target)
	names := target != "" && (target == ev.Name || target == ev.ID)
	switch ev.Action {
	case "create":
		return names && entry.Action == "docker.network.create"
	case "destroy":
		if entry.Action == "docker.network.prune" {
			return slices.Contains(networkAuditDetail(entry).Deleted, ev.Name)
		}
		return names && entry.Action == "docker.network.remove"
	case "connect", "disconnect":
		if !names || entry.Action != "docker.network."+ev.Action || ev.Container == "" {
			return false
		}
		moved := networkAuditDetail(entry).ContainerID
		return moved != "" && (moved == ev.Container ||
			(len(moved) >= 12 && strings.HasPrefix(ev.Container, moved)))
	default:
		return false
	}
}

// networkAuditDetail is what a network's audit entries record beside their
// target: the container an attach or a detach moved, by its full id, and the
// networks a prune removed, by name.
func networkAuditDetail(entry *audit.Entry) struct {
	ContainerID string   `json:"containerId"`
	Deleted     []string `json:"deleted"`
} {
	var detail struct {
		ContainerID string   `json:"containerId"`
		Deleted     []string `json:"deleted"`
	}
	_ = json.Unmarshal([]byte(entry.Detail), &detail)
	return detail
}
