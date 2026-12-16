package api

import (
	"errors"
	"net/http"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/go-chi/chi/v5"
)

// An installation has no separate owner role. The first account is the
// bootstrap administrator (users.id is AUTOINCREMENT). Never transfer the
// right to approve to another administrator on rename, demotion or deletion.
func localScriptOwner(p *httpx.Principal) bool {
	return p.Kind == "session" && p.UserID() == 1 && p.Can(auth.CapSystemAdmin) && !p.HubSession && !p.Assistant
}

func scriptOwnerRequired() error {
	return httpx.Err(http.StatusForbidden, "script_owner_required", "sign in here as the original dashboard administrator to manage scripts")
}

func (s *Server) handleHubScripts(w http.ResponseWriter, r *http.Request) error {
	if !localScriptOwner(httpx.MustPrincipal(r)) {
		return scriptOwnerRequired()
	}
	serverID := r.URL.Query().Get("serverId")
	list, err := s.modules.hubLink.Scripts(r.Context(), serverID)
	if err != nil {
		return hubScriptError(err)
	}
	httpx.AuditRead(s.Audit, r, "hub.script.review", serverID)
	w.Header().Set("Cache-Control", "no-store")
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

func (s *Server) handleHubScriptChange(w http.ResponseWriter, r *http.Request) error {
	if !localScriptOwner(httpx.MustPrincipal(r)) {
		return scriptOwnerRequired()
	}
	var body struct {
		ServerID string `json:"serverId"`
		Revision string `json:"revision"`
		Approved *bool  `json:"approved"`
	}
	action := "hub.script.save"
	forget := r.Method == http.MethodDelete
	approve := false
	if forget {
		body.ServerID = r.URL.Query().Get("serverId")
		body.Revision = r.URL.Query().Get("revision")
		action = "hub.script.revoke"
	} else {
		if err := httpx.DecodeJSONWithin(r, &body, 1024); err != nil {
			return err
		}
		if body.Approved == nil {
			return httpx.BadRequest("approved must be true or false")
		}
		approve = *body.Approved
		if approve {
			action = "hub.script.approve"
		}
	}
	ref := hublink.ScriptRef{ID: chi.URLParam(r, "id"), Revision: body.Revision}
	if !ref.Valid() || body.ServerID == "" {
		return httpx.BadRequest("a script ID, revision and linked server are required")
	}
	httpx.SetAudit(r, action, ref.ID, map[string]any{"revision": ref.Revision, "serverId": body.ServerID})
	if err := s.modules.hubLink.SaveScript(r.Context(), body.ServerID, ref, approve, forget); err != nil {
		return hubScriptError(err)
	}
	httpx.NoContent(w)
	return nil
}

func hubScriptError(err error) error {
	switch {
	case errors.Is(err, hublink.ErrScriptChanged):
		return httpx.Err(http.StatusConflict, "script_changed", err.Error())
	case errors.Is(err, hublink.ErrScriptLink):
		return httpx.Err(http.StatusConflict, "script_link_changed", err.Error())
	case errors.Is(err, hublink.ErrScriptFiles):
		return httpx.Err(http.StatusConflict, "script_files", err.Error())
	default:
		return httpx.Internal(err)
	}
}
