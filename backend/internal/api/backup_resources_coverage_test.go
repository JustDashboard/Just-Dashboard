package api

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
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
	read := func(when time.Time, want *backups.Job, state string, runID int64, current bool) backupResource {
		t.Helper()
		jobs, err := store.List(ctx)
		if err != nil {
			t.Fatal(err)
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
