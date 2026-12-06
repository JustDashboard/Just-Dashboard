package api

import (
	"context"
	"errors"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// backup.verify (hub-link-protocol.md 7.9.4): the hub link's restore test of a
// job's newest successful run, through the code the Backups page's own test
// takes. The test is recorded as started by the hub link, so the run's page
// shows it beside the ones a person started, and backupJobs reads it as it
// reads theirs.

// hubVerifyLimit is how long a restore test the hub started may run: the
// hub's own limit for the job (7.9.4). A person's test from the page has the
// request's ten minutes.
const hubVerifyLimit = 2 * time.Hour

// hubVerifyResume is what a backup.verify job keeps to find its test after a
// restart: the run it tests, and the highest restore test id when it was
// admitted (backups.RestoreTest.After).
type hubVerifyResume struct {
	RunID int64 `json:"runId"`
	After int64 `json:"after"`
}

// restoreTestStore and restoreTestRunner are what the host needs of backups,
// so its tests can put fakes in their place.
type restoreTestStore interface {
	Get(ctx context.Context, id int64) (*backups.Job, error)
	NewestSuccessfulRun(ctx context.Context, jobID int64) (*backups.Run, error)
	RestoreTestAfter(ctx context.Context, runID, after int64, trigger string) (*backups.RestoreVerification, error)
}

type restoreTest interface {
	Run(ctx context.Context, phase func(string)) (*backups.RestoreVerification, error)
	Release()
	Mark() int64
}

type restoreTestRunner interface {
	BeginRestoreTest(ctx context.Context, runID int64, trigger string) (restoreTest, error)
}

// hubJobs is the part of the hub link a long kind's host uses.
type hubJobs interface {
	StartJob(ctx context.Context, c accountlink.CommandContext, phase string, resume any) (*hublink.Job, error)
}

// hubBackupVerify is the backup.verify host.
type hubBackupVerify struct {
	store  restoreTestStore
	runner restoreTestRunner
	// jobs is read when a command runs: the hub link is made after its
	// options, this host among them.
	jobs  func() hubJobs
	limit time.Duration
	// done, when set, hears each test's job end. Tests only.
	done func()
}

// hubBackupVerifyHost is the host initHubLink gives the hub link; nil without
// backups.
func (s *Server) hubBackupVerifyHost() hublink.BackupVerifyHost {
	if s.modules.backupStore == nil || s.modules.backupRunner == nil {
		return nil
	}
	return &hubBackupVerify{
		store: s.modules.backupStore, runner: runnerTests{s.modules.backupRunner},
		jobs:  func() hubJobs { return s.modules.hubLink },
		limit: hubVerifyLimit,
	}
}

// runnerTests adapts *backups.Runner to restoreTestRunner.
type runnerTests struct{ r *backups.Runner }

func (a runnerTests) BeginRestoreTest(ctx context.Context, runID int64, trigger string) (restoreTest, error) {
	t, err := a.r.BeginRestoreTest(ctx, runID, trigger)
	if err != nil {
		return nil, err
	}
	return backupsTest{t}, nil
}

type backupsTest struct{ *backups.RestoreTest }

func (t backupsTest) Mark() int64 { return t.After }

// StartRestoreTest checks the job, admits the test (so one already running,
// whoever started it, is busy now rather than a failed job later), records the
// job, and runs the test detached from the command, whose ten minutes a
// restore test can outlast.
func (h *hubBackupVerify) StartRestoreTest(ctx context.Context, c accountlink.CommandContext, jobID int64) error {
	job, err := h.store.Get(ctx, jobID)
	if errors.Is(err, backups.ErrNotFound) {
		return accountlink.RefuseWith(accountlink.ReasonNotFound, "backup job %d does not exist", jobID)
	}
	if err != nil {
		return err
	}
	// An imported job is another server's record, never in backupJobs.
	if job.Imported {
		return accountlink.RefuseWith(accountlink.ReasonNotFound, "backup job %d does not exist", jobID)
	}
	if job.Recovery == nil {
		return accountlink.RefuseWith(accountlink.ReasonNotSupported,
			"backup job %d has no recovery check to test its restores with; add one on the Backups page", jobID)
	}
	run, err := h.store.NewestSuccessfulRun(ctx, jobID)
	if errors.Is(err, backups.ErrNotFound) {
		return accountlink.RefuseWith(accountlink.ReasonNotFound, "backup job %d has no successful run to test", jobID)
	}
	if err != nil {
		return err
	}
	test, err := h.runner.BeginRestoreTest(ctx, run.ID, backups.RestoreHubLink)
	switch {
	case errors.Is(err, backups.ErrAlreadyRunning):
		return accountlink.RefuseWith(accountlink.ReasonBusy, "a restore test is already running here")
	case errors.Is(err, backups.ErrRecoveryUnavailable):
		return accountlink.RefuseWith(accountlink.ReasonNotSupported, "restore tests are not available on this server")
	case err != nil:
		return err
	}
	j, err := h.jobs().StartJob(ctx, c, "restoring", hubVerifyResume{RunID: run.ID, After: test.Mark()})
	if err != nil {
		test.Release()
		return err
	}
	go h.run(j, test, run.ID)
	return nil
}

// run is the test, from admission to the job's end.
func (h *hubBackupVerify) run(j *hublink.Job, test restoreTest, runID int64) {
	if h.done != nil {
		defer h.done()
	}
	ctx, cancel := context.WithTimeout(context.Background(), h.limit)
	defer cancel()
	var record *backups.RestoreVerification
	var err error
	// A panic in the test fails this job rather than ending the dashboard
	// and every other job with it.
	if panicked := safego.Try(nil, "hub link restore test", func() error {
		record, err = test.Run(ctx, func(phase string) { _ = j.Phase(ctx, phase) })
		return nil
	}); panicked != nil {
		test.Release()
		record, err = nil, panicked
	}
	if record == nil {
		reason := ""
		if errors.Is(err, backups.ErrRecoveryUnavailable) {
			reason = accountlink.ReasonNotSupported
		}
		_ = j.Fail(ctx, reason, "the restore test could not run: %v", err)
		return
	}
	settleVerifyJob(ctx, j, record, runID)
}

// settleVerifyJob ends job j with how test record went. A test that ran and did
// not pass is the job's success: the command did its work, and the backup is
// what failed. Its record says so on the Backups page, and backupJobs reads it
// there.
func settleVerifyJob(ctx context.Context, j *hublink.Job, record *backups.RestoreVerification, runID int64) {
	// A test stopped for want of room in staging, or because Docker stopped
	// answering, says nothing of the backup: like one that could not start,
	// it is the job that failed.
	if record.NoSpace || record.Unreachable {
		_ = j.Fail(ctx, "", "the restore test could not run: %s", record.Detail)
		return
	}
	state := "failed"
	switch record.State {
	case "passed":
		state = "passed"
	case "failed", "cleanup_failed":
	default:
		_ = j.Fail(ctx, "", "the restore test did not end")
		return
	}
	data := map[string]any{"state": state, "runId": runID, "bytes": record.Bytes, "entries": record.Entries}
	// The page's sentence, held to the text rule the spec gives it: a long
	// one is cut, and what the rule does not allow (a line break in an
	// error's text) is taken out.
	if d := hublink.VerifyDetail(record.Detail); d != "" {
		data["detail"] = d
	}
	_ = j.Succeed(ctx, data)
}

// ResumeRestoreTest settles a job the last process left running. The backups
// code never resumes a test a restart cut short: at start it ends it as failed
// and interrupted, and the Backups page shows that. So a test that had ended
// is reported as it ended (the process stopped between its record and its
// job), and one still running, interrupted or never begun fails the job.
func (h *hubBackupVerify) ResumeRestoreTest(ctx context.Context, j *hublink.Job) error {
	var keep hubVerifyResume
	if ok, err := j.ResumeState(&keep); err != nil || !ok {
		return j.Fail(ctx, "", "the dashboard restarted while this ran")
	}
	record, err := h.store.RestoreTestAfter(ctx, keep.RunID, keep.After, backups.RestoreHubLink)
	switch {
	case err != nil:
		return err
	case record == nil:
		return j.Fail(ctx, "", "the dashboard restarted before the restore test began")
	case record.State == "running" || record.Interrupted:
		return j.Fail(ctx, "", "the dashboard restarted while the restore test ran; the Backups page shows it as interrupted")
	}
	settleVerifyJob(ctx, j, record, keep.RunID)
	return nil
}
