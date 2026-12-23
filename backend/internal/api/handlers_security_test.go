package api

import (
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/Wayy01/Just-Dashboard/backend/internal/updates"
	"github.com/pquerna/otp/totp"
)

// These drive the new security and proxy routes through the whole chain — the
// allowlist, the rate limiters, authentication, the capability check and the
// handler — with a real signed-in admin.
//
// Unit tests cover what each rule decides; this covers the part they cannot,
// which is whether the route is mounted where it was meant to be and whether
// the handler survives a host that has none of the tools it reports on. That
// second case is not an edge case: it is every developer machine, and it is
// the one where a nil module or an unchecked error takes the page down.

// signIn creates an admin, completes the second factor and returns a cookie
// header for an authenticated session.
func signIn(t *testing.T, s *Server) string {
	return signInAs(t, s, "tester", auth.RoleAdmin)
}

// signInAs is the same for any role, so the capability tests can hold a
// readonly session next to an admin one.
func signInAs(t *testing.T, s *Server, username string, role auth.Role) string {
	t.Helper()
	ctx := t.Context()
	user, err := s.Auth.CreateUser(ctx, username, "Correct-Horse-Battery-9", role, false)
	if err != nil {
		t.Fatal(err)
	}
	login, err := s.Auth.Login(ctx, username, "Correct-Horse-Battery-9", "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}
	secret, err := s.Auth.BeginTOTPEnrollment(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	code, err := totp.GenerateCode(secret.Secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Auth.ConfirmTOTPEnrollmentForSession(ctx, user.ID, login.SessionID, code); err != nil {
		t.Fatal(err)
	}
	return httpx.SessionCookie + "=" + login.Token
}

type client struct {
	t      *testing.T
	h      http.Handler
	cookie string
}

func (c *client) do(method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	c.t.Helper()
	var reader *strings.Reader
	if body == "" {
		reader = strings.NewReader("")
	} else {
		reader = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, path, reader)
	req.RemoteAddr = "127.0.0.1:5555"
	req.Header.Set("Cookie", c.cookie)
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set(httpx.CSRFHeader, "1")
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, req)
	return w
}

func newClient(t *testing.T) (*client, *Server) {
	t.Helper()
	s := testServer(t)
	return &client{t: t, h: s.Routes(), cookie: signIn(t, s)}, s
}

// Every new read route answers, on a host with no ufw, no fail2ban and no
// nginx. A module that is simply absent must produce information, not a 500.
func TestSecurityReadRoutesSurviveABareHost(t *testing.T) {
	c, _ := newClient(t)
	bareHostForTest(t)
	for _, path := range []string{
		"/api/v1/security/services",
		"/api/v1/firewall/",
		"/api/v1/firewall/apps",
		"/api/v1/connections",
		"/api/v1/network",
		"/api/v1/ssh/config",
		"/api/v1/ssh-sessions",
		"/api/v1/ssh-sessions/",
		"/api/v1/fail2ban/",
		"/api/v1/proxy/streams/",
		"/api/v1/proxy/auth-files/",
		"/api/v1/certificates/dns-providers",
	} {
		t.Run(path, func(t *testing.T) {
			w := c.do(http.MethodGet, path, "", nil)
			if w.Code != http.StatusOK {
				t.Fatalf("got %d: %s", w.Code, strings.TrimSpace(w.Body.String()))
			}
			var any any
			if err := json.Unmarshal(w.Body.Bytes(), &any); err != nil {
				t.Fatalf("body is not JSON: %v", err)
			}
		})
	}
}

// The catalogue is the server's list, and the rule form reads it rather than
// keeping a second copy that would drift from the one the audit uses.
func TestServiceCatalogueIsServed(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodGet, "/api/v1/security/services", "", nil)
	var presets []netsec.ServicePreset
	if err := json.Unmarshal(w.Body.Bytes(), &presets); err != nil {
		t.Fatal(err)
	}
	if len(presets) < 10 {
		t.Fatalf("only %d presets", len(presets))
	}
	for _, p := range presets {
		if p.Key == "redis" && p.Danger == "" {
			t.Error("Redis is in the catalogue with no warning")
		}
	}
}

// Probes are validated before anything runs, so a target that is not a
// hostname never reaches a command line.
func TestNetworkProbeRejectsABadTarget(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodPost, "/api/v1/network/probe",
		`{"tool":"ping","target":"-i 1 example.com"}`, nil)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodPost, "/api/v1/network/probe", `{"tool":"exploit","target":"example.com"}`, nil)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("unknown tool accepted: %d", w.Code)
	}
}

// The extended tools ride the same route: host-local ones answer without a
// target, a bad option is refused before anything runs, and a refused port
// comes back as a result rather than an error.
func TestNetworkProbeExtendedTools(t *testing.T) {
	c, _ := newClient(t)
	for _, tool := range []string{"listeners", "egress", "neigh"} {
		w := c.do(http.MethodPost, "/api/v1/network/probe",
			`{"tool":"`+tool+`","target":""}`, nil)
		if w.Code != http.StatusOK {
			t.Fatalf("%s: got %d: %s", tool, w.Code, w.Body.String())
		}
		var res netsec.ProbeResult
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
			t.Fatal(err)
		}
		if res.Tool != tool {
			t.Errorf("%s: answered as %q", tool, res.Tool)
		}
	}
	// A closed loopback port refuses fast: the banner tool's failure path,
	// through the whole chain.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	w := c.do(http.MethodPost, "/api/v1/network/probe",
		`{"tool":"banner","target":"127.0.0.1","port":`+strconv.Itoa(closedPort)+`}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("banner: got %d: %s", w.Code, w.Body.String())
	}
	var res netsec.ProbeResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.OK {
		t.Errorf("banner against a closed port reported ok: %+v", res)
	}
	w = c.do(http.MethodPost, "/api/v1/network/probe",
		`{"tool":"starttls","target":"127.0.0.1","port":25,"option":"gopher"}`, nil)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("bad starttls protocol accepted: %d", w.Code)
	}
}

// A DNS lookup is the one probe with no subprocess, so it works here.
func TestNetworkProbeResolvesLocalhost(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodPost, "/api/v1/network/probe", `{"tool":"dns","target":"localhost"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
	var res netsec.ProbeResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if !res.OK || len(res.Records) == 0 {
		t.Fatalf("localhost did not resolve: %+v", res)
	}
}

// These routes keep their capability checks but use ordinary confirmation.
func TestSecurityDestructiveRoutesDoNotRequirePhrases(t *testing.T) {
	cases := []struct {
		method, path, body string
	}{
		{http.MethodPost, "/api/v1/firewall/reset", `{}`},
		{http.MethodPost, "/api/v1/firewall/policy", `{"direction":"incoming","policy":"deny"}`},
		{http.MethodPost, "/api/v1/ssh/config", `{"settings":{"x11forwarding":"no"}}`},
		{http.MethodPost, "/api/v1/certificates/revoke", `{"name":"example.com"}`},
	}
	for _, tc := range cases {
		// A client per case. These are destructive routes, so they share the
		// tighter per-principal budget, and running the whole table against
		// one session hits it — which is the limiter working, not a failure
		// worth papering over with a bigger budget.
		t.Run(tc.path, func(t *testing.T) {
			c, _ := newClient(t)
			// A bare host: on this machine these reset its firewall, denied
			// its inbound traffic, changed its sshd and revoked a
			// certificate, as far as the test's privileges reached.
			bareHostForTest(t)
			w := c.do(tc.method, tc.path, tc.body, nil)
			if w.Code == http.StatusPreconditionRequired || w.Code == http.StatusPreconditionFailed {
				t.Fatalf("route asked for a phrase: %d %s", w.Code, w.Body.String())
			}
		})
	}
}

// And the other direction, the quiet one: a route that deletes something
// recoverable must NOT ask for a typed phrase. Deleting a proxy site, a stream
// or a password file recreates from the same form; disconnecting a login is a
// SIGHUP the operator reconnects past. Each keeps the destructive capability,
// the tighter budget and the audit entry — but a phrase in front of it is what
// teaches an operator to type names without reading them.
func TestRecoverableSecurityRoutesDoNotDemandAPhrase(t *testing.T) {
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodDelete, "/api/v1/proxy/sites/example", ``},
		{http.MethodDelete, "/api/v1/proxy/streams/example", ``},
		{http.MethodDelete, "/api/v1/proxy/auth-files/staging", ``},
		{http.MethodPost, "/api/v1/ssh-sessions/4242/disconnect", `{}`},
		// The same login named by logind's id, for one whose leader has gone.
		{http.MethodPost, "/api/v1/ssh-sessions/logind/c4242/disconnect", `{}`},
	} {
		t.Run(tc.path, func(t *testing.T) {
			c, _ := newClient(t)
			// The session list is a stand-in: on this machine's own, a login
			// whose leader happened to be 4242, or named c4242, would have
			// been ended.
			bareHostForTest(t)
			w := c.do(tc.method, tc.path, tc.body, nil)
			if w.Code == http.StatusPreconditionRequired || w.Code == http.StatusPreconditionFailed {
				t.Fatalf("route asked for a typed phrase: %d %s", w.Code, strings.TrimSpace(w.Body.String()))
			}
		})
	}
}

// The destructive budget is tighter than the ordinary one, and it is what
// stops a script working through every rule number faster than anybody could
// notice. Discovered by a test that ran a table of them against one session.
func TestDestructiveRoutesShareATighterBudget(t *testing.T) {
	c, _ := newClient(t)
	// Sixty deletes of rule 1: never against this machine's firewall.
	bareHostForTest(t)
	limited := false
	for i := 0; i < 60; i++ {
		w := c.do(http.MethodDelete, "/api/v1/firewall/rules/1", "", nil)
		if w.Code == http.StatusTooManyRequests {
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("the destructive rate limit never engaged")
	}
	// The ordinary read budget is far larger, so the same session can still
	// read the page it was just rate-limited on.
	if w := c.do(http.MethodGet, "/api/v1/firewall/", "", nil); w.Code != http.StatusOK {
		t.Fatalf("reads were caught by the destructive budget: %d", w.Code)
	}
}

// The lockout guard is the reason SSH settings can be offered at all, and it
// has to hold at the HTTP layer rather than only in the package.
func TestSSHApplyRefusesACertainLockout(t *testing.T) {
	c, _ := newClient(t)
	// A stand-in sshd, not this machine's: the guard is what refuses.
	boundaryHostFromDistroForTest(t, "ubuntu-24.04")
	w := c.do(http.MethodPost, "/api/v1/ssh/config",
		`{"settings":{"passwordauthentication":"no","pubkeyauthentication":"no"}}`,
		map[string]string{"X-Confirm": "change ssh"})
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "would_lock_you_out") {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
}

// A pending SSH apply ends in the reconnection protocol, which only an
// administrator's interactive session can complete. Both refusals happen
// before the plan is read; the body is one the lockout guard refuses as well,
// so nothing here can reach a real sshd.
func TestPendingSSHApplyNeedsAnAdministratorSession(t *testing.T) {
	c, s := newClient(t)
	boundaryHostForTest(t, "", nil)
	body := `{"settings":{"passwordauthentication":"no","pubkeyauthentication":"no"}}`
	if w := c.do(http.MethodPost, "/api/v1/ssh/config", body,
		map[string]string{"X-JD-Network-Apply": "later"}); w.Code != http.StatusBadRequest {
		t.Fatalf("unknown apply mode=%d %s", w.Code, w.Body.String())
	}
	var adminID int64
	if err := s.Store.DB.QueryRow(`SELECT id FROM users WHERE username='tester'`).Scan(&adminID); err != nil {
		t.Fatal(err)
	}
	user, err := s.Auth.UserByID(t.Context(), adminID)
	if err != nil {
		t.Fatal(err)
	}
	_, token, err := s.Auth.CreateAPIToken(t.Context(), user, "ssh-pending", auth.RoleAdmin, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	tokenClient := &client{t: t, h: s.Routes()}
	w := tokenClient.do(http.MethodPost, "/api/v1/ssh/config", body, map[string]string{
		"Authorization": "Bearer " + token, "X-JD-Network-Apply": "pending",
	})
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "session_required") {
		t.Fatalf("token pending apply=%d %s", w.Code, w.Body.String())
	}
}

// A pending SSH change's watchdog restores its snapshot unless confirmed, so
// an immediate save written on top of it would be undone with it after its
// job said done: it is refused while that change waits. The body is one the
// lockout guard refuses too, so nothing here can reach a real sshd.
func TestImmediateSSHApplyWaitsForAPendingSSHChange(t *testing.T) {
	c, s := newClient(t)
	original := s.modules.network
	t.Cleanup(func() { s.modules.network = original })
	dir := t.TempDir()
	paths := netx.Paths{Dir: filepath.Join(dir, "network"), Sysctl: filepath.Join(dir, "sysctl"), Unit: filepath.Join(dir, "unit")}
	if err := os.MkdirAll(paths.Dir, 0o700); err != nil {
		t.Fatal(err)
	}
	s.modules.network = netx.New(netx.Options{Paths: paths})
	body := `{"settings":{"passwordauthentication":"no","pubkeyauthentication":"no"}}`
	for _, tc := range []struct {
		phase, subsystem string
		refused          bool
		says             string
	}{
		{"awaiting_confirmation", "sshd", true, "waiting for confirmation"},
		{"begun", "sshd", true, "being applied or put back"},
		{"prepared", "sshd", true, "being applied or put back"},
		{"recovering", "sshd", true, "being applied or put back"},
		// Put back only in part, the host restores it again at every boot,
		// so the way out is the restore, and the refusal says where.
		{"degraded", "sshd", true, "Restore it again from the notice"},
		{"confirmed", "sshd", false, ""},
		{"recovered", "sshd", false, ""},
		{"awaiting_confirmation", "", false, ""},
	} {
		j := map[string]any{"id": "ssh-one", "phase": tc.phase, "subsystem": tc.subsystem, "generation": strings.Repeat("a", 64),
			"updatedAt": time.Now(), "watchdog": "armed", "ownerUserId": int64(7), "expiresAt": time.Now().Add(time.Minute),
			"paths": paths, "files": []any{}, "commands": []any{}}
		b, _ := json.Marshal(j)
		if err := os.WriteFile(filepath.Join(paths.Dir, "change.json"), b, 0o600); err != nil {
			t.Fatal(err)
		}
		w := c.do(http.MethodPost, "/api/v1/ssh/config", body, map[string]string{"X-Confirm": "change ssh"})
		if refused := strings.Contains(w.Body.String(), "ssh_change_pending"); refused != tc.refused || (refused && (w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), tc.says))) {
			t.Fatalf("%s/%q: %d %s", tc.phase, tc.subsystem, w.Code, w.Body.String())
		}
	}
}

// The site builder renders on the server so there is one implementation of
// what a spec means. This is that contract at the HTTP layer.
func TestSitePreviewRendersNginx(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodPost, "/api/v1/proxy/sites/preview", `{"spec":{
		"name":"app","kind":"proxy","domains":["app.example.com"],
		"upstream":"http://127.0.0.1:3000","webSockets":true,"securityHeaders":true,
		"accessLog":true,"allowFrom":[],"denyFrom":[],"locations":[]
	}}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
	var res struct {
		Content  string   `json:"content"`
		Warnings []string `json:"warnings"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"server_name app.example.com;", "proxy_pass http://127.0.0.1:3000;"} {
		if !strings.Contains(res.Content, want) {
			t.Errorf("missing %q from:\n%s", want, res.Content)
		}
	}
	// TLS is off in this spec, and staying quiet about that would be the
	// wrong call — the warning is the feature.
	if len(res.Warnings) == 0 {
		t.Error("a plain-HTTP site produced no warning")
	}
}

func TestSitePreviewRejectsAnInjectedDirective(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodPost, "/api/v1/proxy/sites/preview", `{"spec":{
		"name":"app","kind":"proxy","domains":["app.example.com"],
		"upstream":"http://127.0.0.1:3000;\n root /;","allowFrom":[],"denyFrom":[],"locations":[]
	}}`, nil)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
}

// Reading a site back is what makes editing one possible. The route takes a
// name, and a name that turns out to be a path is what the allowlist check
// exists for.
func TestSiteSpecRoundTripsThroughTheAPI(t *testing.T) {
	s := testServer(t)
	dir := t.TempDir()
	s.Cfg.NginxDir = dir
	s.initModules()
	if err := os.MkdirAll(filepath.Join(dir, "sites-available"), 0o755); err != nil {
		t.Fatal(err)
	}
	spec := &proxysvc.SiteSpec{
		Name: "app", Kind: "proxy", Domains: []string{"app.example.com"},
		Upstream: "http://127.0.0.1:3000", WebSockets: true, AccessLog: true,
	}
	content, err := proxysvc.RenderNginx(spec)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "sites-available", "app"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	c := &client{t: t, h: s.Routes(), cookie: signIn(t, s)}
	w := c.do(http.MethodGet, "/api/v1/proxy/sites/app", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
	var res struct {
		Spec    proxysvc.SiteSpec `json:"spec"`
		Managed bool              `json:"managed"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if !res.Managed {
		t.Error("a file this dashboard rendered should be recognised as ours")
	}
	if res.Spec.Upstream != "http://127.0.0.1:3000" {
		t.Errorf("upstream = %q", res.Spec.Upstream)
	}

	if w := c.do(http.MethodGet, "/api/v1/proxy/sites/nope", "", nil); w.Code != http.StatusNotFound {
		t.Errorf("unknown site returned %d", w.Code)
	}
}

// certbot is not installed here, and the route has to say so rather than
// failing in a way the UI renders as broken.
func TestCertbotReportsItselfUnavailable(t *testing.T) {
	c, _ := newClient(t)
	bareHostForTest(t)
	w := c.do(http.MethodGet, "/api/v1/certificates/certbot", "", nil)
	if w.Code != http.StatusServiceUnavailable {
		t.Skipf("certbot appears to be installed here (%d)", w.Code)
	}
	if !strings.Contains(w.Body.String(), "certbot_unavailable") {
		t.Fatalf("wrong code: %s", w.Body.String())
	}
}

// A scan of something that is not listening must come back as a report saying
// so, not as an error — the finding is the product.
func TestTLSScanReportsAnUnreachableHost(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodGet, "/api/v1/certificates/scan?domain=127.0.0.1&port=1", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
	var scan proxysvc.TLSScan
	if err := json.Unmarshal(w.Body.Bytes(), &scan); err != nil {
		t.Fatal(err)
	}
	if scan.Reachable {
		t.Fatal("nothing is listening on port 1")
	}
	if scan.Grade != "F" || len(scan.Findings) == 0 {
		t.Fatalf("got grade %q with %d findings", scan.Grade, len(scan.Findings))
	}
}

func TestReadonlyCannotUseServerSideDomainProbes(t *testing.T) {
	s := testServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "probe-viewer", auth.RoleReadOnly)}

	for _, path := range []string{
		"/api/v1/certificates/check?domain=127.0.0.1&port=1",
		"/api/v1/certificates/scan?domain=127.0.0.1&port=1",
		"/api/v1/certificates/dns?domain=localhost",
	} {
		if w := c.do(http.MethodGet, path, "", nil); w.Code != http.StatusForbidden {
			t.Errorf("%s as readonly got %d, want 403: %s", path, w.Code, strings.TrimSpace(w.Body.String()))
		}
	}
}

// A readonly principal can read the verdict — knowing the machine is badly
// configured is not privileged information — but cannot touch sshd.
func TestReadonlyCannotChangeSSH(t *testing.T) {
	s := testServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "viewer", auth.RoleReadOnly)}

	if w := c.do(http.MethodGet, "/api/v1/ssh/config", "", nil); w.Code != http.StatusForbidden {
		t.Errorf("ssh config = %d, want 403", w.Code)
	}
	if w := c.do(http.MethodPost, "/api/v1/firewall/rules", `{"action":"allow","port":"22"}`, nil); w.Code != http.StatusForbidden {
		t.Errorf("firewall rule = %d, want 403", w.Code)
	}
	// Editing a rule is a write like any other; it is not destructive — the
	// replacement goes in before the original comes out — so the group it is
	// mounted in is the one worth pinning.
	if w := c.do(http.MethodPut, "/api/v1/firewall/rules/1", `{"action":"allow","port":"22"}`, nil); w.Code != http.StatusForbidden {
		t.Errorf("firewall rule edit = %d, want 403", w.Code)
	}
	if w := c.do(http.MethodPost, "/api/v1/network/probe", `{"tool":"dns","target":"localhost"}`, nil); w.Code != http.StatusForbidden {
		t.Errorf("probe = %d, want 403", w.Code)
	}
}

// The updates report has to name its manager and say whether it can tell a
// security update from any other, on whatever this host runs.
func TestUpdatesReportIsHonestAboutTheManager(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodGet, "/api/v1/packages/updates", "", nil)
	if w.Code == http.StatusServiceUnavailable {
		t.Skip("no package manager on this host")
	}
	if w.Code != http.StatusOK {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
	}
	var report updates.Report
	if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if report.Available && report.Manager == "" {
		t.Error("a report from an available manager should name it")
	}
}

// A rule edit reaches the firewall service rather than a 404 or a 405, and it
// does so without a typed phrase — which is the deliberate difference from
// delete. What the host's firewall then says is its own business; a machine
// with none answers 501 and that is a complete answer.
func TestFirewallRuleEditIsMountedAndNeedsNoPhrase(t *testing.T) {
	// The boundary is read here: never this machine's sshd, ss or Tailscale.
	boundaryHostForTest(t, "", nil)
	c, _ := newClient(t)
	w := c.do(http.MethodPut, "/api/v1/firewall/rules/2", `{"action":"allow","port":"8443","protocol":"tcp"}`, nil)
	switch w.Code {
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		t.Fatalf("the edit route is not mounted: %d", w.Code)
	case http.StatusPreconditionRequired:
		t.Fatal("an edit asked for a typed phrase; only irreversible actions do")
	}
	// A malformed number is the route's own answer and proves the handler ran.
	if w := c.do(http.MethodPut, "/api/v1/firewall/rules/two", `{"action":"allow","port":"22"}`, nil); w.Code != http.StatusBadRequest {
		t.Fatalf("non-numeric rule number = %d, want 400", w.Code)
	}
}

// The session list and the route that ends a session are the same subtree, and
// they have to be registered in the same place.
//
// chi mounts a Route as a subrouter, so a Route and a Method on the same
// pattern are not two routes — the second takes the path and the first quietly
// stops existing. Registered from two different mount functions, that is what
// happened: `GET /ssh-sessions` answered 404 while the page went on polling it,
// so the Connections tab showed no sessions and the one thing an operator would
// want to end had nothing to end it by. Nothing failed and nothing was logged;
// the list was simply always empty.
func TestSessionListAndDisconnectCoexist(t *testing.T) {
	c, _ := newClient(t)
	loginsBareHost(t)
	// Both spellings, because the page asks without the trailing slash and chi
	// routes a mounted subrouter's "/" for either.
	for _, path := range []string{"/api/v1/ssh-sessions", "/api/v1/ssh-sessions/"} {
		w := c.do(http.MethodGet, path, "", nil)
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s = %d: %s", path, w.Code, strings.TrimSpace(w.Body.String()))
		}
		var sessions []netsec.LoginSession
		if err := json.Unmarshal(w.Body.Bytes(), &sessions); err != nil {
			t.Fatalf("GET %s: body is not a session list: %v", path, err)
		}
	}
	// And the sibling still answers rather than having been displaced in turn.
	// Process 1 is refused before anything on the host is read or signalled,
	// so the route's own 400 proves it is mounted without ending a real login
	// (an unknown pid now answers 404 session_not_found, which would read the
	// same as an unmounted route).
	w := c.do(http.MethodPost, "/api/v1/ssh-sessions/1/disconnect", "{}", nil)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("the disconnect route did not answer for itself: %d %s", w.Code, strings.TrimSpace(w.Body.String()))
	}
}

// The attackers summary is folded from btmp, which holds whatever was typed at
// a login prompt, so it sits behind the same capability as the listing. An
// admin gets either the summary or the honest "no record on this host".
func TestFailedLoginSummaryIsAdminOnly(t *testing.T) {
	s := testServer(t)
	loginsBareHost(t)
	viewer := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "viewer", auth.RoleReadOnly)}
	if w := viewer.do(http.MethodGet, "/api/v1/logins/attackers", "", nil); w.Code != http.StatusForbidden {
		t.Fatalf("readonly read the attackers summary: %d %s", w.Code, w.Body.String())
	}
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "admin", auth.RoleAdmin)}
	w := admin.do(http.MethodGet, "/api/v1/logins/attackers?hours=24&top=5", "", nil)
	switch w.Code {
	case http.StatusOK:
		var summary netsec.AttackSummary
		if err := json.Unmarshal(w.Body.Bytes(), &summary); err != nil {
			t.Fatal(err)
		}
		if summary.WindowHours != 24 || summary.Attackers == nil {
			t.Errorf("summary shape: %+v", summary)
		}
	case http.StatusServiceUnavailable:
		if !strings.Contains(w.Body.String(), "login_history_unavailable") {
			t.Errorf("wrong code for a host without lastb: %s", w.Body.String())
		}
	default:
		t.Fatalf("unexpected status %d: %s", w.Code, w.Body.String())
	}
}

// The boundary is read for any signed-in role and judges a proposal with a
// GET, so asking is never audited as a change.
func TestAccessBoundaryAndItsCheckAreReads(t *testing.T) {
	c, _ := newClient(t)
	boundaryHostForTest(t, "", nil)
	w := c.do(http.MethodGet, "/api/v1/security/boundary", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("boundary=%d %s", w.Code, w.Body.String())
	}
	var b netsec.AccessBoundary
	if err := json.Unmarshal(w.Body.Bytes(), &b); err != nil || len(b.Checks) != 5 {
		t.Fatalf("boundary=%+v %v", b, err)
	}
	if w := c.do(http.MethodGet, "/api/v1/security/boundary/check?kind=reboot", "", nil); w.Code != http.StatusBadRequest {
		t.Fatalf("unknown kind=%d", w.Code)
	}
	w = c.do(http.MethodGet, "/api/v1/security/boundary/check?kind=ssh&setting=AllowTcpForwarding=%20NO%20", "", nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"level":"cuts"`) {
		t.Fatalf("a tunnel session turning forwarding off=%d %s", w.Code, w.Body.String())
	}
}

// A ban that refuses a network the allowlist admits is refused until the
// request says the operator saw it. The refusal comes before fail2ban is
// asked anything, so no host is touched.
// A jail's name in the address never names one of fail2ban's own sections
// ([DEFAULT] in the drop-in would set every jail) or starts with a dash or a
// dot, and is refused by every fail2ban mutation before the host's client is
// run: this machine may have one.
func TestFail2banMutationsRefuseAReservedJailBeforeTheHost(t *testing.T) {
	// The boundary is read here: never this machine's sshd, ss or Tailscale.
	boundaryHostForTest(t, "", nil)
	c, _ := newClient(t)
	routes := map[string]string{
		"ban":       `{"ip":"203.0.113.9"}`,
		"unban":     `{"ip":"203.0.113.9"}`,
		"config":    `{"params":{"bantime":600}}`,
		"ignore":    `{"ip":"203.0.113.9","add":true}`,
		"journal":   `{}`,
		"unban-all": `{}`,
	}
	for _, jail := range []string{"DEFAULT", "includes", "-x", ".hidden"} {
		for route, body := range routes {
			w := c.do(http.MethodPost, "/api/v1/fail2ban/"+jail+"/"+route, body, nil)
			if w.Code < 400 || w.Code >= 500 || !strings.Contains(w.Body.String(), "invalid jail name") {
				t.Errorf("%s %s = %d %s", jail, route, w.Code, strings.TrimSpace(w.Body.String()))
			}
		}
	}
}

// A journal switch that failed but was kept (written, the jail still not
// running) is audited with the file it wrote, not as a bare failure that
// reads as nothing changed; so is one put back, and one left written because
// it could not be put back. One refused before its write names no file.
func TestJournalSwitchAuditNamesAFileItKept(t *testing.T) {
	const file = "/etc/fail2ban/jail.d/99-just-dashboard.local"
	for undo, want := range map[string]string{netsec.JournalPutBack: "put_back", netsec.JournalLeft: "written_not_put_back"} {
		got := journalAudit(&netsec.JournalResult{File: file, Reloaded: true, Undo: undo}, errors.New("sshd did not reload onto the journal"))
		if got["result"] != want || got["file"] != file {
			t.Errorf("%s: %v", undo, got)
		}
	}
	kept := journalAudit(&netsec.JournalResult{File: "/etc/fail2ban/jail.d/99-just-dashboard.local", Restarted: true}, errors.New("written, but sshd is not running"))
	if kept["result"] != "written_not_running" || kept["file"] != "/etc/fail2ban/jail.d/99-just-dashboard.local" || kept["restarted"] != true {
		t.Errorf("kept: %v", kept)
	}
	refused := journalAudit(nil, errors.New("no python3-systemd"))
	if _, ok := refused["file"]; ok || refused["result"] != "failed" {
		t.Errorf("refused: %v", refused)
	}
	done := journalAudit(&netsec.JournalResult{File: "/etc/fail2ban/jail.d/99-just-dashboard.local", Reloaded: true}, nil)
	if _, ok := done["result"]; ok || done["reloaded"] != true {
		t.Errorf("done: %v", done)
	}
}

func TestABanInsideTheAllowlistNeedsAcknowledgement(t *testing.T) {
	s := testServer(t)
	_, office, _ := net.ParseCIDR("10.20.0.0/16")
	s.Cfg.AllowedCIDRs = append(s.Cfg.AllowedCIDRs, office)
	c := &client{t: t, h: s.Routes(), cookie: signIn(t, s)}
	boundaryHostForTest(t, "", nil)
	w := c.do(http.MethodPost, "/api/v1/fail2ban/sshd/ban", `{"ip":"10.20.4.4"}`, nil)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "boundary_acknowledgement_required") ||
		!strings.Contains(w.Body.String(), "10.20.0.0/16") {
		t.Fatalf("unacknowledged ban=%d %s", w.Code, w.Body.String())
	}
	// A network is a jail's to ban too, and is judged the same way.
	w = c.do(http.MethodPost, "/api/v1/fail2ban/sshd/ban", `{"ip":"10.20.0.0/24"}`, nil)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "boundary_acknowledgement_required") {
		t.Fatalf("unacknowledged network ban=%d %s", w.Code, w.Body.String())
	}
	w = c.do(http.MethodPost, "/api/v1/security/crowdsec/decisions", `{"value":"10.20.0.0/24","duration":"4h"}`, nil)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "boundary_acknowledgement_required") {
		t.Fatalf("unacknowledged decision=%d %s", w.Code, w.Body.String())
	}
}
