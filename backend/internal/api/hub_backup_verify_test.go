package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// backup.verify's host against the real backup store and runner, with the
// application check in place of Docker: what it refuses, what it records, and
// what the hub, the Backups page and backupJobs then read. The engine's side
// (signing, scope, capability, the jobs key) is hublink/kind_backup_verify_test.go.

// canaryChecker answers the application check with output, as a recovery
// image would print it.
type canaryChecker struct{ output string }

func (c *canaryChecker) CheckRecovery(_ context.Context, r backups.RecoveryCheckRequest) (backups.RecoveryCheckResult, error) {
	sum := sha256.Sum256([]byte(c.output))
	return backups.RecoveryCheckResult{ImageDigest: r.Plan.Image, OutputDigest: "sha256:" + hex.EncodeToString(sum[:])}, nil
}

func (c *canaryChecker) CleanupRecovery(context.Context, int64, string) error { return nil }

type verifyFixture struct {
	s       *Server
	host    *hubBackupVerify
	hub     *hublink.Service
	checker *canaryChecker
	job     *backups.Job
	run     *backups.Run
	done    chan struct{}
}

func newVerifyFixture(t *testing.T) *verifyFixture {
	t.Helper()
	s := testServer(t)
	f := &verifyFixture{s: s, checker: &canaryChecker{output: "schema-7:known-canary"}, done: make(chan struct{}, 8)}
	s.modules.backupRunner.WithRecoveryChecker(f.checker)
	f.host = s.hubBackupVerifyHost().(*hubBackupVerify)
	f.host.done = func() { f.done <- struct{}{} }
	f.hub = hublink.New(hublink.Options{Store: s.Store, Sealer: s.Sealer, Audit: s.Audit, Version: "test", BackupVerify: f.host})
	s.modules.hubLink = f.hub
	f.job, _, _ = sqliteRecoveryJob(t, s, "sha256:"+strings.Repeat("a", 64))
	run, err := s.modules.backupRunner.Execute(t.Context(), f.job.ID, "test")
	if err != nil || run.Status != backups.StatusSuccess {
		t.Fatalf("backup: %+v %v", run, err)
	}
	f.run = run
	return f
}

func verifyCommand(n int) accountlink.CommandContext {
	return accountlink.CommandContext{ID: fmt.Sprintf("01JB%022d", n), Kind: hublink.KindBackupVerify, Actor: "hub:hub", ServerID: "7a0d3c1e-0000-4000-8000-000000000001"}
}

func (f *verifyFixture) wait(t *testing.T) {
	t.Helper()
	select {
	case <-f.done:
	case <-time.After(30 * time.Second):
		t.Fatal("the restore test never ended")
	}
}

// jobRow is a hub link job as the jobs key will carry it.
func jobRow(t *testing.T, db *sql.DB, id string) (state, errText string, data map[string]any) {
	t.Helper()
	var raw string
	if err := db.QueryRow(`SELECT state, error, data FROM hub_link_jobs WHERE command_id = ?`, id).Scan(&state, &errText, &raw); err != nil {
		t.Fatal(err)
	}
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &data); err != nil {
			t.Fatal(err)
		}
	}
	return state, errText, data
}

func refusalWord(err error) string { return accountlink.ReasonOf(err) }

func TestAHubRestoreTestIsThePagesTestStartedByTheHub(t *testing.T) {
	f := newVerifyFixture(t)
	ctx := t.Context()
	// A newer run that failed has nothing to restore: the test takes the
	// newest that succeeded, the one backupJobs' bytes is.
	failed, err := f.s.modules.backupStore.StartRun(ctx, f.job.ID, "test")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.s.modules.backupStore.FinishRun(ctx, failed, backups.StatusFailed, "", 0, "it broke"); err != nil {
		t.Fatal(err)
	}
	c := verifyCommand(1)
	if err := f.host.StartRestoreTest(ctx, c, f.job.ID); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.s.Store.DB, c.ID)
	if state != hublink.JobSucceeded || errText != "" || data["state"] != "passed" || data["runId"] != float64(f.run.ID) ||
		data["bytes"].(float64) <= 0 || data["entries"].(float64) <= 0 {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}

	// The Backups page reads it as it reads a person's test, started by the
	// hub link.
	admin := &client{t: t, h: f.s.Routes(), cookie: signInAs(t, f.s, "verify-admin", auth.RoleAdmin)}
	w := admin.do(http.MethodGet, fmt.Sprintf("/api/v1/backups/%d/runs", f.job.ID), "", nil)
	var page struct {
		Runs []backups.Run `json:"runs"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != 200 {
		t.Fatalf("runs = %d %s", w.Code, w.Body)
	}
	var tested *backups.RestoreVerification
	for _, r := range page.Runs {
		if r.ID == f.run.ID {
			tested = r.RestoreVerification
		}
	}
	if tested == nil || tested.State != "passed" || tested.Trigger != backups.RestoreHubLink || !tested.CleanupComplete ||
		float64(tested.Entries) != data["entries"] || float64(tested.Bytes) != data["bytes"] {
		t.Fatalf("the page's record = %+v", tested)
	}

	// backupJobs follows it.
	facts, err := f.s.hubBackupJobs()(ctx)
	if err != nil || len(facts) != 1 || facts[0].Verified != "passed" || facts[0].VerifiedAt != tested.EndedAt.Unix() || !facts[0].Recovery {
		t.Fatalf("backupJobs = %+v %v", facts, err)
	}

	// A test that runs and does not pass is the job's success; the backup
	// is what failed, and backupJobs says so.
	f.checker.output = "schema-7:another-canary"
	c = verifyCommand(2)
	if err := f.host.StartRestoreTest(ctx, c, f.job.ID); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data = jobRow(t, f.s.Store.DB, c.ID)
	if state != hublink.JobSucceeded || errText != "" || data["state"] != "failed" || data["runId"] != float64(f.run.ID) ||
		data["detail"] != "the restored application did not return the expected canary" {
		t.Fatalf("a failed test = %s %q %v", state, errText, data)
	}
	if facts, err := f.s.hubBackupJobs()(ctx); err != nil || facts[0].Verified != "failed" || facts[0].VerifiedAt < tested.EndedAt.Unix() {
		t.Fatalf("backupJobs after = %+v %v", facts, err)
	}

	// A test that could not run is a failed job, and no record.
	if err := os.Remove(f.run.Artifact); err != nil {
		t.Fatal(err)
	}
	c = verifyCommand(3)
	if err := f.host.StartRestoreTest(ctx, c, f.job.ID); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data = jobRow(t, f.s.Store.DB, c.ID)
	if state != hublink.JobFailed || !strings.HasPrefix(errText, "the restore test could not run: ") || data != nil {
		t.Fatalf("a test that could not run = %s %q %v", state, errText, data)
	}
}

func TestAHubRestoreTestIsRefusedWithTheRightWord(t *testing.T) {
	f := newVerifyFixture(t)
	ctx := t.Context()
	store := f.s.modules.backupStore
	refused := func(n int, jobID int64, want, says string) {
		t.Helper()
		err := f.host.StartRestoreTest(ctx, verifyCommand(n), jobID)
		if refusalWord(err) != want || !strings.Contains(fmt.Sprint(err), says) {
			t.Fatalf("job %d = %v, want %s", jobID, err, want)
		}
		if _, running, err := f.hub.RunningJob(ctx, hublink.KindBackupVerify); err != nil || running {
			t.Fatalf("job %d: a refusal left a job", jobID)
		}
	}
	refused(1, 999, accountlink.ReasonNotFound, "backup job 999 does not exist")

	plain, err := store.Create(ctx, &backups.Job{Name: "plain", Sources: []string{filepath.Join(f.s.Cfg.FileRoots[0], "plain")}, TargetKind: backups.TargetLocal,
		Target: backups.TargetConfig{Path: filepath.Join(f.s.Cfg.FileRoots[0], "plain-artifacts")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	refused(2, plain.ID, accountlink.ReasonNotSupported, "has no recovery check")

	// A recovery plan and only a failed run: nothing to test.
	again := *f.job
	again.Name = "never-succeeded"
	fresh, err := store.Create(ctx, &again, nil)
	if err != nil {
		t.Fatal(err)
	}
	failed, err := store.StartRun(ctx, fresh.ID, "test")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.FinishRun(ctx, failed, backups.StatusFailed, "", 0, "it broke"); err != nil {
		t.Fatal(err)
	}
	refused(3, fresh.ID, accountlink.ReasonNotFound, "has no successful run to test")

	// Another server's job, imported here, is not one of this server's.
	if _, err := f.s.Store.DB.Exec(`UPDATE backup_jobs SET imported = 1 WHERE id = ?`, fresh.ID); err != nil {
		t.Fatal(err)
	}
	refused(4, fresh.ID, accountlink.ReasonNotFound, "does not exist")

	// A test a person started, or the one after a scheduled run, is busy on
	// the backups side, not only one the hub started.
	held, err := f.s.modules.backupRunner.BeginRestoreTest(ctx, f.run.ID, backups.RestoreManual)
	if err != nil {
		t.Fatal(err)
	}
	refused(5, f.job.ID, accountlink.ReasonBusy, "already running")
	held.Release()

	// One the job store holds is busy too, and lets the backups side go.
	other := verifyCommand(6)
	if _, err := f.hub.StartJob(ctx, other, "restoring", nil); err != nil {
		t.Fatal(err)
	}
	if err := f.host.StartRestoreTest(ctx, verifyCommand(7), f.job.ID); refusalWord(err) != accountlink.ReasonBusy {
		t.Fatalf("beside a running job = %v", err)
	}
	if t2, err := f.s.modules.backupRunner.BeginRestoreTest(ctx, f.run.ID, backups.RestoreManual); err != nil {
		t.Fatalf("the backups side stayed held: %v", err)
	} else {
		t2.Release()
	}
	select {
	case <-f.done:
		t.Fatal("a refused test ran")
	default:
	}
}

func TestAHubRestoreTestRunningAtARestartEndsAsThePageShowsIt(t *testing.T) {
	f := newVerifyFixture(t)
	ctx := t.Context()
	db := f.s.Store.DB
	n := 10
	resume := func(keep any) (string, string, map[string]any) {
		t.Helper()
		n++
		c := verifyCommand(n)
		j, err := f.hub.StartJob(ctx, c, "restoring", keep)
		if err != nil {
			t.Fatal(err)
		}
		if err := f.host.ResumeRestoreTest(ctx, j); err != nil {
			t.Fatal(err)
		}
		return jobRow(t, db, c.ID)
	}

	if state, errText, _ := resume(nil); state != hublink.JobFailed || errText != "the dashboard restarted while this ran" {
		t.Fatalf("nothing kept = %s %q", state, errText)
	}
	var after int64
	if err := db.QueryRow(`SELECT COALESCE(MAX(id), 0) FROM backup_restore_tests`).Scan(&after); err != nil {
		t.Fatal(err)
	}
	keep := hubVerifyResume{RunID: f.run.ID, After: after}
	if state, errText, _ := resume(keep); state != hublink.JobFailed || errText != "the dashboard restarted before the restore test began" {
		t.Fatalf("no test yet = %s %q", state, errText)
	}

	// A person's test above the mark is not the hub's.
	if _, err := f.s.modules.backupRunner.VerifyRestoreBy(ctx, f.run.ID, backups.RestoreManual); err != nil {
		t.Fatal(err)
	}
	if state, _, _ := resume(keep); state != hublink.JobFailed {
		t.Fatalf("a person's test was taken for the hub's: %s", state)
	}

	// The hub's test had ended before the restart: reported as it ended.
	record, err := f.s.modules.backupRunner.VerifyRestoreBy(ctx, f.run.ID, backups.RestoreHubLink)
	if err != nil {
		t.Fatal(err)
	}
	if state, _, data := resume(keep); state != hublink.JobSucceeded || data["state"] != "passed" || data["runId"] != float64(f.run.ID) {
		t.Fatalf("an ended test = %s %v", state, data)
	}

	// Cut short: still running, or ended by the next start as interrupted.
	if _, err := db.Exec(`UPDATE backup_restore_tests SET state = 'running' WHERE id = ?`, record.ID); err != nil {
		t.Fatal(err)
	}
	const cut = "the dashboard restarted while the restore test ran; the Backups page shows it as interrupted"
	if state, errText, _ := resume(keep); state != hublink.JobFailed || errText != cut {
		t.Fatalf("running = %s %q", state, errText)
	}
	if err := f.s.modules.backupRunner.RecoverRestoreChecks(ctx); err != nil {
		t.Fatal(err)
	}
	if state, errText, _ := resume(keep); state != hublink.JobFailed || errText != cut {
		t.Fatalf("interrupted = %s %q", state, errText)
	}
}

// The account link never runs backup.verify; the hub link the server makes
// does, with this host.
func TestOnlyTheHubLinkRunsBackupVerify(t *testing.T) {
	s := testServer(t)
	if s.modules.accountLink == nil || s.modules.accountLink.HasKind(hublink.KindBackupVerify) {
		t.Fatal("the account link runs backup.verify")
	}
	if !s.modules.hubLink.Engine().HasKind(hublink.KindBackupVerify) {
		t.Fatal("the hub link does not run backup.verify")
	}
}

// scriptedTests admits one test that ends as its run says.
type scriptedTests struct {
	run      func() (*backups.RestoreVerification, error)
	released int
}

func (s *scriptedTests) BeginRestoreTest(context.Context, int64, string) (restoreTest, error) {
	return s, nil
}

func (s *scriptedTests) Run(context.Context, func(string)) (*backups.RestoreVerification, error) {
	return s.run()
}
func (s *scriptedTests) Release()    { s.released++ }
func (s *scriptedTests) Mark() int64 { return 0 }

// What the job carries of the page's sentence keeps to the protocol's text
// rule, and a test that panics fails its job instead of ending the dashboard.
func TestAHubRestoreTestsDetailKeepsToTheTextRuleAndAPanicFailsTheJob(t *testing.T) {
	f := newVerifyFixture(t)
	ctx := t.Context()
	tests := &scriptedTests{}
	f.host.runner = tests

	tests.run = func() (*backups.RestoreVerification, error) {
		return &backups.RestoreVerification{RunID: f.run.ID, State: "failed",
			Detail: "the check said:\nline two\x00 " + strings.Repeat("é", 300)}, nil
	}
	c := verifyCommand(1)
	if err := f.host.StartRestoreTest(ctx, c, f.job.ID); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.s.Store.DB, c.ID)
	detail, _ := data["detail"].(string)
	if state != hublink.JobSucceeded || errText != "" || data["state"] != "failed" ||
		len([]rune(detail)) != 200 || !strings.HasPrefix(detail, "the check said:line two ééé") || strings.ContainsAny(detail, "\n\x00") {
		t.Fatalf("job = %s %q %q", state, errText, detail)
	}

	tests.run = func() (*backups.RestoreVerification, error) { panic("the archive reader broke") }
	c = verifyCommand(2)
	if err := f.host.StartRestoreTest(ctx, c, f.job.ID); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data = jobRow(t, f.s.Store.DB, c.ID)
	if state != hublink.JobFailed || !strings.HasPrefix(errText, "the restore test could not run: ") || data != nil || tests.released == 0 {
		t.Fatalf("a test that panicked = %s %q %v, released %d", state, errText, data, tests.released)
	}
}

// While a restore test holds the server's one place (here one Just Hub asked
// for), a deployment whose policy needs a fresh restore test is told a test is
// already running, not that the backup's test did not pass.
func TestADeploymentGateWaitingOnAnotherRestoreTestSaysSo(t *testing.T) {
	f := newVerifyFixture(t)
	ctx := t.Context()
	if _, err := f.s.Store.DB.ExecContext(ctx, `DELETE FROM backup_restore_tests`); err != nil {
		t.Fatal(err)
	}
	held, err := f.s.modules.backupRunner.BeginRestoreTest(ctx, f.run.ID, backups.RestoreHubLink)
	if err != nil {
		t.Fatal(err)
	}
	gate := newDeploymentBackupGate(f.s.modules.backupStore, f.s.modules.backupRunner, nil)
	evidence, err := gate.Evaluate(ctx, deploy.BackupGateRequest{JobID: f.job.ID, RequireRestoreTest: true})
	if !errors.Is(err, deploy.ErrRestoreTestBusy) || !strings.Contains(evidence.Detail, "already running") {
		t.Fatalf("while another test runs = %v (%q)", err, evidence.Detail)
	}
	held.Release()
	evidence, err = gate.Evaluate(ctx, deploy.BackupGateRequest{JobID: f.job.ID, RequireRestoreTest: true})
	if err != nil || !evidence.RestoreTested {
		t.Fatalf("once it ended = %+v %v", evidence, err)
	}
}

// A test stopped because staging ran low says nothing of the backup: the hub's
// job fails, as for a test that could not start, rather than succeeding with a
// failed verdict.
func TestAHubRestoreTestStoppedForRoomFailsItsJob(t *testing.T) {
	f := newVerifyFixture(t)
	c := verifyCommand(41)
	j, err := f.hub.StartJob(t.Context(), c, "restoring", nil)
	if err != nil {
		t.Fatal(err)
	}
	settleVerifyJob(t.Context(), j, &backups.RestoreVerification{State: "failed", NoSpace: true,
		Detail: "the restore test stopped: free space in the dashboard's staging folder ran low while unpacking"}, f.run.ID)
	state, errText, data := jobRow(t, f.s.Store.DB, c.ID)
	if state != hublink.JobFailed || !strings.Contains(errText, "could not run: the restore test stopped: free space") || data != nil {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
}

// dockerlessChecker is canaryChecker on a Docker that answers or not, and
// whose check and clean-up fail while it does not.
type dockerlessChecker struct {
	canaryChecker
	down error
	// dropDuringCheck takes Docker away as the check starts.
	dropDuringCheck bool
}

func (c *dockerlessChecker) RecoveryReachable(context.Context) error { return c.down }

func (c *dockerlessChecker) CheckRecovery(ctx context.Context, r backups.RecoveryCheckRequest) (backups.RecoveryCheckResult, error) {
	if c.dropDuringCheck {
		c.down = errors.New("connection refused")
	}
	if c.down != nil {
		return backups.RecoveryCheckResult{}, errors.New("the isolated recovery application could not start")
	}
	return c.canaryChecker.CheckRecovery(ctx, r)
}

func (c *dockerlessChecker) CleanupRecovery(context.Context, int64, string) error { return c.down }

// A restore test that cannot reach Docker fails the hub's job as could-not-run
// and gives no verdict on the backup (#683): before it begins, nothing is
// recorded; stopped during the check, backupJobs says couldNotRun.
func TestAHubRestoreTestWithoutDockerFailsItsJob(t *testing.T) {
	f := newVerifyFixture(t)
	ctx := t.Context()
	checker := &dockerlessChecker{canaryChecker: canaryChecker{output: f.checker.output}, down: errors.New("connection refused")}
	f.s.modules.backupRunner.WithRecoveryChecker(checker)

	c := verifyCommand(51)
	if err := f.host.StartRestoreTest(ctx, c, f.job.ID); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data := jobRow(t, f.s.Store.DB, c.ID)
	if state != hublink.JobFailed || !strings.Contains(errText, "could not run: Docker does not answer") || data != nil {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	if facts, err := f.s.hubBackupJobs()(ctx); err != nil || facts[0].Verified != "" || facts[0].VerifiedAt != 0 {
		t.Fatalf("backupJobs = %+v %v", facts, err)
	}

	checker.down, checker.dropDuringCheck = nil, true
	c = verifyCommand(52)
	if err := f.host.StartRestoreTest(ctx, c, f.job.ID); err != nil {
		t.Fatal(err)
	}
	f.wait(t)
	state, errText, data = jobRow(t, f.s.Store.DB, c.ID)
	if state != hublink.JobFailed || errText != "the restore test could not run: the restore test stopped: Docker stopped answering" || data != nil {
		t.Fatalf("job = %s %q %v", state, errText, data)
	}
	if facts, err := f.s.hubBackupJobs()(ctx); err != nil || facts[0].Verified != "couldNotRun" || facts[0].VerifiedAt == 0 {
		t.Fatalf("backupJobs = %+v %v", facts, err)
	}
}

// The deployment gate tells a test Docker could not run from a failed backup.
func TestADeploymentGateWithoutDockerSaysSo(t *testing.T) {
	f := newVerifyFixture(t)
	ctx := t.Context()
	if _, err := f.s.Store.DB.ExecContext(ctx, `DELETE FROM backup_restore_tests`); err != nil {
		t.Fatal(err)
	}
	f.s.modules.backupRunner.WithRecoveryChecker(&dockerlessChecker{canaryChecker: *f.checker, down: errors.New("connection refused")})
	gate := newDeploymentBackupGate(f.s.modules.backupStore, f.s.modules.backupRunner, nil)
	evidence, err := gate.Evaluate(ctx, deploy.BackupGateRequest{JobID: f.job.ID, RequireRestoreTest: true})
	if !errors.Is(err, deploy.ErrRestoreTestUnreachable) || evidence.Detail != "Docker does not answer, so the restore test could not run" {
		t.Fatalf("without Docker = %v (%q)", err, evidence.Detail)
	}
}
