package backups

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

func saveCheckStore(t *testing.T) *Store {
	t.Helper()
	db, err := storetest.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	sealer, err := auth.NewSealer(strings.Repeat("7c", 32))
	if err != nil {
		t.Fatal(err)
	}
	return NewStore(db, sealer)
}

// hostView is a host root in which shared is the same folder as here (a
// symlink, which Stat follows to the same inode) and private is a different
// folder of the same name, as the container's own layer would be.
func hostView(t *testing.T) (root, shared, private string) {
	t.Helper()
	root, shared, private = t.TempDir(), t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, filepath.Dir(shared)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(shared, filepath.Join(root, shared)); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, private), 0o755); err != nil {
		t.Fatal(err)
	}
	return root, shared, private
}

func TestSaveRefusesWhatEveryRunWouldGetWrong(t *testing.T) {
	hostRoot, shared, private := hostView(t)
	staging := filepath.Join(shared, "data", "staging")
	source := filepath.Join(shared, "app")
	for _, dir := range []string{staging, source} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	local := func(sources []string, dest string) *Job {
		return &Job{Name: "job", Sources: sources, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}
	}
	cases := []struct {
		name string
		job  *Job
		want string
	}{
		{"relative source", local([]string{"app"}, filepath.Join(shared, "out")), "app: Use a full path, starting with /."},
		{"relative destination", local([]string{source}, "backups"), "backups: Use a full path, starting with /."},
		{"destination not shared", local([]string{source}, filepath.Join(private, "archives")),
			"is not shared with the dashboard's container, so backups written there would be lost when the dashboard updates. Use a folder under /var/backups/just-dashboard, /srv, /opt, /home or /root."},
		{"source not shared", local([]string{private}, filepath.Join(shared, "out")),
			"is not a folder the dashboard's container can see"},
		{"destination inside a source", local([]string{source}, filepath.Join(source, "backups")),
			"The destination " + filepath.Join(source, "backups") + " is inside " + source + ", so each backup would contain the ones before it."},
		{"source holds the staging folder", local([]string{shared}, filepath.Join(t.TempDir(), "out")),
			shared + " contains the dashboard's staging folder; leave " + staging + " out."},
		{"bad pattern", &Job{Name: "job", Sources: []string{source}, Excludes: []string{"[abc"}, TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(shared, "out")}},
			"[abc is not a pattern that can be matched"},
		{"relative pattern", &Job{Name: "job", Sources: []string{source}, Excludes: []string{"cache/*"}, TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(shared, "out")}},
			"cache/*: leave out a full path, such as /srv/app/cache, or a bare name such as node_modules, which is left out wherever it appears"},
		{"pattern that leaves out everything", &Job{Name: "job", Sources: []string{source}, Excludes: []string{"*"}, TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(shared, "out")}},
			"* leaves out the whole of " + source + ", so the backup would take nothing from it."},
		{"pattern that leaves out the source", &Job{Name: "job", Sources: []string{source}, Excludes: []string{"*.log", source}, TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(shared, "out")}},
			source + " leaves out the whole of " + source},
		{"schedule that never fires", &Job{Name: "job", Sources: []string{source}, Schedule: "0 3 30 2 *", TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(shared, "out")}},
			"0 3 30 2 * never comes round. Choose a day that exists."},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := saveCheckStore(t).WithHostRoot(hostRoot).WithStaging(staging)
			_, err := s.Create(t.Context(), c.job, nil)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("got %v, want %q", err, c.want)
			}
		})
	}

	s := saveCheckStore(t).WithHostRoot(hostRoot).WithStaging(staging)
	// What an exclusion leaves out is no longer inside: a destination or the
	// staging folder under an excluded folder saves.
	job, err := s.Create(t.Context(), &Job{Name: "data", Sources: []string{shared},
		Excludes:   []string{filepath.Join(shared, "data") + "/", "node_modules/", "*.tmp"},
		TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(shared, "data", "archives")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{filepath.Join(shared, "data"), "node_modules", "*.tmp"}
	if strings.Join(job.Excludes, ",") != strings.Join(want, ",") {
		t.Fatalf("exclusions not trimmed: %q", job.Excludes)
	}
	// Without a host root, as in development, nothing is taken for the
	// container's own.
	if _, err := saveCheckStore(t).Create(t.Context(), local([]string{private}, filepath.Join(private, "..", "elsewhere")), nil); err != nil {
		t.Fatalf("without a host root: %v", err)
	}
}

// A schedule is read once per save: a long one, or one whose days never
// come round, is answered in time linear in its length, never by a search
// without end.
func TestSaveScheduleCheckIsBoundedOnAdversarialInput(t *testing.T) {
	long := "0 3 " + strings.Repeat("1,", 50_000) + "1 * *"
	never := "59 23 31 2,4,6,9,11 *"
	started := time.Now()
	if err := ValidateSchedule(long); err != nil {
		t.Fatalf("a long list of days: %v", err)
	}
	if _, ok := NextScheduled(long, started); !ok {
		t.Fatal("a long list of days never fires")
	}
	if _, ok := NextScheduled(never, started); ok {
		t.Fatalf("%s fires", never)
	}
	if took := time.Since(started); took > time.Second {
		t.Fatalf("reading the schedules took %v", took)
	}
}

func TestSaveOnlyChecksLeaveAnOldJobRunning(t *testing.T) {
	// A job stored before the save checks still passes the run's own.
	s := saveCheckStore(t)
	source := t.TempDir()
	job := &Job{Name: "old", Sources: []string{source}, Excludes: []string{"cache/"}, Schedule: "0 3 30 2 *",
		TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(source, "backups")}}
	if err := s.ValidatePaths(job); err != nil {
		t.Fatalf("the run path refuses what only a save should: %v", err)
	}
}

func TestExcludedReadsATrailingSlashAsTheFolder(t *testing.T) {
	cases := []struct {
		path     string
		patterns []string
		want     bool
	}{
		{"/srv/app/node_modules", []string{"node_modules/"}, true},
		{"/srv/app/node_modules/x/y", []string{"/srv/app/node_modules/"}, true},
		{"/srv/app/cache", []string{"/srv/app/cache"}, true},
		{"/srv/app/cached", []string{"/srv/app/cache"}, false},
		{"/srv/app/a.log", []string{"*.log"}, true},
		{"/srv/app", []string{""}, false},
	}
	for _, c := range cases {
		if got := Excluded(c.path, c.patterns); got != c.want {
			t.Errorf("Excluded(%q, %q) = %v", c.path, c.patterns, got)
		}
	}
}

func TestCoversHonoursWhatAJobLeavesOut(t *testing.T) {
	cases := []struct {
		sources, excludes []string
		path              string
		want              bool
	}{
		{[]string{"/var/lib/docker/volumes"}, nil, "/var/lib/docker/volumes/big/_data", true},
		{[]string{"/var/lib/docker/volumes"}, []string{"/var/lib/docker/volumes/big"}, "/var/lib/docker/volumes/big/_data", false},
		{[]string{"/var/lib/docker/volumes"}, []string{"big"}, "/var/lib/docker/volumes/big/_data", false},
		{[]string{"/var/lib/docker/volumes"}, []string{"_data"}, "/var/lib/docker/volumes/big/_data", false},
		{[]string{"/var/lib/docker/volumes"}, []string{"volumes"}, "/var/lib/docker/volumes/big/_data", false},
		{[]string{"/var/lib/docker/volumes"}, []string{"other"}, "/var/lib/docker/volumes/big/_data", true},
		{[]string{"/srv"}, nil, "/srvx", false},
	}
	for _, c := range cases {
		if got := Covers(c.sources, c.excludes, c.path); got != c.want {
			t.Errorf("Covers(%q, %q, %q) = %v", c.sources, c.excludes, c.path, got)
		}
	}
}

func TestDumpOfAServerConnectionIsRefusedAtSave(t *testing.T) {
	described := map[int64]DatabaseDescription{
		1: {ID: 1, Name: "pg-server", Driver: "postgres"},
		2: {ID: 2, Name: "cache", Driver: "redis"},
		3: {ID: 3, Name: "shop", Driver: "mysql", Database: "shop"},
	}
	s := saveCheckStore(t).WithDatabaseValidator(func(_ context.Context, id int64) (DatabaseDescription, error) {
		if d, ok := described[id]; ok {
			return d, nil
		}
		return DatabaseDescription{}, errors.New("not found")
	})
	dest := t.TempDir()
	_, err := s.Create(t.Context(), &Job{Name: "a", DatabaseDumps: []int64{1}, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}, nil)
	if err == nil || err.Error() != "pg-server does not name a database, so there is nothing to dump. Save a connection to one database and pick that." {
		t.Fatalf("server connection: %v", err)
	}
	if _, err := s.Create(t.Context(), &Job{Name: "b", DatabaseDumps: []int64{2, 3}, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}, nil); err != nil {
		t.Fatalf("redis and a named database: %v", err)
	}
	_, err = s.Create(t.Context(), &Job{Name: "c", Sources: []string{t.TempDir()}, DatabaseDumps: []int64{9}, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}, nil)
	if err == nil || !strings.Contains(err.Error(), "database connection 9, which has been removed; edit it and take the connection off") {
		t.Fatalf("removed connection: %v", err)
	}
	// Taking it off a job of nothing else would leave a job of nothing.
	_, err = s.Create(t.Context(), &Job{Name: "d", DatabaseDumps: []int64{9}, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}, nil)
	if err == nil || !strings.Contains(err.Error(), "this backup dumps only database connection 9, which has been removed; give it something else to back up, or delete it") {
		t.Fatalf("removed only connection: %v", err)
	}
}

func TestObjectStorageKeysAreWholeAndNeverCarriedAcrossKinds(t *testing.T) {
	bucket := TargetConfig{Bucket: "b"}
	endpoint := TargetConfig{Bucket: "b", Endpoint: "minio.example.test"}
	b2 := TargetConfig{Bucket: "b", Endpoint: "s3.us-west-004.backblazeb2.com"}
	keys := &TargetSecrets{AccessKeyID: "id", SecretAccessKey: "secret"}
	cases := []struct {
		name    string
		kind    TargetKind
		target  TargetConfig
		secrets *TargetSecrets
		want    string
	}{
		{"half a pair", TargetS3, bucket, &TargetSecrets{SecretAccessKey: "secret"}, "Enter both the access key ID and the secret access key."},
		{"B2 without keys", TargetB2, b2, nil, "Backblaze B2 needs an access key ID and a secret access key."},
		{"endpoint without keys", TargetS3, endpoint, nil, "This storage service needs an access key ID and a secret access key."},
		{"Amazon S3 on the server's role", TargetS3, bucket, nil, ""},
		{"B2 with keys", TargetB2, b2, keys, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := saveCheckStore(t)
			_, err := s.Create(t.Context(), &Job{Name: "j", Sources: []string{t.TempDir()}, TargetKind: c.kind, Target: c.target}, c.secrets)
			if (c.want == "") != (err == nil) || (err != nil && err.Error() != c.want) {
				t.Fatalf("got %v, want %q", err, c.want)
			}
		})
	}

	s := saveCheckStore(t)
	job, err := s.Create(t.Context(), &Job{Name: "j", Sources: []string{t.TempDir()}, TargetKind: TargetB2, Target: b2}, keys)
	if err != nil {
		t.Fatal(err)
	}
	// The same kind keeps its keys.
	job.Target.Bucket = "other"
	if job, err = s.Update(t.Context(), job.ID, job, nil); err != nil || !job.HasCredentials {
		t.Fatalf("same kind: %v %+v", err, job)
	}
	// Keys saved for B2 are not sent to a service behind another endpoint.
	job.TargetKind, job.Target = TargetS3, endpoint
	if _, err := s.Update(t.Context(), job.ID, job, nil); err == nil || err.Error() != "This storage service needs an access key ID and a secret access key." {
		t.Fatalf("B2 keys carried to S3: %v", err)
	}
	// Amazon S3 on the server's role, and a folder here, drop them.
	job.Target = bucket
	if job, err = s.Update(t.Context(), job.ID, job, nil); err != nil || job.HasCredentials {
		t.Fatalf("keyless S3: %v %+v", err, job)
	}
	if job, err = s.Update(t.Context(), job.ID, job, keys); err != nil || !job.HasCredentials {
		t.Fatalf("keys again: %v %+v", err, job)
	}
	job.TargetKind, job.Target = TargetLocal, TargetConfig{Path: t.TempDir()}
	if job, err = s.Update(t.Context(), job.ID, job, nil); err != nil || job.HasCredentials {
		t.Fatalf("local: %v %+v", err, job)
	}
}

func TestDropDatabaseDumpKeepsAJobOfNothingElse(t *testing.T) {
	s := saveCheckStore(t).WithDatabaseValidator(func(_ context.Context, id int64) (DatabaseDescription, error) {
		return DatabaseDescription{ID: id, Name: "db", Driver: "postgres", Database: "app"}, nil
	})
	dest := t.TempDir()
	withFiles, err := s.Create(t.Context(), &Job{Name: "files", Sources: []string{t.TempDir()}, DatabaseDumps: []int64{7}, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	two, err := s.Create(t.Context(), &Job{Name: "two", DatabaseDumps: []int64{7, 8}, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	only, err := s.Create(t.Context(), &Job{Name: "only", DatabaseDumps: []int64{7}, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Create(t.Context(), &Job{Name: "other", DatabaseDumps: []int64{8}, TargetKind: TargetLocal, Target: TargetConfig{Path: dest}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	changed, kept, err := s.DropDatabaseDump(t.Context(), 7)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(changed, ",") != "files,two" || strings.Join(kept, ",") != "only" {
		t.Fatalf("changed %q, kept %q", changed, kept)
	}
	for _, c := range []struct {
		job      *Job
		dumps    string
		revision int64
	}{{withFiles, "", 2}, {two, "8", 2}, {only, "7", 1}, {other, "8", 1}} {
		got, err := s.Get(t.Context(), c.job.ID)
		if err != nil {
			t.Fatal(err)
		}
		var ids []string
		for _, id := range got.DatabaseDumps {
			ids = append(ids, string(rune('0'+id)))
		}
		if strings.Join(ids, ",") != c.dumps || got.Revision != c.revision {
			t.Fatalf("%s: dumps %v revision %d", got.Name, got.DatabaseDumps, got.Revision)
		}
	}
}

// pauserAnswers answers a pause with what Docker said for each name.
type pauserAnswers map[string]error

func (p pauserAnswers) PauseContainer(_ context.Context, name string) error { return p[name] }
func (p pauserAnswers) UnpauseContainer(context.Context, string) error      { return nil }

func TestPauseLeavesTheDashboardAndMissingContainersRunning(t *testing.T) {
	r := NewRunner(nil, t.TempDir(), slog.New(slog.NewTextHandler(io.Discard, nil))).WithContainerPauser(pauserAnswers{
		"just-dashboard-backend-1": ErrOwnContainer,
		"renamed":                  errors.New("Error response from daemon: No such container: renamed"),
	})
	var log bytes.Buffer
	resume, err := r.pauseContainers(t.Context(), &Job{Name: "j", PauseContainers: []string{"just-dashboard-backend-1", "renamed", "web"}}, &log)
	if err != nil {
		t.Fatal(err)
	}
	resume()
	for _, line := range []string{
		"left just-dashboard-backend-1 running: it is one of the dashboard's own containers",
		"left renamed out of the pause: Docker has no container of that name",
		"paused web for the archive step",
		"resumed web",
	} {
		if !strings.Contains(log.String(), line) {
			t.Fatalf("log lacks %q:\n%s", line, log.String())
		}
	}
	if strings.Contains(log.String(), "resumed just-dashboard-backend-1") {
		t.Fatal("resumed a container it never paused")
	}
}

func TestARunPassesOverItsOwnDestinationAndSaysWhatItCouldNotPrune(t *testing.T) {
	root := t.TempDir()
	source := filepath.Join(root, "app")
	if err := os.MkdirAll(source, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "a.txt"), []byte("a"), 0o644); err != nil {
		t.Fatal(err)
	}
	s := saveCheckStore(t)
	s.paths = files.New([]string{root})
	job, err := s.Create(t.Context(), &Job{Name: "legacy", Sources: []string{source}, Retention: 1,
		TargetKind: TargetLocal, Target: TargetConfig{Path: filepath.Join(root, "out")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Saved before the save refused it: the destination inside the source.
	inside := filepath.Join(source, "backups")
	if _, err := s.st.DB.Exec(`UPDATE backup_jobs SET target_cfg = ? WHERE id = ?`, encodeJSON(TargetConfig{Path: inside}), job.ID); err != nil {
		t.Fatal(err)
	}
	// An older run whose archive is somewhere retention may not reach.
	old, err := s.StartRun(t.Context(), job.ID, "test")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.FinishRun(t.Context(), old, StatusSuccess, filepath.Join(t.TempDir(), "old.tar.gz"), 1, ""); err != nil {
		t.Fatal(err)
	}
	r := NewRunner(s, t.TempDir(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	for i := 0; i < 2; i++ {
		run, err := r.Execute(t.Context(), job.ID, "test")
		if err != nil || run.Status != StatusSuccess {
			t.Fatalf("run %d: %v %+v", i, err, run)
		}
		if i == 1 {
			if !strings.Contains(run.Log, "left out "+inside+": it is where this backup writes its archives") {
				t.Fatalf("the run did not say it passed over its destination:\n%s", run.Log)
			}
			if !strings.Contains(run.Log, "could not remove the older backup ") {
				t.Fatalf("the run did not say what it could not prune:\n%s", run.Log)
			}
		}
		entries, err := r.ListArchive(t.Context(), run.ID, 100)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			if strings.Contains(entry.Name, "backups") {
				t.Fatalf("run %d archived its own destination: %s", i, entry.Name)
			}
		}
	}
}
