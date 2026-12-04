package api

import (
	"context"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
)

// A person's own run of the environment, ended, as the page would leave it.
func personRun(t *testing.T, s *Server, projectID, environmentID int64, op deploy.Operation, runtime string) {
	t.Helper()
	run, _, err := s.modules.deployRuns.Enqueue(t.Context(), deploy.RunRequest{
		ProjectID: projectID, EnvironmentID: environmentID, Operation: op, Trigger: deploy.TriggerManual,
		Actor: "admin", RequestDigest: "person-" + string(op), PlanRevision: 1, SlotClass: deploy.SlotHeavy,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec(`UPDATE deploy_runs SET state = 'succeeded' WHERE id = ?`, run.ID); err != nil {
		t.Fatal(err)
	}
	seedStoppable(t, s, environmentID, runtime)
}

// project.start starts an environment only while the hub's stop is still the
// last thing that happened to it: one a person started and stopped again
// since is theirs, and the undo leaves it stopped and forgets it.
func TestTheHubsStartLeavesAnEnvironmentAPersonRanSince(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	projectID, production := seedLiveImageDeployment(t, s, "x")
	seedStoppable(t, s, production, "live")
	h.restore.waitRun = func(_ context.Context, runID int64) (deploy.RunState, error) {
		endStop(t, s, runID, production)
		return deploy.RunSucceeded, nil
	}
	if out, err := h.StopProject(ctx, appsCommand("01JB0000000000000000000071"), "shop"); err != nil || out.Stopped != 1 {
		t.Fatalf("stop = %+v, %v", out, err)
	}
	personRun(t, s, projectID, production, deploy.OperationStart, "live")
	personRun(t, s, projectID, production, deploy.OperationStop, "stopped")

	started, err := h.StartProject(ctx, appsCommand("01JB0000000000000000000072"), "shop")
	if err != nil || started != 0 {
		t.Fatalf("start = %d, %v", started, err)
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_runs WHERE environment_id = ? AND operation = 'start' AND actor = 'hub:home'`, production); n != 0 {
		t.Fatalf("the hub started what a person stopped (%d start runs)", n)
	}
	memory, err := h.stoppedMemory(ctx)
	if err != nil || len(memory) != 0 {
		t.Fatalf("memory = %+v, %v", memory, err)
	}

	// A schedule's summary is not someone running it: the hub's start still
	// puts back what it stopped.
	seedStoppable(t, s, production, "live")
	if _, err := h.StopProject(ctx, appsCommand("01JB0000000000000000000073"), "shop"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec(`INSERT INTO deploy_runs(project_id, environment_id, started_at, status, state, operation, trigger, actor)
		VALUES(?, ?, 1, 'succeeded', 'succeeded', ?, 'schedule', 'scheduler:1')`, projectID, production, string(deploy.OperationScheduled)); err != nil {
		t.Fatal(err)
	}
	// Nor is a run that was queued and cancelled before a worker took it up:
	// nothing ran, and the app the hub stopped is still the hub's to start.
	if _, err := s.Store.DB.Exec(`INSERT INTO deploy_runs(project_id, environment_id, started_at, status, state, operation, trigger, actor)
		VALUES(?, ?, 1, 'cancelled', 'cancelled', 'deploy', 'push', 'webhook')`, projectID, production); err != nil {
		t.Fatal(err)
	}
	if started, err := h.StartProject(ctx, appsCommand("01JB0000000000000000000074"), "shop"); err != nil || started != 1 {
		t.Fatalf("start after a schedule's summary and a run that never began = %d, %v", started, err)
	}
}
