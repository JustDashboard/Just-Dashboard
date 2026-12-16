package api

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

func TestRecoveryRollbackCannotResumeVerifiedWork(t *testing.T) {
	// The 0.9.23 restore handler checks these fields and ignores new ones.
	type legacyResume struct {
		Project     string `json:"project"`
		KeyImported bool   `json:"keyImported"`
		Imported    bool   `json:"imported"`
		Defined     bool   `json:"defined"`
		Restored    bool   `json:"restored"`
		ProjectID   int64  `json:"projectId"`
	}
	for _, drill := range []bool{true, false} {
		st := hubRestoreResume{Project: "shop", Sender: restoreSender, Exact: &hublink.MoveArchive{Project: "shop"}, Drill: drill}
		for step := 0; step < 5; step++ {
			st.KeyImported, st.Imported = step >= 1, step >= 2
			st.Promoting, st.Defined, st.Restored = !drill && step >= 3, !drill && step >= 3, !drill && step >= 4
			if st.Defined {
				st.ProjectID = 9
			}
			raw, err := json.Marshal(st)
			if err != nil {
				t.Fatal(err)
			}
			var old legacyResume
			if err := json.Unmarshal(raw, &old); err != nil || old != (legacyResume{}) {
				t.Fatalf("legacy reader saw verified restore fields at step %d: %+v %v", step, old, err)
			}
			var current hubRestoreResume
			if err := json.Unmarshal(raw, &current); err != nil || current.Project != st.Project || current.Exact == nil || *current.Exact != *st.Exact || current.Drill != drill || current.Imported != st.Imported || current.Promoting != st.Promoting {
				t.Fatalf("lost verified state at step %d: %v", step, err)
			}
		}
	}
	original := hubRestoreResume{Project: "shop", Sender: restoreSender, KeyImported: true, Imported: true, NotBefore: 42}
	raw, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	var old legacyResume
	if err = json.Unmarshal(raw, &old); err != nil || old.Project != "shop" || !old.KeyImported || !old.Imported {
		t.Fatalf("supervised restore no longer readable by older dashboards: %+v %v", old, err)
	}
	var current hubRestoreResume
	if err := json.Unmarshal(raw, &current); err != nil || current.Project != "shop" || current.NotBefore != 42 || current.Exact != nil {
		t.Fatalf("supervised checkpoint cannot resume: %+v %v", current, err)
	}
	for _, raw := range []string{
		`{"verifiedRestoreV1":{"project":"shop","keyImported":true}}`,
		`{"verifiedRestoreV1":null,"project":"shop","notBefore":42}`,
		`{"project":"shop","exact":{},"drill":true}`,
	} {
		if err := json.Unmarshal([]byte(raw), &current); err == nil {
			t.Fatal("accepted invalid checkpoint", raw)
		}
	}
}

// Stand in for the deployment worker. Queue admission, the committed plan
// and the live release read by the recovery handler use the real stores.
func (m *moveBench) activateTestRelease(ctx context.Context, runID int64) (deploy.RunState, error) {
	db := m.target.Store.DB
	result, err := db.ExecContext(ctx, `INSERT INTO deploy_releases(project_id, environment_id, release_number, run_id, state, plan_revision,created_at)
		SELECT project_id, environment_id, 1, id, 'live', plan_revision, started_at FROM deploy_runs WHERE id=?`, runID)
	if err != nil {
		return "", err
	}
	id, err := result.LastInsertId()
	if err != nil {
		return "", err
	}
	_, err = db.ExecContext(ctx, `UPDATE deploy_environments SET live_release_id=? WHERE id=(SELECT environment_id FROM deploy_runs WHERE id=?)`, id, runID)
	return deploy.RunSucceeded, err
}

type blockedRecoveryVolumes struct {
	restoreVolumes
	entered, release chan struct{}
}

func (v *blockedRecoveryVolumes) CreateVolume(ctx context.Context, name string, labels map[string]string) (string, error) {
	mount, err := v.restoreVolumes.CreateVolume(ctx, name, labels)
	if err != nil {
		return "", err
	}
	close(v.entered)
	select {
	case <-v.release:
		return mount, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

func TestVerifiedPromotionOwnsFirstRunThroughExtraction(t *testing.T) {
	m := newMoveBench(t)
	m.argsExact.Drill = false
	c := restoreCommand(4, hublink.KindProjectRestore, restoreTarget)
	ctx, db := t.Context(), m.target.Store.DB
	volumes := &blockedRecoveryVolumes{m.h.restore.volumes, make(chan struct{}), make(chan struct{})}
	m.h.restore.volumes = volumes
	resume := sync.OnceFunc(func() { close(volumes.release) })
	defer resume()
	if err := m.h.StartRestore(ctx, c, m.argsExact); err != nil {
		t.Fatal(err)
	}
	select {
	case <-volumes.entered:
	case <-m.done:
		state, why, _ := jobRow(t, db, c.ID)
		t.Fatalf("ended before extraction: %s %s", state, why)
	case <-time.After(60 * time.Second):
		t.Fatal("never reached extraction")
	}
	var projectID, envID int64
	if err := db.QueryRowContext(ctx, "SELECT project_id, environment_id FROM deploy_restore_holds WHERE command_id=?", c.ID).Scan(&projectID, &envID); err != nil {
		t.Fatal(err)
	}
	project, err := m.target.modules.deployStore.Get(ctx, projectID)
	if err != nil {
		t.Fatal(err)
	}
	// Even an identical idempotency key and actor cannot authorize the run.
	if _, err := m.target.enqueueNormalizedDeploymentAtSource(ctx, project, envID, deploy.OperationDeploy, 0, deploy.TriggerManual, c.Actor, "hub-"+c.ID, nil, "", "", 1); err == nil || !strings.Contains(err.Error(), "awaits verified volume recovery") {
		t.Fatalf("local deployment during extraction: %v", err)
	}
	for _, stmt := range []string{
		"INSERT INTO deploy_runs(project_id,started_at,status) VALUES(?,1,'running')",
		"UPDATE deploy_environments SET desired_revision=2 WHERE project_id=?",
		"UPDATE deploy_projects SET name='replacement' WHERE id=?",
		"DELETE FROM deploy_projects WHERE id=?",
	} {
		if _, err := db.ExecContext(ctx, stmt, projectID); err == nil || !strings.Contains(err.Error(), "verified volume recovery") {
			t.Fatalf("expected recovery hold for %q: %v", stmt, err)
		}
	}
	resume()
	m.wait(t)
	state, why, data := jobRow(t, db, c.ID)
	if state != "succeeded" || data["state"] != "deployed" {
		t.Fatalf("owner failed: %s %q %+v", state, why, data)
	}
	var holds, runs, revision int
	if err := db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM deploy_restore_holds), COUNT(*), MAX(plan_revision)
		FROM deploy_runs WHERE project_id=? AND environment_id=? AND idempotency_key=?`, projectID, envID, "hub-"+c.ID).Scan(&holds, &runs, &revision); err != nil || holds != 0 || runs != 1 || revision != 1 {
		t.Fatalf("holds=%d runs=%d revision=%d err=%v", holds, runs, revision, err)
	}
}

func TestVerifiedPromotionFailedEnqueueKeepsHold(t *testing.T) {
	m := newMoveBench(t)
	m.argsExact.Drill = false
	c := restoreCommand(4, hublink.KindProjectRestore, restoreTarget)
	ctx, db := t.Context(), m.target.Store.DB
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER test_refuse BEFORE INSERT ON deploy_runs BEGIN SELECT RAISE(ABORT,'test refusal'); END;`); err != nil {
		t.Fatal(err)
	}
	if err := m.h.StartRestore(ctx, c, m.argsExact); err != nil {
		t.Fatal(err)
	}
	m.wait(t)
	state, why, data := jobRow(t, db, c.ID)
	if state != "failed" || data["recovery"] != nil || len(m.volumes.created) != 1 {
		t.Fatalf("expected failed enqueue: %s %q %+v", state, why, data)
	}
	if _, err := db.ExecContext(ctx, "DROP TRIGGER test_refuse"); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := db.QueryRowContext(ctx, "SELECT project_id FROM deploy_restore_holds WHERE command_id=?", c.ID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "INSERT INTO deploy_runs(project_id,started_at,status) VALUES(?,1,'running')", id); err == nil || !strings.Contains(err.Error(), "verified volume recovery") {
		t.Fatalf("a legacy writer could deploy after failure: %v", err)
	}
	// The sender now has a newer backup. A supervised retry cannot treat
	// the lack of a run as permission to empty the held permanent volume.
	name := m.volumes.created[0]
	file := filepath.Join(m.volumes.dir(name), "PG_VERSION")
	if err := os.WriteFile(filepath.Join(m.source, "PG_VERSION"), []byte("18\n"), 0600); err != nil {
		t.Fatal(err)
	}
	m.notBefore = time.Now().Unix() + 1
	time.Sleep(time.Until(time.Unix(m.notBefore, 0)))
	m.backup(t)
	supervised := m.args()
	supervised.Template = m.argsExact.Template
	retry := restoreCommand(5, hublink.KindProjectRestore, restoreTarget)
	err := m.h.StartRestore(ctx, retry, supervised)
	if err == nil {
		m.wait(t)
	}
	if got, e := os.ReadFile(file); e != nil || string(got) != "17\n" {
		t.Fatalf("supervised retry overwrote the reserved copy: %q %v", got, e)
	}
	if accountlink.ReasonOf(err) != accountlink.ReasonUnsafe || countRows(t, m.target, "SELECT COUNT(*) FROM hub_link_jobs WHERE command_id=?", retry.ID) != 0 {
		t.Fatalf("supervised retry started work: %v", err)
	}
	// Older readers know only the supervised owner label.
	if m.volumes.labels[name][restoreLabelFor] == restoreOwner(id, "") {
		t.Fatal("a downgraded Dashboard would empty the verified volume")
	}
	var raw string
	if err := db.QueryRowContext(ctx, "SELECT resume FROM hub_link_jobs WHERE command_id=?", c.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var checkpoint hubRestoreResume
	if err := json.Unmarshal([]byte(raw), &checkpoint); err != nil || checkpoint.ProjectID != id {
		t.Fatalf("missing verified checkpoint: %v", err)
	}
	checkpoint.Exact, checkpoint.Promoting, checkpoint.Restored, checkpoint.NotBefore = nil, false, false, supervised.NotBefore
	// The write guard must work even with an older project owner label.
	m.volumes.labels[name][restoreLabelFor] = restoreOwner(id, "")
	if allowed, err := m.h.mayRewrite(ctx, &checkpoint); allowed || accountlink.ReasonOf(err) != accountlink.ReasonUnsafe {
		t.Fatalf("held volume can be rewritten: allowed=%v err=%v", allowed, err)
	}
	for index, defined := range []bool{true, false} {
		if !defined {
			checkpoint.Defined, checkpoint.ProjectID, checkpoint.EnvironmentID = false, 0, 0
		}
		resumed := restoreCommand(6+index, hublink.KindProjectRestore, restoreTarget)
		job, err := m.hub.StartJob(ctx, resumed, hublink.RestoreRestoring, checkpoint)
		if err != nil {
			t.Fatal(err)
		}
		if err := m.h.ResumeRestore(ctx, job); accountlink.ReasonOf(err) != accountlink.ReasonUnsafe {
			t.Fatalf("resumed supervised restore into a held project: %v", err)
		}
		if err := job.Fail(ctx, accountlink.ReasonUnsafe, "held"); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := os.ReadFile(file); err != nil || string(got) != "17\n" || countRows(t, m.target, "SELECT COUNT(*) FROM audit_log WHERE action='backup.restore'") != 1 {
		t.Fatalf("recovered file changed after resume: %q %v", got, err)
	}
	if _, err := db.ExecContext(ctx, "UPDATE deploy_projects SET archived_at=1 WHERE id=?", id); err != nil {
		t.Fatalf("cannot archive an abandoned recovery: %v", err)
	}
}

func TestVerifiedPromotionRequiresMatchingLiveRelease(t *testing.T) {
	m := newMoveBench(t)
	m.argsExact.Drill = false
	c := restoreCommand(4, hublink.KindProjectRestore, restoreTarget)
	m.h.restore.waitRun = func(ctx context.Context, runID int64) (deploy.RunState, error) {
		state, err := m.activateTestRelease(ctx, runID)
		if err != nil {
			return state, err
		}
		_, err = m.target.Store.DB.ExecContext(ctx, "UPDATE deploy_releases SET run_id=0 WHERE run_id=?", runID)
		return state, err
	}
	if err := m.h.StartRestore(t.Context(), c, m.argsExact); err != nil {
		t.Fatal(err)
	}
	m.wait(t)
	state, why, data := jobRow(t, m.target.Store.DB, c.ID)
	var n int
	if err := m.target.Store.DB.QueryRow("SELECT COUNT(*) FROM deploy_releases WHERE state='live'").Scan(&n); err != nil || n != 1 || state != "failed" || data["recovery"] != nil {
		t.Fatalf("live=%d job=%s %q %+v err=%v", n, state, why, data, err)
	}
}

type concurrentVolumeUser struct {
	restoreVolumes
	mounted bool
}

func (v *concurrentVolumeUser) Volume(ctx context.Context, name string) (restoreVolume, bool, error) {
	vol, ok, err := v.restoreVolumes.Volume(ctx, name)
	if err == nil && ok {
		if _, e := os.Stat(filepath.Join(vol.Mountpoint, "PG_VERSION")); e == nil {
			v.mounted = true
			vol.Users++
		}
	}
	return vol, ok, err
}

func TestVerifiedPromotionRechecksVolumeAfterWrite(t *testing.T) {
	m := newMoveBench(t)
	m.argsExact.Drill = false
	c := restoreCommand(4, hublink.KindProjectRestore, restoreTarget)
	vol := &concurrentVolumeUser{restoreVolumes: m.h.restore.volumes}
	m.h.restore.volumes = vol
	if err := m.h.StartRestore(t.Context(), c, m.argsExact); err != nil {
		t.Fatal(err)
	}
	m.wait(t)
	state, why, data := jobRow(t, m.target.Store.DB, c.ID)
	if !vol.mounted || state != "failed" || data["recovery"] != nil ||
		countRows(t, m.target, "SELECT COUNT(*) FROM deploy_restore_holds") != 1 ||
		countRows(t, m.target, "SELECT COUNT(*) FROM deploy_runs") != 0 {
		t.Fatalf("mounted=%v job=%s %q %+v", vol.mounted, state, why, data)
	}
}

func TestVerifiedPromotionRejectsAChangedLocalTemplate(t *testing.T) {
	def, err := decodeHubTemplate(shopTemplate(t))
	if err != nil {
		t.Fatal(err)
	}
	req := appRequest{Definition: def, Source: deploy.DraftSourceConfig{
		Kind: deploy.BlueprintSourceKind(def), Mode: deploy.SourceModeBlueprint, BlueprintID: def.ID, BlueprintVersion: def.Version,
	}}
	frozen := req.Source
	frozen.BlueprintDefinition, err = json.MarshalIndent(def, "", "  ")
	if err != nil || !verifiedRestoreSource(&frozen, req) {
		t.Fatalf("refused a matching frozen template: %v", err)
	}
	changed := *def
	changed.Image.Command = []string{"changed"}
	frozen.BlueprintDefinition, err = json.Marshal(&changed)
	if err != nil || verifiedRestoreSource(&frozen, req) {
		t.Fatalf("same id and version hid a command change: %v", err)
	}
}
