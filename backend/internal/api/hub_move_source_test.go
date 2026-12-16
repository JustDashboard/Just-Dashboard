package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

func TestExactExportChecksSelectedPartnerBeforeStop(t *testing.T) {
	ctx := t.Context()
	s, h := newHubAppsBench(t)
	project, env := seedLiveImageDeploymentMounting(t, s, "x", []deploy.RuntimeMount{
		{Source: senderVolume, Target: "/data", Ownership: deploy.OwnershipManaged},
	})
	// Freeze new releases with no variables and a digest-pinned image.
	image := "registry.example.com/shop@sha256:" + strings.Repeat("7", 64)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := s.Store.DB.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("UPDATE deploy_variable_revisions SET active=0")
	publish := func(revision int, command string) {
		t.Helper()
		exec("UPDATE deploy_runs SET state='succeeded',status='success'")
		exec("UPDATE deploy_environments SET desired_revision=? WHERE id=?", revision, env)
		exec(`INSERT INTO deploy_sources(environment_id, revision, kind, config_json, identity_json, digest, created_at)
			SELECT environment_id, ?, kind, json_set(config_json,'$.image',?), identity_json, digest, created_at
			FROM deploy_sources WHERE revision=1`, revision, image)
		exec(`INSERT INTO deploy_build_plans(environment_id, revision, method, config_json, evidence_json, preview, digest, created_at)
			SELECT environment_id, ?, method, config_json, evidence_json, preview, digest, created_at FROM deploy_build_plans WHERE revision=1`, revision)
		exec(`INSERT INTO deploy_runtime_plans(environment_id, revision, config_json, preview, digest, created_at)
			SELECT environment_id, ?, json_set(config_json,'$.image',?,'$.command',json(?)), preview, digest, created_at
			FROM deploy_runtime_plans WHERE revision=1`, revision, image, command)
		run, _, err := s.modules.deployRuns.Enqueue(ctx, deploy.RunRequest{
			ProjectID: project, EnvironmentID: env, Operation: deploy.OperationDeploy, Trigger: deploy.TriggerManual,
			Actor: "admin", RequestDigest: "exact-export", PlanRevision: revision, SlotClass: deploy.SlotHeavy,
		})
		if err != nil {
			t.Fatal(err)
		}
		exec("UPDATE deploy_releases SET state='retained'")
		exec(`INSERT INTO deploy_releases(project_id, environment_id, release_number, run_id, state, plan_revision, created_at)
			VALUES(?,?,?,?,'live',?,1)`, project, env, revision, run.ID, revision)
		exec("UPDATE deploy_environments SET live_release_id=(SELECT id FROM deploy_releases WHERE run_id=?) WHERE id=?", run.ID, env)
	}
	publish(2, "[]")
	root := s.Cfg.FileRoots[0]
	source := filepath.Join(root, "volumes", senderVolume, "_data")
	if err := os.MkdirAll(source, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "data"), []byte("state"), 0600); err != nil {
		t.Fatal(err)
	}
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/volumes/"+senderVolume):
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"Name":%q,"Driver":"local","Mountpoint":%q}`, senderVolume, source)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(engine.Close)
	s.modules.docker = dockerx.New(engine.URL)
	t.Cleanup(func() { _ = s.modules.docker.Close() })
	s.modules.backupRunner.WithVolumeProvisioner(&backupVolumeProvisioner{docker: s.modules.docker})
	peers := withTestPeers(t, s)
	if _, err := peers.keys.Offer(ctx); err != nil {
		t.Fatal(err)
	}
	key, err := peers.keys.Private(ctx)
	if err != nil {
		t.Fatal(err)
	}
	store := s.modules.backupStore
	local, err := store.Create(ctx, &backups.Job{Name: "shop", Sources: []string{source},
		TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: filepath.Join(root, "backups")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	job, err := store.Create(ctx, &backups.Job{
		Name: "partner", Sources: local.Sources, TargetKind: backups.TargetSFTP, Encrypt: true,
		Target: backups.TargetConfig{Host: "100.101.1.2", Port: 22, Username: "jdpeer-7a0d3c1e", Path: "/backups", HostKey: peersKey},
		Peer:   peersSender, SourceJobID: local.ID,
		Recovery: &backups.RecoveryPlan{Image: image, Command: []string{"check"}, SchemaVersion: "1", ExpectedOutputDigest: "sha256:" + strings.Repeat("b", 64)},
	}, &backups.TargetSecrets{PrivateKey: key})
	if err != nil {
		t.Fatal(err)
	}
	args := hublink.ExactProjectExport{Project: "shop", Environment: "Production", JobID: job.ID, Keeper: job.Peer}
	exported, err := h.ExportExactProject(ctx, hubCommand, args)
	if err != nil {
		t.Fatal(err)
	}
	def, err := decodeHubTemplate(exported.Template)
	if err != nil || len(def.Inputs) != 1 || def.Inputs[0].Default != "shop.example.com" {
		t.Fatalf("production domain missing: %v", err)
	}
	var plan deploy.StoredExecutionPlan
	plan.SourceConfig.Mode = deploy.SourceModeBlueprint
	plan.Runtime.Image = image
	plan.Runtime.Command = def.Image.Command
	plan.Runtime.Mounts = []deploy.RuntimeMount{{Source: senderVolume, Target: "/data", Ownership: deploy.OwnershipManaged}}
	if !exactRuntimeMatches(&plan, def) {
		t.Fatal("matching blueprint rejected")
	}
	plan.Runtime.Command = []string{"new-command"}
	if exactRuntimeMatches(&plan, def) {
		t.Fatal("accepted original blueprint after runtime override")
	}
	plan.Runtime.Command = def.Image.Command
	plan.Runtime.Image = "other@sha256:" + strings.Repeat("2", 64)
	if exactRuntimeMatches(&plan, def) {
		t.Fatal("accepted new runtime image")
	}
	def.Provenance.ReviewedAt = "2024-01-01"
	digest, err := moveTemplateDigest(def)
	if err != nil {
		t.Fatal(err)
	}
	capture, err := s.moveBackupSource(ctx, job, "another actor", "shop", "")
	if err != nil || capture.template.Digest != digest {
		t.Fatalf("attribution changed the capture identity: %v", err)
	}
	publish(3, `["serve"]`)
	changed, err := s.moveBackupSource(ctx, job, hubCommand.Actor, "shop", "")
	if err != nil || changed.template.Digest == digest {
		t.Fatalf("new command did not change capture identity: %v", err)
	}
	for _, change := range []func(*hublink.ExactProjectExport){
		func(a *hublink.ExactProjectExport) { a.JobID = local.ID },
		func(a *hublink.ExactProjectExport) { a.Keeper = "other-keeper" },
		func(a *hublink.ExactProjectExport) { a.Project = "other" },
		func(a *hublink.ExactProjectExport) { a.Environment = "staging" },
	} {
		wrong := args
		change(&wrong)
		if _, err := h.ExportExactProject(ctx, hubCommand, wrong); err == nil {
			t.Fatalf("accepted %+v", wrong)
		}
	}
	job.Recovery = nil
	if _, err := store.Update(ctx, job.ID, job, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := h.ExportExactProject(ctx, hubCommand, args); err == nil {
		t.Fatal("exported without a recovery plan")
	}
	if _, err := h.ExportProject(ctx, hubCommand, args.Project, args.Environment, true); err != nil {
		t.Fatalf("ordinary export also blocked: %v", err)
	}
}
