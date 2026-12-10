package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/docker/docker/api/types/filters"
)

// removalEngine is an Engine holding a compose project's containers and
// networks: it lists them (by label where asked), stops and removes
// containers and removes networks, writing each change down. refuse makes
// it refuse every removal, as a daemon that cannot.
type removalEngine struct {
	mu         sync.Mutex
	containers []map[string]any
	networks   []map[string]any
	calls      []string
	refuse     bool
}

func (e *removalEngine) serve(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.mu.Lock()
		defer e.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		path := r.URL.Path
		if i := strings.Index(path[1:], "/"); strings.HasPrefix(path, "/v1.") && i > 0 {
			path = path[i+1:]
		}
		switch {
		case path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case r.Method == http.MethodGet && path == "/containers/json":
			args, _ := filters.FromJSON(r.URL.Query().Get("filters"))
			list := []map[string]any{}
			for _, c := range e.containers {
				labels, _ := c["Labels"].(map[string]string)
				keep := true
				for _, want := range args.Get("label") {
					key, value, _ := strings.Cut(want, "=")
					keep = keep && labels[key] == value
				}
				if keep {
					list = append(list, c)
				}
			}
			_ = json.NewEncoder(w).Encode(list)
		case e.refuse && r.Method != http.MethodGet:
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"message":"the daemon is busy"}`))
		case r.Method == http.MethodPost && strings.HasSuffix(path, "/stop"):
			e.calls = append(e.calls, "stop "+strings.TrimSuffix(strings.TrimPrefix(path, "/containers/"), "/stop"))
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && strings.HasPrefix(path, "/containers/"):
			id := strings.TrimPrefix(path, "/containers/")
			e.calls = append(e.calls, "remove "+id)
			e.containers = slices.DeleteFunc(e.containers, func(c map[string]any) bool { return c["Id"] == id })
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && path == "/networks":
			_ = json.NewEncoder(w).Encode(e.networks)
		case r.Method == http.MethodDelete && strings.HasPrefix(path, "/networks/"):
			id := strings.TrimPrefix(path, "/networks/")
			e.calls = append(e.calls, "remove network "+id)
			e.networks = slices.DeleteFunc(e.networks, func(n map[string]any) bool { return n["Id"] == id })
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func removalContainer(id, name, state string, labels map[string]string, networks ...string) map[string]any {
	attached := map[string]any{}
	for _, n := range networks {
		attached[n] = map[string]any{}
	}
	return map[string]any{
		"Id": id, "Names": []string{"/" + name}, "Image": "nginx:1.27", "ImageID": "sha256:1",
		"State": state, "Status": state, "Labels": labels, "Ports": []any{},
		"NetworkSettings": map[string]any{"Networks": attached},
	}
}

func removalNetwork(id, name, project string) map[string]any {
	return map[string]any{"Id": id, "Name": name, "Driver": "bridge", "Scope": "local",
		"Labels": map[string]string{"com.docker.compose.project": project}}
}

// failingDockerOnPath is fakeDockerOnPath for a compose that refuses: it
// writes its argv down and exits 1, as `down` does on a variable it misses.
func failingDockerOnPath(t *testing.T) (capture string) {
	t.Helper()
	bin := t.TempDir()
	capture = filepath.Join(t.TempDir(), "argv")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"" + capture + "\"\n" +
		"echo 'required variable DATABASE_URL is missing a value' >&2\nexit 1\n"
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return capture
}

func removerOver(t *testing.T, engine *removalEngine) *deploymentResourceRemover {
	t.Helper()
	remover := &deploymentResourceRemover{docker: dockerx.New(engine.serve(t).URL)}
	t.Cleanup(func() { _ = remover.docker.Close() })
	return remover
}

// An archived deployment whose folder and containers are both gone left its
// compose network behind, and its removal failed on the missing folder: the
// network nothing is attached to goes by the project's label, and another
// project's stays.
func TestRemovingAStackWhoseFolderAndContainersAreGoneTakesItsNetwork(t *testing.T) {
	capture := fakeDockerOnPath(t)
	engine := &removalEngine{networks: []map[string]any{
		removalNetwork("n1", "jd-e7_default", "jd-e7"),
		removalNetwork("n2", "blog_default", "blog"),
	}}
	remover := removerOver(t, engine)
	target := deploy.RemovalTarget{Kind: "compose_stack", ResourceID: "jd-e7", WorkingDirectory: filepath.Join(t.TempDir(), "gone")}
	if err := remover.RemoveManagedResource(context.Background(), target); err != nil {
		t.Fatal(err)
	}
	if strings.Join(engine.calls, "|") != "remove network n1" {
		t.Fatalf("calls = %q", engine.calls)
	}
	if _, err := os.Stat(capture); !os.IsNotExist(err) {
		t.Fatalf("compose ran for a folder that is gone: %v", err)
	}
	if len(remover.byLabel) != 1 || remover.byLabel[0].Project != "jd-e7" ||
		strings.Join(remover.byLabel[0].Networks, ",") != "jd-e7_default" || len(remover.byLabel[0].Containers) != 0 {
		t.Fatalf("for the audit = %+v", remover.byLabel)
	}
}

// A deployment's stack whose --env-file was a temporary one: compose cannot
// read it (the label's env file is gone, and the folder's file wants a
// variable only the deployment held), and its failed `down` was counted as a
// removal while the containers ran on. They are taken down by the label.
func TestRemovingAStackComposeCannotReadTakesItDownByItsLabel(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "checkout")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: ${IMAGE:?}\n")
	labels := map[string]string{
		"com.docker.compose.project":                  "jd-e7",
		"com.docker.compose.service":                  "web",
		"com.docker.compose.project.working_dir":      dir,
		"com.docker.compose.project.config_files":     filepath.Join(dir, "compose.yaml"),
		"com.docker.compose.project.environment_file": filepath.Join(dir, ".just-dashboard-env-123"),
	}
	capture := failingDockerOnPath(t)
	engine := &removalEngine{
		containers: []map[string]any{removalContainer("c1", "jd-e7-web-1", "exited", labels, "jd-e7_default")},
		networks:   []map[string]any{removalNetwork("n1", "jd-e7_default", "jd-e7")},
	}
	remover := removerOver(t, engine)
	target := deploy.RemovalTarget{Kind: "compose_stack", ResourceID: "jd-e7", WorkingDirectory: dir}
	if err := remover.RemoveManagedResource(context.Background(), target); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(capture)
	if want := "compose --project-name jd-e7 --project-directory " + dir + " -f " + filepath.Join(dir, "compose.yaml") +
		" down --remove-orphans\n"; string(raw) != want {
		t.Fatalf("compose\n got %q\nwant %q", raw, want)
	}
	if strings.Join(engine.calls, "|") != "remove c1|remove network n1" {
		t.Fatalf("calls = %q", engine.calls)
	}
	if len(remover.byLabel) != 1 || strings.Join(remover.byLabel[0].Containers, ",") != "jd-e7-web-1" {
		t.Fatalf("for the audit = %+v", remover.byLabel)
	}

	// And where Docker will not remove them either, the removal fails and says
	// both, rather than counting a stack that still runs as removed.
	failingDockerOnPath(t)
	refused := &removalEngine{refuse: true,
		containers: []map[string]any{removalContainer("c1", "jd-e7-web-1", "exited", labels, "jd-e7_default")}}
	err := removerOver(t, refused).RemoveManagedResource(context.Background(), target)
	if err == nil || !strings.Contains(err.Error(), "compose down exited with status 1") || !strings.Contains(err.Error(), "the daemon is busy") {
		t.Fatalf("a removal nothing took = %v", err)
	}
}
