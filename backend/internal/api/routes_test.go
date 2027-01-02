package api

import (
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/agent"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/config"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
	"github.com/go-chi/chi/v5"
)

// These are properties of the router rather than of any one handler, which is
// the point: invariants 1 and 4 are about what every route has in front of it,
// and reading handlers one at a time is how a route ends up mounted outside
// the group it was supposed to be in. POST /proxy/validate sat outside the
// capability group for exactly that reason.

func testServer(t *testing.T) *Server {
	t.Helper()
	return newTestServer(t, testServerConfig(t), nil)
}

// testAgentServer is the same program built as main builds an agent: agent
// mode on from the start, and an identity of its own that no hub has claimed.
// Its router has no sign-in surface, and its feature routes admit only the
// enrolled hub's certificate.
func testAgentServer(t *testing.T) *Server {
	t.Helper()
	id, err := agent.Load(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := testServerConfig(t)
	cfg.AgentMode = true
	return newTestServer(t, cfg, id)
}

// routeModes are the two routers the program can serve, for the walks that
// hold a property of every route: what is true of one has to be true of the
// other.
var routeModes = []struct {
	name   string
	server func(*testing.T) *Server
}{
	{"normal", testServer},
	{"agent", testAgentServer},
}

func testServerConfig(t *testing.T) *config.Config {
	_, loopback, _ := net.ParseCIDR("127.0.0.1/32")
	return &config.Config{
		Addr:         "127.0.0.1:8080",
		DataDir:      t.TempDir(),
		AllowedCIDRs: []*net.IPNet{loopback},
		SessionTTL:   time.Hour,
		IdleTTL:      time.Minute,
		FileRoots:    []string{t.TempDir()},
		LogRoots:     []string{t.TempDir()},
		// History recording on, so the metrics routes behave as they do in a
		// real install rather than reporting themselves disabled.
		MetricsInterval:  15 * time.Second,
		MetricsRetention: 24 * time.Hour,
		// On, as it is by default, so the walks below see the hub's
		// discovery route.
		HubLink: true,
	}
}

func newTestServer(t *testing.T, cfg *config.Config, id *agent.Identity) *Server {
	t.Helper()
	// Tests stand in for the server's tools through PATH, so what the last
	// test's tools said is not this server's.
	hostexec.ForgetReads()
	st, err := storetest.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })

	sealer, err := auth.NewSealer(strings.Repeat("ab", 32))
	if err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := auth.NewService(st, sealer, cfg.SessionTTL, cfg.IdleTTL, cfg.Require2FA)
	s := New(cfg, log, st, svc, sealer, audit.New(st, log), id)
	t.Cleanup(s.Shutdown)
	return s
}

var routeParam = regexp.MustCompile(`\{[^}]*\}`)

// publicAPIRoutes are the routes under /api/v1 that answer without any
// credential, each with the exact body it answers: the hub's discovery probe
// (hub-link-protocol.md section 8.1), which names nothing but the product, the
// protocol and whether this server can be connected. A key reaches them as
// nobody does and gains nothing, so the walks that check what a key may open
// skip them, and TestNoAPIRouteAnswersWithoutAuthentication checks the bodies.
var publicAPIRoutes = map[string]string{
	"GET /api/v1/hub/hello": `{"product":"just-dashboard","protocol":1,"hub":"available"}`,
}

func isPublicAPIRoute(rt route) bool {
	_, ok := publicAPIRoutes[rt.method+" "+rt.pattern]
	return ok
}

// agentPreEnrolmentRoutes are what an agent answers before it has a hub, and
// so without a credential (handlers_agent.go): how a hub reads what it is
// pointed at, and the enrolment that pins it. Neither has a fixed body to
// compare, and a request would run the route's own handler rather than meet a
// refusal, so the walk below sends them nothing;
// TestTheAgentsPreEnrolmentRoutesTakeTheLoginBudget checks what stands in
// front of them instead.
var agentPreEnrolmentRoutes = map[string]bool{
	"GET /api/v1/agent/info":   true,
	"POST /api/v1/agent/enrol": true,
}

type route struct{ method, pattern, path string }

func apiRoutes(t *testing.T, h http.Handler) []route {
	t.Helper()
	r, ok := h.(chi.Routes)
	if !ok {
		t.Fatal("Routes() no longer returns something chi can walk")
	}
	var out []route
	err := chi.Walk(r, func(method, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if !strings.HasPrefix(pattern, "/api/v1/") {
			return nil
		}
		// A concrete value for every {param}; the request never gets far
		// enough for its shape to matter.
		out = append(out, route{method, pattern, routeParam.ReplaceAllString(pattern, "1")})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(out) < 100 {
		t.Fatalf("only %d API routes walked; the walk is not seeing the real router", len(out))
	}
	return out
}

// Invariant 1: the allowlist runs before authentication, so an off-network
// caller cannot reach the login handler — or anything else. An agent's
// router is held to it too, its pre-enrolment routes included.
func TestEveryAPIRouteIsBehindTheNetworkAllowlist(t *testing.T) {
	for _, mode := range routeModes {
		t.Run(mode.name, func(t *testing.T) {
			s := mode.server(t)
			h := s.Routes()
			for _, rt := range apiRoutes(t, h) {
				req := httptest.NewRequest(rt.method, rt.path, nil)
				req.RemoteAddr = "203.0.113.5:9999"
				w := httptest.NewRecorder()
				h.ServeHTTP(w, req)
				if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "network_denied") {
					t.Errorf("%s %s: reachable from outside the allowlist (%d %s)",
						rt.method, rt.pattern, w.Code, strings.TrimSpace(w.Body.String()))
				}
			}
		})
	}
}

// Nothing under /api/v1 answers an unauthenticated caller, even one on the
// right network. The deploy webhook authenticates by HMAC rather than by
// session, and answers 401 to an unsigned request like everything else.
//
// The one deliberate exception is the hub's discovery probe, which answers a
// fixed body naming nothing but the product, the protocol and whether this
// server can be linked (hub-link-protocol.md section 8.1). It is still behind
// the allowlist, which the test above checks for it like every other route.
// An agent has none of the sign-in surface and no discovery probe; its two
// pre-enrolment routes are its exceptions, and are not sent anything here.
func TestNoAPIRouteAnswersWithoutAuthentication(t *testing.T) {
	for _, mode := range routeModes {
		t.Run(mode.name, func(t *testing.T) {
			s := mode.server(t)
			h := s.Routes()
			exceptions, unsent := publicAPIRoutes, map[string]bool{}
			if s.Cfg.AgentMode {
				exceptions, unsent = nil, agentPreEnrolmentRoutes
			}
			seen := 0
			for _, rt := range apiRoutes(t, h) {
				if unsent[rt.method+" "+rt.pattern] {
					seen++
					continue
				}
				req := httptest.NewRequest(rt.method, rt.path, nil)
				req.RemoteAddr = "127.0.0.1:9999"
				w := httptest.NewRecorder()
				h.ServeHTTP(w, req)
				if body, ok := exceptions[rt.method+" "+rt.pattern]; ok {
					seen++
					if w.Code != http.StatusOK || w.Body.String() != body {
						t.Errorf("%s %s: %d %s", rt.method, rt.pattern, w.Code, w.Body)
					}
					continue
				}
				if w.Code < 400 {
					t.Errorf("%s %s: answered %d without a session", rt.method, rt.pattern, w.Code)
				}
			}
			if want := len(exceptions) + len(unsent); seen != want {
				t.Errorf("walked %d of the %d unauthenticated exceptions", seen, want)
			}
		})
	}
}

func TestTerminalClipboardUploadRequiresAuthentication(t *testing.T) {
	s := testServer(t)
	req := httptest.NewRequest(http.MethodPost,
		"/api/v1/terminal/0000000000000000/clipboard", nil)
	req.RemoteAddr = "127.0.0.1:9999"
	w := httptest.NewRecorder()
	s.Routes().ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized || !strings.Contains(w.Body.String(), "unauthorized") {
		t.Fatalf("clipboard upload without a session = %d, want 401: %s", w.Code, w.Body.String())
	}
}

// /healthz is the one deliberate exception: unauthenticated, outside the
// allowlist, and revealing nothing.
func TestHealthzIsReachable(t *testing.T) {
	s := testServer(t)
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	req.RemoteAddr = "203.0.113.5:9999"
	w := httptest.NewRecorder()
	s.Routes().ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("healthz returned %d", w.Code)
	}
}

// SameSite is a site boundary, not an origin boundary: a hostile sibling
// origin can send the session cookie. The custom header forces a preflight,
// and JSON content-type enforcement closes the simple text/plain route.
func TestSessionMutationsRequireCSRFHeaderAndJSONContentType(t *testing.T) {
	s := testServer(t)
	h := s.Routes()
	cookie := signIn(t, s)
	body := `{"name":"csrf-test","image":"alpine"}`

	request := func(contentType string, csrf bool) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/v1/docker/containers/", strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:9999"
		req.Header.Set("Cookie", cookie)
		req.Header.Set("Content-Type", contentType)
		if csrf {
			req.Header.Set(httpx.CSRFHeader, "1")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}

	if w := request("text/plain", false); w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "csrf_required") {
		t.Fatalf("forged mutation returned %d %s", w.Code, strings.TrimSpace(w.Body.String()))
	}
	if w := request("text/plain", true); w.Code != http.StatusUnsupportedMediaType || !strings.Contains(w.Body.String(), "json_content_type_required") {
		t.Fatalf("text/plain JSON returned %d %s", w.Code, strings.TrimSpace(w.Body.String()))
	}
}

func TestDiskUsageRespectsConfiguredFileRoots(t *testing.T) {
	s := testServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signIn(t, s)}

	if w := c.do(http.MethodGet, "/api/v1/system/disk-usage?path=/", "", nil); w.Code != http.StatusForbidden {
		t.Fatalf("disk usage outside file roots returned %d: %s", w.Code, strings.TrimSpace(w.Body.String()))
	}
	root := s.modules.files.Roots()[0]
	if err := os.WriteFile(filepath.Join(root, "sample"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	path := "/api/v1/system/disk-usage?path=" + url.QueryEscape(root)
	if w := c.do(http.MethodGet, path, "", nil); w.Code != http.StatusOK {
		t.Fatalf("disk usage inside file roots returned %d: %s", w.Code, strings.TrimSpace(w.Body.String()))
	}
}
