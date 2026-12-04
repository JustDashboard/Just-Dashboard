package backups

import (
	"errors"
	"fmt"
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

// A run imported earlier is reused for a kept folder's archive only when it
// is that archive of that folder, with its copy here: an archive elsewhere
// whose record names the same run, or a run imported without a copy, is not.
func TestAnAdoptedRunIsReusedOnlyForTheSameArchiveOfTheSameFolder(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c4"), newServer(t, "d4")
	source, kept, elsewhere, copies := t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir()
	writeTree(t, source, "the sender's data")
	run := sender.run(t, sender.job(t, "App", []string{source}, kept, false))
	result, err := target.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}, CopyTo: copies})
	if err != nil || len(result.Runs) != 1 {
		t.Fatalf("import = %+v, %v", result, err)
	}
	adopted := result.Runs[0].ID

	listed := func(dir string) CatalogueArchive {
		t.Helper()
		archives, err := target.runner.KeptArchives(ctx, dirDestination(dir))
		if err != nil || len(archives) != 1 {
			t.Fatalf("archives in %s = %+v, %v", dir, archives, err)
		}
		return archives[0]
	}
	if got, err := target.runner.AdoptedRun(ctx, dirDestination(kept), listed(kept)); err != nil || got != adopted {
		t.Fatalf("the same archive = %d, %v", got, err)
	}

	// The same archive and record, in a folder another server writes.
	for _, name := range []string{filepath.Base(run.Artifact), filepath.Base(run.Artifact) + sidecarSuffix} {
		raw, err := os.ReadFile(filepath.Join(kept, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(elsewhere, name), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	spoofed := listed(elsewhere)
	if spoofed.ImportedRun != adopted {
		t.Fatalf("the record names run %d", spoofed.ImportedRun)
	}
	if _, err := target.runner.AdoptedRun(ctx, dirDestination(elsewhere), spoofed); !errors.Is(err, ErrNotAdopted) {
		t.Fatalf("an archive of another folder = %v", err)
	}
	renamed := listed(kept)
	renamed.Key += ".other"
	if _, err := target.runner.AdoptedRun(ctx, dirDestination(kept), renamed); !errors.Is(err, ErrNotAdopted) {
		t.Fatalf("another archive naming the run = %v", err)
	}

	// Imported from the Backups page, without a copy.
	bare := newServer(t, "e4")
	if _, err := bare.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}}); err != nil {
		t.Fatal(err)
	}
	archives, _ := bare.runner.KeptArchives(ctx, dirDestination(kept))
	if len(archives) != 1 {
		t.Fatalf("archives = %+v", archives)
	}
	if _, err := bare.runner.AdoptedRun(ctx, dirDestination(kept), archives[0]); !errors.Is(err, ErrNotAdopted) {
		t.Fatalf("a run without a copy = %v", err)
	}
}

// A restore into a volume is bounded by the room its filesystem has less the
// reserve, and by the entries a bounded restore reads.
func TestRestoreSourcesIntoStopsAtTheRoomItHas(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c5"), newServer(t, "d5")
	source, kept, copies := t.TempDir(), t.TempDir(), t.TempDir()
	writeTree(t, source, strings.Repeat("rows ", 1000))
	run := sender.run(t, sender.job(t, "App", []string{source}, kept, false))
	root := run.Manifest.Sources[0].ArchivePath
	with, err := target.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}, CopyTo: copies})
	if err != nil {
		t.Fatal(err)
	}
	restore := func() (string, error) {
		into := t.TempDir()
		_, err := target.runner.RestoreSourcesInto(ctx, with.Runs[0].ID, map[string]string{root: into})
		return into, err
	}
	free := freeSpace
	t.Cleanup(func() { freeSpace = free })

	freeSpace = func(string) (int64, error) { return restoreReserve - 1, nil }
	if _, err := restore(); err == nil || !strings.Contains(err.Error(), "not room") {
		t.Fatalf("no room = %v", err)
	}
	freeSpace = func(string) (int64, error) { return restoreReserve + 100, nil }
	into, err := restore()
	if err == nil || !strings.Contains(err.Error(), "exceeds its configured limit") {
		t.Fatalf("too little room = %v", err)
	}
	if _, err := os.Stat(filepath.Join(into, "notes.txt")); !os.IsNotExist(err) {
		t.Fatalf("a file beyond the room was written: %v", err)
	}
	freeSpace = free

	// Its entries are bounded by the inodes the filesystem has free, less a
	// twentieth of them, not by the Backups page's count: the source holds
	// four entries (its folder, etc, etc/app.conf and notes.txt).
	inodes := freeInodes
	t.Cleanup(func() { freeInodes = inodes })
	freeInodes = func(string) (int64, int64, error) { return 1000/20 + 3, 1000, nil }
	if _, err := restore(); err == nil || !strings.Contains(err.Error(), "exceeds its configured limit") {
		t.Fatalf("too few inodes = %v", err)
	}
	freeInodes = func(string) (int64, int64, error) { return 1000 / 20, 1000, nil }
	if _, err := restore(); err == nil || !strings.Contains(err.Error(), "not inodes") {
		t.Fatalf("no inodes = %v", err)
	}
	// A filesystem that keeps no count of inodes is bounded by one entry
	// for each 4 KiB of room.
	freeInodes = func(string) (int64, int64, error) { return 0, 0, nil }
	freeSpace = func(string) (int64, error) { return restoreReserve + 3*4096, nil }
	if _, err := restore(); err == nil || !strings.Contains(err.Error(), "exceeds its configured limit") {
		t.Fatalf("too little room for the entries = %v", err)
	}
	freeSpace = func(string) (int64, error) { return restoreReserve + 4*4096, nil }
	if _, err := restore(); err != nil {
		t.Fatalf("room for the entries = %v", err)
	}
	freeSpace, freeInodes = free, inodes

	entries := maxRestoreEntries
	t.Cleanup(func() { maxRestoreEntries = entries })
	maxRestoreEntries = 2
	if _, err := restore(); err != nil {
		t.Fatalf("the Backups page's bound held a restore into a volume: %v", err)
	}
}

// What a restore into a volume leaves in the archive counts against none of
// its bounds: a small source restores beside a large one, and beside one of
// many entries, and both are taken in one pass over the archive.
func TestRestoreSourcesIntoCountsOnlyWhatItWrites(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c9"), newServer(t, "d9")
	small, large, kept, copies := t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(small, "PG_VERSION"), []byte("17"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(large, "blob"), make([]byte, 64<<10), 0o600); err != nil {
		t.Fatal(err)
	}
	for i := range 40 {
		if err := os.WriteFile(filepath.Join(large, fmt.Sprintf("f%02d", i)), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	run := sender.run(t, sender.job(t, "App", []string{small, large}, kept, false))
	with, err := target.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}, CopyTo: copies})
	if err != nil {
		t.Fatal(err)
	}
	roots := map[string]string{}
	for _, s := range run.Manifest.Sources {
		if s.Path == small {
			roots[s.ArchivePath] = t.TempDir()
		}
	}
	free, inodes := freeSpace, freeInodes
	t.Cleanup(func() { freeSpace, freeInodes = free, inodes })
	freeSpace = func(string) (int64, error) { return restoreReserve + 4<<10, nil }
	freeInodes = func(string) (int64, int64, error) { return 1000/20 + 2, 1000, nil }
	res, err := target.runner.RestoreSourcesInto(ctx, with.Runs[0].ID, roots)
	if err != nil || res.Entries != 2 || res.Bytes != 2 {
		t.Fatalf("restore = %+v, %v", res, err)
	}

	// Both roots at once, with room for both: one pass writes each where
	// it is told.
	freeSpace, freeInodes = free, inodes
	for _, s := range run.Manifest.Sources {
		roots[s.ArchivePath] = t.TempDir()
	}
	res, err = target.runner.RestoreSourcesInto(ctx, with.Runs[0].ID, roots)
	if err != nil || res.Entries != 2+42 || len(res.Targets) != 2 {
		t.Fatalf("restore of both = %+v, %v", res, err)
	}
	for _, s := range run.Manifest.Sources {
		name := "blob"
		if s.Path == small {
			name = "PG_VERSION"
		}
		if _, err := os.Stat(filepath.Join(roots[s.ArchivePath], name)); err != nil {
			t.Fatalf("%s not restored into its own: %v", name, err)
		}
	}
}

// One listing reads no more manifests in all than its bound: past it, an
// archive is listed without its manifest, and is not one a restore takes.
func TestAListingReadsManifestsOnlyUpToItsBound(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c6"), newServer(t, "d6")
	source, kept := t.TempDir(), t.TempDir()
	writeTree(t, source, "rows")
	job := sender.job(t, "App", []string{source}, kept, false)
	sender.run(t, job)
	sender.run(t, job)

	bound := maxCatalogueSidecarBytes
	t.Cleanup(func() { maxCatalogueSidecarBytes = bound })
	maxCatalogueSidecarBytes = 1
	archives, err := target.runner.KeptArchives(ctx, dirDestination(kept))
	if err != nil || len(archives) != 2 {
		t.Fatalf("archives = %+v, %v", archives, err)
	}
	read, skipped := 0, 0
	for _, a := range archives {
		switch {
		case a.Manifest == "sidecar":
			read++
		case a.Manifest == "unreadable" && strings.Contains(a.Problem, "not read") && !a.Finished():
			skipped++
		}
	}
	if read != 1 || skipped != 1 {
		t.Fatalf("%d read, %d skipped: %+v", read, skipped, archives)
	}
	maxCatalogueSidecarBytes = bound
	if archives, _ := target.runner.KeptArchives(ctx, dirDestination(kept)); len(archives) != 2 || archives[0].Manifest != "sidecar" || archives[1].Manifest != "sidecar" {
		t.Fatalf("within the bound = %+v", archives)
	}
}

// A copy an import left before its run was recorded is replaced by the next
// import; a copy a run points at never is.
func TestAnImportReplacesACopyNoRunPointsAt(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c7"), newServer(t, "d7")
	source, kept, copies := t.TempDir(), t.TempDir(), t.TempDir()
	writeTree(t, source, "rows")
	run := sender.run(t, sender.job(t, "App", []string{source}, kept, false))
	left := filepath.Join(copies, filepath.Base(run.Artifact))
	if err := os.WriteFile(left, []byte("half a copy"), 0o600); err != nil {
		t.Fatal(err)
	}
	result, err := target.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}, CopyTo: copies})
	if err != nil || len(result.Runs) != 1 || result.Runs[0].LocalCopy != left {
		t.Fatalf("import = %+v, %v", result, err)
	}
	want, _ := os.ReadFile(filepath.Join(kept, filepath.Base(run.Artifact)))
	if got, _ := os.ReadFile(left); string(got) != string(want) {
		t.Fatal("the copy is not the archive")
	}
	if err := target.store.dropUnclaimedCopy(ctx, left); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(left); err != nil {
		t.Fatal("a copy a run points at was removed")
	}
}

// In a folder another account writes, an archive with another name on this
// host is not read; an ordinary destination still reads one.
func TestAHardLinkedArchiveIsReadOnlyFromAnOrdinaryDestination(t *testing.T) {
	ctx := t.Context()
	sender, target, other := newServer(t, "c8"), newServer(t, "d8"), newServer(t, "e8")
	source, kept := t.TempDir(), t.TempDir()
	writeTree(t, source, "rows")
	run := sender.run(t, sender.job(t, "App", []string{source}, kept, false))
	if err := os.Link(filepath.Join(kept, filepath.Base(run.Artifact)), filepath.Join(t.TempDir(), "elsewhere")); err != nil {
		t.Skipf("no hard links here: %v", err)
	}
	foreign := dirDestination(kept)
	foreign.Foreign = true
	result, err := target.runner.Import(ctx, ImportRequest{Destination: foreign, Keys: []string{run.Artifact}, CopyTo: t.TempDir()})
	if err == nil && len(result.Runs) != 0 {
		t.Fatalf("a hard-linked archive was imported from a kept folder: %+v", result)
	}
	if err == nil && (len(result.Skipped) != 1 || !strings.Contains(result.Skipped[0].Reason, "hard links")) {
		t.Fatalf("skipped = %+v", result.Skipped)
	}
	if result, err := other.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}}); err != nil || len(result.Runs) != 1 {
		t.Fatalf("an ordinary destination = %+v, %v", result, err)
	}
}

// A listing reads a directory in pieces and stops at its bound, whatever
// kind of names fill it.
func TestAListingStopsAtItsBoundOfNames(t *testing.T) {
	dir := t.TempDir()
	for i := range 20 {
		if err := os.Symlink("/nowhere", filepath.Join(dir, "link-"+strings.Repeat("x", i))); err != nil {
			t.Fatal(err)
		}
	}
	reader := &localDestination{dir: dir, store: newServer(t, "f8").store}
	if _, truncated, err := reader.list(t.Context()); err != nil || truncated {
		t.Fatalf("within the bound = %v %v", truncated, err)
	}
	bound := maxListedEntries
	t.Cleanup(func() { maxListedEntries = bound })
	maxListedEntries = 5
	if objects, truncated, err := reader.list(t.Context()); err != nil || !truncated || len(objects) != 0 {
		t.Fatalf("past the bound = %v %v %v", objects, truncated, err)
	}
}

// A run adopted from a folder kept for a backup partner is never restored in
// place, where its manifest's paths would be written; one imported from an
// ordinary destination still plans one.
func TestARunAdoptedFromAKeptFolderIsNeverRestoredInPlace(t *testing.T) {
	ctx := t.Context()
	sender, target := newServer(t, "c9"), newServer(t, "d9")
	peers := t.TempDir()
	kept, ordinary := filepath.Join(peers, "9c0d3c1e-0000-4000-8000-000000000001", "backups"), t.TempDir()
	if err := os.MkdirAll(kept, 0o700); err != nil {
		t.Fatal(err)
	}
	source := t.TempDir()
	writeTree(t, source, "rows")
	run := sender.run(t, sender.job(t, "App", []string{source}, kept, false))
	other := sender.run(t, sender.job(t, "Other", []string{source}, ordinary, false))
	target.runner.WithKeptFolders(peers)

	adopted, err := target.runner.Import(ctx, ImportRequest{Destination: dirDestination(kept), Keys: []string{run.Artifact}, CopyTo: t.TempDir()})
	if err != nil || len(adopted.Runs) != 1 {
		t.Fatalf("import = %+v, %v", adopted, err)
	}
	if _, err := target.runner.PlanRestoreInPlace(ctx, adopted.Runs[0].ID); !errors.Is(err, ErrKeptInPlace) {
		t.Fatalf("plan = %v", err)
	}
	if _, err := target.runner.RestoreInPlace(ctx, adopted.Runs[0].ID); !errors.Is(err, ErrKeptInPlace) {
		t.Fatalf("restore in place = %v", err)
	}
	if _, err := os.Stat(filepath.Join(source, "notes.txt")); err != nil {
		t.Fatal(err)
	}

	imported, err := target.runner.Import(ctx, ImportRequest{Destination: dirDestination(ordinary), Keys: []string{other.Artifact}})
	if err != nil || len(imported.Runs) != 1 {
		t.Fatalf("import = %+v, %v", imported, err)
	}
	if _, err := target.runner.PlanRestoreInPlace(ctx, imported.Runs[0].ID); errors.Is(err, ErrKeptInPlace) {
		t.Fatalf("an ordinary destination's run = %v", err)
	}
}
