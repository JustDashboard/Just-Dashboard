package dockerx

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/docker/docker/client"
)

// fakeComposeBinary puts a docker on PATH that writes its argv and the
// compose variables it was given to a file, one invocation per line, and
// prints answer. It is never the real docker.
func fakeComposeBinary(t *testing.T, answer string) (capture string) {
	t.Helper()
	bin := t.TempDir()
	capture = filepath.Join(t.TempDir(), "capture")
	script := `#!/bin/sh
printf 'argv=%s env=%s|%s|%s\n' "$*" "${COMPOSE_FILE-unset}" "${COMPOSE_PROJECT_NAME-unset}" "${COMPOSE_PROFILES-unset}" >> "$JD_FAKE_COMPOSE_CAPTURE"
printf '%s' "$JD_FAKE_COMPOSE_ANSWER"
`
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("JD_FAKE_COMPOSE_CAPTURE", capture)
	t.Setenv("JD_FAKE_COMPOSE_ANSWER", answer)
	return capture
}

func capturedRuns(t *testing.T, capture string) []string {
	t.Helper()
	raw, err := os.ReadFile(capture)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(raw)), "\n")
}

func writeFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// labelledStack is a stack as ListStacks builds it from its containers'
// labels: started as `docker compose -p shop -f compose.yaml -f
// compose.prod.yaml --env-file prod.env up` in a folder named shop-prod.
func labelledStack(t *testing.T) (*ComposeStack, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "shop-prod")
	writeFiles(t, dir, map[string]string{
		"compose.yaml":      "services:\n  web:\n    image: nginx\n",
		"compose.prod.yaml": "services:\n  web:\n    restart: always\n",
		"prod.env":          "TAG=1\n",
	})
	return &ComposeStack{
		Name:          "shop",
		WorkingDir:    dir,
		ConfigFiles:   []string{filepath.Join(dir, "compose.yaml"), filepath.Join(dir, "compose.prod.yaml")},
		Containers:    1,
		recordedFiles: true,
		envFiles:      []string{filepath.Join(dir, "prod.env")},
	}, dir
}

func TestALabelledStackIsRunAsItWasStarted(t *testing.T) {
	st, dir := labelledStack(t)
	base, err := StackProject(st).composeBase()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"compose", "--project-name", "shop", "--project-directory", dir,
		"-f", filepath.Join(dir, "compose.yaml"), "-f", filepath.Join(dir, "compose.prod.yaml"),
		"--env-file", filepath.Join(dir, "prod.env"),
	}
	if !slices.Equal(base, want) {
		t.Fatalf("argv\n got %q\nwant %q", base, want)
	}
}

func TestRunComposeIgnoresTheDashboardsOwnComposeVariables(t *testing.T) {
	st, dir := labelledStack(t)
	capture := fakeComposeBinary(t, "")
	t.Setenv("COMPOSE_FILE", "/elsewhere/compose.yaml")
	t.Setenv("COMPOSE_PROJECT_NAME", "elsewhere")
	t.Setenv("COMPOSE_PROFILES", "debug")

	res, err := New("").RunCompose(context.Background(), StackProject(st), ComposeUp, "web")
	if err != nil || res.ExitCode != 0 || res.Stack != "shop" {
		t.Fatalf("RunCompose = %+v, %v", res, err)
	}
	runs := capturedRuns(t, capture)
	if len(runs) != 1 {
		t.Fatalf("runs = %q", runs)
	}
	want := "argv=compose --project-name shop --project-directory " + dir +
		" -f " + filepath.Join(dir, "compose.yaml") + " -f " + filepath.Join(dir, "compose.prod.yaml") +
		" --env-file " + filepath.Join(dir, "prod.env") + " up -d --remove-orphans web env=unset|unset|unset"
	if runs[0] != want {
		t.Fatalf("run\n got %s\nwant %s", runs[0], want)
	}
}

func TestRunComposeStreamRunsEveryStepAsTheStackWasStarted(t *testing.T) {
	st, dir := labelledStack(t)
	capture := fakeComposeBinary(t, "")
	t.Setenv("COMPOSE_FILE", "/elsewhere/compose.yaml")
	out := make(chan LogLine, 64)
	code, err := New("").RunComposeStream(context.Background(), StackProject(st), ComposeUpdate, "", out)
	if err != nil || code != 0 {
		t.Fatalf("RunComposeStream = %d, %v", code, err)
	}
	runs := capturedRuns(t, capture)
	if len(runs) != 2 || !strings.Contains(runs[0], " pull env=unset") || !strings.Contains(runs[1], " up -d --remove-orphans env=unset") {
		t.Fatalf("runs = %q", runs)
	}
	for _, run := range runs {
		if !strings.HasPrefix(run, "argv=compose --project-name shop --project-directory "+dir+" -f ") ||
			!strings.Contains(run, " --env-file "+filepath.Join(dir, "prod.env")+" ") {
			t.Fatalf("step not run as the stack was started: %s", run)
		}
	}
}

func TestComposeConfigQuestionsAskTheStacksOwnProject(t *testing.T) {
	st, dir := labelledStack(t)
	capture := fakeComposeBinary(t, "web 0123456789abcdef0123456789abcdef\n")
	t.Setenv("COMPOSE_PROJECT_NAME", "elsewhere")
	hashes, err := New("").ServiceHashes(context.Background(), StackProject(st))
	if err != nil || hashes["web"] != "0123456789abcdef0123456789abcdef" {
		t.Fatalf("ServiceHashes = %v, %v", hashes, err)
	}
	t.Setenv("JD_FAKE_COMPOSE_ANSWER", "web\nworker\n")
	declared, err := New("").DeclaredServices(context.Background(), StackProject(st))
	if err != nil || strings.Join(declared, ",") != "web,worker" {
		t.Fatalf("DeclaredServices = %v, %v", declared, err)
	}
	prefix := "argv=compose --project-name shop --project-directory " + dir + " -f "
	runs := capturedRuns(t, capture)
	if len(runs) != 2 || !strings.HasPrefix(runs[0], prefix) || !strings.Contains(runs[0], "prod.env config --hash * env=unset|unset|unset") ||
		!strings.HasPrefix(runs[1], prefix) || !strings.Contains(runs[1], "prod.env config --services env=unset|unset|unset") {
		t.Fatalf("runs = %q", runs)
	}
}

func TestADiskOnlyStackKeepsComposesDefaultFiles(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "blog")
	writeFiles(t, dir, map[string]string{
		"compose.yaml":          "services:\n  web: {}\n",
		"compose.override.yaml": "services:\n  web: {}\n",
	})
	t.Setenv("COMPOSE_FILE", "/elsewhere/compose.yaml")
	st := &ComposeStack{Name: "blog", WorkingDir: dir, ConfigFiles: []string{filepath.Join(dir, "compose.yaml")}}
	base, err := StackProject(st).composeBase()
	if err != nil {
		t.Fatal(err)
	}
	// No --project-name: compose names it by the folder, as discovery did.
	want := []string{"compose", "--project-directory", dir,
		"-f", filepath.Join(dir, "compose.yaml"), "-f", filepath.Join(dir, "compose.override.yaml")}
	if !slices.Equal(base, want) {
		t.Fatalf("argv\n got %q\nwant %q", base, want)
	}

	// A name the folder's file gives itself is passed, so compose and the
	// page agree on it.
	st.Name, st.declaredName = "bistro", "bistro"
	base, err = StackProject(st).composeBase()
	if err != nil || !slices.Equal(base[:3], []string{"compose", "--project-name", "bistro"}) {
		t.Fatalf("argv %q, %v", base, err)
	}
}

func TestADiskOnlyStackReadsComposeFileFromItsOwnEnv(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"compose.yaml":      "services:\n  web: {}\n",
		"stack/base.yml":    "services:\n  web: {}\n",
		"stack/prod.yml":    "services:\n  web: {}\n",
		".env":              "COMPOSE_PATH_SEPARATOR=;\nCOMPOSE_FILE=stack/base.yml;stack/prod.yml\n",
		"stack/ignored.yml": "",
	})
	base, err := ComposeProject{Dir: dir}.composeBase()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"compose", "--project-directory", dir,
		"-f", filepath.Join(dir, "stack/base.yml"), "-f", filepath.Join(dir, "stack/prod.yml")}
	if !slices.Equal(base, want) {
		t.Fatalf("argv\n got %q\nwant %q", base, want)
	}
}

func TestARecordedInvocationThatDoesNotCheckOutIsRefused(t *testing.T) {
	st, dir := labelledStack(t)
	fifo := filepath.Join(dir, "pipe.yaml")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	many := make([]string, maxComposeProjectFiles+1)
	for i := range many {
		many[i] = filepath.Join(dir, "compose.yaml")
	}
	cases := map[string]func(p *ComposeProject){
		"a FIFO as a compose file":    func(p *ComposeProject) { p.Files = append(p.Files, fifo) },
		"a FIFO as an env file":       func(p *ComposeProject) { p.EnvFiles = []string{fifo} },
		"a device as a compose file":  func(p *ComposeProject) { p.Files = []string{"/dev/zero"} },
		"a missing compose file":      func(p *ComposeProject) { p.Files = []string{filepath.Join(dir, "gone.yaml")} },
		"a missing env file":          func(p *ComposeProject) { p.EnvFiles = []string{filepath.Join(dir, "gone.env")} },
		"a folder as a compose file":  func(p *ComposeProject) { p.Files = []string{dir} },
		"a relative folder":           func(p *ComposeProject) { p.Dir = "shop-prod" },
		"an empty folder":             func(p *ComposeProject) { p.Dir = "" },
		"a name compose refuses":      func(p *ComposeProject) { p.Name = "Shop Prod" },
		"a name starting with a dash": func(p *ComposeProject) { p.Name = "-shop" },
		"too many files":              func(p *ComposeProject) { p.Files = many },
	}
	capture := fakeComposeBinary(t, "")
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			project := StackProject(st)
			change(&project)
			if _, err := project.composeBase(); !errors.Is(err, ErrComposeProject) {
				t.Fatalf("composeBase err = %v, want ErrComposeProject", err)
			}
			out := make(chan LogLine, 8)
			if _, err := New("").RunComposeStream(context.Background(), project, ComposeUp, "", out); !errors.Is(err, ErrComposeProject) {
				t.Fatalf("RunComposeStream err = %v", err)
			}
			if _, err := New("").RunCompose(context.Background(), project, ComposeDown, ""); !errors.Is(err, ErrComposeProject) {
				t.Fatalf("RunCompose err = %v", err)
			}
		})
	}
	if runs := capturedRuns(t, capture); len(runs) != 0 {
		t.Fatalf("compose ran for a refused invocation: %q", runs)
	}

	// A relative file is joined with the folder, as compose joins it.
	project := StackProject(st)
	project.Files = []string{"compose.prod.yaml"}
	base, err := project.composeBase()
	if err != nil || !slices.Contains(base, filepath.Join(dir, "compose.prod.yaml")) {
		t.Fatalf("relative file: %q, %v", base, err)
	}
	// A folder that is gone is still os.ErrNotExist, as before.
	project.Dir = filepath.Join(dir, "gone")
	if _, err := project.composeBase(); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing folder err = %v", err)
	}
}

func TestDiskProjectNameFollowsCompose(t *testing.T) {
	root := t.TempDir()
	writeFiles(t, root, map[string]string{
		"shop-prod/compose.yaml":        "name: shop\nservices:\n  web: {}\n",
		"My.Blog/compose.yaml":          "services:\n  web: {}\n",
		"envnamed/compose.yaml":         "name: fromfile\nservices: {}\n",
		"envnamed/.env":                 "export COMPOSE_PROJECT_NAME=fromenv\n",
		"comment/compose.yaml":          "services: {}\n",
		"comment/.env":                  "COMPOSE_PROJECT_NAME=shop # production\n",
		"quoted/compose.yaml":           "services: {}\n",
		"quoted/.env":                   "COMPOSE_PROJECT_NAME=\"shop\" # production\n",
		"hash/compose.yaml":             "services: {}\n",
		"hash/.env":                     "COMPOSE_PROJECT_NAME='shop # production'\n",
		"templated/compose.yaml":        "name: ${PROJECT:-x}\nservices: {}\n",
		"envtemplate/compose.yaml":      "name: fromfile\nservices: {}\n",
		"envtemplate/.env":              "COMPOSE_PROJECT_NAME=${PROJECT:-x}\n",
		"colon/compose.yaml":            "services: {}\n",
		"colon/.env":                    "\ufeffexport\tCOMPOSE_PROJECT_NAME: ${PROJECT:-x}\n",
		"override/compose.yaml":         "name: first\n",
		"override/compose.override.yml": "name: second\n",
	})
	cases := []struct {
		dir       string
		name      string
		declared  bool
		ambiguous bool
	}{
		{"shop-prod", "shop", true, false},
		{"My.Blog", "myblog", false, false},
		{"envnamed", "fromenv", true, false},
		{"comment", "shop", true, false},
		{"quoted", "shop", true, false},
		{"hash", "hash", false, true},
		{"templated", "templated", false, true},
		{"envtemplate", "fromfile", true, true},
		{"colon", "colon", false, true},
		{"override", "second", true, false},
	}
	for _, c := range cases {
		dir := filepath.Join(root, c.dir)
		files, err := defaultComposeFiles(dir)
		if err != nil {
			t.Fatal(err)
		}
		name, declared, err := diskProjectName(dir, files)
		if name != c.name || declared != c.declared || errors.Is(err, ErrComposeProject) != c.ambiguous {
			t.Errorf("%s: got %q %v %v, want %q %v ambiguous=%t", c.dir, name, declared, err, c.name, c.declared, c.ambiguous)
		}
		base, err := StackActionProject(&ComposeStack{Name: name, WorkingDir: dir}).composeBase()
		if c.ambiguous {
			if !errors.Is(err, ErrComposeProject) {
				t.Errorf("%s: ambiguous name accepted: %q, %v", c.dir, base, err)
			}
		} else if err != nil || !slices.Equal(base[:3], []string{"compose", "--project-name", name}) {
			t.Errorf("%s: unpinned action: %q, %v", c.dir, base, err)
		}
	}
	// Linear in the size of the .env it scans.
	big := strings.Repeat("KEY=value\n", 400_000) + "COMPOSE_PROJECT_NAME=late\n"
	if got := dotenvValue(big, "COMPOSE_PROJECT_NAME"); got != "late" {
		t.Fatalf("dotenvValue = %q", got)
	}
}

// An edit while an update is pulling must never redirect the up. Only a
// container label can identify the original project independently of disk.
func TestStackActionKeepsTheCheckedNameAcrossSteps(t *testing.T) {
	for _, containers := range []int{0, 1} {
		t.Run(strconv.Itoa(containers)+" containers", func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "shop")
			writeFiles(t, dir, map[string]string{"compose.yaml": "services: {}\n"})
			capture := fakeComposeBinary(t, "")
			st := &ComposeStack{Name: "shop", WorkingDir: dir, Containers: containers}
			project := StackActionProject(st)
			if err := project.Check(); err != nil {
				t.Fatal(err)
			}
			_, err := New("").FollowCompose(t.Context(), project, ComposeUpdate, "", func(line LogLine) error {
				if line.Stream == "status" && strings.HasPrefix(line.Text, "[2/2]") {
					return os.WriteFile(filepath.Join(dir, ".env"), []byte("COMPOSE_PROJECT_NAME=another\n"), 0600)
				}
				return nil
			})
			runs := capturedRuns(t, capture)
			if containers == 0 && (!errors.Is(err, ErrComposeProject) || len(runs) != 1) {
				t.Fatalf("changed disk project: %q, %v", runs, err)
			}
			if containers > 0 && (err != nil || len(runs) != 2) {
				t.Fatalf("labelled project: %q, %v", runs, err)
			}
			for _, run := range runs {
				if !strings.HasPrefix(run, "argv=compose --project-name shop ") {
					t.Fatalf("unpinned invocation: %q", run)
				}
			}
		})
	}
}

// A folder whose file names the running project folds into it instead of
// showing as a second, not-deployed stack that deploys into the first.
func TestDiscoveryFoldsAFolderIntoTheProjectItsFileNames(t *testing.T) {
	root := t.TempDir()
	shop := filepath.Join(root, "shop-prod")
	writeFiles(t, root, map[string]string{
		"shop-prod/compose.yaml": "name: shop\nservices:\n  web: {}\n",
		"cafe/compose.yaml":      "name: bistro\nservices:\n  web: {}\n",
		"Blog/compose.yaml":      "services:\n  web: {}\n",
	})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/containers/json") {
			_, _ = w.Write([]byte(`[{"Id":"c1","Names":["/shop-web-1"],"State":"exited","Labels":{` +
				`"com.docker.compose.project":"shop","com.docker.compose.service":"web",` +
				`"com.docker.compose.project.working_dir":"` + shop + `",` +
				`"com.docker.compose.project.config_files":"` + filepath.Join(shop, "compose.yaml") + `"}}]`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	cli, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close()
	stacks, err := (&Client{cli: cli}).ListStacks(context.Background(), []string{root})
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]ComposeStack{}
	for _, st := range stacks {
		byName[st.Name] = st
	}
	if len(stacks) != 3 || byName["shop"].WorkingDir != shop || byName["shop"].Containers != 1 {
		t.Fatalf("stacks = %+v", stacks)
	}
	if p := StackProject(ptr(byName["shop"])); p.Name != "shop" || len(p.Files) != 1 {
		t.Fatalf("shop runs as %+v", p)
	}
	if p := StackProject(ptr(byName["bistro"])); p.Name != "bistro" || p.Files != nil {
		t.Fatalf("bistro runs as %+v", p)
	}
	if p := StackProject(ptr(byName["blog"])); p.Name != "" || p.Files != nil {
		t.Fatalf("blog runs as %+v", p)
	}
}

func ptr[T any](v T) *T { return &v }

// stacksOver is ListStacks under root over an Engine that lists these
// containers, each given as its name and its labels.
func stacksOver(t *testing.T, root string, containers map[string]map[string]string) map[string]ComposeStack {
	t.Helper()
	list := []map[string]any{}
	for name, labels := range containers {
		list = append(list, map[string]any{"Id": name, "Names": []string{"/" + name}, "State": "running", "Labels": labels})
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/containers/json") {
			_ = json.NewEncoder(w).Encode(list)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(server.Close)
	cli, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cli.Close() })
	stacks, err := (&Client{cli: cli}).ListStacks(context.Background(), []string{root})
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]ComposeStack{}
	for _, st := range stacks {
		byName[st.Name] = st
	}
	return byName
}

// PR item 8: a folder started under a name of its own (`docker compose -p
// shop up` in shop-prod) listed twice, as the running project and as a
// disk-only stack named after the folder that deployed into a second copy.
// Its containers record the folder and its file, so it folds into them; a
// project the folder ran from other files only leaves the folder's own file
// a stack of its own.
func TestDiscoveryFoldsAFolderStartedUnderAnotherName(t *testing.T) {
	root := t.TempDir()
	shop, cafe := filepath.Join(root, "shop-prod"), filepath.Join(root, "cafe")
	writeFiles(t, root, map[string]string{
		"shop-prod/compose.yaml":  "services:\n  web: {}\n",
		"cafe/compose.yaml":       "services:\n  web: {}\n",
		"cafe/compose.tools.yaml": "services:\n  tools: {}\n",
	})
	labels := func(project, dir string, files ...string) map[string]string {
		return map[string]string{
			"com.docker.compose.project": project, "com.docker.compose.service": "web",
			"com.docker.compose.project.working_dir":  dir,
			"com.docker.compose.project.config_files": strings.Join(files, ","),
		}
	}
	byName := stacksOver(t, root, map[string]map[string]string{
		"shop-web-1":  labels("shop", shop, filepath.Join(shop, "compose.yaml")),
		"tools-web-1": labels("tools", cafe, filepath.Join(cafe, "compose.tools.yaml")),
	})
	if _, twice := byName["shop-prod"]; twice || byName["shop"].WorkingDir != shop {
		t.Fatalf("shop-prod listed beside shop: %+v", byName)
	}
	if st, ok := byName["cafe"]; !ok || st.Containers != 0 || byName["tools"].Containers != 1 || len(byName) != 3 {
		t.Fatalf("cafe's own file is a stack of its own beside tools: %+v", byName)
	}

	// A label naming the folder through a symlink, and its file relative to
	// it, are the folder discovery walked to and its file.
	link := filepath.Join(t.TempDir(), "srv")
	if err := os.Symlink(root, link); err != nil {
		t.Skip("no symlinks here:", err)
	}
	byName = stacksOver(t, root, map[string]map[string]string{
		"shop-web-1": labels("shop", filepath.Join(link, "shop-prod"), "compose.yaml"),
	})
	if _, twice := byName["shop-prod"]; twice || len(byName) != 2 {
		t.Fatalf("through a symlink: %+v", byName)
	}
}

// A folder whose own file names its project, folded into the project it runs
// under another name, says the name the file gives it: `docker compose up`
// there without `-p` would start a second copy under it. A file that names
// none, or the name the stack runs under, says nothing.
func TestAFoldedFolderSaysTheNameItsFileGivesIt(t *testing.T) {
	root := t.TempDir()
	labels := func(project, dir string) map[string]string {
		return map[string]string{
			"com.docker.compose.project": project, "com.docker.compose.service": "web",
			"com.docker.compose.project.working_dir":  dir,
			"com.docker.compose.project.config_files": filepath.Join(dir, "compose.yaml"),
		}
	}
	writeFiles(t, root, map[string]string{
		"shop-prod/compose.yaml": "name: shop-staging\nservices:\n  web: {}\n",
		"cafe-prod/compose.yaml": "services:\n  web: {}\n",
		"blog-prod/compose.yaml": "services:\n  web: {}\n",
		"blog-prod/.env":         "COMPOSE_PROJECT_NAME=blog-test\n",
		"news/compose.yaml":      "name: news\nservices:\n  web: {}\n",
	})
	byName := stacksOver(t, root, map[string]map[string]string{
		"shop-web-1":  labels("shop", filepath.Join(root, "shop-prod")),
		"cafe-web-1":  labels("cafe", filepath.Join(root, "cafe-prod")),
		"blog-web-1":  labels("blog", filepath.Join(root, "blog-prod")),
		"press-web-1": labels("press", filepath.Join(root, "news")),
	})
	if len(byName) != 4 {
		t.Fatalf("a folded folder listed beside its project: %+v", byName)
	}
	for name, want := range map[string]string{"shop": "shop-staging", "cafe": "", "blog": "blog-test", "press": "news"} {
		if got := byName[name].NamedInFile; got != want {
			t.Errorf("%s: named in its file %q, want %q", name, got, want)
		}
	}
}

// Each folder found and each running project's folder and files are
// resolved through their symlinks once per list, not once for every pair of
// them: a host with many of both listed in folders × projects resolutions on
// every poll.
func TestAListResolvesEachFolderOnce(t *testing.T) {
	root := t.TempDir()
	const folders, projects = 40, 40
	files := map[string]string{}
	containers := map[string]map[string]string{}
	for i := range folders {
		files[filepath.Join("disk", "site"+strconv.Itoa(i), "compose.yaml")] = "services:\n  web: {}\n"
	}
	for i := range projects {
		dir := filepath.Join(root, "elsewhere", "app"+strconv.Itoa(i))
		containers["app"+strconv.Itoa(i)+"-web-1"] = map[string]string{
			"com.docker.compose.project": "app" + strconv.Itoa(i), "com.docker.compose.service": "web",
			"com.docker.compose.project.working_dir":  dir,
			"com.docker.compose.project.config_files": filepath.Join(dir, "compose.yaml"),
		}
	}
	writeFiles(t, root, files)
	calls := 0
	original := evalSymlinks
	evalSymlinks = func(path string) (string, error) {
		calls++
		return original(path)
	}
	t.Cleanup(func() { evalSymlinks = original })
	byName := stacksOver(t, filepath.Join(root, "disk"), containers)
	if len(byName) != folders+projects {
		t.Fatalf("listed %d stacks", len(byName))
	}
	// Two each: a folder and its file, a project's folder and its file.
	if limit := 2 * (folders + projects); calls > limit {
		t.Fatalf("resolved %d paths for %d folders and %d projects, more than %d", calls, folders, projects, limit)
	}
}

// The cache looks for includes after the project's argv has been checked.
// The file at that path may already have changed hands.
func TestDeclaredInputsRefuseAFileReplacedAfterValidation(t *testing.T) {
	for _, tc := range []struct {
		name string
		want error
	}{
		{"oversized", ErrComposeTooLarge},
		{"pipe", ErrComposeNotRegular},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st, dir := labelledStack(t)
			base, err := StackProject(st).composeBase()
			if err != nil {
				t.Fatal(err)
			}
			path := st.ConfigFiles[1]
			if tc.want == ErrComposeTooLarge {
				if err := os.Truncate(path, maxComposeRead+1); err != nil {
					t.Fatal(err)
				}
			} else {
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				if err := syscall.Mkfifo(path, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			done := make(chan error, 1)
			go func() {
				_, _, err := declaredInputs(dir, base)
				done <- err
			}()
			select {
			case err := <-done:
				if !errors.Is(err, ErrComposeProject) || !errors.Is(err, tc.want) {
					t.Fatalf("cache inspection: %v, want refusal for %v", err, tc.want)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("cache inspection blocked on a replaced file")
			}
		})
	}
}

// A stack's page polls: compose is asked again when a file it reads changes,
// and every time where the files bring in others.
func TestDeclaredServicesAreAskedForWhenAFileChanges(t *testing.T) {
	st, dir := labelledStack(t)
	capture := fakeComposeBinary(t, "web\nworker\n")
	c := New("")
	declared := func(runs int) {
		t.Helper()
		got, err := c.DeclaredServices(context.Background(), StackProject(st))
		if err != nil || !slices.Equal(got, []string{"web", "worker"}) {
			t.Fatalf("declared %v, %v", got, err)
		}
		got[0] = "changed by the caller"
		if ran := capturedRuns(t, capture); len(ran) != runs {
			t.Fatalf("compose ran %d times, want %d", len(ran), runs)
		}
	}
	declared(1)
	declared(1)
	writeFiles(t, dir, map[string]string{"compose.prod.yaml": "services:\n  worker: {image: changed}\n"})
	declared(2)
	writeFiles(t, dir, map[string]string{"prod.env": "TAG=changed\n"})
	declared(3)
	writeFiles(t, dir, map[string]string{".env": "COMPOSE_PROFILES=jobs\n"})
	declared(4)
	declared(4)
	c.declaredMu.Lock()
	for key, kept := range c.declared {
		kept.at = kept.at.Add(-declaredAge)
		c.declared[key] = kept
	}
	c.declaredMu.Unlock()
	declared(5)
	writeFiles(t, dir, map[string]string{"compose.prod.yaml": "include: [other.yaml]\n"})
	declared(6)
	declared(7)
}
