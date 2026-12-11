package backups

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

// fakeDumper stands in for the Databases owner: it writes a known dump file
// and records what a restore received.
type fakeDumper struct {
	content   map[int64]string
	failOn    int64
	restored  []restoredDump
	described map[int64]DatabaseDescription
}

type restoredDump struct {
	connectionID int64
	database     string
	content      string
}

func (f *fakeDumper) DescribeDatabase(_ context.Context, id int64) (DatabaseDescription, error) {
	if description, ok := f.described[id]; ok {
		return description, nil
	}
	return DatabaseDescription{}, errors.New("no such connection")
}

func (f *fakeDumper) DumpDatabase(_ context.Context, id int64, directory string) (DatabaseDumpResult, error) {
	if id == f.failOn {
		return DatabaseDumpResult{}, errors.New("pg_dump: connection refused")
	}
	path := filepath.Join(directory, fmt.Sprintf("app-%d.dump", id))
	if err := os.WriteFile(path, []byte(f.content[id]), 0o600); err != nil {
		return DatabaseDumpResult{}, err
	}
	return DatabaseDumpResult{Description: f.described[id], Path: path, Method: "pg_dump"}, nil
}

func (f *fakeDumper) RestoreDatabase(_ context.Context, id int64, database, dumpPath string) (string, error) {
	data, err := os.ReadFile(dumpPath)
	if err != nil {
		return "", err
	}
	f.restored = append(f.restored, restoredDump{connectionID: id, database: database, content: string(data)})
	return "restored", nil
}

func dumpFixture(t *testing.T, dumper *fakeDumper, connections []int64) (*Store, *Runner, *Job) {
	t.Helper()
	db, err := storetest.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	s := NewStore(db, nil).WithDatabaseValidator(dumper.DescribeDatabase)
	r := NewRunner(s, t.TempDir(), slog.New(slog.NewTextHandler(io.Discard, nil))).WithDatabaseDumper(dumper)
	source := t.TempDir()
	if err := os.WriteFile(filepath.Join(source, "uploads.txt"), []byte("files"), 0o600); err != nil {
		t.Fatal(err)
	}
	job, err := s.Create(t.Context(), &Job{Name: "with-dumps", Sources: []string{source}, DatabaseDumps: connections,
		TargetKind: TargetLocal, Target: TargetConfig{Path: t.TempDir()}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return s, r, job
}

func TestBackupCapturesNativeDatabaseDumpsBesideFilesAndRestoresThem(t *testing.T) {
	dumper := &fakeDumper{
		content:   map[int64]string{7: "PGDMP shop rows", 9: "PGDMP crm rows"},
		described: map[int64]DatabaseDescription{7: {ID: 7, Name: "shop", Driver: "postgres", Database: "shop"}, 9: {ID: 9, Name: "crm", Driver: "mysql", Database: "crm"}},
	}
	_, runner, job := dumpFixture(t, dumper, []int64{9, 7})
	if got := job.DatabaseDumps; len(got) != 2 || got[0] != 7 || got[1] != 9 {
		t.Fatalf("stored dumps = %v, want sorted distinct ids", got)
	}
	run, err := runner.Execute(t.Context(), job.ID, "test")
	if err != nil || run.Status != StatusSuccess {
		t.Fatalf("run = %+v, %v", run, err)
	}
	if run.Manifest == nil || len(run.Manifest.DatabaseDumps) != 2 {
		t.Fatalf("manifest = %#v", run.Manifest)
	}
	first := run.Manifest.DatabaseDumps[0]
	if first.ConnectionID != 7 || first.Name != "shop" || first.Driver != "postgres" || first.Method != "pg_dump" ||
		first.ArchivePath != "database-0001/app-7.dump" || first.Bytes != int64(len("PGDMP shop rows")) || !strings.HasPrefix(first.Digest, "sha256:") {
		t.Fatalf("dump evidence = %+v", first)
	}
	if !strings.Contains(run.Log, "dumped database shop (postgres, shop) with pg_dump") {
		t.Fatalf("log = %s", run.Log)
	}
	entries, err := runner.ListArchive(t.Context(), run.ID, 100)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]int64{}
	for _, entry := range entries {
		names[entry.Name] = entry.Size
	}
	if names["database-0001/app-7.dump"] != int64(len("PGDMP shop rows")) || names["database-0002/app-9.dump"] != int64(len("PGDMP crm rows")) {
		t.Fatalf("archive entries = %v", names)
	}
	if !run.Manifest.CoversDatabase(7) || !run.Manifest.CoversDatabase(9) || run.Manifest.CoversDatabase(8) {
		t.Fatal("manifest coverage is wrong")
	}
	if err := runner.VerifyDatabaseCoverage(t.Context(), run.ID, []int64{7, 9}); err != nil {
		t.Fatal(err)
	}
	if err := runner.VerifyDatabaseCoverage(t.Context(), run.ID, []int64{8}); err == nil {
		t.Fatal("an undumped connection was reported covered")
	}
	// Restore into a drill database: the owner receives exactly the archived bytes.
	if _, err := runner.RestoreDatabase(t.Context(), run.ID, 7, "shop_drill"); err != nil {
		t.Fatal(err)
	}
	if len(dumper.restored) != 1 || dumper.restored[0] != (restoredDump{connectionID: 7, database: "shop_drill", content: "PGDMP shop rows"}) {
		t.Fatalf("restore received %+v", dumper.restored)
	}
	if _, err := runner.RestoreDatabase(t.Context(), run.ID, 8, ""); err == nil {
		t.Fatal("restore of an undumped connection succeeded")
	}
	// Filesystem coverage is untouched by the extra roots.
	if err := runner.VerifyCoverage(t.Context(), run.ID, job.Sources); err != nil {
		t.Fatal(err)
	}
}

func TestBackupFailsWhenADatabaseDumpFails(t *testing.T) {
	dumper := &fakeDumper{
		content: map[int64]string{7: "ok"}, failOn: 9,
		described: map[int64]DatabaseDescription{7: {ID: 7, Name: "shop", Driver: "postgres", Database: "shop"}, 9: {ID: 9, Name: "crm", Driver: "postgres", Database: "crm"}},
	}
	_, runner, job := dumpFixture(t, dumper, []int64{7, 9})
	run, err := runner.Execute(t.Context(), job.ID, "test")
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != StatusFailed || !strings.Contains(run.Log, "the dump of crm (connection 9) failed: pg_dump: connection refused") {
		t.Fatalf("a failed dump did not fail the run: %+v", run)
	}
	if run.Manifest != nil && run.Manifest.Complete {
		t.Fatal("a run without its dump claims completeness")
	}
}

func TestNativeDumpOnlyJobRunsAndRestoresWithoutFilesystemSources(t *testing.T) {
	db, err := storetest.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	root := t.TempDir()
	dumper := &fakeDumper{
		content:   map[int64]string{7: "PGDMP database-only canary"},
		described: map[int64]DatabaseDescription{7: {ID: 7, Name: "shop", Driver: "postgres", Database: "shop"}},
	}
	s := NewStore(db, nil, files.New([]string{root})).WithDatabaseValidator(dumper.DescribeDatabase)
	definition := &Job{Name: "database-only", DatabaseDumps: []int64{7},
		TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(root, "archives")},
		Enabled: true, Schedule: "0 3 * * *"}
	job, err := s.Create(t.Context(), definition, nil)
	if err != nil {
		t.Fatalf("create a scheduled dump-only job: %v", err)
	}
	job.Name = "updated database-only"
	if job, err = s.Update(t.Context(), job.ID, job, nil); err != nil {
		t.Fatalf("edit a dump-only job: %v", err)
	}
	runner := NewRunner(s, filepath.Join(root, "staging"), slog.New(slog.NewTextHandler(io.Discard, nil))).WithDatabaseDumper(dumper)
	run, err := runner.Execute(t.Context(), job.ID, "test")
	if err != nil || run.Status != StatusSuccess {
		t.Fatalf("dump-only run = %+v, %v", run, err)
	}
	if run.Manifest == nil || !run.Manifest.Complete || len(run.Manifest.Sources) != 0 || len(run.Manifest.DatabaseDumps) != 1 {
		t.Fatalf("dump-only manifest = %+v", run.Manifest)
	}
	entries, err := runner.ListArchive(t.Context(), run.ID, 100)
	if err != nil || len(entries) != 1 || entries[0].Name != "database-0001/app-7.dump" {
		t.Fatalf("dump-only archive = %+v, %v", entries, err)
	}
	if err := runner.VerifyDatabaseCoverage(t.Context(), run.ID, []int64{7}); err != nil {
		t.Fatalf("dump-only database coverage: %v", err)
	}
	destination := filepath.Join(root, "extracted")
	if _, err := runner.Restore(t.Context(), run.ID, destination); err != nil {
		t.Fatalf("extract dump-only archive: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(destination, "database-0001", "app-7.dump"))
	if err != nil || string(data) != dumper.content[7] {
		t.Fatalf("extracted dump = %q, %v", data, err)
	}
	if _, err := runner.RestoreDatabase(t.Context(), run.ID, 7, "shop_drill"); err != nil {
		t.Fatalf("native dump-only restore: %v", err)
	}
	if len(dumper.restored) != 1 || dumper.restored[0] != (restoredDump{connectionID: 7, database: "shop_drill", content: dumper.content[7]}) {
		t.Fatalf("native restore received %+v", dumper.restored)
	}
	if _, err := runner.Restore(t.Context(), run.ID, t.TempDir()); err == nil {
		t.Fatal("dump-only restore bypassed configured file roots")
	}
	job.Target.Path = t.TempDir()
	if _, err := s.Update(t.Context(), job.ID, job, nil); err == nil {
		t.Fatal("dump-only target bypassed configured file roots")
	}
	job.Target.Path = filepath.Join(root, "archives")
	job.DatabaseDumps = nil
	if _, err := s.Update(t.Context(), job.ID, job, nil); err == nil {
		t.Fatal("job with neither sources nor dumps was accepted")
	}
}

func TestBackupJobRefusesUnknownOrDuplicateDatabaseDumps(t *testing.T) {
	dumper := &fakeDumper{described: map[int64]DatabaseDescription{7: {ID: 7, Name: "shop", Driver: "postgres", Database: "shop"}}}
	db, err := storetest.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	s := NewStore(db, nil).WithDatabaseValidator(dumper.DescribeDatabase)
	base := Job{Name: "bad", Sources: []string{t.TempDir()}, TargetKind: TargetLocal, Target: TargetConfig{Path: t.TempDir()}}
	for name, dumps := range map[string][]int64{"unknown": {7, 42}, "duplicate": {7, 7}, "negative": {-1}} {
		job := base
		job.Name, job.DatabaseDumps = name, dumps
		if _, err := s.Create(t.Context(), &job, nil); err == nil {
			t.Fatalf("%s dump list was accepted", name)
		}
	}
	// A runner without a dump owner refuses to pretend.
	job := base
	job.Name, job.DatabaseDumps = "ok", []int64{7}
	created, err := s.Create(t.Context(), &job, nil)
	if err != nil {
		t.Fatal(err)
	}
	runner := NewRunner(s, t.TempDir(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	run, err := runner.Execute(t.Context(), created.ID, "test")
	if err != nil || run.Status != StatusFailed || !strings.Contains(run.Log, "database dump owner is unavailable") {
		t.Fatalf("run without a dump owner = %+v, %v", run, err)
	}
}

// A database a job dumps was last backed up when the newest successful run
// that holds its dump started: not by a run that failed with its dump staged,
// not by an archive its manifest does not vouch for, and still by the runs
// taken before the job stopped dumping it.
func TestLastDatabaseDumpsIsTheNewestRunHoldingEachDump(t *testing.T) {
	dumper := &fakeDumper{
		content:   map[int64]string{7: "PGDMP shop rows", 9: "PGDMP crm rows"},
		described: map[int64]DatabaseDescription{7: {ID: 7, Name: "shop", Driver: "postgres", Database: "shop"}, 9: {ID: 9, Name: "crm", Driver: "mysql", Database: "crm"}},
	}
	s, runner, job := dumpFixture(t, dumper, []int64{7, 9})
	ctx := t.Context()
	if got, err := s.LastDatabaseDumps(ctx); err != nil || len(got) != 0 {
		t.Fatalf("before any run = %v, %v", got, err)
	}
	monday := time.Date(2026, 10, 12, 3, 0, 0, 0, time.UTC)
	day := 24 * time.Hour
	ran := func(want RunStatus, at time.Time) *Run {
		t.Helper()
		run, err := runner.Execute(ctx, job.ID, "schedule")
		if err != nil || run.Status != want {
			t.Fatalf("run = %+v, %v; want %s", run, err, want)
		}
		if _, err := s.st.DB.Exec(`UPDATE backup_runs SET started_at = ? WHERE id = ?`, at.Unix(), run.ID); err != nil {
			t.Fatal(err)
		}
		return run
	}
	ran(StatusSuccess, monday)
	// Tuesday crm's dump fails, after shop's was staged: the run backs up
	// neither of them.
	dumper.failOn = 9
	ran(StatusFailed, monday.Add(day))
	// Wednesday crm leaves the job, and shop alone is dumped.
	dumper.failOn = 0
	job.DatabaseDumps = []int64{7}
	job, err := s.Update(ctx, job.ID, job, nil)
	if err != nil {
		t.Fatal(err)
	}
	ran(StatusSuccess, monday.Add(2*day))
	// Thursday's row says it succeeded, but its manifest is incomplete, and
	// Friday's cannot be read at all.
	incomplete := `{"version":1,"complete":false,"artifactDigest":"sha256:` + strings.Repeat("ab", 32) +
		`","databaseDumps":[{"connectionId":9,"digest":"sha256:` + strings.Repeat("cd", 32) + `","archivePath":"database-0001/crm.dump"}]}`
	for i, manifest := range []string{incomplete, `{"databaseDumps":[`} {
		if _, err := s.st.DB.Exec(`INSERT INTO backup_runs(job_id, started_at, ended_at, status, artifact, manifest_json) VALUES(?,?,?,?,?,?)`,
			job.ID, monday.Add(time.Duration(3+i)*day).Unix(), monday.Add(time.Duration(3+i)*day).Unix(), string(StatusSuccess), "/archives/hand-made.tar.gz", manifest); err != nil {
			t.Fatal(err)
		}
	}

	got, err := s.LastDatabaseDumps(ctx)
	if err != nil {
		t.Fatal(err)
	}
	want := map[int64]time.Time{7: monday.Add(2 * day), 9: monday}
	if len(got) != len(want) || !got[7].Equal(want[7]) || !got[9].Equal(want[9]) {
		t.Fatalf("last dumps = %v, want %v", got, want)
	}
}

// A migration rehearsal restores the newest dump a successful run holds of
// one connection, and reads it out of the archive exactly as recorded: not a
// failed run's, not one whose manifest does not vouch for it, and nothing
// when no run holds it.
func TestLatestDatabaseDumpIsTheNewestSuccessfulRunHoldingIt(t *testing.T) {
	dumper := &fakeDumper{
		content:   map[int64]string{7: "PGDMP shop rows", 9: "PGDMP crm rows"},
		described: map[int64]DatabaseDescription{7: {ID: 7, Name: "shop", Driver: "postgres", Database: "shop"}, 9: {ID: 9, Name: "crm", Driver: "mysql", Database: "crm"}},
	}
	s, runner, job := dumpFixture(t, dumper, []int64{7, 9})
	ctx := t.Context()
	if _, _, _, err := s.LatestDatabaseDump(ctx, 7); !errors.Is(err, ErrNoDatabaseDump) {
		t.Fatalf("before any run: %v", err)
	}
	monday := time.Date(2026, 10, 12, 3, 0, 0, 0, time.UTC)
	ran := func(want RunStatus, at time.Time) *Run {
		t.Helper()
		run, err := runner.Execute(ctx, job.ID, "schedule")
		if err != nil || run.Status != want {
			t.Fatalf("run = %+v, %v; want %s", run, err, want)
		}
		if _, err := s.st.DB.Exec(`UPDATE backup_runs SET started_at = ? WHERE id = ?`, at.Unix(), run.ID); err != nil {
			t.Fatal(err)
		}
		return run
	}
	first := ran(StatusSuccess, monday)
	dumper.content[7] = "PGDMP shop rows, Tuesday"
	dumper.failOn = 9
	ran(StatusFailed, monday.Add(24*time.Hour))
	incomplete := `{"version":1,"complete":false,"artifactDigest":"sha256:` + strings.Repeat("ab", 32) +
		`","databaseDumps":[{"connectionId":7,"digest":"sha256:` + strings.Repeat("cd", 32) + `","archivePath":"database-0001/app-7.dump"}]}`
	if _, err := s.st.DB.Exec(`INSERT INTO backup_runs(job_id, started_at, ended_at, status, artifact, manifest_json) VALUES(?,?,?,?,?,?)`,
		job.ID, monday.Add(48*time.Hour).Unix(), monday.Add(48*time.Hour).Unix(), string(StatusSuccess), "/archives/hand-made.tar.gz", incomplete); err != nil {
		t.Fatal(err)
	}

	runID, takenAt, dump, err := s.LatestDatabaseDump(ctx, 7)
	if err != nil || runID != first.ID || !takenAt.Equal(monday) || dump.ConnectionID != 7 || dump.Method != "pg_dump" || dump.Bytes != int64(len("PGDMP shop rows")) {
		t.Fatalf("latest = run %d at %s %+v, %v; want run %d at %s", runID, takenAt, dump, err, first.ID, monday)
	}
	if _, _, _, err := s.LatestDatabaseDump(ctx, 8); !errors.Is(err, ErrNoDatabaseDump) {
		t.Fatalf("an undumped connection: %v", err)
	}
	directory := t.TempDir()
	path, extracted, err := runner.ExtractDatabaseDump(ctx, runID, 7, directory)
	if err != nil || extracted.ConnectionID != 7 || !strings.HasPrefix(path, directory) {
		t.Fatalf("extract = %q %+v, %v", path, extracted, err)
	}
	if content, err := os.ReadFile(path); err != nil || string(content) != "PGDMP shop rows" {
		t.Fatalf("extracted %q, %v", content, err)
	}
}
