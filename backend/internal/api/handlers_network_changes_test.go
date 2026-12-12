package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netx"
	"github.com/go-chi/chi/v5"
)

func confirmationRouter(t *testing.T, role auth.Role, kind string, userID int64) (*Server, chi.Router, string) {
	t.Helper()
	s := testServer(t)
	original := s.modules.network
	t.Cleanup(func() { s.modules.network = original })
	dir := t.TempDir()
	paths := netx.Paths{Dir: filepath.Join(dir, "network"), Sysctl: filepath.Join(dir, "sysctl"), Unit: filepath.Join(dir, "unit")}
	s.modules.network = netx.New(netx.Options{Paths: paths})
	if err := os.MkdirAll(paths.Dir, 0o700); err != nil {
		t.Fatal(err)
	}
	j := map[string]any{"id": "pending-one", "phase": "awaiting_confirmation", "generation": strings.Repeat("a", 64), "updatedAt": time.Now(), "watchdog": "armed", "runtime": "applied", "persistence": "written", "boot": "enabled", "ownerUserId": int64(7), "appliedAt": time.Now().Add(-time.Second), "expiresAt": time.Now().Add(time.Minute), "paths": paths, "files": []any{}, "commands": []any{}}
	b, _ := json.Marshal(j)
	if err := os.WriteFile(filepath.Join(paths.Dir, "change.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			p := &httpx.Principal{User: &auth.User{ID: userID, Username: "operator"}, Role: role, Kind: kind, SessionID: "authenticated-session", IP: "192.0.2.17"}
			next.ServeHTTP(w, req.WithContext(httpx.WithPrincipal(req.Context(), p)))
		})
	})
	r.Route("/network", func(r chi.Router) { s.mountNetworkChangeRoutes(r) })
	return s, r, paths.Dir
}

func TestNetworkConfirmationRoutesRequireAdminSession(t *testing.T) {
	for _, tc := range []struct {
		role auth.Role
		kind string
	}{{auth.RoleReadOnly, "session"}, {auth.RoleAdmin, "token"}} {
		_, router, _ := confirmationRouter(t, tc.role, tc.kind, 7)
		for _, path := range []string{"/network/changes/current", "/network/changes/pending-one/verify", "/network/changes/pending-one/confirm", "/network/changes/pending-one/recover"} {
			method := http.MethodPost
			if strings.HasSuffix(path, "current") {
				method = http.MethodGet
			}
			if response := gwDo(router, method, path, `{"challenge":"invalid"}`); response.Code != http.StatusForbidden {
				t.Fatalf("%s %s allowed %s/%s: %d %s", method, path, tc.role, tc.kind, response.Code, response.Body.String())
			}
		}
	}
}

func TestNetworkConfirmationRequiresReceivedFreshResponse(t *testing.T) {
	// The boundary is read here: never this machine's sshd, ss or Tailscale.
	boundaryHostForTest(t, "", nil)
	_, router, _ := confirmationRouter(t, auth.RoleAdmin, "session", 7)
	if response := gwDo(router, http.MethodPost, "/network/changes/pending-one/confirm", `{"challenge":"no-response"}`); response.Code != http.StatusConflict {
		t.Fatalf("confirmed without fresh response: %d %s", response.Code, response.Body.String())
	}
	verify := gwDo(router, http.MethodPost, "/network/changes/pending-one/verify", "")
	if verify.Code != http.StatusOK || verify.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("verification=%d %s", verify.Code, verify.Body.String())
	}
	var challenge struct {
		Challenge string `json:"challenge"`
	}
	if err := json.Unmarshal(verify.Body.Bytes(), &challenge); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(challenge)
	confirm := gwDo(router, http.MethodPost, "/network/changes/pending-one/confirm", string(body))
	if confirm.Code != http.StatusOK || !strings.Contains(confirm.Body.String(), `"phase":"confirmed"`) {
		t.Fatalf("confirmation=%d %s", confirm.Code, confirm.Body.String())
	}
	if response := gwDo(router, http.MethodPost, "/network/changes/pending-one/confirm", string(body)); response.Code != http.StatusConflict {
		t.Fatal("confirmation replay succeeded")
	}
}

func TestOtherAdministratorCannotVerifyPendingChange(t *testing.T) {
	_, router, _ := confirmationRouter(t, auth.RoleAdmin, "session", 8)
	if response := gwDo(router, http.MethodPost, "/network/changes/pending-one/verify", ""); response.Code != http.StatusConflict {
		t.Fatalf("different owner verified: %d %s", response.Code, response.Body.String())
	}
	if response := gwDo(router, http.MethodPost, "/network/changes/old-id/verify", ""); response.Code != http.StatusConflict {
		t.Fatalf("old timer ID verified: %d", response.Code)
	}
}

// A degraded change holds every later change until a restore succeeds. When
// the account that applied it is gone, disabled or no longer an
// administrator who may restore, any administrator who may restores it
// through the same route; while that account can, nobody else may. The
// journal is a selected repair with nothing in it, so its restore runs no
// host command.
func TestAChangeWhoseOwnerIsGoneIsRestoredByAnotherAdministrator(t *testing.T) {
	for _, tc := range []struct {
		name     string
		owner    func(t *testing.T, s *Server) int64
		orphaned bool
	}{
		{"owner deleted", func(*testing.T, *Server) int64 { return 4242 }, true},
		{"owner an administrator", func(t *testing.T, s *Server) int64 { return adminOwner(t, s, "owner-admin", auth.RoleAdmin, false) }, false},
		{"owner now limited", func(t *testing.T, s *Server) int64 { return adminOwner(t, s, "owner-limited", auth.RoleLimited, false) }, true},
		{"owner disabled", func(t *testing.T, s *Server) int64 { return adminOwner(t, s, "owner-disabled", auth.RoleAdmin, true) }, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, router, dir := confirmationRouter(t, auth.RoleAdmin, "session", 8)
			owner := tc.owner(t, s)
			j := map[string]any{"id": "pending-one", "phase": "degraded", "generation": strings.Repeat("a", 64), "updatedAt": time.Now(),
				"watchdog": "recovered", "runtime": "unknown", "persistence": "unknown", "boot": "not_applicable", "ownerUserId": owner,
				"selectedDriftRepair": true, "recoveryErrors": []string{"restore failed"},
				"files": []any{}, "commands": []any{}}
			// The paths confirmationRouter's journal was written with.
			var was struct{ Paths netx.Paths }
			current, _ := os.ReadFile(filepath.Join(dir, "change.json"))
			if err := json.Unmarshal(current, &was); err != nil {
				t.Fatal(err)
			}
			j["paths"] = was.Paths
			b, _ := json.Marshal(j)
			if err := os.WriteFile(filepath.Join(dir, "change.json"), b, 0o600); err != nil {
				t.Fatal(err)
			}
			view := gwDo(router, http.MethodGet, "/network/changes/current", "")
			if got := strings.Contains(view.Body.String(), `"orphaned":true`); view.Code != http.StatusOK || got != tc.orphaned {
				t.Fatalf("view: %d %s", view.Code, view.Body.String())
			}
			recovered := gwDo(router, http.MethodPost, "/network/changes/pending-one/recover", "")
			if tc.orphaned {
				if recovered.Code != http.StatusOK || !strings.Contains(recovered.Body.String(), `"phase":"recovered"`) {
					t.Fatalf("restore by another administrator: %d %s", recovered.Code, recovered.Body.String())
				}
				return
			}
			if recovered.Code != http.StatusConflict {
				t.Fatalf("restored an active owner's change: %d %s", recovered.Code, recovered.Body.String())
			}
		})
	}
}

func adminOwner(t *testing.T, s *Server, name string, role auth.Role, disabled bool) int64 {
	t.Helper()
	u, err := s.Auth.CreateUser(t.Context(), name, "Correct-Horse-Battery-9", role, false)
	if err != nil {
		t.Fatal(err)
	}
	if disabled {
		// Another administrator stays, as the last one may not be disabled.
		adminOwner(t, s, name+"-other", auth.RoleAdmin, false)
		if err := s.Auth.SetDisabled(t.Context(), u.ID, true); err != nil {
			t.Fatal(err)
		}
	}
	return u.ID
}

func TestPendingHeaderDoesNotEnrollUnsupportedNetworkOwners(t *testing.T) {
	s, _, _ := confirmationRouter(t, auth.RoleAdmin, "session", 7)
	for _, path := range []string{"/network/vpn/tailscale", "/network/dns", "/network/firewall/rules", "/network/namespaces", "/network/changes/pending-one/confirm", "/network/gateway/admission/repair"} {
		called := false
		handler := s.pendingNetworkApply(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true }))
		request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{}`))
		request.Header.Set(networkApplyHeader, "pending")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusBadRequest || called {
			t.Fatalf("unsupported owner enrolled: %s %d", path, response.Code)
		}
	}
}

// The verification a confirming session receives carries the access boundary
// as it is now, paired with the picture taken before the pending apply.
func TestVerificationComparesTheBoundaryWithItsBeforePicture(t *testing.T) {
	// The boundary is read here: never this machine's sshd, ss or Tailscale.
	boundaryHostForTest(t, "", nil)
	_, router, _ := confirmationRouter(t, auth.RoleAdmin, "session", 7)
	held := netsec.AccessBoundary{Checks: []netsec.BoundaryCheck{
		{ID: "ingress", State: netsec.BoundaryHeld}, {ID: "allowlist", State: netsec.BoundaryHeld},
		{ID: "tailnet", State: netsec.BoundaryHeld}, {ID: "ssh", State: netsec.BoundaryHeld},
		{ID: "previews", State: netsec.BoundaryHeld},
	}}
	rememberBoundary("pending-one", held)
	t.Cleanup(func() { pendingBoundaries.Delete("pending-one") })
	verify := gwDo(router, http.MethodPost, "/network/changes/pending-one/verify", "")
	var body struct {
		Challenge string `json:"challenge"`
		Boundary  struct {
			Before  bool                    `json:"before"`
			Checks  []netsec.BoundaryCheck  `json:"checks"`
			Changes []netsec.BoundaryChange `json:"changes"`
		} `json:"boundary"`
	}
	if err := json.Unmarshal(verify.Body.Bytes(), &body); err != nil || verify.Code != http.StatusOK {
		t.Fatalf("verify=%d %s %v", verify.Code, verify.Body.String(), err)
	}
	if body.Challenge == "" || !body.Boundary.Before || len(body.Boundary.Checks) != 5 || len(body.Boundary.Changes) != 5 {
		t.Fatalf("boundary=%+v", body.Boundary)
	}
	for _, change := range body.Boundary.Changes {
		if change.Before != netsec.BoundaryHeld || change.Lost != (change.After != netsec.BoundaryHeld) {
			t.Fatalf("change=%+v", change)
		}
	}
	pendingBoundaries.Delete("pending-one")
	again := gwDo(router, http.MethodPost, "/network/changes/pending-one/verify", "")
	if !strings.Contains(again.Body.String(), `"before":false`) {
		t.Fatalf("a missing before-picture was invented: %s", again.Body.String())
	}
}
