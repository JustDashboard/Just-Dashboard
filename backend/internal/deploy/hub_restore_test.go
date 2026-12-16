package deploy

import (
	"context"
	"errors"
	"testing"
)

func TestVerifiedRestoreAdmissionRequiresTheOriginalCommit(t *testing.T) {
	f := newOrchestrationFixture(t)
	db := f.store.DB
	env := f.addEnvironment(t, "production", EnvironmentProduction)
	ctx := WithHubRestore(t.Context(), "abc", "orch-test")
	if _, err := db.ExecContext(ctx, `INSERT INTO hub_link_jobs(command_id,kind,server_id,state,started_at)
		VALUES('abc','project.restore','keeper','running',1)`); err != nil {
		t.Fatal(err)
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := holdRestore(ctx, tx, f.projectID, env, "hub:home", "orch-test"); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	req := RunRequest{
		ProjectID: f.projectID, EnvironmentID: env, Actor: "hub:home",
		Operation: OperationDeploy, Trigger: TriggerManual, RequestDigest: "digest",
		IdempotencyKey: "hub-abc", PlanRevision: 1, ExpectedPlanRevision: 1, SlotClass: SlotHeavy,
	}
	refuse := func(ctx context.Context, r RunRequest) {
		t.Helper()
		if run, created, err := f.runs.Enqueue(ctx, r); !errors.Is(err, ErrRevisionConflict) || run != nil || created {
			t.Fatalf("admitted a different request: run=%v created=%v err=%v", run, created, err)
		}
	}
	refuse(t.Context(), req)
	changed := req
	changed.ExpectedPlanRevision = 0
	refuse(ctx, changed)
	changed = req
	changed.Actor = "admin"
	refuse(ctx, changed)
	refuse(WithHubRestore(t.Context(), "abc", "renamed"), req)
	changed = req
	changed.IdempotencyKey = "hub-other"
	refuse(WithHubRestore(t.Context(), "other", "orch-test"), changed)
	// Changing a variable does not increment desired_revision.
	if _, err := db.ExecContext(ctx, `INSERT INTO deploy_variable_revisions(environment_id,key,revision,value_enc,created_at)
		VALUES(?,'CONFIG',1,'sealed',1)`, env); err != nil {
		t.Fatal(err)
	}
	refuse(ctx, req)
	var n int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM deploy_restore_holds").Scan(&n); err != nil || n != 1 {
		t.Fatalf("reservation lost: %d %v", n, err)
	}
}
