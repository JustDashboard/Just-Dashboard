package api

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/gorilla/websocket"
)

// ownStackContainer is one container of an Engine the own-stack tests list:
// its project, service and folder as compose labels them, its image, any
// labels of its own, and the host paths it mounts.
type ownStackContainer struct {
	ID, Name, Project, Service, Dir, Image string
	Labels                                 map[string]string
	Mounts                                 []string
}

func ownStackEngine(t *testing.T, containers []ownStackContainer) *httptest.Server {
	t.Helper()
	return ownStackEngineNow(t, func() []ownStackContainer { return containers })
}

// ownStackEngineNow is ownStackEngine whose containers are asked for at each
// listing.
func ownStackEngineNow(t *testing.T, containers func() []ownStackContainer) *httptest.Server {
	t.Helper()
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			list := []map[string]any{}
			for _, c := range containers() {
				labels := map[string]string{
					"com.docker.compose.project":              c.Project,
					"com.docker.compose.service":              c.Service,
					"com.docker.compose.project.working_dir":  c.Dir,
					"com.docker.compose.project.config_files": filepath.Join(c.Dir, "compose.yaml"),
				}
				for k, v := range c.Labels {
					labels[k] = v
				}
				mounts := []map[string]any{}
				for _, m := range c.Mounts {
					mounts = append(mounts, map[string]any{"Type": "bind", "Source": m, "Destination": m, "RW": true})
				}
				list = append(list, map[string]any{
					"Id": c.ID, "Names": []string{"/" + c.Name}, "Image": c.Image, "ImageID": "sha256:1",
					"State": "running", "Status": "Up 2 hours", "Labels": labels, "Ports": []any{}, "Mounts": mounts,
				})
			}
			_ = json.NewEncoder(w).Encode(list)
		case strings.HasSuffix(r.URL.Path, "/events"):
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(engine.Close)
	return engine
}

// ownStackRouter is the docker routes as an administrator over an Engine
// listing what containers says for this server, with the audit middleware
// the real router puts in front of them.
func ownStackRouter(t *testing.T, root string, containers func(*Server) []ownStackContainer) (*Server, http.Handler) {
	t.Helper()
	return ownStackRouterAs(t, root, auth.RoleAdmin, containers)
}

// ownStackRouterAs is ownStackRouter for an account of role.
func ownStackRouterAs(t *testing.T, root string, role auth.Role, containers func(*Server) []ownStackContainer) (*Server, http.Handler) {
	t.Helper()
	s := testServer(t)
	s.Cfg.ComposeRoots = []string{root}
	engine := ownStackEngine(t, containers(s))
	original, originalFiles := s.modules.docker, s.modules.files
	s.modules.docker = dockerx.New(engine.URL)
	s.modules.files = files.New([]string{root})
	t.Cleanup(func() {
		_ = s.modules.docker.Close()
		s.modules.docker, s.modules.files = original, originalFiles
	})
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			p := &httpx.Principal{User: &auth.User{ID: 1, Username: "tester"}, Role: role, Kind: "session", IP: "127.0.0.1"}
			next.ServeHTTP(w, req.WithContext(httpx.WithPrincipal(req.Context(), p)))
		})
	})
	r.Use(httpx.AuditMutations(s.Audit))
	s.mountDockerRoutes(r)
	return s, r
}

// dashboardAndShop is a host running the dashboard from a checkout, under
// project, beside a stack of the operator's own: the dashboard's backend
// mounts the data directory, as the shipped compose file mounts it.
func dashboardAndShop(t *testing.T, s *Server, root, project string) []ownStackContainer {
	t.Helper()
	checkout := filepath.Join(root, "Just-Dashboard")
	shop := filepath.Join(root, "shop")
	writeStackFile(t, filepath.Join(checkout, "compose.yaml"),
		"name: "+project+"\nservices:\n  backend:\n    image: just-dashboard-backend:latest\n  frontend:\n    image: just-dashboard-frontend:latest\n")
	writeStackFile(t, filepath.Join(shop, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	role := map[string]string{dashboardRoleLabel: "dashboard"}
	return []ownStackContainer{
		{ID: strings.Repeat("b", 64), Name: project + "-backend-1", Project: project, Service: "backend", Dir: checkout,
			Image: "just-dashboard-backend:latest", Labels: role, Mounts: []string{s.Cfg.DataDir}},
		{ID: strings.Repeat("f", 64), Name: project + "-frontend-1", Project: project, Service: "frontend", Dir: checkout,
			Image: "just-dashboard-frontend:latest", Labels: role},
		{ID: strings.Repeat("5", 64), Name: "shop-web-1", Project: "shop", Service: "web", Dir: shop, Image: "nginx:1.27"},
	}
}

// Every compose verb, a service's verb, the runner and the editor's save
// refuse the dashboard's own stack on the server, as the pages withhold
// them: the assistant and any API client act through these routes. Nothing
// runs, nothing is written down as replaced, the file is left as it was,
// and each refusal is in the audit trail. Reading it stays open, and
// another stack's verbs still run.
func TestTheDashboardsOwnStackIsReadNeverRun(t *testing.T) {
	root := t.TempDir()
	capture := fakeDockerOnPath(t)
	s, r := ownStackRouter(t, root, func(s *Server) []ownStackContainer {
		return dashboardAndShop(t, s, root, "just-dashboard")
	})

	file := filepath.Join(root, "Just-Dashboard", "compose.yaml")
	before, _ := os.ReadFile(file)
	for _, req := range []struct{ method, path, action string }{
		{http.MethodPost, "/docker/stacks/just-dashboard/up", "docker.stack.up"},
		{http.MethodPost, "/docker/stacks/just-dashboard/start", "docker.stack.start"},
		{http.MethodPost, "/docker/stacks/just-dashboard/pull", "docker.stack.pull"},
		{http.MethodPost, "/docker/stacks/just-dashboard/build", "docker.stack.build"},
		{http.MethodPost, "/docker/stacks/just-dashboard/stop", "docker.stack.stop"},
		{http.MethodPost, "/docker/stacks/just-dashboard/restart", "docker.stack.restart"},
		{http.MethodPost, "/docker/stacks/just-dashboard/update", "docker.stack.update"},
		{http.MethodPost, "/docker/stacks/just-dashboard/recreate", "docker.stack.recreate"},
		{http.MethodPost, "/docker/stacks/just-dashboard/down", "docker.stack.down"},
		{http.MethodPost, "/docker/stacks/just-dashboard/restart?service=backend", "docker.stack.restart"},
		{http.MethodGet, "/docker/stacks/just-dashboard/run?action=up", "docker.stack.up"},
		{http.MethodGet, "/docker/stacks/just-dashboard/run?action=stop&service=backend", "docker.stack.stop"},
		{http.MethodPut, "/docker/stacks/just-dashboard/config", "docker.stack.config.write"},
	} {
		before := countOwnStackRefusals(t, s, req.action)
		body := ""
		if req.method == http.MethodPut {
			body = `{"content":"services:\n  backend:\n    image: alpine\n"}`
		}
		rec := gwDo(r, req.method, req.path, body)
		if code, message := gwErr(rec); rec.Code != http.StatusConflict || code != "own_stack" ||
			!strings.Contains(message, "the dashboard's own stack") {
			t.Errorf("%s %s = %d %s", req.method, req.path, rec.Code, rec.Body.String())
			continue
		}
		if after := countOwnStackRefusals(t, s, req.action); after != before+1 {
			t.Errorf("%s %s: the refusal is not in the audit trail as %s (%d, then %d)", req.method, req.path, req.action, before, after)
		}
	}
	if raw, err := os.ReadFile(capture); err == nil {
		t.Fatalf("compose ran for the dashboard's own stack: %s", raw)
	}
	var recorded int
	if err := s.Store.DB.QueryRow(`SELECT COUNT(*) FROM docker_stack_deployments`).Scan(&recorded); err != nil || recorded != 0 {
		t.Fatalf("the own stack was written down as replaced: %d, %v", recorded, err)
	}
	if after, _ := os.ReadFile(file); string(after) != string(before) {
		t.Fatalf("the own stack's file was written: %s", after)
	}

	// Reading it stays open, and so does checking a draft of it.
	for _, path := range []string{"/docker/stacks/just-dashboard", "/docker/stacks/just-dashboard/config", "/docker/stacks/just-dashboard/deployments"} {
		if rec := gwDo(r, http.MethodGet, path, ""); rec.Code != http.StatusOK {
			t.Errorf("GET %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if rec := gwDo(r, http.MethodPost, "/docker/stacks/just-dashboard/validate", `{"content":"services: {}\n"}`); rec.Code == http.StatusConflict {
		t.Errorf("validate = %d %s", rec.Code, rec.Body.String())
	}

	// Another stack's verbs run.
	_ = os.Remove(capture)
	if rec := gwDo(r, http.MethodPost, "/docker/stacks/shop/up", ""); rec.Code != http.StatusOK {
		t.Fatalf("up of another stack = %d %s", rec.Code, rec.Body.String())
	}
	if raw, _ := os.ReadFile(capture); !strings.Contains(string(raw), "--project-name shop ") || !strings.Contains(string(raw), " up ") {
		t.Fatalf("another stack's up ran as %q", raw)
	}
}

func countOwnStackRefusals(t *testing.T, s *Server, action string) int {
	t.Helper()
	entries, _, err := s.Audit.List(context.Background(), audit.Filter{Action: action, Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, e := range entries {
		if !e.Success && e.Status == http.StatusConflict && e.Target == "just-dashboard" &&
			strings.Contains(e.Detail, "the dashboard's own stack") {
			n++
		}
	}
	return n
}

// The dashboard is known by what it runs, whatever its project is called:
// the container mounting its data directory, a container labelled the
// dashboard's, a backend on its image from any registry, or the shipped
// project's name. A deployment's project is the deployment's whatever it
// runs, and an image that only contains the name is not the dashboard's.
func TestTheDashboardsOwnStackIsKnownUnderAnyName(t *testing.T) {
	role := map[string]string{dashboardRoleLabel: "dashboard"}
	deployment := map[string]string{"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": "7"}
	for _, tc := range []struct {
		name       string
		containers []dockerx.Container
		self       string
		stack      string
		own        bool
	}{
		{name: "the shipped name with nothing running", stack: "just-dashboard", own: true},
		{name: "the data directory's project", self: "panel", stack: "panel", own: true,
			containers: []dockerx.Container{{ComposeStack: "panel", ComposeSvc: "api", Image: "img:1"}}},
		{name: "labelled under another name", stack: "jd", own: true,
			containers: []dockerx.Container{{ComposeStack: "jd", ComposeSvc: "proxy", Image: "caddy:2", Labels: role}}},
		{name: "its backend's image from a registry, by digest", stack: "ops", own: true,
			containers: []dockerx.Container{{ComposeStack: "ops", ComposeSvc: "backend", Image: "ghcr.io/example/just-dashboard-backend@sha256:abc"}}},
		{name: "its backend's image at a tag", stack: "ops", own: true,
			containers: []dockerx.Container{{ComposeStack: "ops", ComposeSvc: "backend", Image: "registry.example.com/just-dashboard-backend:0.9.22"}}},
		{name: "a name that only contains the image's", stack: "fork",
			containers: []dockerx.Container{{ComposeStack: "fork", ComposeSvc: "backend", Image: "my-just-dashboard-backend-fork:1"}}},
		{name: "the image under another service", stack: "tools",
			containers: []dockerx.Container{{ComposeStack: "tools", ComposeSvc: "worker", Image: "just-dashboard-backend:latest"}}},
		{name: "another stack beside the dashboard", self: "just-dashboard", stack: "shop",
			containers: []dockerx.Container{
				{ComposeStack: "just-dashboard", ComposeSvc: "backend", Image: "just-dashboard-backend:latest", Labels: role},
				{ComposeStack: "shop", ComposeSvc: "web", Image: "nginx:1.27"},
			}},
		{name: "a deployment that runs the dashboard's image", stack: "jd-e7",
			containers: []dockerx.Container{{Name: "jd-e7-backend-1", ComposeStack: "jd-e7", ComposeSvc: "backend",
				Image: "just-dashboard-backend:latest", Labels: mergeLabels(role, deployment)}}},
		{name: "a label claiming a deployment it is not named for", stack: "jd-e9", own: true,
			containers: []dockerx.Container{{Name: "jd-e9-backend-1", ComposeStack: "jd-e9", ComposeSvc: "backend",
				Image: "just-dashboard-backend:latest", Labels: deployment}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := dashboardsOwnStack(&dockerx.ComposeStack{Name: tc.stack}, tc.containers, tc.self); got != tc.own {
				t.Fatalf("own = %v, want %v", got, tc.own)
			}
		})
	}
}

func mergeLabels(sets ...map[string]string) map[string]string {
	out := map[string]string{}
	for _, set := range sets {
		for k, v := range set {
			out[k] = v
		}
	}
	return out
}

// Run under another project name, the dashboard's stack is still refused by
// its labels, and the refusal names the stack it was asked for.
func TestTheDashboardRunUnderAnotherNameIsRefusedToo(t *testing.T) {
	root := t.TempDir()
	capture := fakeDockerOnPath(t)
	_, r := ownStackRouter(t, root, func(s *Server) []ownStackContainer {
		containers := dashboardAndShop(t, s, root, "ops-panel")
		// No mount: only its labels and its backend's image say it.
		containers[0].Mounts = nil
		return containers
	})
	rec := gwDo(r, http.MethodPost, "/docker/stacks/ops-panel/restart", "")
	if code, message := gwErr(rec); rec.Code != http.StatusConflict || code != "own_stack" || !strings.HasPrefix(message, "ops-panel is the dashboard's own stack") {
		t.Fatalf("restart = %d %s", rec.Code, rec.Body.String())
	}
	if raw, err := os.ReadFile(capture); err == nil {
		t.Fatalf("compose ran: %s", raw)
	}
}

// The runner is a GET, as every socket is, and a change: a stack that became
// the dashboard's own since the last listing a page was shown, its event not
// heard yet, is refused.
func TestTheRunnerDecidesOnTheEnginesListingOfNow(t *testing.T) {
	root := t.TempDir()
	capture := fakeDockerOnPath(t)
	s, _ := ownStackRouter(t, root, func(*Server) []ownStackContainer { return nil })
	both := dashboardAndShop(t, s, root, "just-dashboard")
	shop := both[2]
	var listings atomic.Int32
	var now atomic.Pointer[ownStackContainer]
	now.Store(&shop)
	engine := ownStackEngineNow(t, func() []ownStackContainer {
		listings.Add(1)
		return []ownStackContainer{*now.Load()}
	})
	s.modules.docker = dockerx.New(engine.URL)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	s.modules.docker.NewEventLog(slog.New(slog.DiscardHandler)).Start(ctx)

	admin := &httpx.Principal{User: &auth.User{ID: 1, Username: "tester"}, Role: auth.RoleAdmin, Kind: "session", IP: "127.0.0.1"}
	r := chi.NewRouter()
	r.Use(dockerx.MarkGETs, func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			next.ServeHTTP(w, req.WithContext(httpx.WithPrincipal(req.Context(), admin)))
		})
	}, httpx.AuditMutations(s.Audit))
	s.mountDockerRoutes(r)

	// The listing is kept from a second after the event stream connects.
	shown := func() {
		t.Helper()
		if rec := gwDo(r, http.MethodGet, "/docker/containers", ""); rec.Code != http.StatusOK {
			t.Fatalf("containers = %d %s", rec.Code, rec.Body.String())
		}
	}
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		shown()
		before := listings.Load()
		if shown(); listings.Load() == before {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no listing was kept")
		}
	}
	own := shop
	own.Labels = map[string]string{dashboardRoleLabel: "dashboard"}
	now.Store(&own)
	rec := gwDo(r, http.MethodGet, "/docker/stacks/shop/run?action=up", "")
	if code, _ := gwErr(rec); rec.Code != http.StatusConflict || code != "own_stack" {
		t.Fatalf("run = %d %s", rec.Code, rec.Body.String())
	}
	if raw, err := os.ReadFile(capture); err == nil {
		t.Fatalf("compose ran: %s", raw)
	}
}

// The runner refused before its socket opened reached a browser only as a
// socket that would not connect, so the page said nothing of why. Opened as
// a socket, the refusal is said on it, where the run console shows it, still
// audited once and running nothing; a plain request still answers 409.
func TestARefusedRunOfTheOwnStackSaysWhyOnTheSocket(t *testing.T) {
	root := t.TempDir()
	capture := fakeDockerOnPath(t)
	s, r := ownStackRouter(t, root, func(s *Server) []ownStackContainer {
		return dashboardAndShop(t, s, root, "just-dashboard")
	})
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)

	before := countOwnStackRefusals(t, s, "docker.stack.up")
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/docker/stacks/just-dashboard/run?action=up"
	conn, resp, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("the socket did not open (%d): %v", status, err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	var envelope struct {
		Type  string `json:"type"`
		Error string `json:"error"`
	}
	if err := conn.ReadJSON(&envelope); err != nil {
		t.Fatalf("reading the refusal: %v", err)
	}
	if envelope.Type != "error" || !strings.HasPrefix(envelope.Error, "just-dashboard is the dashboard's own stack") {
		t.Fatalf("the socket said %+v", envelope)
	}
	if after := countOwnStackRefusals(t, s, "docker.stack.up"); after != before+1 {
		t.Fatalf("the refusal is not in the audit trail once (%d, then %d)", before, after)
	}
	if raw, err := os.ReadFile(capture); err == nil {
		t.Fatalf("compose ran for the dashboard's own stack: %s", raw)
	}
}

// A dashboard the listing alone cannot tell (no role label, an image of its
// own name, a project of another name) is known to the server by the data
// directory it mounts. The stack reads say so, so the pages withhold the
// verbs the routes refuse, and say nothing of another stack.
func TestTheStackReadsSayWhichIsTheDashboardsOwn(t *testing.T) {
	root := t.TempDir()
	fakeDockerOnPath(t)
	_, r := ownStackRouter(t, root, func(s *Server) []ownStackContainer {
		containers := dashboardAndShop(t, s, root, "ops-panel")
		for i := range containers[:2] {
			containers[i].Labels = nil
			containers[i].Image = "registry.example.com/ops/panel:3"
		}
		return containers
	})
	rec := gwDo(r, http.MethodGet, "/docker/stacks/", "")
	var list []struct {
		Name string `json:"name"`
		Own  *bool  `json:"own"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); rec.Code != http.StatusOK || err != nil {
		t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
	}
	own := map[string]bool{}
	for _, st := range list {
		if st.Own != nil {
			own[st.Name] = *st.Own
		}
	}
	if !own["ops-panel"] || len(own) != 1 {
		t.Fatalf("the list says own of %v", own)
	}
	rec = gwDo(r, http.MethodGet, "/docker/stacks/ops-panel", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"own":true`) {
		t.Fatalf("detail = %d %s", rec.Code, rec.Body.String())
	}
	rec = gwDo(r, http.MethodGet, "/docker/stacks/shop", "")
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"own"`) {
		t.Fatalf("another stack's detail = %d %s", rec.Code, rec.Body.String())
	}
	if rec := gwDo(r, http.MethodPost, "/docker/stacks/ops-panel/stop", ""); rec.Code != http.StatusConflict {
		t.Fatalf("stop = %d %s", rec.Code, rec.Body.String())
	}
}

// The runner names its audit entry for the action it runs, which the
// request chooses, so an action it does not run is refused before it names
// one: under one fixed name, as not done, whatever the request called it,
// on the dashboard's own stack as on another, and nothing runs. The POST
// verbs name theirs by their route, which the request cannot choose.
func TestARunOfAnActionComposeIsNotRunForIsRefusedUnderAFixedName(t *testing.T) {
	root := t.TempDir()
	capture := fakeDockerOnPath(t)
	s, r := ownStackRouter(t, root, func(s *Server) []ownStackContainer {
		return dashboardAndShop(t, s, root, "just-dashboard")
	})
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)

	const madeUp = "made.up%0Aentry"
	for _, stack := range []string{"shop", "just-dashboard"} {
		rec := gwDo(r, http.MethodGet, "/docker/stacks/"+stack+"/run?action="+madeUp, "")
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: a plain request = %d %s", stack, rec.Code, rec.Body.String())
		}
		// Opened as a socket, as the page opens it: refused before it opens.
		url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/docker/stacks/" + stack + "/run?action=" + madeUp
		conn, resp, err := websocket.DefaultDialer.Dial(url, nil)
		if err == nil {
			conn.Close()
			t.Errorf("%s: the socket opened for an action compose is not run for", stack)
		} else if resp == nil || resp.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: the socket was refused with %v", stack, resp)
		}
	}

	entries, _, err := s.Audit.List(context.Background(), audit.Filter{ActionPrefixes: []string{"docker.stack."}, Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	refused := 0
	for _, e := range entries {
		if e.Action != "docker.stack.run" {
			t.Errorf("an entry named by the request: %q (%s, done %v)", e.Action, e.Target, e.Success)
			continue
		}
		if e.Success || e.Status != http.StatusBadRequest || !strings.Contains(e.Detail, "not a compose action") ||
			strings.Contains(e.Detail, "made") {
			t.Errorf("the refusal reads %+v", e)
		}
		refused++
	}
	if refused != 4 {
		t.Errorf("%d refusals written down, want one for each of the 4 asks", refused)
	}
	if raw, err := os.ReadFile(capture); err == nil {
		t.Fatalf("compose ran: %s", raw)
	}
}

// The containers list and its live feed say which containers are the
// dashboard's own by the server's word, as the stack reads do, so the
// Containers list leaves a dashboard known only by the data directory it
// mounts out of a chosen Stop as the Stacks pages withhold its verbs. Said
// to a reader below system.admin too, whose labels are withheld, and never
// of another project's containers.
func TestTheContainersReadSaysWhichAreTheDashboardsOwn(t *testing.T) {
	for _, role := range []auth.Role{auth.RoleAdmin, auth.RoleReadOnly} {
		t.Run(string(role), func(t *testing.T) {
			root := t.TempDir()
			_, r := ownStackRouterAs(t, root, role, func(s *Server) []ownStackContainer {
				containers := dashboardAndShop(t, s, root, "ops-panel")
				// Only the data directory its backend mounts says it.
				for i := range containers[:2] {
					containers[i].Labels = nil
					containers[i].Image = "registry.example.com/ops/panel:3"
				}
				return containers
			})
			want := map[string]bool{"ops-panel-backend-1": true, "ops-panel-frontend-1": true, "shop-web-1": false}
			read := func(where string, raw []byte) {
				t.Helper()
				var list []struct {
					Name string `json:"name"`
					Own  *bool  `json:"own"`
				}
				if err := json.Unmarshal(raw, &list); err != nil || len(list) != len(want) {
					t.Fatalf("%s: %s (%v)", where, raw, err)
				}
				for _, c := range list {
					if got := c.Own != nil && *c.Own; got != want[c.Name] {
						t.Errorf("%s: %s own = %v, want %v", where, c.Name, got, want[c.Name])
					}
				}
			}
			rec := gwDo(r, http.MethodGet, "/docker/containers/", "")
			if rec.Code != http.StatusOK {
				t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
			}
			read("the list", rec.Body.Bytes())

			srv := httptest.NewServer(r)
			t.Cleanup(srv.Close)
			url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/docker/containers/stream"
			conn, resp, err := websocket.DefaultDialer.Dial(url, nil)
			if err != nil {
				status := 0
				if resp != nil {
					status = resp.StatusCode
				}
				t.Fatalf("could not open the feed (%d): %v", status, err)
			}
			defer conn.Close()
			_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
			for {
				kind, data := readFrame(t, conn)
				if kind == "containers" {
					read("the feed", data)
					break
				}
			}
		})
	}
}

// The live feed's update is one value every reader's socket is sent, so
// saying which containers are the dashboard's writes a copy, never it.
func TestMarkingTheDashboardsContainersLeavesTheListingAsItWas(t *testing.T) {
	s := testServer(t)
	list := []dockerx.Container{
		{Name: "jd-backend-1", ComposeStack: "jd", ComposeSvc: "backend", Image: "just-dashboard-backend:1"},
		{Name: "shop-web-1", ComposeStack: "shop", ComposeSvc: "web", Image: "nginx:1.27"},
		{Name: "lonely", Image: "busybox"},
	}
	marked := s.markDashboardsOwnContainers(list)
	if !marked[0].Own || marked[1].Own || marked[2].Own {
		t.Fatalf("marked = %+v", marked)
	}
	for _, c := range list {
		if c.Own {
			t.Fatalf("the listing it was handed was written: %+v", list)
		}
	}
	if s.markDashboardsOwnContainers(nil) != nil {
		t.Fatal("no listing became one")
	}
}

// dashboardsOwnStack asks dashboardsOwnProjects of one stack, as the Stacks
// routes do.
func dashboardsOwnStack(stack *dockerx.ComposeStack, containers []dockerx.Container, self string) bool {
	return dashboardsOwnProjects(containers, self).own(stack)
}
