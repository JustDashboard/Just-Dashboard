package backups

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// A restore test is admitted before it runs, so a caller that must answer
// first (the hub link's backup.verify) learns of one already running, whoever
// started it; and its record says who started it.
func TestARestoreTestIsAdmittedBeforeItRunsAndSaysWhoStartedIt(t *testing.T) {
	s, runner, job, run, _, _ := recoveryFixture(t)
	ctx := t.Context()

	held, err := runner.BeginRestoreTest(ctx, run.ID, RestoreHubLink)
	if err != nil {
		t.Fatal(err)
	}
	// Admitted and not yet run, it already holds the one place: a person's
	// test, the automatic one after a run, and another admission all wait.
	if _, err := runner.VerifyRestoreBy(ctx, run.ID, RestoreManual); !errors.Is(err, ErrAlreadyRunning) {
		t.Fatalf("a person's test beside an admitted one = %v", err)
	}
	if _, err := runner.BeginRestoreTest(ctx, run.ID, RestoreHubLink); !errors.Is(err, ErrAlreadyRunning) {
		t.Fatalf("a second admission = %v", err)
	}
	var phases []string
	record, err := held.Run(ctx, func(p string) { phases = append(phases, p) })
	if err != nil || record.State != "passed" || record.Trigger != RestoreHubLink || !record.Matches(run, job.Recovery) {
		t.Fatalf("hub test = %+v %v", record, err)
	}
	if !slices.Equal(phases, []string{"restoring", "checking"}) {
		t.Fatalf("phases = %v", phases)
	}
	// Running released it, once: Release after Run does nothing more.
	held.Release()
	manual, err := runner.VerifyRestoreBy(ctx, run.ID, RestoreManual)
	if err != nil || manual.Trigger != RestoreManual {
		t.Fatalf("a person's test after it = %+v %v", manual, err)
	}
	// A test admitted and let go never ran and wrote nothing.
	unused, err := runner.BeginRestoreTest(ctx, run.ID, RestoreHubLink)
	if err != nil {
		t.Fatal(err)
	}
	if unused.After != manual.ID {
		t.Fatalf("after = %d, want the newest test %d", unused.After, manual.ID)
	}
	unused.Release()
	unused.Release()

	// The record the Backups page reads says who started it.
	loaded, err := s.Run(ctx, run.ID)
	if err != nil || loaded.RestoreVerification == nil || loaded.RestoreVerification.Trigger != RestoreManual {
		t.Fatalf("run = %+v %v", loaded, err)
	}

	// RestoreTestAfter finds a test by its run, its starter and its place.
	found, err := s.RestoreTestAfter(ctx, run.ID, 0, RestoreHubLink)
	if err != nil || found == nil || found.ID != record.ID || found.State != "passed" {
		t.Fatalf("hub test after 0 = %+v %v", found, err)
	}
	if found, err := s.RestoreTestAfter(ctx, run.ID, record.ID, RestoreHubLink); err != nil || found != nil {
		t.Fatalf("hub test after itself = %+v %v", found, err)
	}
	if found, err := s.RestoreTestAfter(ctx, run.ID+1, 0, RestoreHubLink); err != nil || found != nil {
		t.Fatalf("another run = %+v %v", found, err)
	}
}

// A test a restart cut short is ended at the next start as failed, and says
// it was interrupted, so a caller can tell it from a backup that failed.
func TestAnInterruptedRestoreTestSaysSo(t *testing.T) {
	s, runner, _, run, _, _ := recoveryFixture(t)
	ctx := t.Context()
	record, err := runner.VerifyRestoreBy(ctx, run.ID, RestoreHubLink)
	if err != nil || record.Interrupted {
		t.Fatalf("a test that ended = %+v %v", record, err)
	}
	if _, err := s.st.DB.Exec(`UPDATE backup_restore_tests SET state='running' WHERE id=?`, record.ID); err != nil {
		t.Fatal(err)
	}
	if err := runner.RecoverRestoreChecks(ctx); err != nil {
		t.Fatal(err)
	}
	found, err := s.RestoreTestAfter(ctx, run.ID, 0, RestoreHubLink)
	if err != nil || found == nil || found.State != "failed" || !found.Interrupted || found.Trigger != RestoreHubLink {
		t.Fatalf("after the restart = %+v %v", found, err)
	}
}

// The run a restore test examines when none is named is the newest that
// succeeded: a newer failure has nothing to restore and does not hide it.
func TestTheNewestSuccessfulRunSkipsFailures(t *testing.T) {
	s, _, job, run, _, _ := recoveryFixture(t)
	ctx := t.Context()
	newest, err := s.NewestSuccessfulRun(ctx, job.ID)
	if err != nil || newest.ID != run.ID {
		t.Fatalf("newest = %+v %v", newest, err)
	}
	failed, err := s.StartRun(ctx, job.ID, "test")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.FinishRun(ctx, failed, StatusFailed, "", 0, "it broke"); err != nil {
		t.Fatal(err)
	}
	if newest, err := s.NewestSuccessfulRun(ctx, job.ID); err != nil || newest.ID != run.ID {
		t.Fatalf("after a failure = %+v %v", newest, err)
	}
	other, err := s.Create(ctx, &Job{Name: "empty", Sources: []string{t.TempDir()}, TargetKind: TargetLocal,
		Target: TargetConfig{Path: t.TempDir()}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.NewestSuccessfulRun(ctx, other.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a job with no run = %v", err)
	}
}

// A restart in the middle of a restore test of a remote destination's archive
// skips the removal of the folder it was fetched into. The next start removes
// it, and never a folder this process is reading into.
func TestAStartRemovesTheArchivesAnEarlierProcessFetched(t *testing.T) {
	_, runner, _, _, _, _ := recoveryFixture(t)
	old := filepath.Join(runner.stage, "read-1234")
	if err := os.MkdirAll(old, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(old, "archive"), []byte("a whole archive"), 0o600); err != nil {
		t.Fatal(err)
	}
	before := runner.made.Add(-time.Hour)
	if err := os.Chtimes(old, before, before); err != nil {
		t.Fatal(err)
	}
	current := filepath.Join(runner.stage, "read-5678")
	other := filepath.Join(runner.stage, "rehearsal-1234")
	for _, dir := range []string{current, other} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chtimes(other, before, before); err != nil {
		t.Fatal(err)
	}
	if err := runner.RecoverRestoreChecks(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatalf("an earlier process's fetched archive was kept: %v", err)
	}
	for _, dir := range []string{current, other} {
		if _, err := os.Stat(dir); err != nil {
			t.Fatalf("%s was removed: %v", dir, err)
		}
	}
}

// The automatic restore test after a run that finds another test holding the
// one place did not fail: none ran. The run's log says it was skipped, and the
// refusal reads as a restore test, still ErrAlreadyRunning to older callers.
func TestASkippedAutomaticRestoreTestIsRecordedAsSkipped(t *testing.T) {
	s, runner, job, run, _, _ := recoveryFixture(t)
	ctx := t.Context()
	if !errors.Is(ErrRestoreTestRunning, ErrAlreadyRunning) || !strings.Contains(ErrRestoreTestRunning.Error(), "a restore test is already running") {
		t.Fatalf("ErrRestoreTestRunning = %v", ErrRestoreTestRunning)
	}
	job.Recovery.Automatic = true
	if _, err := s.Update(ctx, job.ID, job, nil); err != nil {
		t.Fatal(err)
	}
	held, err := runner.BeginRestoreTest(ctx, run.ID, RestoreHubLink)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := runner.VerifyRestoreBy(ctx, run.ID, RestoreManual); !errors.Is(err, ErrRestoreTestRunning) {
		t.Fatalf("beside a held test = %v", err)
	}
	next, err := runner.Execute(ctx, job.ID, "test")
	held.Release()
	if err != nil || next.Status != StatusSuccess {
		t.Fatalf("run = %+v %v", next, err)
	}
	if !strings.Contains(next.Log, "SKIPPED: the automatic restore test did not run") {
		t.Fatalf("run log = %q", next.Log)
	}
	if found, err := s.RestoreTestAfter(ctx, next.ID, 0, RestoreAutomatic); err != nil || found != nil {
		t.Fatalf("a skipped test left a record: %+v %v", found, err)
	}
	// With the place free, the automatic test runs and the log says nothing of a skip.
	again, err := runner.Execute(ctx, job.ID, "test")
	if err != nil || strings.Contains(again.Log, "SKIPPED") {
		t.Fatalf("second run = %+v %v", again, err)
	}
	if found, err := s.RestoreTestAfter(ctx, again.ID, 0, RestoreAutomatic); err != nil || found == nil {
		t.Fatalf("the automatic test did not run: %+v %v", found, err)
	}
}
