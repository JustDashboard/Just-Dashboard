package backups

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"sync"
	"testing"
	"time"

	"modernc.org/sqlite"
)

func TestNextScheduledReadsTheSchedulersOwnZone(t *testing.T) {
	after := time.Date(2026, time.October, 17, 2, 30, 0, 0, time.Local)
	next, ok := NextScheduled("0 3 * * *", after)
	if !ok || !next.Equal(time.Date(2026, time.October, 17, 3, 0, 0, 0, time.Local)) {
		t.Fatalf("daily at three after 02:30 = %v, %v", next, ok)
	}
	if next, ok := NextScheduled("@weekly", after); !ok || !next.After(after) || next.Weekday() != time.Sunday {
		t.Fatalf("@weekly = %v, %v", next, ok)
	}
	for _, expr := range []string{"", "not a schedule", "CRON_TZ=UTC", "61 * * * *"} {
		if _, ok := NextScheduled(expr, after); ok {
			t.Fatalf("%q fires", expr)
		}
	}
}

func scheduledFixture(t *testing.T) (*Store, *Scheduler, *Job) {
	t.Helper()
	store, runner, job, _ := sealedFixture(t, false)
	job.Enabled, job.Schedule = true, "@every 12h"
	job, err := store.Update(t.Context(), job.ID, job, nil)
	if err != nil {
		t.Fatal(err)
	}
	s := NewScheduler(store, runner, slog.Default())
	t.Cleanup(s.Stop)
	return store, s, job
}

func TestSchedulerRejectsStaleCallbacksEvenBeforeReload(t *testing.T) {
	store, s, job := scheduledFixture(t)
	s.Start(t.Context())
	old := s.cron.Entries()[0]
	due := schedule{job.ID, job.Revision, job.Schedule}
	paused, err := store.SetEnabled(t.Context(), job.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	old.Job.Run()
	s.SetNextRuns(paused)
	if paused.NextRun != nil {
		t.Fatal("a paused job shows the old next run")
	}
	// Even if a callback read the definition just before the pause, the
	// final insert is conditional on the revision still being current.
	if _, err := store.startScheduledRun(t.Context(), due); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("paused job admitted at insert: %v", err)
	}
	resumed, err := store.SetEnabled(t.Context(), job.ID, true)
	if err != nil {
		t.Fatal(err)
	}
	// A pause and resume returns to the original expression, but the
	// callback dispatched before the pause still belongs to an old revision.
	old.Job.Run()
	resumed.Schedule = "@every 6h"
	edited, err := store.Update(t.Context(), job.ID, resumed, nil)
	if err != nil {
		t.Fatal(err)
	}
	old.Job.Run()
	s.SetNextRuns(edited)
	if edited.NextRun != nil {
		t.Fatal("the new job shows the previous schedule")
	}
	s.Reload()
	old.Job.Run()
	s.SetNextRuns(edited)
	if edited.NextRun == nil {
		t.Fatal("the new schedule never appeared")
	}
	current := s.cron.Entries()[0]
	s.Reload()
	if kept := s.cron.Entries()[0]; kept.ID != current.ID || !kept.Next.Equal(current.Next) {
		t.Fatal("a reload reset the interval on an unchanged job")
	}
	if _, err := store.LastRun(t.Context(), job.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a stale callback started a run: %v", err)
	}
	current.Job.Run()
	runs, err := store.Runs(t.Context(), job.ID, 10)
	if err != nil || len(runs) != 1 || runs[0].Trigger != "schedule" || runs[0].Status != StatusSuccess {
		t.Fatalf("current callback: %+v, %v", runs, err)
	}
	s.Stop()
	current.Job.Run()
	runs, err = store.Runs(t.Context(), job.ID, 10)
	if err != nil || len(runs) != 1 {
		t.Fatalf("callback after shutdown: %+v, %v", runs, err)
	}
}

func TestSchedulerRetriesAfterStartupFailureAndRepairsMissedEdits(t *testing.T) {
	store, s, job := scheduledFixture(t)
	s.interval = 20 * time.Millisecond
	if _, err := store.st.DB.Exec(`UPDATE backup_jobs SET revision='broken'`); err != nil {
		t.Fatal(err)
	}
	s.Start(t.Context())
	failed := s.Status()
	if failed.OK || failed.Code != "reload_failed" || failed.Since.IsZero() || !failed.LastSuccessAt.IsZero() {
		t.Fatalf("initial failure: %+v", failed)
	}
	if _, err := store.st.DB.Exec(`UPDATE backup_jobs SET revision=?`, job.Revision); err != nil {
		t.Fatal(err)
	}
	// No request to wake the scheduler, either after the failed initial
	// load or after a commit whose notification never reached it.
	wait := func(ready func() bool) {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
			if ready() {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatalf("did not reconcile: %+v", s.Status())
	}
	wait(func() bool {
		state := s.Status()
		return state.OK && !state.LastSuccessAt.IsZero() && state.Since.IsZero() && len(s.cron.Entries()) == 1
	})
	if _, err := store.SetEnabled(t.Context(), job.ID, false); err != nil {
		t.Fatal(err)
	}
	wait(func() bool { return len(s.cron.Entries()) == 0 })
}

func TestSchedulerKeepsGoodEntriesOnReadFailureAndSkipsInvalidSchedules(t *testing.T) {
	store, s, job := scheduledFixture(t)
	s.Start(t.Context())
	entry := s.cron.Entries()[0]
	if _, err := store.st.DB.Exec(`
		INSERT INTO backup_jobs(name,sources,target_kind,created_at,enabled,imported,schedule,revision)
		VALUES('broken','[]','local',1,1,0,'@daily','unreadable'),
			('disabled','[]','local',1,0,0,'@daily',1),
			('imported','[]','local',1,1,1,'@daily',1),
			('manual','[]','local',1,1,0,'',1)`); err != nil {
		t.Fatal(err)
	}
	s.Reload()
	status := s.Status()
	if status.OK || status.Code != "reload_failed" || status.LastSuccessAt.IsZero() || status.Since.IsZero() {
		t.Fatalf("read failure: %+v", status)
	}
	if _, err := store.st.DB.Exec(`UPDATE backup_jobs SET revision=1, schedule='CRON_TZ=UTC' WHERE name='broken'`); err != nil {
		t.Fatal(err)
	}
	s.Reload()
	if invalid := s.Status(); invalid.Code != "invalid_schedule" || invalid.Since != status.Since {
		t.Fatalf("invalid schedule: %+v", invalid)
	}
	if entries := s.cron.Entries(); len(entries) != 1 || entries[0].ID != entry.ID {
		t.Fatalf("working schedule lost or ineligible job added: %+v", entries)
	}
	if _, err := store.st.DB.Exec(`UPDATE backup_jobs SET enabled=0 WHERE name='broken'`); err != nil {
		t.Fatal(err)
	}
	s.Reload()
	s.SetNextRuns(job)
	if !s.Status().OK || job.NextRun == nil {
		t.Fatalf("scheduler did not recover: %+v", s.Status())
	}
}

func TestSchedulerConcurrentReloadsConvergeOnLatestCommit(t *testing.T) {
	store, s, job := scheduledFixture(t)
	s.Start(t.Context())
	var group sync.WaitGroup
	for i := range 16 {
		group.Go(func() {
			if _, err := store.SetEnabled(t.Context(), job.ID, i%2 == 0); err != nil {
				t.Error(err)
				return
			}
			s.Reload()
		})
	}
	group.Wait()
	current, err := store.Get(t.Context(), job.ID)
	if err != nil {
		t.Fatal(err)
	}
	s.SetNextRuns(current)
	want := 0
	if current.Enabled {
		want = 1
	}
	if (current.NextRun != nil) != current.Enabled || len(s.cron.Entries()) != want {
		t.Fatalf("scheduler diverged after concurrent changes: %+v", current)
	}
}

func TestSchedulerIsIndependentOfTheSavingRequest(t *testing.T) {
	store, s, job := scheduledFixture(t)
	s.Start(t.Context())
	request, cancel := context.WithCancel(t.Context())
	defer cancel()
	paused, err := store.SetEnabled(request, job.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	cancel()
	s.Reload()
	if paused.Enabled || len(s.cron.Entries()) != 0 || !s.Status().OK {
		t.Fatalf("a canceled request left its schedule installed: %+v", s.Status())
	}
	runJob(t, s.runner, paused)
}

func TestSchedulerCancellationDuringAdmissionCommit(t *testing.T) {
	store, s, job := scheduledFixture(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	store.st.DB.SetMaxOpenConns(1)
	conn, err := store.st.DB.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	err = conn.Raw(func(driver any) error {
		driver.(sqlite.HookRegisterer).RegisterCommitHook(func() int32 {
			if ctx.Err() == nil {
				cancel()
				// Give the driver's cancellation goroutine time to interrupt
				// an autocommit while SQLite finishes its disk write.
				time.Sleep(12 * time.Millisecond)
			}
			return 0
		})
		return nil
	})
	conn.Close()
	if err != nil {
		t.Fatal(err)
	}
	err = s.fire(ctx, schedule{job.ID, job.Revision, job.Schedule})
	if ctx.Err() == nil {
		t.Fatal("the admission commit did not run")
	}
	run, readErr := store.LastRun(t.Context(), job.ID)
	if err != nil || readErr != nil || run.Status == StatusRunning {
		t.Fatalf("lost admitted run: %+v %v %v", run, readErr, err)
	}
}
