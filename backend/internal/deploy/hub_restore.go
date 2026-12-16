package deploy

import (
	"context"
	"database/sql"
	"fmt"
)

// A recovery command authorizes exactly one first run. Only the local Hub
// restore handler sets this context. A matching name, actor, or user-chosen
// deployment idempotency key alone must never release the hold.
type restoreAdmissionKey struct{}
type restoreAdmission struct{ command, name string }

func WithHubRestore(ctx context.Context, command, name string) context.Context {
	return context.WithValue(ctx, restoreAdmissionKey{}, restoreAdmission{command, name})
}

func hubRestoreAdmission(ctx context.Context) (restoreAdmission, bool) {
	a, ok := ctx.Value(restoreAdmissionKey{}).(restoreAdmission)
	return a, ok
}

// Commit the reservation before exposing the new project to other callers.
func holdRestore(ctx context.Context, tx *sql.Tx, project, env int64, actor, name string) error {
	a, ok := hubRestoreAdmission(ctx)
	if !ok {
		return nil
	}
	if a.command == "" || a.name != name {
		return ErrRevisionConflict
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO deploy_restore_holds(project_id,environment_id,command_id,actor,name,variable_count)
		VALUES(?,?,?,?,?,(SELECT COUNT(*) FROM deploy_variable_revisions WHERE environment_id=?))`, project, env, a.command, actor, name, env)
	return err
}

// Removal and insertion of the pinned first run are in one transaction.
// Any failure leaves the project blocked. Source, build and runtime plan
// revisions are immutable. Variables have independent revision histories.
func admitRestore(ctx context.Context, tx *sql.Tx, req RunRequest) error {
	a, ok := hubRestoreAdmission(ctx)
	if !ok {
		return nil
	}
	if req.ExpectedPlanRevision != 1 || req.PlanRevision != 1 || req.Operation != OperationDeploy || req.Trigger != TriggerManual ||
		req.IdempotencyKey != "hub-"+a.command || req.RetryOfRunID != 0 || req.VariableSnapshotRunID != 0 {
		return ErrRevisionConflict
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM deploy_restore_holds AS h
		WHERE project_id=? AND environment_id=? AND command_id=? AND actor=? AND name=?
		AND EXISTS(SELECT 1 FROM hub_link_jobs WHERE command_id=h.command_id AND kind='project.restore' AND state='running')
		AND EXISTS(SELECT 1 FROM deploy_projects WHERE id=h.project_id AND name=h.name AND archived_at=0)
		AND EXISTS(SELECT 1 FROM deploy_environments WHERE id=h.environment_id AND project_id=h.project_id
			AND desired_revision=1 AND live_release_id=0 AND kind='production' AND archived_at=0)
		AND NOT EXISTS(SELECT 1 FROM deploy_runs WHERE project_id=h.project_id)
		AND variable_count=(SELECT COUNT(*) FROM deploy_variable_revisions WHERE environment_id=h.environment_id)
		AND NOT EXISTS(SELECT 1 FROM deploy_variable_revisions WHERE environment_id=h.environment_id AND (revision<>1 OR active<>1))`,
		req.ProjectID, req.EnvironmentID, a.command, req.Actor, a.name)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return fmt.Errorf("%w: verified recovery no longer owns this deployment", ErrRevisionConflict)
	}
	return nil
}
