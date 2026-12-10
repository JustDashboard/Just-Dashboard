package dockerx

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"
)

func changedLines(diff []DiffLine) string {
	out := []string{}
	for _, line := range diff {
		if line.Kind == "added" || line.Kind == "removed" {
			out = append(out, line.Kind+" "+strings.TrimSpace(line.Text))
		}
	}
	return strings.Join(out, "|")
}

func rowFor(t *testing.T, p *DeployPreview, name string) ServiceChange {
	t.Helper()
	for _, row := range p.Services {
		if row.Name == name {
			return row
		}
	}
	t.Fatalf("no row for %s in %+v", name, p.Services)
	return ServiceChange{}
}

// A stack started from several files is deployed from all of them: each
// other file's changes since the record are shown with its own diff, one
// new since is all added and one the stack no longer starts with all
// removed, and the rows read the files together, so an override's change is
// a recreate and a service only an override declares is no orphan.
func TestThePreviewShowsTheOtherComposeFilesChanges(t *testing.T) {
	first := "services:\n  web:\n    image: nginx:1.27\n  db:\n    image: postgres:16\n"
	prev := &StackDeployment{
		Config:    first,
		CreatedAt: time.Now().Add(-time.Hour),
		OtherFiles: []ComposeFileText{
			{Path: "/srv/shop/compose.prod.yaml", Content: "services:\n  web:\n    environment:\n      MODE: \"1\"\n  worker:\n    image: busybox\n"},
			{Path: "/srv/shop/compose.old.yaml", Content: "services:\n  db:\n    shm_size: 1g\n"},
		},
	}
	facts := PreviewFacts{Others: []ComposeFileText{
		{Path: "/srv/shop/compose.prod.yaml", Content: "services:\n  web:\n    environment:\n      MODE: \"2\"\n  worker:\n    image: busybox\n"},
		{Path: "/srv/shop/compose.extra.yaml", Content: "x-note: new\n"},
	}}
	st := &ComposeStack{Name: "shop", Services: []ComposeService{
		{Name: "web", State: "running"}, {Name: "db", State: "running"}, {Name: "worker", State: "running"},
	}}
	p := (&Client{}).PreviewDeploy(context.Background(), st, first, prev, "up", facts)

	paths := []string{}
	for _, file := range p.Files {
		paths = append(paths, file.Path)
	}
	if want := []string{"/srv/shop/compose.prod.yaml", "/srv/shop/compose.extra.yaml", "/srv/shop/compose.old.yaml"}; !reflect.DeepEqual(paths, want) {
		t.Fatalf("files = %v, want %v", paths, want)
	}
	if got := changedLines(p.Files[0].Diff); got != `removed MODE: "1"|added MODE: "2"` {
		t.Errorf("the changed file's diff = %s", got)
	}
	if got := changedLines(p.Files[1].Diff); got != "added x-note: new" {
		t.Errorf("a new file is all added: %s", got)
	}
	if got := changedLines(p.Files[2].Diff); got != "removed services:|removed db:|removed shm_size: 1g" {
		t.Errorf("a file the stack no longer starts with is all removed: %s", got)
	}
	if len(p.Diff) != 0 {
		t.Errorf("the first file did not change: %+v", p.Diff)
	}
	if web := rowFor(t, p, "web"); web.Change != "recreate" || !reflect.DeepEqual(web.Fields, []string{"environment"}) {
		t.Errorf("an override's change recreates web: %+v", web)
	}
	if db := rowFor(t, p, "db"); db.Change != "recreate" || !reflect.DeepEqual(db.Fields, []string{"shm_size"}) {
		t.Errorf("a dropped file's setting recreates db: %+v", db)
	}
	if worker := rowFor(t, p, "worker"); worker.Change != "unchanged" {
		t.Errorf("a service only an override declares is no orphan: %+v", worker)
	}
}

// A record from before the other files were kept compares the first file
// alone and says so, reading the others as they are now on both sides.
func TestARecordWithoutTheOtherFilesSaysSo(t *testing.T) {
	first := "services:\n  web:\n    image: nginx:1.27\n"
	prev := &StackDeployment{Config: first, CreatedAt: time.Now().Add(-time.Hour)}
	facts := PreviewFacts{
		Others: []ComposeFileText{{Path: "/srv/shop/compose.prod.yaml", Content: "services:\n  worker:\n    image: busybox\n"}},
		Unread: []string{"/srv/shop/a.yaml", "/srv/shop/b.yaml"},
	}
	st := &ComposeStack{Name: "shop", Services: []ComposeService{
		{Name: "web", State: "running"}, {Name: "worker", State: "running"},
	}}
	p := (&Client{}).PreviewDeploy(context.Background(), st, first, prev, "up", facts)
	if len(p.Files) != 0 {
		t.Errorf("no file is shown against a record that kept none: %+v", p.Files)
	}
	if worker := rowFor(t, p, "worker"); worker.Change != "unchanged" {
		t.Errorf("worker is compared with itself, not removed: %+v", worker)
	}
	caveats := strings.Join(p.Caveats, "\n")
	for _, want := range []string{
		"Could not read /srv/shop/a.yaml, /srv/shop/b.yaml, so their changes are not shown.",
		"The last recorded deployment kept only the first compose file, so the other files' changes are not shown.",
	} {
		if !strings.Contains(caveats, want) {
			t.Errorf("caveats lack %q: %s", want, caveats)
		}
	}

	// A stack of one file says neither.
	p = (&Client{}).PreviewDeploy(context.Background(), st, first, prev, "up", PreviewFacts{})
	if strings.Contains(strings.Join(p.Caveats, "\n"), "other files") {
		t.Errorf("a stack of one file has no other files to speak of: %v", p.Caveats)
	}
}

func TestMergeComposeLaysALaterFileOverAnEarlierOne(t *testing.T) {
	base := map[string]any{
		"image": "nginx:1.27", "ports": []any{"80:80"},
		"environment": map[string]any{"A": "1", "B": "1"},
	}
	over := map[string]any{
		"image": "nginx:1.29", "ports": []any{"443:443"},
		"environment": map[string]any{"B": "2"}, "restart": nil,
	}
	got := mergeCompose(base, over)
	want := map[string]any{
		"image": "nginx:1.29", "ports": []any{"80:80", "443:443"},
		"environment": map[string]any{"A": "1", "B": "2"}, "restart": nil,
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("merged = %#v", got)
	}
	if base["image"] != "nginx:1.27" || len(base["ports"].([]any)) != 1 {
		t.Errorf("the earlier file's value was changed in place: %#v", base)
	}
}
