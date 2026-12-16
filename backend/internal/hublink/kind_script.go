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
	ctx, cancel := context.WithTimeout(l.ctx, ScriptDeadline)
	l.wg.Add(1)
	return ctx, func() { cancel(); l.wg.Done() }, nil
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

// A restart cannot discover the exit status of a transient service. Never
// rerun it. Keep the slot until systemd has stopped it or its own time
// limit and stop grace have passed, even if the manager is unreachable.
func (s *Service) interruptScript(ctx context.Context, j *Job) error {
	var unit ScriptUnit
	if ok, err := j.ResumeState(&unit); err != nil || !ok || s.scripts.Stop == nil {
		return finishScript(ctx, j, accountlink.ReasonUnsafe)
	}
	run, release, err := s.scriptRuns.acquire()
	if err != nil {
		return nil
	}
	safego.Once(s.log, "stop interrupted hub script", func() {
		defer release()
		if !s.scripts.Stop(unit) {
			remain := j.StartedAt.Add(ScriptDeadline + 10*time.Second).Sub(s.now())
			select {
			case <-run.Done():
				if !errors.Is(run.Err(), context.DeadlineExceeded) {
					return
				}
			case <-time.After(remain):
			}
		}
		if err := finishScript(run, j, accountlink.ReasonUnsafe); err != nil {
			s.log.Warn("could not settle an interrupted script", "command", j.ID, "err", err)
		}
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
	run, release, err := s.scriptRuns.acquire()
	if err != nil {
		return accountlink.Answer{}, err
	}
	var unit ScriptUnit
	rand.Read(unit[:])
	job, err := s.StartJob(ctx, c, "running", unit)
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
		release()
		reason := accountlink.ReasonOf(err)
		if reason == "" {
			reason = accountlink.ReasonNotSupported
			err = accountlink.FailWith(reason, "this server could not start the isolated script")
		}
		_ = finishScript(ctx, job, reason)
		return accountlink.Answer{}, err
	}
	// Once the process has started it belongs to the job, including if
	// releasing the read-only transaction was interrupted.
	safego.Once(s.log, "approved hub script", func() {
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
		if err := finishScript(run, job, reason); err != nil {
			s.log.Warn("could not finish a script job", "command", c.ID, "err", err)
		}
		if s.audit != nil {
			s.audit.Record(context.WithoutCancel(run), audit.Entry{
				Actor: c.Actor, Username: c.Actor, Method: "LINK", Action: "hub.script.finish", Target: ref.ID,
				Success: reason == "", Detail: audit.Detail(map[string]any{"command": c.ID, "revision": ref.Revision, "reason": reason}),
			})
		}
	})
	return JobStarted(""), nil
}

// A script failure carries no free-form error, including failures on restart.
func finishScript(ctx context.Context, j *Job, reason string) error {
	if reason == "" {
		return j.Succeed(ctx, nil)
	}
	raw, err := accountlink.EncodeData(map[string]any{"reason": reason}, maxJobData)
	if err != nil {
		return err
	}
	return j.finish(ctx, JobFailed, "", raw)
}
