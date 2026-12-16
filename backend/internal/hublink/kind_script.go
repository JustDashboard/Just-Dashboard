package hublink

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// A script outlives the command acknowledgement but not a clean shutdown.
// Stop waits for the connector first, so no new command can add a job
// between cancelling its children and waiting for them.
type scriptLifetime struct {
	mu     sync.Mutex
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

func (l *scriptLifetime) begin(parent context.Context) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.cancel == nil {
		l.ctx, l.cancel = context.WithCancel(parent)
	}
}

func (l *scriptLifetime) stop() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.cancel != nil {
		l.cancel()
		l.wg.Wait()
		l.ctx, l.cancel = nil, nil
	}
}

func (l *scriptLifetime) acquire() (context.Context, context.CancelFunc, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.ctx == nil || l.ctx.Err() != nil {
		return nil, nil, accountlink.RefuseWith(accountlink.ReasonBusy, "the server is stopping")
	}
	l.wg.Add(1)
	return l.ctx, l.wg.Done, nil
}

func (s *Service) scriptKinds() []Kind {
	if s.scripts == nil {
		return nil
	}
	return []Kind{{
		Kind: accountlink.Kind{
			Name: KindScriptRun, Scope: accountlink.ScopeMaintain, Capability: KindScriptRun,
			Parse: parseScriptRef, Run: s.runScript,
			Target: func(v any) string { r := v.(ScriptRef); return r.ID + "@" + r.Revision },
		},
		Resume: s.interruptScript,
	}}
}

// Reserve the durable slot before the final approval check, without
// announcing a job to the Hub until the launcher has started.
const scriptReserved = "reserved"

type scriptResume struct {
	Unit  ScriptUnit
	Actor string
	Ref   ScriptRef
}

// Losing systemd-run does not imply that the service has stopped. Check
// the exact unit, even on a non-zero exit. The cleanup uses the connector
// lifetime, independent of the script deadline. Shutdown leaves the durable
// slot for startup recovery if the manager could not confirm the stop.
func (s *Service) stopScript(ctx context.Context, unit ScriptUnit) bool {
	// The reservation precedes unit activation. Its age cannot tell us
	// whether systemd's runtime limit has actually elapsed.
	for {
		if s.scripts.Stop != nil && s.scripts.Stop(unit) {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(5 * time.Second):
		}
	}
}

// A crash can leave a reservation before the launcher even started.
// Only an accepted job may acquire a terminal state in the heartbeat.
func (s *Service) dropScriptReservation(ctx context.Context, id string) (bool, error) {
	result, err := s.st.DB.ExecContext(context.WithoutCancel(ctx),
		`DELETE FROM hub_link_jobs WHERE command_id = ? AND kind = ? AND state = 'running' AND phase = ?`,
		id, KindScriptRun, scriptReserved)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

// A restart cannot recover the exit status. Stop the original service
// without replaying it and use the same completion audit as a live job.
func (s *Service) interruptScript(ctx context.Context, j *Job) error {
	var saved scriptResume
	if ok, err := j.ResumeState(&saved); err != nil || !ok || !saved.Ref.Valid() {
		// An unreadable record cannot safely identify a unit to stop.
		s.log.Error("cannot identify interrupted hub script", "command", j.ID)
		return nil
	}
	life, release, err := s.scriptRuns.acquire()
	if err != nil {
		return nil
	}
	safego.Once(s.log, "stop interrupted hub script", func() {
		defer release()
		if !s.stopScript(life, saved.Unit) {
			return
		}
		dropped, err := s.dropScriptReservation(life, j.ID)
		if err != nil {
			s.log.Warn("could not resolve interrupted script", "command", j.ID, "err", err)
			return
		}
		if dropped {
			s.auditScriptFinish(life, j, saved, accountlink.ReasonUnsafe)
			return
		}
		s.finishScript(life, j, saved, accountlink.ReasonUnsafe)
	})
	return nil
}

func parseScriptRef(args map[string]any) (any, error) {
	id, _ := args["id"].(string)
	rev, _ := args["revision"].(string)
	ref := ScriptRef{ID: id, Revision: rev}
	if len(args) != 2 || !ref.Valid() {
		return nil, errors.New("expected an approved script id and revision")
	}
	return ref, nil
}

func (s *Service) approvedSource(ctx context.Context, q querier, serverID string, ref ScriptRef) (string, error) {
	grants, err := s.scriptGrants(ctx, q, serverID)
	if err != nil {
		return "", accountlink.RefuseWith(accountlink.ReasonCapabilityOff, "script runs are disabled on this link")
	}
	grant := grants[KindScriptRun]
	if pin := grant.Scripts[ref.ID]; pin.Approved && pin.Revision == ref.Revision {
		items, err := s.reviewScripts(grant)
		if err == nil {
			for _, r := range items {
				if r.Approved && r.ScriptRef == ref {
					return r.Source, nil
				}
			}
		}
	}
	return "", accountlink.RefuseWith(accountlink.ReasonNotFound, "this revision is not approved")
}

func (s *Service) runScript(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
	ref := v.(ScriptRef)
	if _, err := s.approvedSource(ctx, s.st.DB, c.ServerID, ref); err != nil {
		return accountlink.Answer{}, err
	}
	if err := s.scripts.Spend(c); err != nil {
		return accountlink.Answer{}, accountlink.FailWith(accountlink.ReasonBudget, "the script run budget is spent")
	}
	life, release, err := s.scriptRuns.acquire()
	if err != nil {
		return accountlink.Answer{}, err
	}
	var unit ScriptUnit
	rand.Read(unit[:])
	saved := scriptResume{Unit: unit, Actor: c.Actor, Ref: ref}
	job, err := s.StartJob(ctx, c, scriptReserved, saved)
	if err != nil {
		release()
		if accountlink.ReasonOf(err) == accountlink.ReasonBusy {
			return accountlink.Answer{}, err
		}
		return accountlink.Answer{}, accountlink.FailWith(accountlink.ReasonUnsafe, "could not record a script job")
	}
	// The durable job claims the one slot. Check approval again after that
	// claim, under the same write lock as revoke, change of scope and unlink,
	// and start with those exact bytes before releasing the lock.
	run, cancel := context.WithTimeout(life, ScriptDeadline)
	var wait func() error
	err = s.writeTx(ctx, func(tx *sql.Tx) error {
		source, err := s.approvedSource(ctx, tx, c.ServerID, ref)
		if err != nil {
			return err
		}
		if ctx.Err() != nil || run.Err() != nil {
			return context.Canceled
		}
		wait, err = s.scripts.Launch(run, unit, source)
		return err
	})
	if wait == nil {
		cancel()
		release()
		reason := accountlink.ReasonOf(err)
		if reason == "" {
			reason = accountlink.ReasonNotSupported
			err = accountlink.FailWith(reason, "this server could not start the isolated script")
		}
		if _, dropErr := s.dropScriptReservation(ctx, job.ID); dropErr != nil {
			s.log.Warn("could not clear unstarted script", "command", job.ID, "err", dropErr)
		}
		return accountlink.Answer{}, err
	}
	// Once the process has started it belongs to the job, including if
	// releasing the read-only transaction was interrupted.
	if err := job.Phase(context.WithoutCancel(ctx), "running"); err != nil {
		s.log.Warn("could not publish script start", "command", job.ID, "err", err)
	}
	safego.Once(s.log, "approved hub script", func() {
		defer cancel()
		defer release()
		err := safego.Try(s.log, "wait for approved script", wait)
		reason := ""
		switch {
		case errors.Is(run.Err(), context.DeadlineExceeded):
			reason = accountlink.ReasonBudget
		case run.Err() != nil:
			reason = accountlink.ReasonUnsafe
		case err != nil:
			reason = accountlink.ReasonInvalid
		}
		if reason != "" && !s.stopScript(life, saved.Unit) {
			return
		}
		s.finishScript(life, job, saved, reason)
	})
	return JobStarted(""), nil
}

func (s *Service) finishScript(ctx context.Context, job *Job, saved scriptResume, reason string) {
	if err := recordScriptResult(ctx, job, reason); err != nil {
		s.log.Warn("could not finish a script job", "command", job.ID, "err", err)
	}
	s.auditScriptFinish(ctx, job, saved, reason)
}

func (s *Service) auditScriptFinish(ctx context.Context, job *Job, saved scriptResume, reason string) {
	if s.audit != nil {
		s.audit.Record(context.WithoutCancel(ctx), audit.Entry{
			Actor: saved.Actor, Username: saved.Actor, Method: "LINK", Action: "hub.script.finish", Target: saved.Ref.ID,
			Success: reason == "", Detail: audit.Detail(map[string]any{"command": job.ID, "revision": saved.Ref.Revision, "reason": reason}),
		})
	}
}

// A script failure carries no free-form error, including failures on restart.
func recordScriptResult(ctx context.Context, j *Job, reason string) error {
	if reason == "" {
		return j.Succeed(ctx, nil)
	}
	raw, err := accountlink.EncodeData(map[string]any{"reason": reason}, maxJobData)
	if err != nil {
		return err
	}
	return j.finish(ctx, JobFailed, "", raw)
}
