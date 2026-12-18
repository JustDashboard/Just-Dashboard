package backups

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/robfig/cron/v3"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

const (
	schedulerTask   = "backup scheduler"
	scheduleTimeout = 5 * time.Second
)

type schedule struct {
	jobID, revision int64
	expr            string
}

type scheduledEntry struct {
	schedule
	id cron.EntryID
}

// SchedulerStatus is safe to show to every role. The store's error and the
// identity of a job with an invalid schedule belong in the backend log.
type SchedulerStatus struct {
	OK            bool      `json:"ok"`
	Code          string    `json:"code,omitempty"`
	Since         time.Time `json:"since,omitzero"`
	LastSuccessAt time.Time `json:"lastSuccessAt,omitzero"`
}

type Scheduler struct {
	store    *Store
	runner   *Runner
	log      *slog.Logger
	interval time.Duration

	mu      sync.Mutex
	cron    *cron.Cron
	entries map[int64]scheduledEntry
	status  SchedulerStatus
	cancel  context.CancelFunc
	done    <-chan struct{}
	wake    chan struct{}
	pending chan struct{}
}

func NewScheduler(store *Store, runner *Runner, log *slog.Logger) *Scheduler {
	return &Scheduler{
		store: store, runner: runner, log: log, interval: 30 * time.Second,
		status: SchedulerStatus{OK: true},
	}
}

func (s *Scheduler) Start(parent context.Context) {
	s.mu.Lock()
	if s.cron != nil {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	s.cancel = cancel
	s.wake = make(chan struct{}, 1)
	s.entries = make(map[int64]scheduledEntry)
	s.cron = cron.New()
	s.cron.Start()
	s.done = safego.Go(ctx, s.log, schedulerTask, s.loop, s.stopCron)
	s.mu.Unlock()

	// Even a failed initial read leaves the dashboard up to report it and
	// the loop running to try again.
	s.Reload()
}

func (s *Scheduler) stopCron() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cron.Stop()
	s.cron, s.entries, s.pending = nil, nil, nil
}

func (s *Scheduler) Stop() {
	s.mu.Lock()
	done := s.done
	if s.cancel != nil {
		s.cancel()
	}
	s.mu.Unlock()
	if done != nil {
		<-done
	}
}

func (s *Scheduler) Status() SchedulerStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.status
}

// Reload follows a committed change. The scheduler owns the read, so a client
// going away cannot cancel it. All changes waiting for the next read share it.
// A write during a read queues a fresh pass, never a competing snapshot.
func (s *Scheduler) Reload() {
	s.mu.Lock()
	if s.cron == nil {
		s.mu.Unlock()
		return
	}
	if s.pending == nil {
		s.pending = make(chan struct{})
		s.wake <- struct{}{}
	}
	pending, done := s.pending, s.done
	s.mu.Unlock()
	select {
	case <-pending:
	case <-done:
	}
}

func (s *Scheduler) loop(ctx context.Context) {
	passes := safego.NewPasses(s.log, schedulerTask)
	tick := time.NewTicker(s.interval)
	defer tick.Stop()
	for {
		var pending chan struct{}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-s.wake:
			s.mu.Lock()
			pending, s.pending = s.pending, nil
			s.mu.Unlock()
		}
		err := safego.Try(s.log, schedulerTask, func() error {
			return s.reconcile(ctx)
		})
		if ctx.Err() == nil {
			s.recordStatus(err)
			passes.Report(ctx, err)
		}
		if pending != nil {
			close(pending)
		}
	}
}

var errInvalidSchedule = errors.New("invalid backup schedule")

func (s *Scheduler) recordStatus(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	if err == nil {
		s.status = SchedulerStatus{OK: true, LastSuccessAt: now}
		return
	}
	if s.status.OK {
		s.status.Since = now
	}
	s.status.OK = false
	s.status.Code = "reload_failed"
	if errors.Is(err, errInvalidSchedule) {
		s.status.Code = "invalid_schedule"
	}
}

func (s *Scheduler) reconcile(parent context.Context) error {
	ctx, cancel := context.WithTimeout(parent, scheduleTimeout)
	defer cancel()
	jobs, err := s.store.schedules(ctx)
	if err != nil {
		// A partial read must not drop schedules that still work. Every
		// firing has to match its saved revision even during this gap.
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, entry := range s.entries {
		if jobs[id] == entry.schedule {
			// Re-registering @every on every pass would postpone it forever.
			delete(jobs, id)
			continue
		}
		s.cron.Remove(entry.id)
		delete(s.entries, id)
	}
	var invalid error
	for id, job := range jobs {
		if err := ctx.Err(); err != nil {
			return err
		}
		parsed, err := parseSchedule(job.expr)
		if err != nil || parsed.Next(time.Now()).IsZero() {
			invalid = fmt.Errorf("%w for job %d", errInvalidSchedule, id)
			continue
		}
		entryID := s.cron.Schedule(parsed, cron.FuncJob(func() {
			defer safego.Recover(s.log, "scheduled backup")
			if err := s.fire(parent, job); err != nil {
				s.log.Error("scheduled backup failed", "job", job.jobID, "err", err)
			}
		}))
		s.entries[id] = scheduledEntry{schedule: job, id: entryID}
	}
	return invalid
}

// Removing a cron entry does not recall a callback already dispatched.
// Reserve the runner's usual slot and check the saved schedule atomically
// with recording the run. A pause or edit that won the race takes effect
// even if the scheduler has not yet managed to reload it.
func (s *Scheduler) fire(parent context.Context, due schedule) error {
	ctx, cancel := context.WithTimeout(parent, scheduleTimeout)
	defer cancel()
	job, err := s.store.scheduledJob(ctx, due)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if job.Peer != "" && !job.Encrypt {
		return ErrPartnerEncryption
	}
	release, err := s.runner.reserveJob(job, false)
	if err != nil {
		return err
	}
	defer release()
	id, err := s.store.startScheduledRun(ctx, due)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}

	// Once admitted, a transfer keeps its own budget even during shutdown.
	runCtx, stop := context.WithTimeout(context.Background(), 12*time.Hour)
	defer stop()
	_, err = s.runner.finishBackup(runCtx, job, id, "", "", nil)
	return err
}

// SetNextRuns reads cron once for the page and never shows the time from a
// previous definition alongside a saved edit or pause.
func (s *Scheduler) SetNextRuns(jobs ...*Job) {
	s.mu.Lock()
	defer s.mu.Unlock()
	installed := make(map[cron.EntryID]cron.Entry, len(s.entries))
	if s.cron != nil {
		for _, entry := range s.cron.Entries() {
			installed[entry.ID] = entry
		}
	}
	for _, j := range jobs {
		j.NextRun = nil
		j.LastFired = time.Time{}
		entry, ok := s.entries[j.ID]
		if ok && j.Enabled && !j.Imported && entry.revision == j.Revision && entry.expr == j.Schedule {
			if at := installed[entry.id].Next.UTC(); !at.IsZero() {
				j.LastFired = installed[entry.id].Prev.UTC()
				j.NextRun = &at
			}
		}
	}
}

var scheduleParser = cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow | cron.Descriptor)

func parseSchedule(expr string) (cron.Schedule, error) {
	// robfig splits a zone prefix at the first space without checking
	// whether the rest of the expression was supplied.
	if (strings.HasPrefix(expr, "TZ=") || strings.HasPrefix(expr, "CRON_TZ=")) && !strings.Contains(expr, " ") {
		return nil, errInvalidSchedule
	}
	return scheduleParser.Parse(expr)
}

// NextScheduled is when a schedule fires next after t, read in the zone the
// scheduler fires in. False for an empty or invalid expression, which never
// fires at all.
func NextScheduled(expr string, after time.Time) (time.Time, bool) {
	if expr == "" {
		return time.Time{}, false
	}
	schedule, err := parseSchedule(expr)
	if err != nil {
		return time.Time{}, false
	}
	next := schedule.Next(after.In(time.Local))
	return next, !next.IsZero()
}

// ValidateSchedule is used by the API so a bad expression is rejected at save
// time rather than silently never firing.
func ValidateSchedule(expr string) error {
	if expr == "" {
		return nil
	}
	_, err := parseSchedule(expr)
	return err
}
