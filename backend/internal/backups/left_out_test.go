package backups

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

// A "Dashboard data" job saved before the Trash and the caches existed
// excludes none of them, so the run has to pass over them by itself.
func TestARunLeavesOutTheTrashAndTheDisposableFolders(t *testing.T) {
	db, err := storetest.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	root := t.TempDir()
	data := filepath.Join(root, "data")
	write := func(name string) {
		t.Helper()
		path := filepath.Join(data, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(name), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("settings.json")
	write("file-versions/kept")
	write(".jd-trash/0123/id_ed25519")
	write("mount/.jd-trash/4567/old.env")
	write("files-index/names.idx")
	write("thumbnails/a.jpg")
	write("file-uploads/upload.json")
	// Only the dashboard's own folders are disposable, not every folder of
	// the same name.
	write("site/thumbnails/b.jpg")

	s := NewStore(db, nil, files.New([]string{root}))
	runner := NewRunner(s, filepath.Join(root, "staging"), slog.New(slog.NewTextHandler(io.Discard, nil))).
		WithDisposable(
			filepath.Join(data, "files-index"),
			filepath.Join(data, "thumbnails"),
			filepath.Join(data, "file-uploads"),
		)
	run := func(name string, source string) (*Run, []string) {
		t.Helper()
		job, err := s.Create(t.Context(), &Job{Name: name, Sources: []string{source},
			TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(root, "archives")},
			Enabled: true, Schedule: "0 3 * * *"}, nil)
		if err != nil {
			t.Fatal(err)
		}
		result, err := runner.Execute(t.Context(), job.ID, "test")
		if err != nil || result.Status != StatusSuccess {
			t.Fatalf("run = %+v, %v", result, err)
		}
		entries, err := runner.ListArchive(t.Context(), result.ID, 100)
		if err != nil {
			t.Fatal(err)
		}
		var archived []string
		for _, entry := range entries {
			if !entry.IsDir {
				archived = append(archived, strings.TrimPrefix(entry.Name, "source-0001/"))
			}
		}
		slices.Sort(archived)
		return result, archived
	}

	result, archived := run("data", data)
	if want := []string{"file-versions/kept", "settings.json", "site/thumbnails/b.jpg"}; !slices.Equal(archived, want) {
		t.Fatalf("archived %q, want %q", archived, want)
	}
	if !strings.Contains(result.Log, "left out "+filepath.Join(data, ".jd-trash")+": ") {
		t.Fatalf("the run does not say what it left out: %s", result.Log)
	}

	// Naming the Trash itself is asking for it.
	_, archived = run("trash", filepath.Join(data, ".jd-trash"))
	if want := []string{"0123/id_ed25519"}; !slices.Equal(archived, want) {
		t.Fatalf("a job of the Trash archived %q, want %q", archived, want)
	}
}
