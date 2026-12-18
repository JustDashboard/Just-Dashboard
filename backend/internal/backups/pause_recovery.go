package backups

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

func (r *Runner) forgetPause(ctx context.Context, p containerPause) error {
	_, err := r.store.st.DB.ExecContext(ctx, `DELETE FROM backup_container_pauses WHERE container_id=? AND run_id=?`, p.id, p.runID)
	return err
}

// Both the worker and restart recovery use the same identity check. A fault
// in one Docker call must not cut short cleanup of the remaining containers.
func (r *Runner) resumeContainer(ctx context.Context, p containerPause, capturing bool) (string, error) {
	var note string
	resumed := false
	err := safego.Try(r.log, "backup container resume", func() error {
		if r.pauser == nil {
			return ErrPauseUnavailable
		}
		current, err := r.pauser.InspectForPause(ctx, p.id)
		switch {
		case errors.Is(err, ErrContainerGone):
			note = "the container no longer exists"
		case err != nil:
			return err
		case !current.Paused:
			note = "the container is no longer paused"
		case p.confirmed == 0:
			return errors.New("Docker's pause was not confirmed. Check who paused this container and resume it manually only if appropriate")
		case current.ID != p.id || current.StartedAt != p.started:
			note = "the original container is no longer running"
		default:
			err := r.pauser.UnpauseContainer(ctx, p.id, time.Unix(0, p.confirmed), p.watch)
			r.pauser.RecordContainerAction(ctx, p.runID, p.id, "unpause", err)
			switch {
			case errors.Is(err, ErrPauseChanged):
				note = "the original pause ended, leaving the newer pause alone"
			case err != nil:
				return err
			default:
				resumed = true
				note = "resumed " + p.name
			}
		}
		return r.forgetPause(ctx, p)
	})
	// The pause itself may have aged out during a long walk. A failed
	// unpause still leaves its last verified checkpoint for the next retry.
	// The sampler stops with capture. A retry must prove overlap again.
	if p.watch != nil {
		r.mu.Lock()
		if err != nil {
			r.pauseRetries[p.id] = p
		} else if r.pauseRetries[p.id].runID == p.runID {
			delete(r.pauseRetries, p.id)
		}
		r.mu.Unlock()
	}
	if err != nil {
		err = fmt.Errorf("could not finish resuming %s (%s) for backup run %d: %w. The dashboard will check again", p.name, p.id, p.runID, err)
		return "WARNING: " + err.Error(), err
	}
	if capturing && p.confirmed != 0 && !resumed {
		// It was no longer quiet for the whole walk. The reservation is
		// settled, but the archive cannot be published as consistent.
		err = fmt.Errorf("lost the pause of %s during capture: %s", p.name, note)
	}
	return fmt.Sprintf("%s (%s) — %s", p.name, p.id, note), err
}

// RetryContainerResumes keeps a transient Docker outage from stranding a
// writer until the next dashboard restart. A failed backup stays failed.
func (r *Runner) RetryContainerResumes(ctx context.Context) {
	passes := safego.NewPasses(r.log, "backup container recovery")
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			passes.Report(ctx, r.recoverPauses(ctx))
		}
	}
}

// Only the run taking a snapshot owns its reservations. A newer run of
// that job might be waiting for an older run to resume a database writer.
func (r *Runner) pendingPauses(ctx context.Context) ([]containerPause, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	rows, err := r.store.st.DB.QueryContext(ctx, `SELECT run_id,container_id,name,started_at,confirmed_ns
		FROM backup_container_pauses ORDER BY run_id,container_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var pending []containerPause
	for rows.Next() {
		var p containerPause
		if err := rows.Scan(&p.runID, &p.id, &p.name, &p.started, &p.confirmed); err != nil {
			return nil, err
		}
		if !r.capturing[p.runID] {
			if prior, ok := r.pauseRetries[p.id]; ok && prior.runID == p.runID &&
				prior.confirmed == p.confirmed && prior.started == p.started {
				p.watch = prior.watch
			}
			pending = append(pending, p)
		}
	}
	return pending, rows.Err()
}

func (r *Runner) recoverPauses(ctx context.Context) error {
	r.pauseRecoveryMu.Lock()
	defer r.pauseRecoveryMu.Unlock()
	pending, err := r.pendingPauses(ctx)
	if err != nil {
		return err
	}
	var failures []error
	for _, p := range pending {
		if ctx.Err() != nil {
			failures = append(failures, ctx.Err())
			break
		}
		attempt, cancel := context.WithTimeout(ctx, 10*time.Second)
		note, err := r.resumeContainer(attempt, p, false)
		cancel()
		if err != nil {
			failures = append(failures, err)
		} else {
			r.log.Info("backup container recovery", "run", p.runID, "result", note)
		}
		// Keep the reason visible on the run without crowding out the
		// original failure every minute Docker is unavailable.
		if err := r.markInterrupted(ctx, p.runID, ""); err != nil {
			failures = append(failures, err)
		}
		line := "\nContainer recovery: " + note + "\n"
		if _, err := r.store.st.DB.ExecContext(ctx, `UPDATE backup_runs SET log=substr(log || ?, -16000)
			WHERE id=? AND instr(log,?)=0`, line, p.runID, line); err != nil {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}
