package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
	"github.com/Wayy01/Just-Dashboard/backend/internal/uninstall"
)

type dashboardCanary struct{ calls int }

func (c *dashboardCanary) CheckRecovery(ctx context.Context, req backups.RecoveryCheckRequest) (backups.RecoveryCheckResult, error) {
	c.calls++
	dir := filepath.Join(req.Directory, "source-0001")
	if _, err := os.Stat(filepath.Join(dir, uninstall.KeptEnv)); !os.IsNotExist(err) {
		return backups.RecoveryCheckResult{}, fmt.Errorf("install environment was restored")
	}
	db, err := sql.Open("sqlite", "file:"+filepath.Join(dir, store.DatabaseFile)+"?mode=ro")
	if err != nil {
		return backups.RecoveryCheckResult{}, err
	}
	defer db.Close()
	var marker string
	if err := db.QueryRowContext(ctx, "SELECT value FROM recovery_canary").Scan(&marker); err != nil {
		return backups.RecoveryCheckResult{}, err
	}
	return backups.RecoveryCheckResult{ImageDigest: req.Plan.Image, OutputDigest: fmt.Sprintf("sha256:%x", sha256.Sum256([]byte(marker)))}, nil
}
func (*dashboardCanary) CleanupRecovery(context.Context, int64, string) error { return nil }

func TestBackupCoverageVerifiesOnlyTheSuggestedDashboardArchive(t *testing.T) {
	cfg := testServerConfig(t)
	cfg.FileRoots = append(cfg.FileRoots, cfg.DataDir)
	db, err := storetest.Open(cfg.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.DB.Exec("CREATE TABLE recovery_canary(value TEXT); INSERT INTO recovery_canary VALUES('original')")
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfg.DataDir, uninstall.KeptEnv), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	s := newTestServer(t, cfg, nil)
	ctx := t.Context()
	policy := s.dashboardBackup()
	checker := &dashboardCanary{}
	runner := s.modules.backupRunner.WithRecoveryChecker(checker)
	st := s.modules.backupStore
	job, err := st.Create(ctx, &backups.Job{
		Name: "Dashboard data", Sources: []string{policy.Directory}, Excludes: policy.Excludes, SQLitePaths: policy.Snapshots,
		Enabled: true, Schedule: "@daily", TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: cfg.FileRoots[0]},
		Recovery: &backups.RecoveryPlan{Image: "sha256:" + strings.Repeat("a", 64), Command: []string{"/check"}, SchemaVersion: "1",
			ExpectedOutputDigest: fmt.Sprintf("sha256:%x", sha256.Sum256([]byte("original"))), Automatic: true},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	run, err := runner.Execute(ctx, job.ID, "test")
	if err != nil || run.Status != backups.StatusSuccess || !run.RestoreVerification.Matches(run, job.Recovery) || checker.calls != 1 {
		t.Fatalf("automatic dashboard check: %+v %v", run, err)
	}
	verify := func(trigger string, want bool) {
		t.Helper()
		record, err := runner.VerifyRestoreBy(ctx, run.ID, trigger)
		if want && (err != nil || !record.Matches(run, job.Recovery)) || !want && (record != nil || err == nil || !strings.Contains(err.Error(), "unfiltered")) {
			t.Fatalf("trigger %s wanted %v, got %+v %v", trigger, want, record, err)
		}
	}
	verify(backups.RestoreManual, true)
	verify(backups.RestoreDeployment, false)
	verify(backups.RestoreHubLink, false)
	jobs, err := st.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	next := time.Now().Add(time.Hour)
	jobs[0].NextRun = &next
	report, err := s.backupResources(ctx, jobs)
	if err != nil {
		t.Fatal(err)
	}
	if covered := report.Resources[0].CoveredBy; len(covered) != 1 || covered[0].State != "verified" || !covered[0].RestoreVerified {
		t.Fatalf("restore evidence: %+v", covered)
	}
	job.Excludes = policy.Excludes[:len(policy.Excludes)-1]
	if job, err = st.Update(ctx, job.ID, job, nil); err != nil {
		t.Fatal(err)
	}
	verify(backups.RestoreManual, false)
	if _, err := s.Store.DB.ExecContext(ctx, `UPDATE backup_runs SET manifest_json=json_remove(manifest_json,'$.excludes[3]') WHERE id=?`, run.ID); err != nil {
		t.Fatal(err)
	}
	job.Excludes = policy.Excludes
	if _, err := st.Update(ctx, job.ID, job, nil); err != nil {
		t.Fatal(err)
	}
	verify(backups.RestoreManual, false)
	if checker.calls != 2 {
		t.Fatal("a refused test ran the checker")
	}
}
