package api

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"filippo.io/age"
	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// The kinds of hub 0.8 on the dashboard's side (hub-link-protocol.md 7.10):
// drafts, commits and runs made through the deployment code the pages run,
// with a registry and a host that are fakes. Nothing here touches Docker.

type hubAppsObserver struct{}

func (hubAppsObserver) Observe(context.Context, deploy.ObservationRequest) (deploy.HostObservation, error) {
	return deploy.HostObservation{
		Facilities: map[string]deploy.FacilityObservation{"docker": {Available: true}},
		Paths:      []deploy.PathObservation{}, Ports: []deploy.PortObservation{},
	}, nil
}

// newHubAppsBench is a server with deployments wired to a fake registry and
// host, and the hub's host over it.
func newHubAppsBench(t *testing.T) (*Server, *hubApps) {
	t.Helper()
	s := testServer(t)
	docker := &fakePlanningDocker{image: &dockerx.DistributionImage{Digest: "sha256:" + strings.Repeat("7", 64), Platforms: []string{"linux/amd64"}}}
	roots := []string{t.TempDir()}
	s.modules.deployPlanning = deploy.NewPlanningStore(s.Store, s.Sealer, roots)
	s.modules.deploySources = deploy.NewHostSourceAnalyzer(nil, nil, filepath.Join(s.Cfg.DataDir, "hub-apps-cache"), docker, s.modules.deployPlanning)
	if s.modules.deployRuns == nil {
		s.modules.deployRuns = deploy.NewOrchestrationStore(s.Store)
	}
	if s.modules.deployStore == nil {
		s.modules.deployStore = deploy.NewStore(s.Store, s.Sealer, roots)
	}
	// The administrator a draft the hub leaves belongs to.
	if _, err := s.Auth.CreateUser(t.Context(), "owner", "Correct-Horse-Battery-9", auth.RoleAdmin, false); err != nil {
		t.Fatal(err)
	}
	// A queue nobody runs: Notify finds no engine waiting and moves on.
	s.modules.deployEngine = &deploy.Engine{}
	host := s.hubAppsHost()
	if host == nil {
		t.Fatal("no host with deployments wired")
	}
	h := host.(*hubApps)
	h.observer = hubAppsObserver{}
	return s, h
}

func appsCommand(id string) accountlink.CommandContext {
	return accountlink.CommandContext{ID: id, Actor: "hub:home", ServerID: "7a0d3c1e-0000-4000-8000-000000000001", Received: time.Now()}
}

func wantReason(t *testing.T, err error, word string) {
	t.Helper()
	if err == nil || accountlink.ReasonOf(err) != word {
		t.Fatalf("err = %v (%q), want the reason %s", err, accountlink.ReasonOf(err), word)
	}
}

func countRows(t *testing.T, s *Server, query string, args ...any) int {
	t.Helper()
	var n int
	if err := s.Store.DB.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestDeployBlueprintCommitsAndQueuesTheFirstDeployment(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	d := hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "shop-db", Inputs: map[string]string{"database": "shop"}}
	out, err := h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000001"), d)
	if err != nil {
		t.Fatal(err)
	}
	var projectID int64
	if err := s.Store.DB.QueryRow(`SELECT id FROM deploy_projects WHERE name = 'shop-db'`).Scan(&projectID); err != nil {
		t.Fatal(err)
	}
	if !out.Deployed || out.Project != "shop-db" || out.Path != projectPath(projectID) {
		t.Fatalf("outcome = %+v", out)
	}
	var operation, actor, trigger string
	if err := s.Store.DB.QueryRow(`SELECT operation, actor, trigger FROM deploy_runs WHERE project_id = ?`, projectID).
		Scan(&operation, &actor, &trigger); err != nil {
		t.Fatal(err)
	}
	if operation != "deploy" || actor != "hub:home" || trigger != "manual" {
		t.Fatalf("run = %s by %s (%s)", operation, actor, trigger)
	}
	// Recorded as the page records them, with the hub as who did it.
	for _, action := range []string{"deploy.draft.create", "deploy.create", "deploy.run.request"} {
		if n := countRows(t, s, `SELECT COUNT(*) FROM audit_log WHERE action = ? AND actor = 'hub:home' AND success = 1`, action); n != 1 {
			t.Errorf("%d %s entries by the hub", n, action)
		}
	}
	// The generated secret exists on this server; nothing secret was asked.
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_variable_revisions v JOIN deploy_environments e ON e.id = v.environment_id
		WHERE e.project_id = ? AND v.key = 'POSTGRES_PASSWORD' AND v.sensitivity = 'secret'`, projectID); n != 1 {
		t.Fatalf("generated password rows = %d", n)
	}

	// The same command again answers the same and makes nothing.
	again, err := h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000002"), d)
	if err != nil || again != out {
		t.Fatalf("again = %+v, %v", again, err)
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_runs WHERE project_id = ?`, projectID); n != 1 {
		t.Fatalf("%d runs after asking twice", n)
	}
	// A name another blueprint holds is not taken over.
	_, err = h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000003"),
		hublink.BlueprintDeploy{Blueprint: "redis", Version: mustVersion(t, "redis"), Name: "shop-db", Inputs: map[string]string{}})
	wantReason(t, err, accountlink.ReasonInvalid)
}

// A web app is checked as the page checks it: with the profile detection
// selected, so the strategy a web blueprint asks for is not refused as a
// service's would be. Found by the end-to-end proof, where whoami stopped at
// "Blue/green activation is not eligible".
func TestDeployBlueprintChecksAWebAppAsTheWebProfile(t *testing.T) {
	s, h := newHubAppsBench(t)
	out, err := h.DeployBlueprint(t.Context(), appsCommand("01JB0000000000000000000004"),
		hublink.BlueprintDeploy{Blueprint: "whoami", Version: mustVersion(t, "whoami"), Name: "who", Inputs: map[string]string{}})
	if err != nil {
		t.Fatal(err)
	}
	if !out.Deployed {
		t.Fatalf("whoami was left as a draft: %+v", out)
	}
	var profile string
	if err := s.Store.DB.QueryRow(`SELECT json_extract(data_json, '$.intent.profile') FROM deploy_drafts
		WHERE committed_project_id = (SELECT id FROM deploy_projects WHERE name = 'who')`).Scan(&profile); err != nil {
		t.Fatal(err)
	}
	if profile != "web" {
		t.Fatalf("checked as %s", profile)
	}
}

func mustVersion(t *testing.T, id string) string {
	t.Helper()
	b, err := blueprint.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	return b.Version
}

func TestDeployBlueprintWithASecretLeavesADraftForThePerson(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	d := hublink.BlueprintDeploy{Blueprint: "mongo-express", Version: "1.0.0", Name: "mongo-ui", Inputs: map[string]string{}}
	out, err := h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000011"), d)
	if err != nil {
		t.Fatal(err)
	}
	if out.Deployed || out.Why != hublink.DraftSecrets || !strings.HasPrefix(out.Path, "/deploy/new?draft=") {
		t.Fatalf("outcome = %+v", out)
	}
	id := strings.TrimPrefix(out.Path, "/deploy/new?draft=")
	draft, err := s.modules.deployPlanning.Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if draft.OwnerUserID <= 0 || draft.OwnerUsername != "hub:home" || draft.Data.Intent == nil || draft.Data.Intent.Name != "mongo-ui" ||
		draft.Data.Detection == nil || draft.CommittedProjectID != 0 {
		t.Fatalf("draft = %+v", draft)
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_projects`); n != 0 {
		t.Fatalf("%d projects made with a secret unfilled", n)
	}
	// Asked again, the same draft.
	again, err := h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000012"), d)
	if err != nil || again.Path != out.Path || again.Why != out.Why || again.Deployed {
		t.Fatalf("again = %+v, %v", again, err)
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_drafts`); n != 1 {
		t.Fatalf("%d drafts after asking twice", n)
	}
}

func TestDeployBlueprintRefusals(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	cases := []struct {
		d    hublink.BlueprintDeploy
		word string
		has  string
	}{
		{hublink.BlueprintDeploy{Blueprint: "no-such-thing", Version: "1.0.0", Name: "x", Inputs: map[string]string{}}, accountlink.ReasonNotFound, "has no blueprint"},
		{hublink.BlueprintDeploy{Blueprint: "user-shop", Version: "1.0.0", Name: "x", Inputs: map[string]string{}}, accountlink.ReasonNotFound, "has no blueprint"},
		{hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "9.9.9", Name: "x", Inputs: map[string]string{}}, accountlink.ReasonNotFound, "carries postgresql 1.0.0"},
		{hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "x", Inputs: map[string]string{"nope": "1"}}, accountlink.ReasonInvalid, "not an input"},
		{hublink.BlueprintDeploy{Blueprint: "mongo-express", Version: "1.0.0", Name: "x", Inputs: map[string]string{"mongodb-url": "mongodb://u:p@h"}}, accountlink.ReasonInvalid, "never sent through the hub"},
		{hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "x", Inputs: map[string]string{"database": "  "}}, accountlink.ReasonInvalid, "required"},
		{hublink.BlueprintDeploy{Blueprint: "wallabag", Version: mustVersion(t, "wallabag"), Name: "x", Inputs: map[string]string{}}, accountlink.ReasonUnsafe, "not offered to the hub"},
	}
	for _, tc := range cases {
		_, err := h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000021"), tc.d)
		wantReason(t, err, tc.word)
		if !strings.Contains(err.Error(), tc.has) {
			t.Errorf("%+v: %v", tc.d, err)
		}
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_drafts`); n != 0 {
		t.Fatalf("a refused command left %d drafts", n)
	}
	// The budget is spent before anything is made, and a spent one is said.
	for i := 0; i < 100; i++ {
		if err := s.allowDestructive("hub:home"); err != nil {
			break
		}
	}
	_, err := h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000022"),
		hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "y", Inputs: map[string]string{}})
	wantReason(t, err, accountlink.ReasonBudget)
}

func TestExportAndImportCarryATemplateAndNeverItsSecret(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	const secret = "the-shops-own-signing-key-value"
	project, environment := seedLiveImageDeployment(t, s, secret)

	exported, err := h.ExportProject(ctx, appsCommand("01JB0000000000000000000031"), "shop", "Production", false)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(exported.Template, secret) || strings.Contains(exported.Template, "shop.example.com") || exported.Secrets != 1 {
		t.Fatalf("export = %+v", exported)
	}
	// By slug as well; the same answer.
	bySlug, err := h.ExportProject(ctx, appsCommand("01JB0000000000000000000032"), "shop", "production", false)
	if err != nil || bySlug != exported {
		t.Fatalf("by slug = %+v, %v", bySlug, err)
	}
	if byCase, err := h.ExportProject(ctx, appsCommand("01JB0000000000000000000039"), "shop", "PRODUCTION", false); err != nil || byCase != exported {
		t.Fatalf("by the name in another case = %+v, %v", byCase, err)
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_templates`); n != 0 {
		t.Fatalf("an export stored %d templates", n)
	}
	// keepDomain gives the domain input the domain it answers on now.
	moved, err := h.ExportProject(ctx, appsCommand("01JB000000000000000000003A"), "shop", "Production", true)
	if err != nil {
		t.Fatal(err)
	}
	var kept blueprint.Blueprint
	if err := json.Unmarshal([]byte(moved.Template), &kept); err != nil {
		t.Fatal(err)
	}
	domainDefault := ""
	for _, in := range kept.Inputs {
		if in.Kind == blueprint.InputDomain {
			domainDefault = in.Default
		}
	}
	if domainDefault != "shop.example.com" || strings.Contains(moved.Template, secret) || moved.Secrets != 1 {
		t.Fatalf("with keepDomain the domain input defaults to %q", domainDefault)
	}
	_, err = h.ExportProject(ctx, appsCommand("01JB0000000000000000000033"), "nope", "Production", false)
	wantReason(t, err, accountlink.ReasonNotFound)
	_, err = h.ExportProject(ctx, appsCommand("01JB0000000000000000000034"), "shop", "Staging", false)
	wantReason(t, err, accountlink.ReasonNotFound)
	if _, err := s.Store.DB.Exec(`UPDATE deploy_environments SET live_release_id = 0 WHERE id = ?`, environment); err != nil {
		t.Fatal(err)
	}
	_, err = h.ExportProject(ctx, appsCommand("01JB0000000000000000000035"), "shop", "Production", false)
	wantReason(t, err, accountlink.ReasonInvalid)
	if !strings.Contains(err.Error(), "never gone live") {
		t.Fatalf("err = %v", err)
	}
	_ = project

	// On the other server: kept as a template, and a draft for the secret.
	other, oh := newHubAppsBench(t)
	out, err := oh.ImportProject(ctx, appsCommand("01JB0000000000000000000036"), exported.Template, "shop")
	if err != nil {
		t.Fatal(err)
	}
	if out.Deployed || out.Why != hublink.DraftSecrets || !strings.HasPrefix(out.Path, "/deploy/new?draft=") {
		t.Fatalf("import = %+v", out)
	}
	var slug, source string
	if err := other.Store.DB.QueryRow(`SELECT slug, source FROM deploy_templates`).Scan(&slug, &source); err != nil {
		t.Fatal(err)
	}
	if slug != "user-shop" || source != string(deploy.TemplateImported) {
		t.Fatalf("template %s from %s", slug, source)
	}
	if n := countRows(t, other, `SELECT COUNT(*) FROM audit_log WHERE action = 'deploy.template.import' AND actor = 'hub:home'`); n != 1 {
		t.Fatalf("%d template imports recorded", n)
	}
	again, err := oh.ImportProject(ctx, appsCommand("01JB0000000000000000000037"), exported.Template, "shop")
	if err != nil || again.Path != out.Path || again.Why != out.Why || again.Deployed {
		t.Fatalf("again = %+v, %v", again, err)
	}
	if n := countRows(t, other, `SELECT COUNT(*) FROM deploy_templates`); n != 1 {
		t.Fatalf("%d templates after importing twice", n)
	}
	// A different template under the same id is kept beside the owner's,
	// which is never changed.
	var changed map[string]any
	_ = json.Unmarshal([]byte(exported.Template), &changed)
	changed["description"] = "Another shop"
	raw, _ := json.Marshal(changed)
	if _, err := oh.ImportProject(ctx, appsCommand("01JB0000000000000000000038"), string(raw), "shop-two"); err != nil {
		t.Fatal(err)
	}
	if n := countRows(t, other, `SELECT COUNT(*) FROM deploy_templates WHERE slug IN ('user-shop', 'user-shop-2')`); n != 2 {
		t.Fatalf("%d templates after a different one", n)
	}
	_, err = oh.ImportProject(ctx, appsCommand("01JB0000000000000000000039"), `{"name":"x","version":"1.0.0","kind":"nothing"}`, "x")
	wantReason(t, err, accountlink.ReasonInvalid)
}

func TestExportRefusesWhatATemplateCannotCarry(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	exec := func(query string, args ...any) int64 {
		t.Helper()
		result, err := s.Store.DB.ExecContext(ctx, query, args...)
		if err != nil {
			t.Fatalf("%v: %s", err, query)
		}
		id, _ := result.LastInsertId()
		return id
	}
	// A deployment built from its source on this server.
	project := exec(`INSERT INTO deploy_projects(name, profile, repo_path, branch, compose_file, hook_secret, hook_id, enabled, created_at, updated_at)
		VALUES('site', 'web', '/srv/site', 'main', 'compose.yml', '', 'site-hook', 1, 1, 1)`)
	environment := exec(`INSERT INTO deploy_environments(project_id, name, slug, kind, desired_revision, strategy, expected_downtime, protected, created_at, updated_at)
		VALUES(?, 'Production', 'production', 'production', 1, 'stop_first', 1, 1, 1, 1)`, project)
	source, _ := json.Marshal(deploy.DraftSourceConfig{Kind: deploy.SourceGit, Mode: deploy.SourceModeGitURL, URL: "https://github.com/acme/site.git", Ref: "main"})
	build, _ := json.Marshal(deploy.BuildPlanConfig{Method: deploy.BuildDockerfile, Secrets: []deploy.BuildSecretConfig{}, ReleaseTasks: []deploy.ReleaseTaskConfig{}})
	runtime, _ := json.Marshal(deploy.RuntimePlanConfig{InternalPort: 80, BindAddress: "127.0.0.1", Strategy: deploy.StrategyStopFirst,
		Command: []string{}, Capabilities: []string{}, Devices: []string{}, Mounts: []deploy.RuntimeMount{}})
	exec(`INSERT INTO deploy_sources(environment_id, revision, kind, config_json, identity_json, digest, created_at)
		VALUES(?, 1, 'git', ?, '{"kind":"git"}', 'sha256:seed', 1)`, environment, string(source))
	exec(`INSERT INTO deploy_build_plans(environment_id, revision, method, config_json, evidence_json, preview, digest, created_at)
		VALUES(?, 1, 'dockerfile', ?, '{"candidates":[],"gitRequirements":{}}', '{}', 'sha256:build', 1)`, environment, string(build))
	exec(`INSERT INTO deploy_runtime_plans(environment_id, revision, config_json, preview, digest, created_at)
		VALUES(?, 1, ?, '{}', 'sha256:runtime', 1)`, environment, string(runtime))
	run, _, err := s.modules.deployRuns.Enqueue(ctx, deploy.RunRequest{
		ProjectID: project, EnvironmentID: environment, Operation: deploy.OperationDeploy, Trigger: deploy.TriggerManual,
		Actor: "admin", RequestDigest: "git-site", PlanRevision: 1, SlotClass: deploy.SlotHeavy,
	})
	if err != nil {
		t.Fatal(err)
	}
	release := exec(`INSERT INTO deploy_releases(project_id, environment_id, release_number, run_id, state, created_at, activated_at)
		VALUES(?, ?, 1, ?, 'live', 1, 1)`, project, environment, run.ID)
	exec(`UPDATE deploy_environments SET live_release_id = ? WHERE id = ?`, release, environment)

	_, err = h.ExportProject(ctx, appsCommand("01JB0000000000000000000041"), "site", "Production", false)
	wantReason(t, err, accountlink.ReasonInvalid)
	if !strings.Contains(err.Error(), "builds from its source on this server") {
		t.Fatalf("err = %v", err)
	}
	// A preview is never copied.
	exec(`INSERT INTO deploy_environments(project_id, name, slug, kind, desired_revision, strategy, expected_downtime, protected, created_at, updated_at)
		VALUES(?, 'PR 4', 'pr-4', 'preview', 1, 'stop_first', 1, 0, 1, 1)`, project)
	_, err = h.ExportProject(ctx, appsCommand("01JB0000000000000000000042"), "site", "pr-4", false)
	wantReason(t, err, accountlink.ReasonNotFound)
}

// seedStoppable gives the live release of an environment a runtime in state.
func seedStoppable(t *testing.T, s *Server, environmentID int64, state string) {
	t.Helper()
	var release int64
	if err := s.Store.DB.QueryRow(`SELECT live_release_id FROM deploy_environments WHERE id = ?`, environmentID).Scan(&release); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec(`INSERT INTO deploy_release_runtimes(release_id, environment_id, kind, runtime_id, state, created_at, updated_at)
		VALUES(?, ?, 'container', 'c-1', ?, 1, 1) ON CONFLICT(release_id) DO UPDATE SET state = excluded.state`, release, environmentID, state); err != nil {
		t.Fatal(err)
	}
}

func TestStopAndStartAProjectStartOnlyWhatTheStopStopped(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	projectID, production := seedLiveImageDeployment(t, s, "x")
	seedStoppable(t, s, production, "live")
	// A preview is never stopped.
	if _, err := s.Store.DB.Exec(`INSERT INTO deploy_environments(project_id, name, slug, kind, desired_revision, strategy, expected_downtime, protected, created_at, updated_at)
		VALUES(?, 'PR 4', 'pr-4', 'preview', 1, 'stop_first', 1, 0, 1, 1)`, projectID); err != nil {
		t.Fatal(err)
	}
	// The stop runs as the engine would: waited for, it ends stopped.
	waited := 0
	h.restore.waitRun = func(_ context.Context, runID int64) (deploy.RunState, error) {
		waited++
		endStop(t, s, runID, production)
		return deploy.RunSucceeded, nil
	}

	// The answer comes once the stop has ended.
	out, err := h.StopProject(ctx, appsCommand("01JB0000000000000000000051"), "shop")
	if err != nil || out.Stopped != 1 || out.Skipped != 0 || waited != 1 {
		t.Fatalf("stop = %+v, %v, waited %d", out, err, waited)
	}
	var actor string
	if err := s.Store.DB.QueryRow(`SELECT actor FROM deploy_runs WHERE environment_id = ? AND operation = 'stop'`, production).Scan(&actor); err != nil {
		t.Fatal(err)
	}
	if actor != "hub:home" {
		t.Fatalf("stop asked by %s", actor)
	}
	// Stopped again: nothing running, nothing spent or waited for, the
	// memory kept.
	if again, err := h.StopProject(ctx, appsCommand("01JB0000000000000000000053"), "shop"); err != nil || again.Stopped != 0 || again.Skipped != 1 || waited != 1 {
		t.Fatalf("stop again = %+v, %v", again, err)
	}
	started, err := h.StartProject(ctx, appsCommand("01JB0000000000000000000054"), "shop")
	if err != nil || started != 1 {
		t.Fatalf("start = %d, %v", started, err)
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_runs WHERE environment_id = ? AND operation = 'start' AND actor = 'hub:home'`, production); n != 1 {
		t.Fatalf("%d start runs", n)
	}
	// Started once: the memory is gone, and the next start starts nothing.
	if n, err := h.StartProject(ctx, appsCommand("01JB0000000000000000000055"), "shop"); err != nil || n != 0 {
		t.Fatalf("start again = %d, %v", n, err)
	}
	_, err = h.StopProject(ctx, appsCommand("01JB0000000000000000000057"), "nope")
	wantReason(t, err, accountlink.ReasonNotFound)
}

// endStop is a stop run ended as the engine ends one.
func endStop(t *testing.T, s *Server, runID, environmentID int64) {
	t.Helper()
	if _, err := s.Store.DB.Exec(`UPDATE deploy_runs SET state = 'succeeded' WHERE id = ?`, runID); err != nil {
		t.Fatal(err)
	}
	seedStoppable(t, s, environmentID, "stopped")
}

// A stop that has not ended in time fails, with no word the hub reads as
// final; asked again it queues no second stop, and the start, the hub's undo,
// waits for it rather than answering busy.
func TestAStopThatHasNotEndedFailsAndTheStartWaitsForIt(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	_, production := seedLiveImageDeployment(t, s, "x")
	seedStoppable(t, s, production, "live")
	h.restore.waitRun = func(context.Context, int64) (deploy.RunState, error) {
		return deploy.RunRunning, context.DeadlineExceeded
	}
	for _, id := range []string{"01JB0000000000000000000061", "01JB0000000000000000000062"} {
		out, err := h.StopProject(ctx, appsCommand(id), "shop")
		if err == nil || accountlink.ReasonOf(err) != "" || !strings.Contains(err.Error(), "has not ended") || out.Stopped != 1 {
			t.Fatalf("stop not ended = %+v, %v", out, err)
		}
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_runs WHERE environment_id = ? AND operation = 'stop'`, production); n != 1 {
		t.Fatalf("%d stop runs", n)
	}
	waited := 0
	h.restore.waitRun = func(_ context.Context, runID int64) (deploy.RunState, error) {
		waited++
		endStop(t, s, runID, production)
		return deploy.RunSucceeded, nil
	}
	started, err := h.StartProject(ctx, appsCommand("01JB0000000000000000000063"), "shop")
	if err != nil || started != 1 || waited != 1 {
		t.Fatalf("start = %d, %v, waited %d", started, err, waited)
	}

	// A stop that ended failed says so; what it stopped is still the hub's
	// to start.
	if _, err := s.Store.DB.Exec(`UPDATE deploy_runs SET state = 'succeeded'`); err != nil {
		t.Fatal(err)
	}
	seedStoppable(t, s, production, "live")
	h.restore.waitRun = func(context.Context, int64) (deploy.RunState, error) { return deploy.RunFailed, nil }
	if _, err := h.StopProject(ctx, appsCommand("01JB0000000000000000000064"), "shop"); err == nil || !strings.Contains(err.Error(), "ended failed") {
		t.Fatalf("failed stop = %v", err)
	}
}

func TestTheTransferKeyIsMadeOnceAndOnlyItsPublicHalfLeaves(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	keeper := testKeeper(t, s, restoreSender)
	h.restore.keeper = keeper
	// A sender this server keeps nothing for: nothing is made.
	_, err := h.TransferRecipient(ctx, appsCommand("01JB0000000000000000000070"), restoreTarget)
	wantReason(t, err, accountlink.ReasonNotFound)
	if _, ok, _ := s.Store.Setting(ctx, hubTransferKeySetting); ok {
		t.Fatal("a key was made for a sender this server keeps nothing for")
	}
	first, err := h.TransferRecipient(ctx, appsCommand("01JB0000000000000000000071"), restoreSender)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := age.ParseX25519Recipient(first); err != nil {
		t.Fatalf("%q is not an age recipient: %v", first, err)
	}
	second, err := h.TransferRecipient(ctx, appsCommand("01JB0000000000000000000072"), restoreSender)
	if err != nil || second != first {
		t.Fatalf("second = %q, %v", second, err)
	}
	// The sender reads it from the top of the folder kept for it.
	if raw, err := os.ReadFile(filepath.Join(keeper.Root, restoreSender, "archive-recipient")); err != nil || string(raw) != first+"\n" {
		t.Fatalf("the sender's /archive-recipient = %q, %v", raw, err)
	}
	raw, _, err := s.Store.Setting(ctx, hubTransferKeySetting)
	if err != nil || strings.Contains(raw, "AGE-SECRET-KEY") {
		t.Fatalf("the private half is kept readable: %s", raw)
	}
	identity, err := h.transferIdentity(ctx)
	if err != nil || identity.Recipient().String() != first {
		t.Fatalf("identity = %v, %v", identity, err)
	}
}

// What the stops remember that cannot be read stops both kinds, and is never
// written over: a stop the hub asked for stays one project.start can undo.
func TestAnUnreadableStopMemoryIsNeverWrittenOver(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	_, production := seedLiveImageDeployment(t, s, "x")
	seedStoppable(t, s, production, "live")
	h.restore.waitRun = func(context.Context, int64) (deploy.RunState, error) { return deploy.RunSucceeded, nil }
	if err := s.Store.SetSetting(ctx, hubStoppedSetting, `{"1":`); err != nil {
		t.Fatal(err)
	}
	if _, err := h.StopProject(ctx, appsCommand("01JB0000000000000000000058"), "shop"); err == nil {
		t.Fatal("a stop went on with a memory it could not read")
	}
	if _, err := h.StartProject(ctx, appsCommand("01JB0000000000000000000059"), "shop"); err == nil {
		t.Fatal("a start went on with a memory it could not read")
	}
	if raw, _, _ := s.Store.Setting(ctx, hubStoppedSetting); raw != `{"1":` {
		t.Fatalf("memory = %q", raw)
	}
}

// Asked again, deploy.blueprint answers what it answered and spends nothing:
// a hub that lost the result can ask with the budget spent.
func TestDeployBlueprintAskedAgainSpendsNothing(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	d := hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "shop-db", Inputs: map[string]string{}}
	out, err := h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000051"), d)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		if err := s.allowDestructive("hub:home"); err != nil {
			break
		}
	}
	again, err := h.DeployBlueprint(ctx, appsCommand("01JB0000000000000000000052"), d)
	if err != nil || again != out {
		t.Fatalf("again with the budget spent = %+v, %v", again, err)
	}
}

// The list offers the server's own templates beside the built-ins, and
// leaves out what deploy.blueprint would refuse as unsafe.
func TestTheCatalogueOffersTheServersTemplates(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	seedLiveImageDeployment(t, s, "a-secret-value-of-the-shop")
	exported, err := h.ExportProject(ctx, appsCommand("01JB0000000000000000000061"), "shop", "Production", false)
	if err != nil {
		t.Fatal(err)
	}
	_, oh := newHubAppsBench(t)
	if _, err := oh.ImportProject(ctx, appsCommand("01JB0000000000000000000062"), exported.Template, "shop"); err != nil {
		t.Fatal(err)
	}
	list, err := oh.Blueprints(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var user, wallabag, postgres *hublink.BlueprintEntry
	for i := range list {
		switch list[i].ID {
		case "user-shop":
			user = &list[i]
		case "wallabag":
			wallabag = &list[i]
		case "postgresql":
			postgres = &list[i]
		}
	}
	if user == nil || user.Origin != hublink.OriginUser || user.Name != "shop" || wallabag != nil ||
		postgres == nil || postgres.Origin != hublink.OriginBuiltin || postgres.MemoryMB <= 0 {
		t.Fatalf("user %+v, wallabag %+v, postgresql %+v", user, wallabag, postgres)
	}
	info, err := oh.Blueprint(ctx, "user-shop")
	if err != nil || info.ID != "user-shop" || info.Category == "" {
		t.Fatalf("blueprint.get of the template = %+v, %v", info, err)
	}
	for _, in := range info.Inputs {
		if in.Kind == "secret" && (in.Default != "" || in.Pattern != "" || in.Minimum != nil) {
			t.Fatalf("a secret input carries %+v", in)
		}
	}
	_, err = oh.Blueprint(ctx, "wallabag")
	wantReason(t, err, accountlink.ReasonNotFound)
}

// The apps key's facts: each project, production first, with what an export
// would answer and what production keeps.
func TestTheAppsFactsSayWhatAnExportWouldAnswer(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	seedLiveImageDeployment(t, s, "a-secret-value-of-the-shop")
	if _, err := s.Store.DB.Exec(`INSERT INTO deploy_projects(name, profile, repo_path, branch, compose_file, hook_secret, hook_id, enabled, created_at, updated_at)
		VALUES('empty', 'web', '/srv/empty', 'main', 'compose.yml', '', 'empty-hook', 1, 1, 1)`); err != nil {
		t.Fatal(err)
	}
	facts, err := h.Apps(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(facts) != 2 || facts[0].Name != "empty" || facts[1].Name != "shop" {
		t.Fatalf("facts = %+v", facts)
	}
	if f := facts[0]; f.Copy != hublink.CopyNoRelease || f.Data != hublink.DataNone || len(f.Environments) != 0 {
		t.Fatalf("empty = %+v", f)
	}
	shop := facts[1]
	if shop.Copy != hublink.CopyOK || shop.Data != hublink.DataNone || len(shop.Jobs) != 0 ||
		len(shop.Environments) != 1 || shop.Environments[0] != (hublink.AppEnvironment{Name: "Production", Kind: "production", State: "live"}) ||
		len(shop.Domains) != 1 || shop.Domains[0] != "shop.example.com" {
		t.Fatalf("shop = %+v", shop)
	}
	// copy is what project.export answers: stopped, it is still ok, and the
	// state says stopped.
	var environment int64
	_ = s.Store.DB.QueryRow(`SELECT id FROM deploy_environments WHERE name = 'Production'`).Scan(&environment)
	seedStoppable(t, s, environment, "stopped")
	facts, err = h.Apps(ctx)
	if err != nil || facts[1].Environments[0].State != hublink.EnvStopped || facts[1].Copy != hublink.CopyOK {
		t.Fatalf("stopped shop = %+v, %v", facts, err)
	}
	// Archived projects are not listed.
	if _, err := s.Store.DB.Exec(`UPDATE deploy_projects SET archived_at = 1 WHERE name = 'empty'`); err != nil {
		t.Fatal(err)
	}
	if facts, err = h.Apps(ctx); err != nil || len(facts) != 1 {
		t.Fatalf("after archiving = %+v, %v", facts, err)
	}
}

// A move's export (keepDomain) is held to what project.restore would refuse of
// its template on the other server, so a move that could not end stops before
// the app is stopped and its final backup taken. A copy's export is not.
func TestAMovesExportRefusesWhatTheRestoreWouldRefuse(t *testing.T) {
	ctx := t.Context()
	mounting := func(volume string) []deploy.RuntimeMount {
		return []deploy.RuntimeMount{{Source: volume, Target: "/data", Ownership: deploy.OwnershipManaged}}
	}
	// The release mounts a volume that is not named for the project: one a
	// restore would not take as the moved app's own.
	s, h := newHubAppsBench(t)
	seedLiveImageDeploymentMounting(t, s, "the-shops-own-signing-key-value", mounting("blog-1a2b3c4d-data"))
	copied, err := h.ExportProject(ctx, appsCommand("01JB0000000000000000000051"), "shop", "Production", false)
	if err != nil || !strings.Contains(copied.Template, "blog-1a2b3c4d-data") {
		t.Fatalf("a copy's export = %+v, %v", copied, err)
	}
	_, err = h.ExportProject(ctx, appsCommand("01JB0000000000000000000052"), "shop", "Production", true)
	wantReason(t, err, accountlink.ReasonInvalid)
	if !strings.Contains(err.Error(), "blog-1a2b3c4d-data") {
		t.Fatalf("err = %v", err)
	}
	// Named for the project, the same export is a move's.
	s, h = newHubAppsBench(t)
	seedLiveImageDeploymentMounting(t, s, "the-shops-own-signing-key-value", mounting("shop-1a2b3c4d-data"))
	moved, err := h.ExportProject(ctx, appsCommand("01JB0000000000000000000053"), "shop", "Production", true)
	if err != nil || !strings.Contains(moved.Template, "shop-1a2b3c4d-data") {
		t.Fatalf("a move's export = %+v, %v", moved, err)
	}

	// A database of the sender's Databases page is the other thing a restore
	// refuses of a template.
	definition, err := decodeHubTemplate(moved.Template)
	if err != nil {
		t.Fatal(err)
	}
	if err := movableTemplate(definition, moved.Template); err != nil {
		t.Fatalf("a template of the project's own volumes = %v", err)
	}
	wantReason(t, movableTemplate(definition, moved.Template+`${{database.7.url}}`), accountlink.ReasonInvalid)
}

// The template a copy or a move keeps on this server names no volume of the
// server it came from: a file downloaded from the Templates page is this
// server's own.
func TestTheTemplateKeptHereNamesNoVolumeOfTheServerItCameFrom(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	seedLiveImageDeploymentMounting(t, s, "the-shops-own-signing-key-value",
		[]deploy.RuntimeMount{{Source: "shop-1a2b3c4d-data", Target: "/data", Ownership: deploy.OwnershipManaged}})
	exported, err := h.ExportProject(ctx, appsCommand("01JB0000000000000000000054"), "shop", "Production", false)
	if err != nil || !strings.Contains(exported.Template, "shop-1a2b3c4d-data") {
		t.Fatalf("export = %+v, %v", exported, err)
	}
	other, oh := newHubAppsBench(t)
	if _, err := oh.ImportProject(ctx, appsCommand("01JB0000000000000000000055"), exported.Template, "shop"); err != nil {
		t.Fatal(err)
	}
	var stored string
	if err := other.Store.DB.QueryRow(`SELECT definition_json FROM deploy_templates WHERE slug = 'user-shop'`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored, "shop-1a2b3c4d-data") || strings.Contains(stored, `"from"`) {
		t.Fatalf("the kept template names the sender's volume: %s", stored)
	}
	// Asked again it is the same template, not a second one.
	if _, err := oh.ImportProject(ctx, appsCommand("01JB0000000000000000000056"), exported.Template, "shop"); err != nil {
		t.Fatal(err)
	}
	if n := countRows(t, other, `SELECT COUNT(*) FROM deploy_templates`); n != 1 {
		t.Fatalf("%d templates after importing twice", n)
	}
}

// A move of an app that keeps no data ends in project.import, which takes a
// Compose template as a copy does: only an app that keeps data is held to
// what a restore takes.
func TestAMoveOfAnAppThatKeepsNothingIsNotHeldToTheRestoresRule(t *testing.T) {
	ctx := t.Context()
	compose, err := blueprint.Get("activepieces")
	if err != nil || !compose.IsCompose() {
		t.Fatalf("activepieces = %v, %v", compose, err)
	}
	raw, err := json.Marshal(compose)
	if err != nil {
		t.Fatal(err)
	}
	refusal := func(mounts []deploy.RuntimeMount) error {
		s, h := newHubAppsBench(t)
		seedLiveImageDeploymentMounting(t, s, "x", mounts)
		p, err := h.project(ctx, "shop")
		if err != nil {
			t.Fatal(err)
		}
		envs, err := h.environments(ctx, p.ID)
		if err != nil {
			t.Fatal(err)
		}
		return h.moveRefusal(ctx, p, *environmentNamed(envs, "Production"), compose, string(raw))
	}
	if err := refusal([]deploy.RuntimeMount{}); err != nil {
		t.Fatalf("a Compose app that keeps nothing = %v", err)
	}
	wantReason(t, refusal([]deploy.RuntimeMount{{Source: "shop-1a2b3c4d-data", Target: "/data", Ownership: deploy.OwnershipManaged}}),
		accountlink.ReasonInvalid)
	// A database of the Databases page stops either.
	s, h := newHubAppsBench(t)
	seedLiveImageDeployment(t, s, "x")
	p, err := h.project(ctx, "shop")
	if err != nil {
		t.Fatal(err)
	}
	envs, err := h.environments(ctx, p.ID)
	if err != nil {
		t.Fatal(err)
	}
	wantReason(t, h.moveRefusal(ctx, p, *environmentNamed(envs, "Production"), compose, string(raw)+`${{database.7.url}}`), accountlink.ReasonInvalid)
}
