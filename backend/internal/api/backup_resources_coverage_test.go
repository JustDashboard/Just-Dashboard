package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

func TestBackupCoverageKeepsEachJobsOwnTimeAndStatus(t *testing.T) {
	s := testServer(t)
	ctx := t.Context()
	store := s.modules.backupStore
	now := time.Date(2026, 12, 18, 15, 15, 0, 0, time.Local)
	source := s.Cfg.FileRoots[0] + "/files"
	makeJob := func(name, schedule string, enabled bool) *backups.Job {
		t.Helper()
		job, err := store.Create(ctx, &backups.Job{
			Name: name, Schedule: schedule, Enabled: enabled, Sources: []string{source},
			TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: s.Cfg.FileRoots[0] + "/copies"},
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.Store.DB.Exec("UPDATE backup_jobs SET created_at=? WHERE id=?", now.Add(-time.Minute).Unix(), job.ID); err != nil {
			t.Fatal(err)
		}
		return job
	}
	record := func(job *backups.Job, age time.Duration, path string, status backups.RunStatus) int64 {
		t.Helper()
		artifact := ""
		if status == backups.StatusSuccess {
			artifact = "archive.tar.gz"
		}
		manifest, err := json.Marshal(backups.Manifest{
			Version: 1, Complete: true, ArtifactDigest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			Sources: []backups.ManifestSource{{Path: path, ArchivePath: "source-0001"}},
		})
		if err != nil {
			t.Fatal(err)
		}
		at := now.Add(-age).Unix()
		result, err := s.Store.DB.Exec(`INSERT INTO backup_runs(job_id,started_at,ended_at,status,artifact,manifest_json)
			VALUES(?,?,?,?,?,?)`, job.ID, at, at, status, artifact, string(manifest))
		if err != nil {
			t.Fatal(err)
		}
		id, _ := result.LastInsertId()
		return id
	}
	installed := true
	read := func(when time.Time, want *backups.Job, state string, runID int64, current bool) backupResource {
		t.Helper()
		jobs, err := store.List(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if installed {
			for _, j := range jobs {
				j.NextRun = &when
			}
		}
		resources := []backupResource{{Kind: "volume", Paths: []string{source}}}
		if err := readBackupCoverage(ctx, store, resources, jobs, when); err != nil {
			t.Fatal(err)
		}
		res := resources[0]
		if len(res.CoveredBy) == 0 {
			t.Fatal("no job in the report")
		}
		first := res.CoveredBy[0]
		if first.JobID != want.ID || first.State != state || first.RunID != runID || res.Protected != current {
			t.Fatalf("want job %s, %s, run %d, protected %v, got %+v", want.Name, state, runID, current, res)
		}
		if first.Enabled && res.LastBackupAt != first.LastBackupAt || !first.Enabled && res.LastBackupAt != nil {
			t.Fatalf("borrowed another job's time: %+v", res)
		}
		return res
	}

	paused := makeJob("A paused", "@hourly", false)
	old := record(paused, time.Minute, source, backups.StatusSuccess)
	read(now, paused, "paused", old, false)
	manual := makeJob("B manual", "", true)
	read(now, manual, "manual", 0, false)
	onDemand := record(manual, 2*time.Minute, source, backups.StatusSuccess)
	read(now, manual, "manual", onDemand, false)

	hourly := makeJob("C hourly", "@hourly", true)
	read(now, hourly, "configured", 0, false)
	read(now.Add(time.Hour), hourly, "overdue", 0, false)
	record(hourly, 10*time.Minute, source+"-before-edit", backups.StatusSuccess)
	read(now, hourly, "configured", 0, false)
	one := record(hourly, 5*time.Minute, source, backups.StatusSuccess)
	installed = false
	read(now, hourly, "schedule_pending", one, false)
	installed = true
	read(now, hourly, "backed_up", one, true)
	read(now.Add(time.Hour), hourly, "overdue", one, false)
	record(hourly, 4*time.Minute, source, backups.StatusFailed)
	read(now, hourly, "failed", one, false)

	other := makeJob("D hourly", "@hourly", true)
	two := record(other, 12*time.Minute, source, backups.StatusSuccess)
	res := read(now, other, "backed_up", two, true)
	if !res.LastBackupAt.Equal(now.Add(-12*time.Minute)) || len(res.CoveredBy) != 4 {
		t.Fatalf("selected a different job's success: %+v", res)
	}
	newest := record(hourly, 3*time.Minute, source, backups.StatusSuccess)
	read(now, hourly, "backed_up", newest, true)
}

func TestBackupCoverageRequiresAllPathsAndHonoursSQLiteExclusions(t *testing.T) {
	for _, res := range []backupResource{
		{Paths: []string{"/data", "/uploads"}},
		{Paths: []string{"/data/db/state.sqlite"}, ConnectionID: 7},
	} {
		coverResource(&res, []*backups.Job{
			{Enabled: true, Sources: []string{"/data"}, SQLitePaths: []string{"/data/db/state.sqlite"}, Excludes: []string{"/data/db"}},
			{Enabled: true, Imported: true, Sources: []string{"/"}, DatabaseDumps: []int64{7}},
		})
		if res.Configured || len(res.CoveredBy) > 0 {
			t.Fatalf("the configuration cannot take this resource: %+v", res)
		}
	}
}

func TestBackupCoverageResolvedBindVolume(t *testing.T) {
	s := testServer(t)
	dir := s.Cfg.FileRoots[0]
	if err := os.MkdirAll(dir+"/srv", 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir+"/data", 0700); err != nil {
		t.Fatal(err)
	}
	link := dir + "/srv/current"
	if err := os.Symlink(dir+"/data", link); err != nil {
		t.Fatal(err)
	}
	jobs := []*backups.Job{{ID: 1, Sources: []string{dir + "/srv"}}, {ID: 2, Sources: []string{dir + "/data"}}}
	resources := []backupResource{{Kind: "volume", Paths: []string{link}}}
	if err := readBackupCoverage(t.Context(), s.modules.backupStore, resources, jobs, time.Now()); err != nil {
		t.Fatal(err)
	}
	r := resources[0]
	if len(r.CoveredBy) != 1 || r.CoveredBy[0].JobID != 2 || r.Paths[0] != link {
		t.Fatalf("wrong bind source: %+v", r)
	}
}

func TestBackupCoverageDatabaseIdentity(t *testing.T) {
	conn := dbConnection{Name: "shop", Driver: "postgres", Host: "first", Port: "5432", Database: "shop", User: "owner"}
	digest := backupDatabaseSource(&conn)
	conn.Name, conn.User = "another label", "another user"
	if digest != backupDatabaseSource(&conn) {
		t.Fatal("labels and credentials changed identity")
	}
	for _, field := range []*string{&conn.Host, &conn.Port, &conn.Database} {
		saved := *field
		*field = "changed"
		if backupDatabaseSource(&conn) == digest {
			t.Fatalf("target edit reused proof: %+v", conn)
		}
		*field = saved
	}
	conn.Driver = dbx.DriverOracle
	digest = backupDatabaseSource(&conn)
	conn.User = "another schema"
	if digest == backupDatabaseSource(&conn) {
		t.Fatal("the new Oracle schema inherited the previous schema's coverage")
	}
}

func TestBackupCoverageManualRunDoesNotMoveCronInterval(t *testing.T) {
	now := time.Now().UTC()
	next, last := now.Add(30*time.Minute), now.Add(-45*time.Minute)
	job := &backups.Job{Schedule: "@every 1h", Enabled: true, NextRun: &next, LastFired: now.Add(-30 * time.Minute)}
	c := backupCoverer{job: job, Enabled: true}
	c.LastBackupAt = &last
	if state := c.state(now); state != "overdue" {
		t.Fatalf("missed interval: %s", state)
	}
	job.LastFired = last.Add(-time.Second)
	if state := c.state(now); state != "backed_up" {
		t.Fatalf("recent archive: %s", state)
	}
}

func TestBackupCoverageOfTheSuggestedDashboardJob(t *testing.T) {
	cfg := testServerConfig(t)
	cfg.FileRoots = append(cfg.FileRoots, cfg.DataDir)
	// The API fixture keeps its own store outside DataDir. Give the suggested
	// job an actual dashboard database to snapshot at the production path.
	db, err := storetest.Open(cfg.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	s := newTestServer(t, cfg, nil)
	ctx := t.Context()
	var uploaded atomic.Bool
	bucket := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n, err := io.Copy(io.Discard, r.Body)
		if err != nil || n == 0 || r.Method != http.MethodPut || !strings.HasPrefix(r.URL.Path, "/dashboard-copies/") {
			t.Errorf("unexpected upload %s %s: %d, %v", r.Method, r.URL.Path, n, err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		uploaded.Store(true)
		w.Header().Set("ETag", `"test"`)
	}))
	defer bucket.Close()
	read := func(jobs []*backups.Job) backupResource {
		t.Helper()
		report, err := s.backupResources(ctx, jobs)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range report.Resources {
			if r.Kind == "dashboard" {
				return r
			}
		}
		t.Fatal("missing dashboard")
		return backupResource{}
	}
	suggestion := read(nil).Suggest
	st := s.modules.backupStore
	job, err := st.Create(ctx, &backups.Job{
		Name: suggestion.Name, Sources: suggestion.Sources, Excludes: suggestion.Excludes,
		SQLitePaths: suggestion.SQLitePaths, Enabled: true, Schedule: "@daily",
		TargetKind: backups.TargetS3, Target: backups.TargetConfig{Bucket: "dashboard-copies", Endpoint: bucket.URL},
	}, &backups.TargetSecrets{AccessKeyID: "local", SecretAccessKey: "fixture"})
	if err != nil {
		t.Fatal(err)
	}
	run, err := s.modules.backupRunner.Execute(ctx, job.ID, "test")
	if err != nil || run.Status != backups.StatusSuccess || !uploaded.Load() {
		t.Fatalf("upload %+v, %v", run, err)
	}
	if run.Manifest.Covers(cfg.DataDir) {
		t.Fatal("generic deployment coverage accepted a filtered archive")
	}
	jobs, err := st.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	next := time.Now().Add(time.Hour)
	jobs[0].NextRun = &next
	r := read(jobs)
	if !r.Protected || len(r.CoveredBy) != 1 || !r.CoveredBy[0].RemoteTarget || r.CoveredBy[0].RunID != run.ID {
		t.Fatalf("suggested job did not count: %+v", r.CoveredBy)
	}
	jobs[0].Excludes = append(jobs[0].Excludes, "*.pem")
	if r = read(jobs); r.Protected || r.CoveredBy[0].State != "filtered" {
		t.Fatalf("custom filter: %+v", r)
	}
	jobs[0].Excludes = suggestion.Excludes
	if _, err := s.Store.DB.ExecContext(ctx, `UPDATE backup_runs SET manifest_json=json_remove(manifest_json,'$.sqliteSnapshots[0]') WHERE id=?`, run.ID); err != nil {
		t.Fatal(err)
	}
	if r = read(jobs); r.Protected || r.CoveredBy[0].RunID != 0 {
		t.Fatalf("missing required snapshot: %+v", r)
	}
}

func TestBackupCoverageReportsPartialInventory(t *testing.T) {
	s := testServer(t)
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/volumes"):
			io.WriteString(w, `{"Volumes":[{"Name":"kept","Driver":"local","Mountpoint":"/var/lib/docker/volumes/kept/_data"}]}`)
		default:
			http.Error(w, `{"message":"failed"}`, http.StatusServiceUnavailable)
		}
	}))
	defer engine.Close()
	s.modules.docker = dockerx.New(engine.URL)
	if _, err := s.Store.DB.ExecContext(t.Context(), `INSERT INTO db_connections(name,driver,dsn_enc,created_at) VALUES('unreadable','sqlite','invalid',0)`); err != nil {
		t.Fatal(err)
	}
	report, err := s.backupResources(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, owner := range []string{"containers", "stacks", "databases"} {
		if report.Unavailable[owner] == "" {
			t.Errorf("missing %s gap: %v", owner, report.Unavailable)
		}
	}
	for _, res := range report.Resources {
		if res.Kind == "volume" && res.Name == "kept" {
			return
		}
	}
	t.Fatal("successfully listed volume was dropped")
}
