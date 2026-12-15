package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// fakeDockerOnPath puts a docker on PATH that writes its argv to a file and
// does nothing else; the test never reaches the real docker.
func fakeDockerOnPath(t *testing.T) (capture string) {
	t.Helper()
	bin := t.TempDir()
	capture = filepath.Join(t.TempDir(), "argv")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$JD_FAKE_DOCKER_ARGV\"\n"
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("JD_FAKE_DOCKER_ARGV", capture)
	return capture
}

// shopProdLabels are a container's labels from `docker compose -p shop -f
// compose.yaml -f compose.prod.yaml --env-file prod.env up` run in a folder
// named shop-prod.
func shopProdLabels(dir string, configFiles ...string) map[string]string {
	return map[string]string{
		"com.docker.compose.project":                  "shop",
		"com.docker.compose.service":                  "web",
		"com.docker.compose.project.working_dir":      dir,
		"com.docker.compose.project.config_files":     strings.Join(configFiles, ","),
		"com.docker.compose.project.environment_file": filepath.Join(dir, "prod.env"),
	}
}

func TestAStackActionRunsComposeAsTheStackWasStarted(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop-prod")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	writeStackFile(t, filepath.Join(dir, "compose.prod.yaml"), "services:\n  web:\n    restart: always\n")
	writeStackFile(t, filepath.Join(dir, "prod.env"), "TAG=1\n")
	// Compose reads the --env-file it was given instead of this one.
	writeStackFile(t, filepath.Join(dir, ".env"), "TAG=0\n")
	capture := fakeDockerOnPath(t)
	t.Setenv("COMPOSE_FILE", "/elsewhere/compose.yaml")
	_, r := stackLabelRouter(t, auth.RoleAdmin, root,
		shopProdLabels(dir, filepath.Join(dir, "compose.yaml"), filepath.Join(dir, "compose.prod.yaml")))

	rec := gwDo(r, http.MethodPost, "/docker/stacks/shop/start?service=web", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("start = %d %s", rec.Code, rec.Body.String())
	}
	raw, err := os.ReadFile(capture)
	if err != nil {
		t.Fatal(err)
	}
	want := "compose --project-name shop --project-directory " + dir +
		" -f " + filepath.Join(dir, "compose.yaml") + " -f " + filepath.Join(dir, "compose.prod.yaml") +
		" --env-file " + filepath.Join(dir, "prod.env") + " start web\n"
	if string(raw) != want {
		t.Fatalf("argv\n got %q\nwant %q", raw, want)
	}

	// The run was written down, which the refusal below must not be, with
	// the hash of the env compose read, not of the folder's .env.
	if rec = gwDo(r, http.MethodGet, "/docker/stacks/shop/deployments", ""); !strings.Contains(rec.Body.String(), `"project":"shop"`) {
		t.Fatalf("deployments = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"envHash":"`+dockerx.HashConfig("TAG=1")+`"`) {
		t.Fatalf("the record does not hash the stack's --env-file: %s", rec.Body.String())
	}

	// Every file compose reads is named, not only the one the editor opens.
	rec = gwDo(r, http.MethodGet, "/docker/stacks/shop/config", "")
	var body struct {
		Path  string   `json:"path"`
		Files []string `json:"files"`
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &body) != nil ||
		body.Path != filepath.Join(dir, "compose.yaml") || len(body.Files) != 2 ||
		body.Files[1] != filepath.Join(dir, "compose.prod.yaml") {
		t.Fatalf("config = %d %s", rec.Code, rec.Body.String())
	}
}

// A label is written by whoever made the container: one naming a pipe is
// refused before compose runs or a deploy is written down.
func TestAStackActionRefusesALabelThatDoesNotCheckOut(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop-prod")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	writeStackFile(t, filepath.Join(dir, "prod.env"), "TAG=1\n")
	fifo := filepath.Join(dir, "compose.prod.yaml")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skip("no fifo here:", err)
	}
	capture := fakeDockerOnPath(t)
	_, r := stackLabelRouter(t, auth.RoleAdmin, root, shopProdLabels(dir, filepath.Join(dir, "compose.yaml"), fifo))

	rec := gwDo(r, http.MethodPost, "/docker/stacks/shop/start", "")
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "compose_refused") ||
		!strings.Contains(rec.Body.String(), "not a regular file") {
		t.Fatalf("start = %d %s", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(capture); !os.IsNotExist(err) {
		t.Fatalf("compose ran for a refused label: %v", err)
	}
	rec = gwDo(r, http.MethodGet, "/docker/stacks/shop/deployments", "")
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"project":"shop"`) {
		t.Fatalf("a refused run was written down: %d %s", rec.Code, rec.Body.String())
	}
}
