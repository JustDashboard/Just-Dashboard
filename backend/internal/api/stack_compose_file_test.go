package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// stackFileRouter serves the stack routes over a Docker that holds one
// container of the project "shop", labelled as made from configFile in dir.
// The files module may read only root.
func stackFileRouter(t *testing.T, role auth.Role, root, dir, configFile string) (*Server, http.Handler) {
	t.Helper()
	return stackLabelRouter(t, role, root, map[string]string{
		"com.docker.compose.project":              "shop",
		"com.docker.compose.service":              "web",
		"com.docker.compose.project.working_dir":  dir,
		"com.docker.compose.project.config_files": configFile,
		"com.docker.compose.config-hash":          "aaaa",
	})
}

// stackLabelRouter is stackFileRouter over one container with these labels.
func stackLabelRouter(t *testing.T, role auth.Role, root string, containerLabels map[string]string) (*Server, http.Handler) {
	t.Helper()
	s := testServer(t)
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			labels, _ := json.Marshal(containerLabels)
			_, _ = w.Write([]byte(`[{"Id":"c1","Names":["/shop-web-1"],"Image":"nginx:1.27","ImageID":"sha256:1","State":"running","Status":"Up","Labels":` + string(labels) + `,"Ports":[]}]`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(engine.Close)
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
	s.mountDockerRoutes(r)
	return s, r
}

func writeStackFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// Every reader of the stack page reads its compose file, as every reader of
// Files reads a file: within JD_FILE_ROOTS, and no further.
func TestStackConfigIsReadAsFilesReadsIt(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")

	_, inside := stackFileRouter(t, auth.RoleReadOnly, root, dir, filepath.Join(dir, "compose.yaml"))
	rec := gwDo(inside, http.MethodGet, "/docker/stacks/shop/config", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "nginx:1.27") {
		t.Fatalf("a file inside the roots is read: %d %s", rec.Code, rec.Body.String())
	}

	outside := filepath.Join(t.TempDir(), "secret.yaml")
	writeStackFile(t, outside, "PASSWORD=hunter2\n")
	_, out := stackFileRouter(t, auth.RoleAdmin, root, dir, outside)
	for _, path := range []string{"/docker/stacks/shop/config", "/docker/stacks/shop/preview"} {
		rec = gwDo(out, http.MethodGet, path, "")
		if rec.Code != http.StatusForbidden || strings.Contains(rec.Body.String(), "hunter2") {
			t.Errorf("%s: a label naming a file outside the roots = %d %s", path, rec.Code, rec.Body.String())
		}
	}
}

func TestStackConfigRefusesAPipeWithoutWaitingOnIt(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	fifo := filepath.Join(dir, "compose.yaml")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skip("no fifo here:", err)
	}
	_, r := stackFileRouter(t, auth.RoleAdmin, root, dir, fifo)
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- gwDo(r, http.MethodGet, "/docker/stacks/shop/config", "") }()
	select {
	case rec := <-done:
		if rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("a pipe is no compose file: %d %s", rec.Code, rec.Body.String())
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the read waited on a pipe with no writer")
	}
}

// A record keeps the file it was deployed from, and shows it to the same
// readers the file itself is shown to.
func TestStackDeploymentRecordHoldsTheRoots(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	s, r := stackFileRouter(t, auth.RoleAdmin, root, dir, filepath.Join(dir, "compose.yaml"))
	ctx := context.Background()

	inside, err := s.modules.dockerDeploys.Record(ctx, dockerx.StackDeployment{Project: "shop", WorkingDir: dir, Config: "inside: true\n"})
	if err != nil {
		t.Fatal(err)
	}
	outsideDir := t.TempDir()
	outside, err := s.modules.dockerDeploys.Record(ctx, dockerx.StackDeployment{Project: "shop", WorkingDir: outsideDir, Config: "PASSWORD: hunter2\n"})
	if err != nil {
		t.Fatal(err)
	}
	read := func(id int64) map[string]any {
		rec := gwDo(r, http.MethodGet, "/docker/stacks/shop/deployments/"+itoa64(id), "")
		var body map[string]any
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &body) != nil {
			t.Fatalf("record %d: %d %s", id, rec.Code, rec.Body.String())
		}
		return body
	}
	if body := read(inside); body["config"] != "inside: true\n" || body["withheld"] != nil {
		t.Errorf("a record from inside the roots keeps its file: %v", body)
	}
	if body := read(outside); body["config"] != nil || body["withheld"] != true {
		t.Errorf("a record from outside the roots is withheld: %v", body)
	}

	// Recording reads the file as the config route does: a label naming a
	// file outside the roots records no file.
	secret := filepath.Join(outsideDir, "secret.yaml")
	writeStackFile(t, secret, "PASSWORD: hunter2\n")
	stack := &dockerx.ComposeStack{Name: "shop", WorkingDir: dir, ConfigFiles: []string{secret}}
	s.recordStackDeploymentAs(ctx, "tester", stack, string(dockerx.ComposeUp))
	latest, err := s.modules.dockerDeploys.Latest(ctx, "shop")
	if err != nil || latest == nil || strings.Contains(latest.Config, "hunter2") {
		t.Errorf("the record holds a file from outside the roots: %+v %v", latest, err)
	}
}

func itoa64(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}
