package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfupdate"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
	"github.com/Wayy01/Just-Dashboard/backend/internal/uninstall"
)

type dashboardCanary struct {
	calls int
	key   string
}

func (c *dashboardCanary) CheckRecovery(ctx context.Context, req backups.RecoveryCheckRequest) (backups.RecoveryCheckResult, error) {
	c.calls++
	dir := filepath.Join(req.Directory, "source-0001")
	for _, name := range []string{uninstall.KeptEnv, selfupdate.PreUpdateDir, store.RotationPending} {
		if _, err := os.Lstat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			return backups.RecoveryCheckResult{}, fmt.Errorf("unexpected %s in restored archive", name)
		}
	}
	if copies, err := filepath.Glob(filepath.Join(dir, "master-key-recovery-*.db")); err != nil || len(copies) != 0 {
		return backups.RecoveryCheckResult{}, fmt.Errorf("recovery copy in restored archive")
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
	sealer, err := auth.SealerForStore(ctx, db, c.key)
	if err != nil {
		return backups.RecoveryCheckResult{}, err
	}
	marker, err = sealer.Open(marker)
	if err != nil {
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
	key := strings.Repeat("42", 32)
	sealer, err := auth.NewSealer(key)
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := sealer.Seal("original")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.DB.Exec("CREATE TABLE recovery_canary(value TEXT); INSERT INTO recovery_canary VALUES(?)", sealed)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	// An operator may still have multiple old copies at the first scheduled backup.
	install := t.TempDir()
	env := filepath.Join(install, ".env")
	if err := os.WriteFile(env, []byte("JD_MASTER_KEY="+key), 0600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := keyrotation.Run(t.Context(), cfg.DataDir, install, key, false, io.Discard); err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(env)
		if err != nil {
			t.Fatal(err)
		}
		key = strings.TrimPrefix(string(data), "JD_MASTER_KEY=")
	}
	copies, err := filepath.Glob(filepath.Join(cfg.DataDir, selfupdate.PreUpdateDir, "master-key-recovery-*.db"))
	if err != nil || len(copies) != 2 {
		t.Fatalf("expected two recovery copies before backup, got %d (%v)", len(copies), err)
	}
	if err := os.WriteFile(filepath.Join(cfg.DataDir, uninstall.KeptEnv), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	s := newTestServer(t, cfg, nil)
	ctx := t.Context()
	policy := s.dashboardBackup()
	checker := &dashboardCanary{key: key}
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
	if err != nil || run.Status != backups.StatusSuccess {
		t.Fatalf("automatic dashboard backup: %+v %v", run, err)
	}
	if !run.RestoreVerification.Matches(run, job.Recovery) || checker.calls != 1 {
		t.Fatalf("automatic dashboard check: %+v, checker calls: %d", run.RestoreVerification, checker.calls)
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
