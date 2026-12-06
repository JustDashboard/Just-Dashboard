package backups

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// unreachableChecker is the fixture checker whose Docker answers or not.
type unreachableChecker struct {
	*recoveryFixtureChecker
	down error
}

func (c *unreachableChecker) RecoveryReachable(context.Context) error { return c.down }

// With Docker not answering, a restore test is refused before it fetches or
// records anything: it could not run, and says nothing of the backup (#683).
func TestARestoreTestWithNoDockerIsRefusedBeforeItBegins(t *testing.T) {
	s, runner, _, run, fixture, _ := recoveryFixture(t)
	checker := &unreachableChecker{recoveryFixtureChecker: fixture, down: errors.New("connection refused")}
	runner.WithRecoveryChecker(checker)
	record, err := runner.VerifyRestore(t.Context(), run.ID)
	if record != nil || !errors.Is(err, ErrRuntimeUnreachable) {
		t.Fatalf("record = %+v, err = %v", record, err)
	}
	if fixture.calls != 0 {
		t.Fatal("the check ran without Docker")
	}
	if stored, err := s.RestoreVerification(t.Context(), run.ID); err != nil || stored != nil {
		t.Fatalf("a test that never began was recorded: %+v %v", stored, err)
	}
}

// Docker going away during the check makes it a test that could not run, not
// a failed backup, even though its clean-up cannot finish either.
func TestARestoreTestWhoseDockerStopsAnsweringCouldNotRun(t *testing.T) {
	s, runner, job, run, fixture, _ := recoveryFixture(t)
	checker := &unreachableChecker{recoveryFixtureChecker: fixture}
	fixture.check = func(RecoveryCheckRequest) error {
		checker.down = errors.New("connection refused")
		fixture.cleanupErr = checker.down
		return errors.New("the isolated recovery application could not start")
	}
	runner.WithRecoveryChecker(checker)
	record, err := runner.VerifyRestore(t.Context(), run.ID)
	if !errors.Is(err, ErrRuntimeUnreachable) || record == nil || !record.Unreachable || !record.CouldNotRun() ||
		record.State != "cleanup_failed" || record.Matches(run, job.Recovery) {
		t.Fatalf("record = %+v, err = %v", record, err)
	}
	if record.Detail != "the restore test stopped: Docker stopped answering" || record.CleanupComplete {
		t.Fatalf("detail = %q, cleanup complete = %v", record.Detail, record.CleanupComplete)
	}
	stored, err := s.RestoreVerification(t.Context(), run.ID)
	if err != nil || stored == nil || !stored.Unreachable || stored.Detail != record.Detail {
		t.Fatalf("stored = %+v %v", stored, err)
	}

	// While Docker is still down, the next test is refused for that, not for
	// the clean-up the last one left.
	fixture.check = nil
	if _, err := runner.VerifyRestore(t.Context(), run.ID); !errors.Is(err, ErrRuntimeUnreachable) {
		t.Fatalf("next test with Docker down: %v", err)
	}

	// Once it answers, the clean-up finishes and the record keeps what it was.
	checker.down, fixture.cleanupErr = nil, nil
	if err := runner.RecoverRestoreChecks(t.Context()); err != nil {
		t.Fatal(err)
	}
	stored, err = s.RestoreVerification(t.Context(), run.ID)
	if err != nil || stored.State != "failed" || !stored.CleanupComplete || !stored.Unreachable || stored.Interrupted ||
		stored.Detail != "the restore test stopped: Docker stopped answering" || !stored.CouldNotRun() {
		t.Fatalf("recovered = %+v %v", stored, err)
	}

	// A check that fails with Docker still answering is the backup failing.
	fixture.check = func(RecoveryCheckRequest) error { return errors.New("the check exited 1") }
	record, err = runner.VerifyRestore(t.Context(), run.ID)
	if err == nil || errors.Is(err, ErrRuntimeUnreachable) || record == nil || record.CouldNotRun() || record.State != "failed" {
		t.Fatalf("record = %+v, err = %v", record, err)
	}
}

// The automatic test after a run, with Docker not answering, leaves the run a
// success and says in its log that the test could not run.
func TestAnAutomaticRestoreTestWithNoDockerIsSkipped(t *testing.T) {
	s, runner, job, _, fixture, _ := recoveryFixture(t)
	job.Recovery.Automatic = true
	if _, err := s.Update(t.Context(), job.ID, job, nil); err != nil {
		t.Fatal(err)
	}
	runner.WithRecoveryChecker(&unreachableChecker{recoveryFixtureChecker: fixture, down: errors.New("connection refused")})
	run, err := runner.Execute(t.Context(), job.ID, "test")
	if err != nil || run.Status != StatusSuccess || run.RestoreVerification != nil {
		t.Fatalf("run = %+v, err = %v", run, err)
	}
	if !strings.Contains(run.Log, "SKIPPED: the automatic restore test could not run to its end, because Docker does not answer") {
		t.Fatalf("log = %q", run.Log)
	}
}

// A test that ran and failed, whose clean-up is finished later, still reads as
// a failed backup: recovering it does not make it interrupted (#683 review).
func TestARecoveredFailedTestKeepsItsVerdict(t *testing.T) {
	s, runner, _, run, checker, _ := recoveryFixture(t)
	checker.check = func(RecoveryCheckRequest) error { return errors.New("the check exited 1") }
	checker.cleanupErr = errors.New("a container would not go")
	record, err := runner.VerifyRestore(t.Context(), run.ID)
	if err == nil || record == nil || record.State != "cleanup_failed" || record.CouldNotRun() {
		t.Fatalf("record = %+v, err = %v", record, err)
	}
	checker.cleanupErr = nil
	if err := runner.RecoverRestoreChecks(t.Context()); err != nil {
		t.Fatal(err)
	}
	stored, err := s.RestoreVerification(t.Context(), run.ID)
	if err != nil || stored.State != "failed" || stored.Interrupted || stored.CouldNotRun() || !stored.CleanupComplete ||
		!stored.EndedAt.Equal(*record.EndedAt) || stored.Detail != "the isolated application check did not complete successfully" ||
		record.Detail != stored.Detail {
		t.Fatalf("recovered = %+v (was %+v) %v", stored, record, err)
	}
}

// A check that passed, whose clean-up then failed because Docker went away,
// could not run: it says nothing of the backup.
func TestDockerLostDuringCleanUpCouldNotRun(t *testing.T) {
	_, runner, job, run, fixture, _ := recoveryFixture(t)
	checker := &unreachableChecker{recoveryFixtureChecker: fixture}
	runner.WithRecoveryChecker(checker)
	fixture.check = func(RecoveryCheckRequest) error {
		checker.down = errors.New("connection refused")
		fixture.cleanupErr = checker.down
		return nil
	}
	// The first probe, before the test, must see Docker up.
	record, err := runner.VerifyRestore(t.Context(), run.ID)
	if !errors.Is(err, ErrRuntimeUnreachable) || record == nil || !record.Unreachable || record.State != "cleanup_failed" ||
		record.Detail != "the restore test stopped: Docker stopped answering" || record.Matches(run, job.Recovery) {
		t.Fatalf("record = %+v, err = %v", record, err)
	}
}

// Each sentence that was only about a clean-up changes once the clean-up is
// done: a test cut short says it was interrupted, and a check that passed
// says its resources were removed late.
func TestARecoveredCleanUpSaysWhatIsTrueNow(t *testing.T) {
	s, runner, _, run, checker, _ := recoveryFixture(t)
	checker.cleanupErr = errors.New("a container would not go")
	record, err := runner.VerifyRestore(t.Context(), run.ID)
	if err == nil || record.State != "cleanup_failed" || record.Detail != cleanupOwedDetail {
		t.Fatalf("passed check, failed clean-up = %+v %v", record, err)
	}
	checker.cleanupErr = nil
	if err := runner.RecoverRestoreChecks(t.Context()); err != nil {
		t.Fatal(err)
	}
	stored, err := s.RestoreVerification(t.Context(), run.ID)
	if err != nil || stored.State != "failed" || stored.Detail != cleanupDoneDetail || stored.CouldNotRun() {
		t.Fatalf("recovered = %+v %v", stored, err)
	}

	// A test found running at start, whose clean-up fails and then succeeds.
	if _, err := s.st.DB.Exec(`UPDATE backup_restore_tests SET state='running' WHERE id=?`, record.ID); err != nil {
		t.Fatal(err)
	}
	checker.cleanupErr = errors.New("Docker is unavailable")
	if err := runner.RecoverRestoreChecks(t.Context()); err == nil {
		t.Fatal("a clean-up that failed was not reported")
	}
	stored, _ = s.RestoreVerification(t.Context(), run.ID)
	if stored.State != "cleanup_failed" || !stored.Interrupted || stored.Detail != "temporary restore resources need cleanup" {
		t.Fatalf("interrupted, clean-up owed = %+v", stored)
	}
	checker.cleanupErr = nil
	if err := runner.RecoverRestoreChecks(t.Context()); err != nil {
		t.Fatal(err)
	}
	stored, _ = s.RestoreVerification(t.Context(), run.ID)
	if stored.State != "failed" || !stored.Interrupted || !stored.CleanupComplete ||
		stored.Detail != "restore verification was interrupted; run it again" {
		t.Fatalf("interrupted, cleaned = %+v", stored)
	}
}
