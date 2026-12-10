package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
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

// removalNetwork is a network compose made for project, labelled as compose
// labels one: the project and the network's key in its file.
func removalNetwork(id, name, project string) map[string]any {
	return map[string]any{"Id": id, "Name": name, "Driver": "bridge", "Scope": "local",
		"Labels": map[string]string{"com.docker.compose.project": project,
			"com.docker.compose.network": strings.TrimPrefix(name, project+"_")}}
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
		"io.just-dashboard.managed":                   "true",
		"io.just-dashboard.environment-id":            "7",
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

// A stack started from two files is deployed from both: its preview shows
// the second file's changes since the last record as well as the first's,
// says which file it could not read, and never shows a recorded file this
// dashboard would not read for the reader now.
func TestThePreviewShowsEveryComposeFilesChanges(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop")
	first, prod := filepath.Join(dir, "compose.yaml"), filepath.Join(dir, "compose.prod.yaml")
	writeStackFile(t, first, "services:\n  web:\n    image: nginx:1.27\n")
	writeStackFile(t, prod, "services:\n  web:\n    environment:\n      MODE: \"1\"\n")
	outside := filepath.Join(t.TempDir(), "secret.yaml")
	writeStackFile(t, outside, "x-secret: hunter2\n")
	s, r := stackLabelRouter(t, auth.RoleReadOnly, root, map[string]string{
		"com.docker.compose.project":              "shop",
		"com.docker.compose.service":              "web",
		"com.docker.compose.project.working_dir":  dir,
		"com.docker.compose.project.config_files": first + ",compose.prod.yaml," + outside,
		"com.docker.compose.config-hash":          "aaaa",
	})
	ctx := context.Background()
	stack, err := s.findStack(httptest.NewRequest(http.MethodGet, "/", nil), "shop")
	if err != nil {
		t.Fatal(err)
	}
	s.recordStackDeploymentAs(ctx, "tester", stack, string(dockerx.ComposeUp))
	latest, err := s.modules.dockerDeploys.Latest(ctx, "shop")
	if err != nil || latest == nil || len(latest.OtherFiles) != 1 || latest.OtherFiles[0].Path != prod {
		t.Fatalf("the record keeps the second file and not the one outside the roots: %+v %v", latest, err)
	}

	writeStackFile(t, prod, "services:\n  web:\n    environment:\n      MODE: \"2\"\n")
	preview := func() (dockerx.DeployPreview, string) {
		t.Helper()
		rec := gwDo(r, http.MethodGet, "/docker/stacks/shop/preview", "")
		var body dockerx.DeployPreview
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &body) != nil {
			t.Fatalf("preview: %d %s", rec.Code, rec.Body.String())
		}
		return body, rec.Body.String()
	}
	body, raw := preview()
	if len(body.Files) != 1 || body.Files[0].Path != prod {
		t.Fatalf("the second file's change is shown: %+v", body.Files)
	}
	lines := []string{}
	for _, line := range body.Files[0].Diff {
		if line.Kind != "same" {
			lines = append(lines, line.Kind+" "+strings.TrimSpace(line.Text))
		}
	}
	if got := strings.Join(lines, "|"); got != `removed MODE: "1"|added MODE: "2"` {
		t.Errorf("the second file's diff = %s", got)
	}
	if len(body.Services) != 1 || body.Services[0].Change != "recreate" || !slices.Contains(body.Services[0].Fields, "environment") {
		t.Errorf("a change in the second file recreates web: %+v", body.Services)
	}
	if !strings.Contains(raw, "Could not read "+outside+", so its changes are not shown.") || strings.Contains(raw, "hunter2") {
		t.Errorf("the file outside the roots is named and not read: %s", raw)
	}

	// A record that holds a file from outside the roots, as one made before
	// the roots narrowed would: it is not shown as a file the stack dropped.
	if _, err := s.modules.dockerDeploys.Record(ctx, dockerx.StackDeployment{
		Project: "shop", WorkingDir: dir, Config: latest.Config,
		OtherFiles: []dockerx.ComposeFileText{
			{Path: prod, Content: "services:\n  web:\n    environment:\n      MODE: \"2\"\n"},
			{Path: filepath.Join(filepath.Dir(outside), "old.yaml"), Content: "x-old: hunter2\n"},
		},
	}); err != nil {
		t.Fatal(err)
	}
	body, raw = preview()
	if len(body.Files) != 0 || strings.Contains(raw, "hunter2") {
		t.Errorf("a recorded file outside the roots is shown: %s", raw)
	}
}

// The other files are kept with a record and read back with it, a list of
// records leaves them out as it leaves the first file out, and a record made
// before they were kept reads as having none recorded rather than none.
func TestADeploymentRecordKeepsTheOtherFiles(t *testing.T) {
	s := testServer(t)
	ctx := context.Background()
	other := []dockerx.ComposeFileText{{Path: "/srv/shop/compose.prod.yaml", Content: "services: {}\n"}}
	id, err := s.modules.dockerDeploys.Record(ctx, dockerx.StackDeployment{Project: "shop", Config: "services: {}\n", OtherFiles: other})
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.modules.dockerDeploys.Get(ctx, id)
	if err != nil || !slices.Equal(got.OtherFiles, other) {
		t.Fatalf("read back: %+v %v", got, err)
	}
	one, _ := s.modules.dockerDeploys.Record(ctx, dockerx.StackDeployment{Project: "shop", Config: "services: {}\n"})
	if got, _ := s.modules.dockerDeploys.Get(ctx, one); got.OtherFiles == nil || len(got.OtherFiles) != 0 {
		t.Errorf("a stack of one file records no other files, not an unknown: %#v", got.OtherFiles)
	}
	list, _ := s.modules.dockerDeploys.List(ctx, "shop", 10)
	for _, record := range list {
		if record.OtherFiles != nil {
			t.Errorf("a list holds the files: %+v", record)
		}
	}
	if _, err := s.Store.DB.ExecContext(ctx,
		`INSERT INTO docker_stack_deployments (project, config, created_at) VALUES ('shop', 'services: {}', 1)`); err != nil {
		t.Fatal(err)
	}
	var legacy int64
	_ = s.Store.DB.QueryRowContext(ctx, `SELECT MAX(id) FROM docker_stack_deployments WHERE created_at = 1`).Scan(&legacy)
	if got, err := s.modules.dockerDeploys.Get(ctx, legacy); err != nil || got.OtherFiles != nil {
		t.Errorf("a record from before the other files were kept = %#v %v", got, err)
	}
	if raw, _ := json.Marshal(got); strings.Contains(string(raw), "compose.prod.yaml") {
		t.Errorf("the other files are sent with a record: %s", raw)
	}
}

// A stack's service is a log source by any name compose accepts, as it is
// on every other route that names one: `_migrate` and `.hidden` with the
// rest, never a flag or a second slash.
func TestAStackServiceLogSourceTakesEveryNameComposeDoes(t *testing.T) {
	for _, service := range []string{"web", "_migrate", ".hidden", "db_1", "api.v2", "W-9"} {
		got, err := parseLogTarget("stack:shop/" + service)
		if err != nil || got.id != "shop" || got.service != service || got.label != "shop/"+service {
			t.Errorf("stack:shop/%s = %+v %v", service, got, err)
		}
	}
	for _, service := range []string{"", "-x", ".", "..", "a/b", "a b", "web;ls"} {
		if _, err := parseLogTarget("stack:shop/" + service); err == nil {
			t.Errorf("stack:shop/%s should be refused", service)
		}
	}
}

// A compose project is only its name. Removing an archived deployment's
// stack never reaches a container no deployment made under that name (a
// stack started by hand as jd-e7, or the dashboard's own run under it): the
// removal is refused before compose runs and before anything is taken by
// its label, naming the container. A project with a longer name (jd-e70)
// is another project, and a name that is no deployment's is never one to
// remove by.
func TestRemovingADeploymentsStackNeverTakesAContainerItDidNotMake(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "checkout")
	writeStackFile(t, filepath.Join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n")
	deployed := map[string]string{
		"com.docker.compose.project": "jd-e7", "com.docker.compose.service": "web",
		"com.docker.compose.project.working_dir":  dir,
		"com.docker.compose.project.config_files": filepath.Join(dir, "compose.yaml"),
		"io.just-dashboard.managed":               "true", "io.just-dashboard.environment-id": "7",
	}
	byHand := map[string]string{"com.docker.compose.project": "jd-e7", "com.docker.compose.service": "tool",
		"com.docker.compose.project.working_dir": "/srv/tools"}
	otherEnvironment := mergeLabels(deployed, map[string]string{"io.just-dashboard.environment-id": "70"})
	target := deploy.RemovalTarget{Kind: "compose_stack", ResourceID: "jd-e7", WorkingDirectory: dir}

	for name, foreign := range map[string]map[string]string{"by hand": byHand, "another environment's": otherEnvironment} {
		capture := fakeDockerOnPath(t)
		engine := &removalEngine{
			containers: []map[string]any{
				removalContainer("c1", "jd-e7-web-1", "running", deployed, "jd-e7_default"),
				removalContainer("c2", "jd-e7-tool-1", "running", foreign, "jd-e7_default"),
			},
			networks: []map[string]any{removalNetwork("n1", "jd-e7_default", "jd-e7")},
		}
		remover := removerOver(t, engine)
		err := remover.RemoveManagedResource(context.Background(), target)
		if err == nil || !strings.Contains(err.Error(), "no deployment made (jd-e7-tool-1)") {
			t.Fatalf("%s: removal = %v", name, err)
		}
		if raw, err := os.ReadFile(capture); err == nil {
			t.Fatalf("%s: compose ran: %s", name, raw)
		}
		if len(engine.calls) != 0 || len(remover.byLabel) != 0 {
			t.Fatalf("%s: calls = %q, by label = %+v", name, engine.calls, remover.byLabel)
		}
	}

	// A longer project's containers are no part of it.
	capture := fakeDockerOnPath(t)
	longer := mergeLabels(deployed, map[string]string{"com.docker.compose.project": "jd-e70", "io.just-dashboard.environment-id": "70"})
	engine := &removalEngine{containers: []map[string]any{
		removalContainer("c1", "jd-e7-web-1", "exited", deployed),
		removalContainer("c3", "jd-e70-web-1", "running", longer),
	}}
	remover := removerOver(t, engine)
	if err := remover.RemoveManagedResource(context.Background(), target); err != nil {
		t.Fatal(err)
	}
	if strings.Join(engine.calls, "|") != "remove c1" {
		t.Fatalf("calls = %q", engine.calls)
	}
	if raw, _ := os.ReadFile(capture); !strings.Contains(string(raw), "--project-name jd-e7 ") {
		t.Fatalf("compose ran as %q", raw)
	}

	for _, name := range []string{"shop", "jd-e", "jd-e07", "jd-e7x", "jd-e-1", "just-dashboard"} {
		capture := fakeDockerOnPath(t)
		engine := &removalEngine{}
		err := removerOver(t, engine).RemoveManagedResource(context.Background(),
			deploy.RemovalTarget{Kind: "compose_stack", ResourceID: name, WorkingDirectory: dir})
		if err == nil || !strings.Contains(err.Error(), "is not a deployment's compose project") {
			t.Errorf("%s: removal = %v", name, err)
		}
		if raw, err := os.ReadFile(capture); err == nil {
			t.Errorf("%s: compose ran: %s", name, raw)
		}
	}
}

// A label can name any number of files of any size, and any reader's preview
// reads them and every deploy keeps them: no more than a project may run
// with are read, nor more than one editor's file in all. The first file past
// the total and every one after it are named unread without being read, and
// the files past the count by how many.
func TestAStacksOtherFilesAreReadWithinBounds(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shop")
	s := testServer(t)
	original := s.modules.files
	s.modules.files = files.New([]string{root})
	t.Cleanup(func() { s.modules.files = original })

	many := []string{filepath.Join(dir, "compose.yaml")}
	for i := range dockerx.MaxOtherComposeFiles + 5 {
		path := filepath.Join(dir, fmt.Sprintf("part-%02d.yaml", i))
		writeStackFile(t, path, "services: {}\n")
		many = append(many, path)
	}
	stack := &dockerx.ComposeStack{Name: "shop", WorkingDir: dir, ConfigFiles: many}
	others, unread := s.stackOtherFiles(stack)
	if len(others) != dockerx.MaxOtherComposeFiles || strings.Join(unread, ",") != strings.Join(many[1+dockerx.MaxOtherComposeFiles:], ",") {
		t.Fatalf("read %d, unread %q", len(others), unread)
	}
	// A file past the count is named, so a preview against a record that
	// kept it (the label's files reordered since) neither reads it as
	// removed nor names every one of a label's files in its note.
	first := "services: {}\n"
	prev := &dockerx.StackDeployment{Config: first, CreatedAt: time.Now().Add(-time.Hour),
		OtherFiles: append(append([]dockerx.ComposeFileText{}, others...),
			dockerx.ComposeFileText{Path: many[len(many)-1], Content: "services: {}\n"})}
	preview := (&dockerx.Client{}).PreviewDeploy(context.Background(), stack, first, prev, "up",
		dockerx.PreviewFacts{Others: others, Unread: unread})
	if len(preview.Files) != 0 {
		t.Fatalf("a file the stack still starts with read as changed: %+v", preview.Files)
	}
	if note := strings.Join(preview.Caveats, "\n"); !strings.Contains(note, "Could not read "+strings.Join(unread[:3], ", ")+" and 2 more files, so their changes are not shown.") {
		t.Fatalf("caveats: %s", note)
	}

	big := strings.Repeat("#", dockerx.MaxOtherComposeBytes/2+1) + "\n"
	a, b, c := filepath.Join(dir, "a.yaml"), filepath.Join(dir, "b.yaml"), filepath.Join(dir, "c.yaml")
	writeStackFile(t, a, big)
	writeStackFile(t, b, big)
	writeStackFile(t, c, "services: {}\n")
	others, unread = s.stackOtherFiles(&dockerx.ComposeStack{Name: "shop", WorkingDir: dir, ConfigFiles: []string{many[0], a, b, c}})
	if len(others) != 1 || others[0].Path != a || strings.Join(unread, ",") != b+","+c {
		t.Fatalf("read %d, unread %q", len(others), unread)
	}
}
