package dockerx

import (
	"context"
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
)

func previewWith(t *testing.T, c *Client, before, after string, facts PreviewFacts, running ...ComposeService) *DeployPreview {
	t.Helper()
	st := &ComposeStack{Name: "shop", Services: running}
	var prev *StackDeployment
	if before != "" {
		prev = &StackDeployment{Config: before, CreatedAt: time.Now().Add(-time.Hour)}
	}
	return c.PreviewDeploy(context.Background(), st, after, prev, "up", facts)
}

func changeOf(t *testing.T, p *DeployPreview, name string) ServiceChange {
	t.Helper()
	for _, c := range p.Services {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("no row for %s in %+v", name, p.Services)
	return ServiceChange{}
}

// Every row is counted once: the sentence the page opens on is built from
// the counts, and a row left out of them said "Deploy would change nothing"
// over a list that said otherwise.
func countsAdd(t *testing.T, p *DeployPreview) {
	t.Helper()
	if got := p.Create + p.Recreate + p.Start + p.Remove + p.Unchanged; got != len(p.Services) {
		t.Errorf("counts %d for %d rows: %+v", got, len(p.Services), p)
	}
}

const profiled = `services:
  web:
    image: nginx:1.27
  debug:
    image: busybox
    profiles: [debug]
`

func TestPreviewLeavesAServiceItsProfileKeepsOff(t *testing.T) {
	p := previewWith(t, &Client{}, "", profiled, PreviewFacts{}, ComposeService{Name: "web", State: "running"})
	debug := changeOf(t, p, "debug")
	if debug.Change != "unchanged" || !strings.Contains(debug.Reason, "debug profile") {
		t.Fatalf("an up without the profile creates nothing for it: %+v", debug)
	}
	if p.Create != 0 {
		t.Errorf("nothing is created: %+v", p)
	}
	countsAdd(t, p)

	on := previewWith(t, &Client{}, "", profiled, PreviewFacts{Profiles: []string{"debug"}}, ComposeService{Name: "web", State: "running"})
	if got := changeOf(t, on, "debug").Change; got != "create" {
		t.Errorf("COMPOSE_PROFILES=debug turns it on, so it is created: %s", got)
	}
}

func TestPreviewWithoutHistoryStartsAStoppedService(t *testing.T) {
	p := previewWith(t, &Client{}, "", composeAfter, PreviewFacts{},
		ComposeService{Name: "web", State: "exited"},
		ComposeService{Name: "db", State: "running"})
	if got := changeOf(t, p, "web").Change; got != "start" {
		t.Errorf("a stopped container is started whether or not there is a record: %s", got)
	}
	if p.Start != 1 || p.Unchanged != 1 {
		t.Errorf("one started, one unchanged: %+v", p)
	}
	countsAdd(t, p)
}

func TestPreviewScalesRatherThanRecreates(t *testing.T) {
	before := "services:\n  worker:\n    image: app:1\n    deploy:\n      replicas: 1\n"
	after := "services:\n  worker:\n    image: app:1\n    deploy:\n      replicas: 3\n"
	p := previewWith(t, &Client{}, before, after, PreviewFacts{}, ComposeService{Name: "worker", State: "running"})
	worker := changeOf(t, p, "worker")
	if worker.Change != "create" || !strings.Contains(worker.Reason, "2 containers are added") {
		t.Fatalf("three replicas of one running add two, and recreate none: %+v", worker)
	}
	countsAdd(t, p)

	down := previewWith(t, &Client{}, after, "services:\n  worker:\n    image: app:1\n    scale: 1\n", PreviewFacts{},
		ComposeService{Name: "worker", State: "running"}, ComposeService{Name: "worker", State: "running"},
		ComposeService{Name: "worker", State: "running"})
	if w := changeOf(t, down, "worker"); w.Change != "remove" || !strings.Contains(w.Reason, "2 containers are removed") {
		t.Errorf("scaled from three to one: %+v", w)
	}

	zero := previewWith(t, &Client{}, "", "services:\n  worker:\n    image: app:1\n    scale: 0\n", PreviewFacts{})
	if w := changeOf(t, zero, "worker"); w.Change != "unchanged" {
		t.Errorf("scale 0 creates nothing: %+v", w)
	}
}

func TestChangedFieldsLeavesOutWhatComposeDoesNotHash(t *testing.T) {
	before := parseComposeServices("services:\n  web:\n    image: nginx\n    depends_on: [db]\n    build: .\n    x-note: a\n    deploy:\n      replicas: 1\n")
	after := parseComposeServices("services:\n  web:\n    image: nginx\n    depends_on: [db, cache]\n    build: ./web\n    x-note: b\n    deploy:\n      replicas: 4\n    pull_policy: always\n")
	if got := changedFields(before["web"], after["web"]); len(got) != 0 {
		t.Errorf("none of these recreates a container: %v", got)
	}
	tmpfs := parseComposeServices("services:\n  web:\n    image: nginx\n    tmpfs: [/run]\n")
	if got := changedFields(before["web"], tmpfs["web"]); !slices.Contains(got, "tmpfs") {
		t.Errorf("a key the old list did not watch still recreates: %v", got)
	}
}

// Compose's own hash is the answer where it was read: the same hash is no
// change whatever the text says, and a different one is a recreate even when
// the text did not move (a variable in .env did).
func TestPreviewTakesComposesHash(t *testing.T) {
	running := ComposeService{Name: "web", State: "running", configHash: "aaaa"}
	same := previewWith(t, &Client{}, composeBefore, composeAfter, PreviewFacts{Hashes: map[string]string{"web": "aaaa", "db": "bbbb"}},
		running, ComposeService{Name: "db", State: "running", configHash: "bbbb"})
	if web := changeOf(t, same, "web"); web.Change != "unchanged" || web.Inferred {
		t.Errorf("the hash it runs is the hash of the file: %+v", web)
	}

	moved := previewWith(t, &Client{}, composeBefore, composeBefore, PreviewFacts{Hashes: map[string]string{"web": "cccc", "db": "bbbb"}},
		running, ComposeService{Name: "db", State: "running", configHash: "bbbb"})
	web := changeOf(t, moved, "web")
	if web.Change != "recreate" || len(web.Fields) != 1 || web.Fields[0] != "settings" {
		t.Errorf("a different hash from the same text is a setting resolved elsewhere: %+v", web)
	}
	countsAdd(t, moved)
}

func TestPreviewNamesAnEnvChangeWhereTheHashMoved(t *testing.T) {
	st := &ComposeStack{Name: "shop", Services: []ComposeService{{Name: "web", State: "running", configHash: "aaaa"}}}
	prev := &StackDeployment{Config: profiled, EnvHash: "old", CreatedAt: time.Now().Add(-time.Hour)}
	p := (&Client{}).PreviewDeploy(context.Background(), st, profiled, prev, "up",
		PreviewFacts{Hashes: map[string]string{"web": "dddd"}, EnvHash: "new"})
	if web := changeOf(t, p, "web"); web.Change != "recreate" || web.Fields[0] != ".env" {
		t.Errorf("the file is the same and the .env is not: %+v", web)
	}
	if got := changeOf(t, p, "debug"); got.Change != "unchanged" {
		t.Errorf("Compose did not hash debug, so its profile is off: %+v", got)
	}
}

func TestPreviewSaysAnImagePulledSinceIsARecreate(t *testing.T) {
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/images/nginx:1.27/json"):
			_, _ = w.Write([]byte(`{"Id":"sha256:new"}`))
		default:
			t.Errorf("unexpected Docker request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(engine.Close)
	c := New(engine.URL)
	t.Cleanup(func() { _ = c.Close() })
	p := previewWith(t, c, composeAfter, composeAfter, PreviewFacts{},
		ComposeService{Name: "web", State: "running", imageDigest: "sha256:old"},
		ComposeService{Name: "db", State: "running"})
	web := changeOf(t, p, "web")
	if web.Change != "recreate" || len(web.Fields) != 1 || web.Fields[0] != "image" || !strings.Contains(web.Reason, "nginx:1.27") {
		t.Fatalf("the tag names another image now: %+v", web)
	}
	if db := changeOf(t, p, "db"); db.Change != "unchanged" {
		t.Errorf("db has no image label to compare, so it is left to the file: %+v", db)
	}
}

// Any reader may ask for a preview of a file up to the read limit, so the
// diff must not table every line against every other.
func TestUnifiedDiffOfLargeFilesIsBounded(t *testing.T) {
	var a, b strings.Builder
	for i := range 200_000 {
		a.WriteString("  key" + strconv.Itoa(i) + ": value\n")
		if i == 100_000 {
			b.WriteString("  key100000: changed\n")
			continue
		}
		b.WriteString("  key" + strconv.Itoa(i) + ": value\n")
	}
	start := time.Now()
	diff := unifiedDiff(a.String(), b.String())
	if added, removed := countKinds(diff); added != 1 || removed != 1 {
		t.Fatalf("one line each way, got +%d -%d", added, removed)
	}

	var c, d strings.Builder
	for i := range 20_000 {
		c.WriteString("left" + strconv.Itoa(i) + "\n")
		d.WriteString("right" + strconv.Itoa(i) + "\n")
	}
	diff = unifiedDiff(c.String(), d.String())
	if added, removed := countKinds(diff); added != 20_000 || removed != 20_000 {
		t.Fatalf("two files with nothing in common: +%d -%d", added, removed)
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("the diffs took %s", took)
	}
}

func countKinds(diff []DiffLine) (added, removed int) {
	for _, line := range diff {
		switch line.Kind {
		case "added":
			added++
		case "removed":
			removed++
		}
	}
	return
}

func TestReadComposeFileReadsOnlyARegularFileUpToTheLimit(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "compose.yaml")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skip("no fifo here:", err)
	}
	done := make(chan error, 1)
	go func() { _, err := ReadComposeFile(fifo); done <- err }()
	select {
	case err := <-done:
		if err == nil {
			t.Error("a pipe is no compose file")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a pipe with no writer held the read open")
	}

	big := filepath.Join(dir, "big.yaml")
	if err := os.WriteFile(big, make([]byte, maxComposeRead+1), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadComposeFile(big); err == nil {
		t.Error("past the limit is refused")
	}
	if _, err := ReadComposeFile("/dev/null"); err == nil {
		t.Error("a device is no compose file")
	}
}

func TestKeptCopyReplacesALinkRatherThanWritingThroughIt(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "elsewhere")
	if err := os.WriteFile(outside, []byte("untouched"), 0o600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "compose.yaml")
	if err := os.WriteFile(path, []byte("services: {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, path+".bak"); err != nil {
		t.Fatal(err)
	}
	if err := WriteComposeFileChecked(path, "services:\n  web: {}\n", nil); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(outside); string(got) != "untouched" {
		t.Errorf("the kept copy was written through the link: %q", got)
	}
	info, err := os.Lstat(path + ".bak")
	if err != nil || !info.Mode().IsRegular() {
		t.Fatalf("the kept copy is a file of its own: %v %v", info, err)
	}
	if got, _ := os.ReadFile(path + ".bak"); string(got) != "services: {}\n" {
		t.Errorf("the kept copy is the previous file: %q", got)
	}
}

func TestParseServiceHashes(t *testing.T) {
	hashes := parseServiceHashes("web 3c1d0f4e9a2b7c8d3c1d0f4e9a2b7c8d3c1d0f4e9a2b7c8d3c1d0f4e9a2b7c8d\ndb  0123456789abcdef0123456789abcdef\nWARN something happened\nshort abc\n")
	if len(hashes) != 2 || hashes["db"] != "0123456789abcdef0123456789abcdef" {
		t.Errorf("hashes = %v", hashes)
	}
}

func TestActiveProfiles(t *testing.T) {
	got := ActiveProfiles("DB_PASSWORD=x\nexport COMPOSE_PROFILES=\"debug, metrics\"\n# COMPOSE_PROFILES=off\n")
	if len(got) != 2 || got[0] != "debug" || got[1] != "metrics" {
		t.Errorf("profiles = %v", got)
	}
	if got := ActiveProfiles("A=1\n"); len(got) != 0 {
		t.Errorf("none named: %v", got)
	}
}
