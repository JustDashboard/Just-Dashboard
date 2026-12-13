package api

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netx"
	"github.com/go-chi/chi/v5"
)

const networkApplyHeader = "X-JD-Network-Apply"

// Only operations with serialized netx undo coverage may opt into pending apply.
// Host firewall changes are enrolled through their own file snapshot and
// fixed recovery commands; DNS, namespaces and VPN have separate owners and
// are not.
func supportsPendingNetworkApply(path string) bool {
	path = strings.TrimSuffix(path, "/")
	switch path {
	case "/network/drift/repairs", "/firewall/rules", "/firewall/enabled", "/firewall/policy", "/firewall/reset", "/firewall/plans":
		return true
	}
	if strings.HasPrefix(path, "/firewall/rules/") {
		return true
	}
	// Egress group changes go through the journal; a simulation and the
	// automation switch change no route and are not enrolled.
	if strings.HasPrefix(path, "/network/egress/") && !strings.HasSuffix(path, "/simulate") && !strings.Contains(path, "/automation/") {
		return true
	}
	if path == "/network/egress" {
		return true
	}
	for _, prefix := range []string{"/network/links", "/network/native/profiles", "/network/routing/routes", "/network/routing/rules", "/network/forwarding", "/network/shaping", "/network/gateway/forwards", "/network/gateway/nat", "/network/protection/limits", "/network/protection/blocklists", "/network/protection/settings", "/network/protection/trusted", "/network/protection/exceptions"} {
		if path == prefix || strings.HasPrefix(path, prefix+"/") {
			return true
		}
	}
	return false
}

// pendingResponse keeps existing response bodies intact while attaching the
// journal identity after the handler's authenticated, guarded apply finishes.
type pendingResponse struct {
	header http.Header
	body   bytes.Buffer
	status int
}

func (w *pendingResponse) Header() http.Header { return w.header }
func (w *pendingResponse) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}
func (w *pendingResponse) Write(body []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.body.Write(body)
}

func (s *Server) pendingNetworkApply(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mode := r.Header.Get(networkApplyHeader)
		if mode == "" {
			next.ServeHTTP(w, r)
			return
		}
		if mode != "pending" || (r.Method != http.MethodPost && r.Method != http.MethodPut && r.Method != http.MethodDelete) || !supportsPendingNetworkApply(strings.TrimPrefix(r.URL.Path, "/api/v1")) {
			httpx.WriteError(w, r, httpx.BadRequest("Pending apply is supported only for native profile edits, selected drift repairs, host firewall changes, and managed link, routing, egress, shaping, gateway and kernel-setting mutations."))
			return
		}
		p := httpx.MustPrincipal(r)
		if p.Kind != "session" || p.SessionID == "" || p.UserID() <= 0 || !p.Can(auth.CapSystemAdmin) {
			httpx.WriteError(w, r, httpx.Err(http.StatusForbidden, "session_required", "Pending network apply requires an administrator's interactive session."))
			return
		}
		r = r.WithContext(netx.WithPendingConfirmation(r.Context(), p.UserID()))
		// The access boundary as it stood before the change, so the session
		// confirming it is shown which boundaries still hold.
		readCtx, cancel := timeoutCtx(r, 30*time.Second)
		before := s.accessBoundary(readCtx, r)
		cancel()
		response := &pendingResponse{header: make(http.Header)}
		next.ServeHTTP(response, r)
		if s.modules.network != nil {
			view, err := s.modules.network.ConfirmationStatus(r.Context(), p.UserID())
			if err == nil && view.Owned && view.Change != nil && view.Change.Phase == "awaiting_confirmation" {
				rememberBoundary(view.Change.ID, before)
				response.header.Set("X-JD-Network-Change", view.Change.ID)
				response.header.Set("X-JD-Network-Expires", view.Change.ExpiresAt.Format(time.RFC3339Nano))
			}
		}
		for name, values := range response.header {
			w.Header()[name] = values
		}
		if response.status == 0 {
			response.status = http.StatusOK
		}
		w.WriteHeader(response.status)
		_, _ = io.Copy(w, &response.body)
	})
}

func (s *Server) mountNetworkChangeRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(httpx.RequireSession)
		r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
		r.Method(http.MethodGet, "/changes/current", s.handle(s.handleNetworkChangeStatus))
		r.Method(http.MethodPost, "/changes/{id}/verify", s.handle(s.handleNetworkChangeVerify))
		r.Method(http.MethodPost, "/changes/{id}/confirm", s.handle(s.handleNetworkChangeConfirm))
		s.destructive(r, func(r chi.Router) {
			r.Method(http.MethodPost, "/changes/{id}/recover", s.handle(s.handleNetworkChangeRecover))
			r.Method(http.MethodPost, "/changes/{id}/cleanup", s.handle(s.handleNetworkChangeCleanup))
		})
	})
}

func (s *Server) handleNetworkChangeStatus(w http.ResponseWriter, r *http.Request) error {
	view, err := s.modules.network.ConfirmationStatus(r.Context(), httpx.MustPrincipal(r).UserID())
	if err != nil {
		return mapNetworkConfirmationError(err)
	}
	if view.Change != nil && !view.Owned && !view.Change.Settled() {
		view.Orphaned = !s.changeOwnerActive(r.Context())(view.Change.OwnerUserID)
	}
	httpx.JSON(w, http.StatusOK, view)
	return nil
}

// changeOwnerActive says whether the account that applied a change can still
// restore it: it exists, is not disabled, and its role may restore (the
// recover route is system.admin and destructive). One that cannot leaves the
// change to any administrator who may, or a degraded change would hold every
// later change until a reboot. A lookup that fails reads as active, so a
// database hiccup never hands somebody else's change over.
func (s *Server) changeOwnerActive(ctx context.Context) func(int64) bool {
	return func(owner int64) bool {
		if owner <= 0 {
			return false
		}
		u, err := s.Auth.UserByID(ctx, owner)
		if errors.Is(err, auth.ErrNotFound) {
			return false
		}
		if err != nil {
			return true
		}
		return !u.Disabled && u.Role.Can(auth.CapSystemAdmin) && u.Role.Can(auth.CapDestructive)
	}
}

func (s *Server) handleNetworkChangeVerify(w http.ResponseWriter, r *http.Request) error {
	p := httpx.MustPrincipal(r)
	id := chi.URLParam(r, "id")
	result, err := s.modules.network.VerifyReconnection(r.Context(), id, p.UserID(), p.SessionID, p.IP)
	httpx.SetAudit(r, "network.change.verify", id, nil)
	if err != nil {
		return mapNetworkConfirmationError(err)
	}
	ctx, cancel := timeoutCtx(r, 20*time.Second)
	defer cancel()
	w.Header().Set("Cache-Control", "no-store")
	httpx.JSON(w, http.StatusOK, struct {
		*netx.ReconnectionVerification
		Boundary *boundaryAfterVerify `json:"boundary"`
	}{result, s.boundaryAfter(ctx, r, id)})
	return nil
}

func (s *Server) handleNetworkChangeConfirm(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		Challenge string `json:"challenge"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	p := httpx.MustPrincipal(r)
	id := chi.URLParam(r, "id")
	result, err := s.modules.network.ConfirmChange(r.Context(), id, p.UserID(), p.SessionID, req.Challenge, p.IP)
	httpx.SetAudit(r, "network.change.confirm", id, nil)
	if err != nil {
		return mapNetworkConfirmationError(err)
	}
	httpx.JSON(w, http.StatusOK, result)
	return nil
}

func (s *Server) handleNetworkChangeRecover(w http.ResponseWriter, r *http.Request) error {
	id := chi.URLParam(r, "id")
	ctx, cancel := applyContext(r, 60*time.Second)
	defer cancel()
	user := httpx.MustPrincipal(r).UserID()
	result, owner, err := s.modules.network.RecoverChangeAs(ctx, id, user, s.changeOwnerActive(r.Context()))
	var detail map[string]any
	if result != nil && owner != user {
		// Somebody else's change, restored because that account can no
		// longer: the entry is this administrator's, and names whose it was.
		detail = map[string]any{"owner": owner, "ownerInactive": true}
	}
	httpx.SetAudit(r, "network.change.recover", id, detail)
	if err != nil {
		return mapNetworkConfirmationError(err)
	}
	httpx.JSON(w, http.StatusOK, result)
	return nil
}

func (s *Server) handleNetworkChangeCleanup(w http.ResponseWriter, r *http.Request) error {
	id := chi.URLParam(r, "id")
	ctx, cancel := applyContext(r, 60*time.Second)
	defer cancel()
	result, err := s.modules.network.CleanupOwnedChange(ctx, id, httpx.MustPrincipal(r).UserID())
	httpx.SetAudit(r, "network.change.cleanup", id, nil)
	if err != nil {
		return mapNetworkConfirmationError(err)
	}
	httpx.JSON(w, http.StatusOK, result)
	return nil
}

func mapNetworkConfirmationError(err error) error {
	var refusal *netx.ConfirmationError
	if errors.As(err, &refusal) {
		return httpx.Err(http.StatusConflict, "network_confirmation", refusal.Error())
	}
	return mapNetworkError(err)
}
