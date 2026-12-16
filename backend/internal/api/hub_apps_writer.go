package api

import (
	"context"
	"errors"
	"time"
)

var errWriterUnavailable = errors.New("the source cannot confirm a healthy production container")

// ConfirmInventoryWriter is used only for the signed, post-restore source
// observation. The ordinary inventory reports deployment state. A persisted
// live release alone cannot rule out a stopped or still-paused container.
func (h *hubApps) ConfirmInventoryWriter(ctx context.Context, project, environment string) error {
	if h == nil || h.s == nil || h.s.modules.docker == nil || project == "" || environment == "" {
		return errWriterUnavailable
	}
	type writer struct {
		environment, release int64
		container            string
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	current := func() (writer, error) {
		var w writer
		err := h.s.Store.DB.QueryRowContext(ctx, `SELECT e.id, r.release_id, r.runtime_id
   FROM deploy_projects p JOIN deploy_environments e ON e.project_id=p.id
   JOIN deploy_release_runtimes r ON r.environment_id=e.id AND r.release_id=e.live_release_id
   WHERE p.name=? AND e.name=? AND e.kind='production' AND p.archived_at=0 AND e.archived_at=0
     AND r.kind='container' AND r.state='live'`, project, environment).Scan(&w.environment, &w.release, &w.container)
		return w, err
	}
	before, err := current()
	if err != nil || !h.s.modules.docker.HealthyReleaseWriter(ctx, before.container, before.environment, before.release) {
		return errWriterUnavailable
	}
	// Deployment may have changed during the engine call.
	if after, err := current(); err != nil || after != before {
		return errWriterUnavailable
	}
	return nil
}
