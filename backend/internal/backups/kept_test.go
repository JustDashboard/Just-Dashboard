package backups

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// What the hub link's project.restore reads of a folder kept for a backup
// partner (kept.go): the key order it relies on, a folder whose writer plants
// links and pipes, and a restore that writes only where it is told.

// A server with no key of its own that is given another's keeps it as its own
// (ImportArchiveKey's rule for a rebuilt server). One that makes its own first
// ends with its own key and the other's as a key that only opens archives.
func TestAKeyImportedAfterEnsureArchiveKeyOnlyOpens(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c1"), newServer(t, "d1")
	_, file, err := sender.store.ExportArchiveKey(ctx)
	if err != nil {
		t.Fatal(err)
	}
	senderKey, _ := sender.store.ArchiveRecipient(ctx)

	if r, err := target.store.ArchiveRecipient(ctx); err != nil || r != "" {
		t.Fatalf("a fresh server has a key: %q, %v", r, err)
	}
	own, err := target.store.EnsureArchiveKey(ctx)
	if err != nil || own == "" || own == senderKey {
		t.Fatalf("own key = %q, %v", own, err)
	}
	again, _ := target.store.EnsureArchiveKey(ctx)
	if again != own {
		t.Fatal("EnsureArchiveKey made a second key")
	}
	result, err := target.store.ImportArchiveKey(ctx, string(file))
	if err != nil || result.Became != "opens" || result.Recipient != senderKey {
		t.Fatalf("import = %+v, %v", result, err)
	}
	status, _ := target.store.ArchiveKeyStatus(ctx)
	if status.Recipient != own || len(status.Imported) != 1 || status.Imported[0].Recipient != senderKey {
		t.Fatalf("status = %+v", status)
	}
	// Without the key of its own first, the same import would have taken it.
	bare := newServer(t, "e1")
	if result, _ := bare.store.ImportArchiveKey(ctx, string(file)); result.Became != "own" {
		t.Fatalf("on a server with no key the import became %q", result.Became)
	}
}

// ArchiveKeyFile is the exported file byte for byte, never makes a key and
// records no export.
func TestArchiveKeyFileNeitherMakesAKeyNorRecordsAnExport(t *testing.T) {
	ctx := t.Context()
	s := newServer(t, "f1")
	if _, _, err := s.store.ArchiveKeyFile(ctx); !errors.Is(err, ErrNoArchiveKey) {
		t.Fatalf("err = %v, want ErrNoArchiveKey", err)
	}
	if status, _ := s.store.ArchiveKeyStatus(ctx); status.Exists {
		t.Fatal("reading the key file made a key")
	}
	if _, err := s.store.EnsureArchiveKey(ctx); err != nil {
		t.Fatal(err)
	}
	recipient, file, err := s.store.ArchiveKeyFile(ctx)
	if err != nil || !strings.Contains(string(file), "# public key: "+recipient) || !strings.Contains(string(file), "AGE-SECRET-KEY-1") {
		t.Fatalf("file = %v", err)
	}
	if status, _ := s.store.ArchiveKeyStatus(ctx); status.ExportedAt != nil {
		t.Fatal("reading the key file recorded an export")
	}
	_, exported, err := s.store.ExportArchiveKey(ctx)
	if err != nil || string(exported) != string(file) {
		t.Fatal("the file differs from what Export key… saves")
	}
}

// A folder another account writes: a link to a file elsewhere and a pipe in
// place of an archive are neither followed nor read, and the archive beside
// them still imports.
func TestAKeptFolderIsReadWithoutFollowingALinkOrOpeningAPipe(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c2"), newServer(t, "d2")
	source, kept := t.TempDir(), t.TempDir()
	writeTree(t, source, "the sender's data")
	run := sender.run(t, sender.job(t, "App", []string{source}, kept, false))

	secret := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(secret, []byte("not the sender's"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(kept, "App-job9-run9-20261204-120000-abcd.tar.gz")
	if err := os.Symlink(secret, link); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, link+sidecarSuffix); err != nil {
		t.Fatal(err)
	}
	pipe := filepath.Join(kept, "App-job8-run8-20261204-120000-abcd.tar.gz")
	if err := syscall.Mkfifo(pipe, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(pipe+sidecarSuffix, 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan []CatalogueArchive, 1)
	go func() {
		archives, err := target.runner.KeptArchives(ctx, dirDestination(kept))
		if err != nil {
			t.Error(err)
		}
		done <- archives
	}()
	var archives []CatalogueArchive
	select {
	case archives = <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("reading the kept folder blocked on a pipe")
	}
	if len(archives) != 1 || archives[0].Key != run.Artifact {
		t.Fatalf("archives = %+v", archives)
	}

	// The reader itself refuses a link or a pipe swapped in under a name it
	// listed, and reads no more than a file held when it was opened.
	reader := &localDestination{dir: kept, store: target.store}
	for _, key := range []string{link, pipe} {
		if _, err := reader.read(ctx, key, 1<<20); err == nil {
			t.Errorf("%s was read", filepath.Base(key))
		}
	}
	copies := t.TempDir()
	result, err := target.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}, CopyTo: copies})
	if err != nil || len(result.Runs) != 1 {
		t.Fatalf("import = %+v, %v", result, err)
	}
}

// RestoreSourcesInto writes a recorded source into the directory it is
// given, never into the path the manifest names, and an imported run only
// from the copy its import kept.
func TestRestoreSourcesIntoWritesOnlyWhereItIsTold(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c3"), newServer(t, "d3")
	source, kept, copies := t.TempDir(), t.TempDir(), t.TempDir()
	writeTree(t, source, "rows")
	run := sender.run(t, sender.job(t, "App", []string{source}, kept, false))
	root := run.Manifest.Sources[0].ArchivePath

	without, err := target.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}})
	if err != nil {
		t.Fatal(err)
	}
	into := t.TempDir()
	if _, err := target.runner.RestoreSourcesInto(ctx, without.Runs[0].ID, map[string]string{root: into}); err == nil ||
		!strings.Contains(err.Error(), "no copy") {
		t.Fatalf("an imported run without a copy restored: %v", err)
	}

	other := newServer(t, "e3")
	with, err := other.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}, CopyTo: copies})
	if err != nil {
		t.Fatal(err)
	}
	// The source is changed after the backup: a restore that followed the
	// manifest's path would write here.
	writeTree(t, source, "changed since")
	res, err := other.runner.RestoreSourcesInto(ctx, with.Runs[0].ID, map[string]string{root: into})
	if err != nil || res.Bytes == 0 {
		t.Fatalf("restore = %+v, %v", res, err)
	}
	if note, err := os.ReadFile(filepath.Join(into, "notes.txt")); err != nil || string(note) != "rows" {
		t.Fatalf("restored = %q, %v", note, err)
	}
	if note, _ := os.ReadFile(filepath.Join(source, "notes.txt")); string(note) != "changed since" {
		t.Fatal("the manifest's own path was written")
	}
	if _, err := other.runner.RestoreSourcesInto(ctx, with.Runs[0].ID, map[string]string{root: filepath.Join(into, "notes.txt")}); err == nil {
		t.Fatal("a file was taken as the directory to restore into")
	}
}
