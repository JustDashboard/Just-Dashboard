package api

import (
	"crypto/sha256"
	"encoding/base64"
	"net/http"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/vms"
	"github.com/go-chi/chi/v5"
)

// A server token, assistant or delegated hub sign-in must never acquire a
// person's external accounts just because it can read the server inventory.
func vmCloudOwner(p *httpx.Principal) int64 {
	if p.Kind == "session" && !p.HubSession && !p.Assistant && p.Can(auth.CapSystemAdmin) {
		return p.UserID()
	}
	return 0
}

func (s *Server) cloudView(r *http.Request) (vms.CloudView, error) {
	owner := vmCloudOwner(httpx.MustPrincipal(r))
	if owner <= 0 {
		return vms.CloudView{}, httpx.ErrForbidden
	}
	return s.modules.vmCloud.For(owner), nil
}

func (s *Server) vmService(r *http.Request, provider string) (virtualMachines, error) {
	if s.modules.vmCloud.Supports(provider) {
		return s.cloudView(r)
	}
	return s.modules.vms, nil
}

func (s *Server) mountCloudVMRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(httpx.RequireSession, httpx.RequireCapability(auth.CapSystemAdmin))
		r.Method(http.MethodGet, "/{provider}/choices", s.handle(s.handleVMChoices))
		r.With(httpx.RefuseHubSession).Method(http.MethodPut, "/{provider}/connection", s.handle(s.handleVMConnection))
		s.destructive(r, func(r chi.Router) {
			r.With(httpx.RefuseHubSession).Method(http.MethodDelete, "/{provider}/connection", s.handle(s.handleVMDisconnect))
		})
	})
}

func (s *Server) handleVMChoices(w http.ResponseWriter, r *http.Request) error {
	view, err := s.cloudView(r)
	if err != nil {
		return err
	}
	choices, err := view.Choices(r.Context(), chi.URLParam(r, "provider"))
	if err != nil {
		return vmError(err)
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.JSON(w, http.StatusOK, choices)
	return nil
}

// A first-time connection has no revision yet. Another tab might switch
// accounts while this form is open. Bind the draft to the original session
// without exposing a token or accepting an owner ID from the form.
func vmConnectionDraft(p *httpx.Principal) string {
	sum := sha256.Sum256([]byte("vm-connection-draft:" + p.SessionID))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (s *Server) handleVMConnection(w http.ResponseWriter, r *http.Request) error {
	name := chi.URLParam(r, "provider")
	httpx.SetAudit(r, "vm.connection.save", name, nil)
	view, err := s.cloudView(r)
	if err != nil {
		return err
	}
	var body struct {
		Draft       string               `json:"draft"`
		Credentials vms.CloudCredentials `json:"credentials"`
		Revision    string               `json:"revision"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 160<<10)
	// A generic decode error can quote fields from a pasted key file.
	if err := httpx.DecodeJSON(r, &body); err != nil {
		return httpx.BadRequest("Check the connection fields and their size.")
	}
	if body.Draft != vmConnectionDraft(httpx.MustPrincipal(r)) {
		return httpx.Err(http.StatusConflict, "vm_session_changed", "Your sign-in changed. Reload this page before connecting.")
	}
	if err := view.Save(r.Context(), name, body.Revision, body.Credentials); err != nil {
		return vmError(err)
	}
	httpx.NoContent(w)
	return nil
}

func (s *Server) handleVMDisconnect(w http.ResponseWriter, r *http.Request) error {
	name := chi.URLParam(r, "provider")
	httpx.SetAudit(r, "vm.connection.remove", name, nil)
	view, err := s.cloudView(r)
	if err != nil {
		return err
	}
	var body struct {
		Revision string `json:"revision"`
	}
	if err := httpx.DecodeJSON(r, &body); err != nil {
		return err
	}
	if err := view.Disconnect(r.Context(), name, body.Revision); err != nil {
		return vmError(err)
	}
	httpx.NoContent(w)
	return nil
}
