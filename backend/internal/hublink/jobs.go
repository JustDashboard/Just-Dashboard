package hublink

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Jobs (hub-link-protocol.md 7.7): work a long kind starts that outlives its
// command. The command's result says the work started ({"job": true}); the
// job, keyed by the command's id, is reported in every heartbeat's jobs key
// until it has been finished for 24 hours or 20 newer ones push it out (a
// running one is never pushed out). Jobs
// are rows in hub_link_jobs, so one survives a restart of the dashboard and a
// reboot of the host: at start, a job still running is settled by its kind's
// Resume, or failed.

// The states of a job.
const (
	JobRunning   = "running"
	JobSucceeded = "succeeded"
	JobFailed    = "failed"
)

// How many jobs the heartbeat lists, how long a finished one stays, and the
// limits of what it carries (7.7).
const (
	maxJobsListed = 20
	jobKept       = 24 * time.Hour
	maxJobData    = 1 << 10
	maxJobPhase   = 64
	maxJobError   = 1000
)

// errRestarted is what a job no kind could settle at start ends with.
const errRestarted = "the dashboard restarted while this ran"

// Job is one long kind's work, as its kind drives it.
type Job struct {
	// ID is the command's id; Kind the command's kind.
	ID, Kind  string
	StartedAt time.Time
	svc       *Service
	resume    string
}

// JobStarted is a long kind's answer once its job is under way (7.7): the
// result succeeds with data {"job": true}, and the job says the rest.
func JobStarted(output string) accountlink.Answer {
	return accountlink.Answer{Output: output, Data: map[string]any{"job": true}}
}

// StartJob records the job of command c, running, with phase (may be empty)
// and what its kind keeps to find the work again after a restart (resume, any
// JSON value or nil; never a secret). One job of a kind runs at a time: a
// second is refused with the reason busy.
func (s *Service) StartJob(ctx context.Context, c accountlink.CommandContext, phase string, resume any) (*Job, error) {
	var keep []byte
	if resume != nil {
		var err error
		if keep, err = json.Marshal(resume); err != nil {
			return nil, err
		}
	}
	phase = fleetText(phase, maxJobPhase)
	now := s.now()
	err := s.writeTx(ctx, func(tx *sql.Tx) error {
		var other string
		var since int64
		err := tx.QueryRowContext(ctx,
			`SELECT command_id, started_at FROM hub_link_jobs WHERE kind = ? AND state = 'running'`, c.Kind).Scan(&other, &since)
		if err == nil {
			return accountlink.RefuseWith(accountlink.ReasonBusy,
				"%s is already running here, since %s", c.Kind, time.Unix(since, 0).UTC().Format(time.RFC3339))
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if c.Kind == KindProjectRestore {
			if _, err := tx.ExecContext(ctx, `DELETE FROM settings WHERE key = ?`, afterRestoreKey); err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx,
			`INSERT INTO hub_link_jobs(command_id, kind, server_id, state, phase, started_at, resume) VALUES(?, ?, ?, 'running', ?, ?, ?)`,
			c.ID, c.Kind, c.ServerID, phase, now.Unix(), string(keep))
		return err
	})
	if err != nil {
		return nil, err
	}
	return &Job{ID: c.ID, Kind: c.Kind, StartedAt: now, svc: s, resume: string(keep)}, nil
}

// RunningJob is the job of kind that runs now, if one does, and an error when
// it could not look: a busy check that took a failed look for none running
// would start what the running job is meant to keep out.
func (s *Service) RunningJob(ctx context.Context, kind string) (*Job, bool, error) {
	jobs, err := s.runningJobs(ctx, `kind = ?`, kind)
	if err != nil || len(jobs) == 0 {
		return nil, false, err
	}
	return jobs[0], true, nil
}

func (s *Service) runningJobs(ctx context.Context, where string, args ...any) ([]*Job, error) {
	return s.jobsIn(ctx, JobRunning, where, args...)
}

// jobsIn is runningJobs for the jobs in state.
func (s *Service) jobsIn(ctx context.Context, state, where string, args ...any) ([]*Job, error) {
	rows, err := s.st.DB.QueryContext(ctx,
		`SELECT command_id, kind, started_at, resume FROM hub_link_jobs WHERE state = ? AND `+where+` ORDER BY started_at, command_id`,
		append([]any{state}, args...)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Job
	for rows.Next() {
		j := &Job{svc: s}
		var started int64
		if err := rows.Scan(&j.ID, &j.Kind, &started, &j.resume); err != nil {
			return nil, err
		}
		j.StartedAt = time.Unix(started, 0).UTC()
		out = append(out, j)
	}
	return out, rows.Err()
}

// ResumeState reads what the kind kept with the job into out. False means it
// kept nothing.
func (j *Job) ResumeState(out any) (bool, error) {
	if j.resume == "" {
		return false, nil
	}
	return true, json.Unmarshal([]byte(j.resume), out)
}

// SetResume replaces what the kind keeps to find the work again.
func (j *Job) SetResume(ctx context.Context, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if _, err := j.svc.st.DB.ExecContext(ctx,
		`UPDATE hub_link_jobs SET resume = ? WHERE command_id = ? AND state = 'running'`, string(raw), j.ID); err != nil {
		return err
	}
	j.resume = string(raw)
	return nil
}

// Phase says where a running job is now, a word such as downloading,
// installing, restoring or rebooting, and asks for a heartbeat so the hub
// sees it.
func (j *Job) Phase(ctx context.Context, phase string) error {
	if _, err := j.svc.st.DB.ExecContext(ctx,
		`UPDATE hub_link_jobs SET phase = ? WHERE command_id = ? AND state = 'running'`, fleetText(phase, maxJobPhase), j.ID); err != nil {
		return err
	}
	j.svc.engine.HeartbeatSoon()
	return nil
}

// Succeed ends the job as succeeded with data, at most 1 KiB in the value set
// of a result's data. Data that does not fit fails the job with too_large
// instead, and is the error returned.
func (j *Job) Succeed(ctx context.Context, data map[string]any) error {
	raw, err := accountlink.EncodeData(data, maxJobData)
	if err != nil {
		return errors.Join(err, j.Fail(ctx, accountlink.ReasonTooLarge, "it finished, but what it found cannot be sent: %v", err))
	}
	return j.finish(ctx, JobSucceeded, "", raw)
}

// Fail ends the job as failed, with the sentence and, when reason is one of
// the closed list (accountlink.Reason*), data.reason.
func (j *Job) Fail(ctx context.Context, reason, format string, a ...any) error {
	var raw []byte
	if accountlink.KnownReason(reason) {
		raw, _ = json.Marshal(map[string]string{"reason": reason})
	}
	msg := fleetText(fmt.Sprintf(format, a...), maxJobError)
	if msg == "" {
		msg = "it failed"
	}
	return j.finish(ctx, JobFailed, msg, raw)
}

// SucceedAfterFailing gives a job that ended failed its real end, succeeded
// with data, now: the hub records a job's later end (protocol 7.7), and a
// Reconsider found the work did happen. A job in any other state is left.
func (j *Job) SucceedAfterFailing(ctx context.Context, data map[string]any) error {
	raw, err := accountlink.EncodeData(data, maxJobData)
	if err != nil {
		return err
	}
	s := j.svc
	if _, err := s.st.DB.ExecContext(context.WithoutCancel(ctx),
		`UPDATE hub_link_jobs SET state = ?, finished_at = ?, error = '', data = ? WHERE command_id = ? AND state = ?`,
		JobSucceeded, max(s.now().Unix(), j.StartedAt.Unix()), string(raw), j.ID, JobFailed); err != nil {
		return err
	}
	s.engine.HeartbeatSoon()
	return nil
}

// KeepAfterEnd replaces what the kind keeps with a job whatever its state,
// for a Reconsider that must look at a job only once.
func (j *Job) KeepAfterEnd(ctx context.Context, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if _, err := j.svc.st.DB.ExecContext(ctx, `UPDATE hub_link_jobs SET resume = ? WHERE command_id = ?`, string(raw), j.ID); err != nil {
		return err
	}
	j.resume = string(raw)
	return nil
}

// finish writes the job's end once: a job already finished keeps its end.
func (j *Job) finish(ctx context.Context, state, errText string, data []byte) error {
	// No request is around it, and the page reads its end from the record.
	hostexec.ForgetReads()
	s := j.svc
	now := s.now()
	ctx = context.WithoutCancel(ctx)
	if _, err := s.st.DB.ExecContext(ctx,
		`UPDATE hub_link_jobs SET state = ?, finished_at = ?, error = ?, data = ?, phase = '' WHERE command_id = ? AND state = 'running'`,
		state, max(now.Unix(), j.StartedAt.Unix()), errText, string(data), j.ID); err != nil {
		return err
	}
	// Finished ones older than a day are never listed again.
	_, _ = s.st.DB.ExecContext(ctx, `DELETE FROM hub_link_jobs WHERE state <> 'running' AND finished_at < ?`, now.Add(-jobKept).Unix())
	s.engine.HeartbeatSoon()
	return nil
}

// settleJobs runs once per process, before the connector starts: each job
// still running was running when the last process ended. Its kind's Resume
// settles it; a kind without one, or one this build does not run, fails it.
func (s *Service) settleJobs(ctx context.Context) {
	jobs, err := s.runningJobs(ctx, `1 = 1`)
	if err != nil {
		s.log.Warn("the hub link's jobs could not be read at start", "err", err)
		return
	}
	for _, j := range jobs {
		k, ok := s.kind(j.Kind)
		if !ok || k.Resume == nil {
			_ = j.Fail(ctx, "", errRestarted)
			continue
		}
		if err := k.Resume(ctx, j); err != nil {
			_ = j.Fail(ctx, accountlink.ReasonOf(err), "%s: %v", errRestarted, err)
		}
	}
	for _, k := range s.kinds {
		if k.Reconsider == nil {
			continue
		}
		failed, err := s.jobsIn(ctx, JobFailed, `kind = ? AND finished_at >= ?`, k.Name, s.now().Add(-jobKept).Unix())
		if err != nil {
			s.log.Warn("the hub link's failed jobs could not be read at start", "kind", k.Name, "err", err)
			continue
		}
		for _, j := range failed {
			if err := k.Reconsider(ctx, j); err != nil {
				s.log.Warn("a failed hub link job could not be looked at again", "command", j.ID, "err", err)
			}
		}
	}
}

// wireJob is one entry of the heartbeat's jobs key (7.7).
type wireJob struct {
	CommandID  string          `json:"commandId"`
	Kind       string          `json:"kind"`
	State      string          `json:"state"`
	StartedAt  int64           `json:"startedAt"`
	FinishedAt int64           `json:"finishedAt,omitempty"`
	Phase      string          `json:"phase,omitempty"`
	Error      string          `json:"error,omitempty"`
	Data       json.RawMessage `json:"data,omitempty"`
}

// jobsFor is the jobs key for link serverID: the jobs running now and those
// finished in the last 24 hours, newest first, at most 20. The running ones
// are chosen first, so a long job is never pushed out by newer ones of other
// kinds that have finished: the hub fails a job it stops seeing (7.8.3). Never
// nil.
func (s *Service) jobsFor(ctx context.Context, serverID string) ([]wireJob, error) {
	rows, err := s.st.DB.QueryContext(ctx,
		`SELECT command_id, kind, state, started_at, finished_at, phase, error, data FROM (
		   SELECT command_id, kind, state, started_at, COALESCE(finished_at, 0) AS finished_at, phase, error, data
		   FROM hub_link_jobs
		   WHERE server_id = ? AND NOT (kind = ? AND phase = ?) AND (state = 'running' OR finished_at >= ?)
		   ORDER BY state = 'running' DESC, started_at DESC, command_id DESC LIMIT ?)
		 ORDER BY started_at DESC, command_id DESC`, serverID, KindScriptRun, scriptReserved, s.now().Add(-jobKept).Unix(), maxJobsListed)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []wireJob{}
	for rows.Next() {
		var j wireJob
		var data string
		if err := rows.Scan(&j.CommandID, &j.Kind, &j.State, &j.StartedAt, &j.FinishedAt, &j.Phase, &j.Error, &data); err != nil {
			return nil, err
		}
		j.StartedAt = max(j.StartedAt, 1)
		if j.State == JobRunning {
			j.FinishedAt = 0
		} else {
			j.FinishedAt, j.Phase = max(j.FinishedAt, j.StartedAt), ""
		}
		if data != "" {
			j.Data = json.RawMessage(data)
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

// halveJobs is the jobs key's share of the size budget (7.8): a running job is
// never cut, since the hub waits on it; of the finished ones the newest half
// stays.
func halveJobs(v any) (any, int) {
	jobs := v.([]wireJob)
	finished := 0
	for _, j := range jobs {
		if j.State != JobRunning {
			finished++
		}
	}
	if finished == 0 {
		return jobs, 0
	}
	keep := finished / 2
	out := make([]wireJob, 0, len(jobs))
	seen := 0
	for _, j := range jobs {
		if j.State != JobRunning {
			seen++
			if seen > keep {
				continue
			}
		}
		out = append(out, j)
	}
	return out, finished - keep
}
