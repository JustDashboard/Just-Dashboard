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
	stored, err := s.RestoreVerification(t.Context(), run.ID)
	if err != nil || stored == nil || !stored.Unreachable || stored.Detail != record.Detail {
		t.Fatalf("stored = %+v %v", stored, err)
	}

	// A check that fails with Docker still answering is the backup failing.
	checker.down, fixture.cleanupErr = nil, nil
	fixture.check = func(RecoveryCheckRequest) error { return errors.New("the check exited 1") }
	if err := runner.RecoverRestoreChecks(t.Context()); err != nil {
		t.Fatal(err)
	}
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
