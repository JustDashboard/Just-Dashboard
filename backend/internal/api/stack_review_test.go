package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/go-chi/chi/v5"
)

// engineContainer is one entry of the Engine's container list.
type engineContainer struct {
	ID, Name, State, Status string
	Labels                  map[string]string
}

// reviewEngine is an Engine that lists these containers and streams these
// events, held open as the daemon holds its stream.
func reviewEngine(t *testing.T, containers []engineContainer, events ...map[string]any) *httptest.Server {
	t.Helper()
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			list := []map[string]any{}
			for _, c := range containers {
				list = append(list, map[string]any{
					"Id": c.ID, "Names": []string{"/" + c.Name}, "Image": "nginx:1.27", "ImageID": "sha256:1",
					"State": c.State, "Status": c.Status, "Labels": c.Labels, "Ports": []any{},
				})
			}
			_ = json.NewEncoder(w).Encode(list)
		case strings.HasSuffix(r.URL.Path, "/events"):
			enc := json.NewEncoder(w)
			for _, ev := range events {
				_ = enc.Encode(ev)
			}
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

// reviewStackRouter is the docker routes over that Engine, with compose
// stacks found under root and files read within it, as role.
func reviewStackRouter(t *testing.T, role auth.Role, root string, engine *httptest.Server, events int) (*Server, http.Handler) {
	t.Helper()
	s := testServer(t)
	s.Cfg.ComposeRoots = []string{root}
	original, originalFiles, originalEvents := s.modules.docker, s.modules.files, s.modules.dockerEvents
	s.modules.docker = dockerx.New(engine.URL)
	s.modules.files = files.New([]string{root})
	s.modules.dockerEvents = s.modules.docker.NewEventLog(s.Log)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() {
		cancel()
		_ = s.modules.docker.Close()
		s.modules.docker, s.modules.files, s.modules.dockerEvents = original, originalFiles, originalEvents
	})
	s.modules.dockerEvents.Start(ctx)
	deadline := time.Now().Add(10 * time.Second)
	for len(s.modules.dockerEvents.Recent(events+1, nil, "")) < events {
		if time.Now().After(deadline) {
			t.Fatal("the recorder never read the engine's events")
		}
		time.Sleep(10 * time.Millisecond)
	}
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			p := &httpx.Principal{User: &auth.User{ID: 1, Username: "tester"}, Role: role, Kind: "session", IP: "127.0.0.1"}
			next.ServeHTTP(w, req.WithContext(httpx.WithPrincipal(req.Context(), p)))
		})
	})
	s.mountDockerRoutes(r)
	return s, r
}

const (
	reviewWebID     = "cccccccccccc3333cccccccccccc3333cccccccccccc3333cccccccccccc3333"
	reviewMigrateID = "dddddddddddd4444dddddddddddd4444dddddddddddd4444dddddddddddd4444"
)

func shopJobContainers(dir string) []engineContainer {
	labels := func(service string) map[string]string {
		return map[string]string{
			"com.docker.compose.project":              "shop",
			"com.docker.compose.service":              service,
			"com.docker.compose.project.working_dir":  dir,
			"com.docker.compose.project.config_files": filepath.Join(dir, "compose.yaml"),
		}
	}
	return []engineContainer{
		{ID: reviewWebID, Name: "shop-web-1", State: "running", Status: "Up 5 minutes", Labels: labels("web")},
		{ID: reviewMigrateID, Name: "shop-migrate-1", State: "exited", Status: "Exited (0) 4 minutes ago", Labels: labels("migrate")},
	}
}

// The edit is checked with the rest of the stack: in its file's place among
// the stack's -f files, with its name and --env-file, as Deploy will read it.
func TestAStackDraftIsValidatedAsTheStackIsRun(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop-prod")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	writeStackFile(t, filepath.Join(dir, "compose.prod.yaml"), "services:\n  web:\n    restart: always\n")
	writeStackFile(t, filepath.Join(dir, "prod.env"), "TAG=1\n")
	capture := fakeDockerOnPath(t)
	_, r := stackLabelRouter(t, auth.RoleAdmin, root,
		shopProdLabels(dir, filepath.Join(dir, "compose.yaml"), filepath.Join(dir, "compose.prod.yaml")))

	for _, req := range []struct{ method, path, body string }{
		{http.MethodPost, "/docker/stacks/shop/validate", `{"content":"services:\n  web:\n    image: nginx:1.28\n"}`},
		{http.MethodPut, "/docker/stacks/shop/config", `{"content":"services:\n  web:\n    image: nginx:1.28\n"}`},
	} {
		if err := os.Remove(capture); err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		rec := gwDo(r, req.method, req.path, req.body)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s = %d %s", req.method, req.path, rec.Code, rec.Body.String())
		}
		raw, err := os.ReadFile(capture)
		if err != nil {
			t.Fatal(err)
		}
		want := "compose --project-name shop --project-directory " + dir + " -f - -f " + filepath.Join(dir, "compose.prod.yaml") +
			" --env-file " + filepath.Join(dir, "prod.env") + " config --quiet\n"
		if first, _, _ := strings.Cut(string(raw), "\n"); first+"\n" != want {
			t.Fatalf("%s %s checked as\n got %q\nwant %q", req.method, req.path, first, want)
		}
	}
}

// A service name is refused before anything is written down or run: after
// the verb, one starting with a dash is an option of compose's.
func TestAStackActionRefusesAServiceThatIsAFlag(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop-prod")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	writeStackFile(t, filepath.Join(dir, "prod.env"), "TAG=1\n")
	capture := fakeDockerOnPath(t)
	_, r := stackLabelRouter(t, auth.RoleAdmin, root, shopProdLabels(dir, filepath.Join(dir, "compose.yaml")))

	for _, path := range []string{
		"/docker/stacks/shop/start?service=--timeout%3D0",
		"/docker/stacks/shop/pull?service=-q",
	} {
		if rec := gwDo(r, http.MethodPost, path, ""); rec.Code != http.StatusBadRequest {
			t.Errorf("POST %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if rec := gwDo(r, http.MethodGet, "/docker/stacks/shop/run?action=start&service=-t0", ""); rec.Code != http.StatusBadRequest {
		t.Errorf("the runner = %d %s", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(capture); !os.IsNotExist(err) {
		t.Fatalf("compose ran for a flag: %v", err)
	}
	if rec := gwDo(r, http.MethodGet, "/docker/stacks/shop/deployments", ""); strings.Contains(rec.Body.String(), `"project":"shop"`) {
		t.Fatalf("a refused action was written down: %s", rec.Body.String())
	}
}

// Removing an archived deployment's stack takes down that deployment's
// project: by its name, as its containers record compose ran it. Run in the
// folder with no name, `down` reached the project compose names after the
// folder, which is not the deployment's.
func TestRemovingADeploymentsStackTakesDownItsOwnProject(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "checkout")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	writeStackFile(t, filepath.Join(dir, "release.yaml"), "services:\n  web:\n    image: nginx@sha256:1\n")
	target := deploy.RemovalTarget{Kind: "compose_stack", ResourceID: "jd-e7", WorkingDirectory: dir}

	live := &removalEngine{containers: []map[string]any{removalContainer(reviewWebID, "jd-e7-web-1", "exited", map[string]string{
		"com.docker.compose.project":              "jd-e7",
		"com.docker.compose.service":              "web",
		"com.docker.compose.project.working_dir":  dir,
		"com.docker.compose.project.config_files": filepath.Join(dir, "compose.yaml") + "," + filepath.Join(dir, "release.yaml"),
		"io.just-dashboard.managed":               "true",
		"io.just-dashboard.environment-id":        "7",
	})}}
	capture := fakeDockerOnPath(t)
	remover := removerOver(t, live)
	if err := remover.RemoveManagedResource(context.Background(), target); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(capture)
	want := "compose --project-name jd-e7 --project-directory " + dir + " -f " + filepath.Join(dir, "compose.yaml") +
		" -f " + filepath.Join(dir, "release.yaml") + " down --remove-orphans\n"
	if err != nil || string(raw) != want {
		t.Fatalf("down\n got %q (%v)\nwant %q", raw, err, want)
	}

	// Its containers gone already: still the deployment's project, by name.
	if err := os.Remove(capture); err != nil {
		t.Fatal(err)
	}
	gone := removerOver(t, &removalEngine{})
	if err := gone.RemoveManagedResource(context.Background(), target); err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(capture)
	want = "compose --project-name jd-e7 --project-directory " + dir + " -f " + filepath.Join(dir, "compose.yaml") + " down --remove-orphans\n"
	if err != nil || string(raw) != want {
		t.Fatalf("down with no containers\n got %q (%v)\nwant %q", raw, err, want)
	}
}

func listedStackState(t *testing.T, r http.Handler, name string) (string, string) {
	t.Helper()
	rec := gwDo(r, http.MethodGet, "/docker/stacks", "")
	var list []struct {
		Name    string `json:"name"`
		State   string `json:"state"`
		Summary string `json:"summary"`
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &list) != nil {
		t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
	}
	for _, st := range list {
		if st.Name == name {
			return st.State, st.Summary
		}
	}
	t.Fatalf("no stack %s in %s", name, rec.Body.String())
	return "", ""
}

// A migration that ran once and exited 0 with nobody asking is done: the
// list says Running, as the stack's page says "1 running · 1 finished",
// where it said Partially running. One somebody stopped is still stopped.
func TestTheStackListCountsAFinishedJobAsDone(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"),
		"services:\n  web:\n    image: nginx:1.27\n  migrate:\n    image: nginx:1.27\n")
	at := time.Now().Add(-4 * time.Minute)
	attrs := map[string]string{"name": "shop-migrate-1", "com.docker.compose.project": "shop", "com.docker.compose.service": "migrate"}

	unasked := reviewEngine(t, shopJobContainers(dir),
		engineEvent(at.Add(-time.Second), "container", "start", reviewMigrateID, attrs),
		engineEvent(at, "container", "die", reviewMigrateID, map[string]string{"name": "shop-migrate-1",
			"com.docker.compose.project": "shop", "com.docker.compose.service": "migrate", "exitCode": "0"}))
	_, r := reviewStackRouter(t, auth.RoleReadOnly, root, unasked, 2)
	if state, summary := listedStackState(t, r, "shop"); state != "running" || summary != "Running · 1/2 services · 1 finished" {
		t.Fatalf("a finished job: %s (%s)", state, summary)
	}
	// Each service says it too, for the list's line and strip.
	if list := gwDo(r, http.MethodGet, "/docker/stacks", "").Body.String(); strings.Count(list, `"finished":true`) != 1 ||
		!strings.Contains(list, `"name":"migrate","container":"`+reviewMigrateID+`","state":"exited","status":"Exited (0) 4 minutes ago","image":"nginx:1.27","ports":[],"finished":true`) {
		t.Fatalf("the job's service does not say finished: %s", list)
	}
	// The detail says it the same way.
	rec := gwDo(r, http.MethodGet, "/docker/stacks/shop", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"state":"running"`) {
		t.Fatalf("detail = %d %s", rec.Code, rec.Body.String())
	}

	asked := reviewEngine(t, shopJobContainers(dir),
		engineEvent(at.Add(-time.Second), "container", "kill", reviewMigrateID, map[string]string{"name": "shop-migrate-1",
			"com.docker.compose.project": "shop", "signal": "15"}),
		engineEvent(at, "container", "die", reviewMigrateID, attrs))
	_, r = reviewStackRouter(t, auth.RoleReadOnly, root, asked, 2)
	if state, _ := listedStackState(t, r, "shop"); state != "partial" {
		t.Fatalf("a job somebody stopped reads %s, want partial", state)
	}
}

// A folder found on disk lists as compose names its project (My.Blog as
// myblog). An address kept from before still opens its page, which moves to
// the name; nothing acts on a stack by its folder's name.
func TestAnOldAddressOfAFolderStillOpensItsStack(t *testing.T) {
	root := t.TempDir()
	writeStackFile(t, filepath.Join(root, "My.Blog", "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	capture := fakeDockerOnPath(t)
	_, r := reviewStackRouter(t, auth.RoleAdmin, root, reviewEngine(t, nil), 0)

	rec := gwDo(r, http.MethodGet, "/docker/stacks/My.Blog", "")
	var detail struct {
		Name string `json:"name"`
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &detail) != nil || detail.Name != "myblog" {
		t.Fatalf("old address = %d %s", rec.Code, rec.Body.String())
	}
	if rec = gwDo(r, http.MethodGet, "/docker/stacks/myblog", ""); rec.Code != http.StatusOK {
		t.Fatalf("its name = %d %s", rec.Code, rec.Body.String())
	}
	for _, req := range []struct{ method, path string }{
		{http.MethodPost, "/docker/stacks/My.Blog/up"},
		{http.MethodGet, "/docker/stacks/My.Blog/config"},
		{http.MethodGet, "/docker/stacks/My.Blog/preview"},
		// Every other route that names a stack, the verbs and the editor's
		// included: the folder's name reaches none of them.
		{http.MethodGet, "/docker/stacks/My.Blog/routes"},
		{http.MethodGet, "/docker/stacks/My.Blog/run?action=up"},
		{http.MethodPost, "/docker/stacks/My.Blog/validate"},
		{http.MethodPut, "/docker/stacks/My.Blog/config"},
		{http.MethodPost, "/docker/stacks/My.Blog/start"},
		{http.MethodPost, "/docker/stacks/My.Blog/pull"},
		{http.MethodPost, "/docker/stacks/My.Blog/build"},
		{http.MethodPost, "/docker/stacks/My.Blog/stop"},
		{http.MethodPost, "/docker/stacks/My.Blog/restart"},
		{http.MethodPost, "/docker/stacks/My.Blog/update"},
		{http.MethodPost, "/docker/stacks/My.Blog/recreate"},
		{http.MethodPost, "/docker/stacks/My.Blog/down"},
	} {
		body := ""
		if req.method != http.MethodGet {
			body = `{"content":"services: {}\n"}`
		}
		if rec = gwDo(r, req.method, req.path, body); rec.Code != http.StatusNotFound {
			t.Errorf("%s %s by the folder's name = %d %s", req.method, req.path, rec.Code, rec.Body.String())
		}
	}
	// The detail asks compose its services (an administrator's read); nothing
	// was brought up.
	raw, _ := os.ReadFile(capture)
	for _, run := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		if !strings.HasSuffix(run, " config --services") {
			t.Fatalf("compose ran by a folder's name: %s", raw)
		}
	}
	if rec = gwDo(r, http.MethodGet, "/docker/stacks/Nothing.Here", ""); rec.Code != http.StatusNotFound {
		t.Fatalf("an address of nothing = %d", rec.Code)
	}
}
