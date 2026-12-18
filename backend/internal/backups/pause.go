package backups

import (
	"context"
	"errors"
	"fmt"
	"io"
	"time"
)

// PauseTarget describes one lifetime of one container. A name can move to
// another ID, and a restart can give the same ID a different writer.
type PauseTarget struct {
	ID, StartedAt   string
	Running, Paused bool
}

// Only inspection accepts a job's name or short ID. Neither mutation may
// resolve that reference again.
type ContainerPauser interface {
	InspectForPause(ctx context.Context, ref string) (PauseTarget, error)
	PauseContainer(ctx context.Context, id, started string) (time.Time, error)
	WatchPause(id string, confirmed time.Time) PauseWatch
	UnpauseContainer(ctx context.Context, id string, confirmed time.Time, watch PauseWatch) error
	RecordContainerAction(ctx context.Context, runID int64, id, action string, err error)
}

// PauseWatch is scoped to a live capture. Restart recovery has only the
// durable event recorded when Docker acknowledged the pause.
type PauseWatch interface {
	Unchanged(context.Context) (bool, error)
	Close()
}

func (r *Runner) WithContainerPauser(pauser ContainerPauser) *Runner {
	r.pauser = pauser
	return r
}

var ErrPauseUnavailable = errors.New("Docker is unavailable, so the containers this job pauses cannot be paused")
var ErrOwnContainer = errors.New("it is one of the dashboard's own containers")
var ErrContainerGone = errors.New("Docker has no container of that name")
var ErrAlreadyPaused = errors.New("the container is already paused")
var ErrContainerStopped = errors.New("the container is not running")
var ErrPauseChanged = errors.New("the container's pause changed after the backup paused it")

type containerPause struct {
	runID             int64
	id, name, started string
	// Zero is an intent, never authority to resume. Docker might have
	// rejected the request because somebody paused the container first.
	confirmed int64
	watch     PauseWatch
}

// withPausedContainers installs cleanup before each mutation, including the
// first. A failure or panic on the next pause must unwind earlier ones too.
// Return to capture only after the last resume, before publication or upload.
func (r *Runner) withPausedContainers(ctx context.Context, runID int64, names []string, manifest *Manifest, log io.Writer, walk func() error) (err error) {
	if len(names) == 0 {
		return walk()
	}
	if r.pauser == nil {
		return ErrPauseUnavailable
	}
	r.mu.Lock()
	r.capturing[runID] = true
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		delete(r.capturing, runID)
		r.mu.Unlock()
	}()
	seen := make(map[string]bool)
	for _, name := range names {
		if err := ctx.Err(); err != nil {
			return err
		}
		target, inspectErr := r.pauser.InspectForPause(ctx, name)
		if inspectErr != nil {
			if logSkippedPause(log, name, inspectErr) {
				continue
			}
			return fmt.Errorf("inspect %s before pause: %w", name, inspectErr)
		}
		if seen[target.ID] {
			continue
		}
		seen[target.ID] = true
		if !target.Running && !target.Paused {
			fmt.Fprintf(log, "%s needs no pause: not running\n", name)
			continue
		}
		if target.ID == "" || target.StartedAt == "" {
			return fmt.Errorf("Docker did not identify the running container %s", name)
		}
		p := containerPause{runID: runID, id: target.ID, name: name, started: target.StartedAt}
		if err := r.reservePause(ctx, p); err != nil {
			return fmt.Errorf("pause %s: %w", name, err)
		}
		// Once a request might have reached Docker, even a panic needs
		// inspection. No skipped target may leave a claim during the walk.
		released := false
		defer func() {
			if released {
				return
			}
			if p.watch != nil {
				defer p.watch.Close()
			}
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
			defer cancel()
			note, resumeErr := r.resumeContainer(cleanup, p, true)
			fmt.Fprintln(log, note)
			err = errors.Join(err, resumeErr)
		}()

		if pauseErr := r.takePause(ctx, &p, target.Paused); pauseErr != nil {
			if !logSkippedPause(log, name, pauseErr) {
				return fmt.Errorf("pause %s: %w", name, pauseErr)
			}
			released = true
			returnCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			err := r.forgetPause(returnCtx, p)
			cancel()
			if err != nil {
				return fmt.Errorf("release reservation for %s: %w", name, err)
			}
			continue
		}
		p.watch = r.pauser.WatchPause(p.id, time.Unix(0, p.confirmed))
		manifest.PausedContainers = append(manifest.PausedContainers, name)
		fmt.Fprintf(log, "paused %s for the archive step (%s)\n", name, p.id)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return walk()
}

// A competing job must see an outstanding pause even when its first inspect
// reported "already paused". The primary key also excludes failed cleanups.
func (r *Runner) reservePause(ctx context.Context, p containerPause) error {
	res, err := r.store.st.DB.ExecContext(ctx, `INSERT INTO backup_container_pauses
		(container_id,run_id,name,started_at) VALUES(?,?,?,?) ON CONFLICT(container_id) DO NOTHING`,
		p.id, p.runID, p.name, p.started)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return fmt.Errorf("another backup still holds container %s for capture or recovery, retry after it finishes", p.id)
	}
	return nil
}

func (r *Runner) takePause(ctx context.Context, p *containerPause, alreadyPaused bool) error {
	if alreadyPaused {
		// Another job could have finished between inspection and our
		// reservation. Never rely on its now-expired pause.
		current, err := r.pauser.InspectForPause(ctx, p.id)
		if err != nil {
			return err
		}
		if current.ID != p.id || current.StartedAt != p.started || !current.Paused {
			return fmt.Errorf("the pause of %s ended before capture, retry the backup", p.name)
		}
		return ErrAlreadyPaused
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Once sent, cancelling the HTTP request cannot cancel Docker's pause.
	// Give it time to answer, and record a success even if the run timed out.
	pauseCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	event, err := r.pauser.PauseContainer(pauseCtx, p.id, p.started)
	defer r.pauser.RecordContainerAction(ctx, p.runID, p.id, "pause", err)
	if err != nil {
		return err
	}
	current, err := r.pauser.InspectForPause(pauseCtx, p.id)
	if err != nil {
		return fmt.Errorf("inspect paused container: %v", err)
	}
	if current.ID != p.id || current.StartedAt != p.started || !current.Paused || event.IsZero() {
		return errors.New("container changed during pause, cannot confirm ownership")
	}
	// Keep the in-memory proof even if SQLite fails. The deferred resume
	// still owns this pause and no archive may begin without durable proof.
	p.confirmed = event.UnixNano()
	writeCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer stop()
	res, err := r.store.st.DB.ExecContext(writeCtx, `UPDATE backup_container_pauses SET confirmed_ns=?
		WHERE container_id=? AND run_id=?`, p.confirmed, p.id, p.runID)
	if err != nil {
		return fmt.Errorf("record Docker's pause: %w", err)
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return errors.New("the backup's pause reservation was lost")
	}
	return nil
}

func logSkippedPause(log io.Writer, name string, err error) bool {
	switch {
	case errors.Is(err, ErrOwnContainer):
		fmt.Fprintf(log, "left %s running: it is one of the dashboard's own containers\n", name)
	case errors.Is(err, ErrContainerGone):
		fmt.Fprintf(log, "left %s out of the pause: Docker has no container of that name\n", name)
	case errors.Is(err, ErrAlreadyPaused):
		fmt.Fprintf(log, "%s needs no pause: already paused\n", name)
	case errors.Is(err, ErrContainerStopped):
		fmt.Fprintf(log, "%s needs no pause: not running\n", name)
	default:
		return false
	}
	return true
}
