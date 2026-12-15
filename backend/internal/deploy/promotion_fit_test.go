package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
)

func TestPromotedImageFitsTheTargetsVolumesAndReleaseTasks(t *testing.T) {
	t.Parallel()
	migrate := ReleaseTaskConfig{Name: "migrate", Command: "npx prisma migrate deploy", Runner: ReleaseTaskRunnerImage}
	onHost := ReleaseTaskConfig{Name: "on the host", Command: "npx knex migrate:latest"}
	inside := []RuntimeMount{{Source: "data", Target: "/app/data"}}
	outside := []RuntimeMount{{Source: "data", Target: "/data"}}
	standalone := &NodeImageFacts{Standalone: true}
	pruned := &NodeImageFacts{Pruned: true, ReleaseTasks: []string{releaseTaskCommandDigest(" npx prisma migrate deploy ")}}
	for _, test := range []struct {
		name   string
		facts  *NodeImageFacts
		tasks  []ReleaseTaskConfig
		mounts []RuntimeMount
		want   string
	}{
		{name: "an image that left nothing out", tasks: []ReleaseTaskConfig{migrate}, mounts: inside},
		{name: "standalone, a volume outside the application", facts: standalone, tasks: []ReleaseTaskConfig{onHost}, mounts: outside},
		{name: "standalone, a volume inside the application", facts: standalone, mounts: inside, want: "mounts a volume at /app/data inside the application"},
		{name: "standalone, a release task in the image", facts: standalone, tasks: []ReleaseTaskConfig{migrate}, want: `release task "migrate" runs in the image`},
		{name: "pruned, the task it kept tools for", facts: pruned, tasks: []ReleaseTaskConfig{migrate, onHost}, mounts: inside},
		{name: "pruned, a task it was not built for", facts: pruned, tasks: []ReleaseTaskConfig{{Name: "seed", Command: "npx prisma db seed", Runner: ReleaseTaskRunnerImage}},
			want: `release task "seed", which runs in the image, was not part of that build`},
	} {
		err := promotedImageFits(test.facts, test.tasks, test.mounts, "staging release #4's image", "production", "deploy staging again")
		switch {
		case test.want == "" && err != nil:
			t.Errorf("%s: %v", test.name, err)
		case test.want != "" && (!errors.Is(err, ErrPromotionIncompatible) || !strings.Contains(err.Error(), test.want) ||
			!strings.Contains(err.Error(), "deploy staging again")):
			t.Errorf("%s: %v, want %q", test.name, err, test.want)
		}
	}
}

// What a Next.js build records: the standalone server when next start alone
// is switched to it, nothing left out-of-the-ordinary when a volume inside
// the application keeps next start but its development dependencies go.
func TestNextBuildRecordsWhatItsImageLeavesOut(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name  string
		mount string
		want  NodeImageFacts
	}{
		{name: "standalone", want: NodeImageFacts{Standalone: true}},
		{name: "a volume inside the application", mount: "/app/uploads", want: NodeImageFacts{Pruned: true}},
	} {
		builder := NewArtifactBuilder(&artifactBackendFake{})
		builder.typeCheckBeside = func() bool { return false }
		prepared, err := builder.Prepare(context.Background(), typeCheckApp(t, "16.4.6", nil), BuildPlanConfig{
			Method: BuildRecipe, Recipe: "node", PackageManager: "bun", BuildCommand: "bun run build", StartCommand: "bun run start",
			appMount: test.mount,
		}, false, "just-dashboard/deployment-7:run-1")
		if err != nil {
			t.Fatal(err)
		}
		if prepared.NodeImage == nil || prepared.NodeImage.Standalone != test.want.Standalone || prepared.NodeImage.Pruned != test.want.Pruned {
			t.Errorf("%s: NodeImage = %#v, want %#v", test.name, prepared.NodeImage, test.want)
		}
	}
}

// setRuntimeMounts gives an environment's first runtime plan these mounts,
// replacing the immutable row under its id as setReleaseTasks does.
func setRuntimeMounts(t *testing.T, f *releaseStoreFixture, environmentID int64, mounts ...RuntimeMount) {
	t.Helper()
	var id, created int64
	var raw, preview string
	if err := f.base.DB.QueryRow(`SELECT id, config_json, preview, created_at FROM deploy_runtime_plans WHERE environment_id = ? AND revision = 1`,
		environmentID).Scan(&id, &raw, &preview, &created); err != nil {
		t.Fatal(err)
	}
	var runtime RuntimePlanConfig
	if err := json.Unmarshal([]byte(raw), &runtime); err != nil {
		t.Fatal(err)
	}
	runtime.Mounts = mounts
	encoded, _ := json.Marshal(runtime)
	if _, err := f.base.DB.Exec(`DELETE FROM deploy_runtime_plans WHERE id = ?`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := f.base.DB.Exec(`INSERT INTO deploy_runtime_plans(id, environment_id, revision, config_json, preview, digest, created_at) VALUES(?, ?, 1, ?, ?, ?, ?)`,
		id, environmentID, string(encoded), preview, digestBytes(encoded), created); err != nil {
		t.Fatal(err)
	}
}

// A staging image built before production mounted a volume inside the
// application, or took a release task the image was not built for, is
// refused at the request, in the confirmation and in the queue, in words
// that say to deploy staging again; one that fits goes through.
func TestPromotionRefusesAStagingImageProductionsPlanOutgrew(t *testing.T) {
	t.Parallel()
	f := newStagingFixture(t)
	ctx := context.Background()
	created, err := f.variables.CreateStagingEnvironment(ctx, f.projectID, StagingRequest{Actor: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	staging := created.Environment.ID
	standalone := stagedReleaseBuilt(t, f, staging, fakeContentDigest("standalone"),
		PreparedBuild{Method: BuildRecipe, Recipe: "node", NodeImage: &NodeImageFacts{Standalone: true}})
	accepted := func(run *EngineRun, err error) error {
		// Out of the queue, so the next staged release claims its own run.
		if err == nil {
			_, err = f.base.DB.Exec("UPDATE deploy_runs SET state = 'cancelled', status = 'cancelled', ended_at = ? WHERE id = ?", f.now.Unix(), run.ID)
		}
		return err
	}
	queued, err := enqueuePromotion(t, f, standalone.Release.ID)
	if err != nil {
		t.Fatalf("a standalone image into production with no volume inside /app = %v", err)
	}
	queuedRun, err := f.runs.Run(ctx, queued.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := accepted(queued, nil); err != nil {
		t.Fatal(err)
	}

	setRuntimeMounts(t, f, f.envID, RuntimeMount{Source: "uploads", Target: "/app/public/uploads"})
	// A redeploy starts the same image again, so the sentence names the
	// verb that builds a new one.
	if _, err := enqueuePromotion(t, f, standalone.Release.ID); !errors.Is(err, ErrPromotionIncompatible) ||
		!strings.Contains(err.Error(), "/app/public/uploads") || !strings.Contains(err.Error(), "build staging again with Rebuild without cache") {
		t.Fatalf("a standalone image into production with a volume inside /app = %v", err)
	}
	// The confirmation names the misfit beside the image and what would
	// change, rather than in place of them.
	view, err := f.runs.PromotionPreview(ctx, f.projectID, f.envID, standalone.Release.ID, heldImages{fakeContentDigest("standalone"): true})
	if err != nil || len(view.Blockers) != 1 || view.Blockers[0].Code != "promotion_incompatible" ||
		!strings.Contains(view.Blockers[0].Message, "standalone server") || view.Source.ImageID != fakeContentDigest("standalone") ||
		!view.Source.ImagePresent || view.Detail.Status != statusAvailable {
		t.Fatalf("the confirmation = %#v, %v", view, err)
	}
	// The render step holds a run queued before the change to the plan it
	// froze, which here is the one the volume was added to.
	promotion := promotionFromRun(*queuedRun)
	if promotion == nil {
		t.Fatalf("the queued run carries no promotion: %s", queuedRun.Metadata)
	}
	if _, err := f.runs.promotionSourceForRun(ctx, *queuedRun, promotion, &StoredExecutionPlan{}); !errors.Is(err, ErrPromotionIncompatible) {
		t.Fatalf("the render step = %v", err)
	}
	// The queue holds the same line for a request read before the change.
	source := standalone
	metadata, _ := json.Marshal(map[string]any{"promotion": ReleasePromotion{
		EnvironmentID: staging, ReleaseID: source.Release.ID, ImageID: fakeContentDigest("standalone"),
		ImageDigest: source.Release.ImageDigest, SourceKind: PromotionFromStaging,
	}})
	if _, _, err := f.runs.Enqueue(ctx, RunRequest{
		ProjectID: f.projectID, EnvironmentID: f.envID, Operation: OperationPromote, Trigger: TriggerManual,
		Actor: "admin", RequestDigest: "promote-standalone", PlanRevision: 1, Metadata: metadata, Steps: PromotionStepKeys,
	}); !errors.Is(err, ErrPromotionIncompatible) {
		t.Fatalf("the queue = %v", err)
	}

	// A pruned image goes wherever its tasks' tools went with it.
	pruned := stagedReleaseBuilt(t, f, staging, fakeContentDigest("pruned"), PreparedBuild{Method: BuildRecipe, Recipe: "node",
		NodeImage: &NodeImageFacts{Pruned: true, ReleaseTasks: []string{releaseTaskCommandDigest("npx prisma migrate deploy")}}})
	setReleaseTasks(t, f, f.envID, ReleaseTaskConfig{Name: "migrate", Command: "npx prisma migrate deploy", TimeoutSeconds: 60, Env: []string{}, Runner: ReleaseTaskRunnerImage})
	if err := accepted(enqueuePromotion(t, f, pruned.Release.ID)); err != nil {
		t.Fatalf("a pruned image with production's task's tools = %v", err)
	}
	setReleaseTasks(t, f, f.envID, ReleaseTaskConfig{Name: "seed", Command: "npx prisma db seed", TimeoutSeconds: 60, Env: []string{}, Runner: ReleaseTaskRunnerImage})
	if _, err := enqueuePromotion(t, f, pruned.Release.ID); !errors.Is(err, ErrPromotionIncompatible) ||
		!strings.Contains(err.Error(), `release task "seed"`) {
		t.Fatalf("a pruned image without production's task's tools = %v", err)
	}
	// A release built before the record existed is promoted as before.
	old := stagedRelease(t, f, staging, fakeContentDigest("before-the-record"))
	if err := accepted(enqueuePromotion(t, f, old.Release.ID)); err != nil {
		t.Fatalf("an image with no record = %v", err)
	}
}

// A preview is built with no release task, so its build plans for staging's
// and production's; an image that missed staging's task is refused in a
// preview's words.
func TestPreviewPromotionRefusesAnImageStagingsPlanOutgrew(t *testing.T) {
	t.Parallel()
	f := newPreviewPromotionFixture(t)
	ctx := context.Background()
	_, preview, _ := f.approvedPreview(t, 7, strings.Repeat("c", 40), "acme/app", "")
	imageID := fakeContentDigest("standalone-preview")
	stagedReleaseBuilt(t, f.releaseStoreFixture, preview.EnvironmentID, imageID,
		PreparedBuild{Method: BuildRecipe, Recipe: "node", NodeImage: &NodeImageFacts{Standalone: true}})
	if _, err := f.enqueuePreviewPromotion(t, f.staging, 7); err != nil {
		t.Fatalf("a standalone preview into staging with nothing it needs = %v", err)
	}

	setReleaseTasks(t, f.releaseStoreFixture, f.staging, ReleaseTaskConfig{Name: "migrate", Command: "npx prisma migrate deploy", TimeoutSeconds: 60, Env: []string{}, Runner: ReleaseTaskRunnerImage})
	if _, err := f.enqueuePreviewPromotion(t, f.staging, 7); refusalCode(err) != "preview_promotion_incompatible" ||
		!errors.Is(err, ErrPromotionIncompatible) || !strings.Contains(err.Error(), "build PR #7's preview again") {
		t.Fatalf("a standalone preview into staging with an image release task = %v", err)
	}
	view, err := f.runs.PromotionPreviewFor(ctx, f.projectID, f.staging, PromotionRequest{Source: PromotionFromPreview, PreviewNumber: 7}, heldImages{imageID: true})
	if err != nil || len(view.Blockers) != 1 || view.Blockers[0].Code != "preview_promotion_incompatible" {
		t.Fatalf("the confirmation = %#v, %v", view, err)
	}

	// What the preview's next build plans for: staging's task and, through
	// staging, production's volume inside the application.
	setRuntimeMounts(t, f.releaseStoreFixture, f.envID, RuntimeMount{Source: "data", Target: "/app/data"})
	tasks, mount, err := f.runs.promotionTargetNeeds(ctx, f.projectID, preview.EnvironmentID)
	if err != nil || !slices.Equal(tasks, []string{"npx prisma migrate deploy"}) || mount != "/app/data" {
		t.Fatalf("a preview's targets = %q %q %v", tasks, mount, err)
	}
	if tasks, mount, err := f.runs.promotionTargetNeeds(ctx, f.projectID, f.staging); err != nil || len(tasks) != 0 || mount != "/app/data" {
		t.Fatalf("staging's targets = %q %q %v", tasks, mount, err)
	}
	if tasks, mount, err := f.runs.promotionTargetNeeds(ctx, f.projectID, f.envID); err != nil || tasks != nil || mount != "" {
		t.Fatalf("production's targets = %q %q %v", tasks, mount, err)
	}
	// A target whose plan cannot be read does not fail the build; its
	// promotion reads the plan again and refuses in words.
	if _, err := f.base.DB.Exec(`UPDATE deploy_environments SET desired_revision = 99 WHERE id = ?`, f.envID); err != nil {
		t.Fatal(err)
	}
	if tasks, mount, err := f.runs.promotionTargetNeeds(ctx, f.projectID, f.staging); err != nil || len(tasks) != 0 || mount != "" {
		t.Fatalf("staging's targets with production's plan unreadable = %q %q %v", tasks, mount, err)
	}
	if _, err := f.base.DB.Exec(`UPDATE deploy_environments SET desired_revision = 1 WHERE id = ?`, f.envID); err != nil {
		t.Fatal(err)
	}
	// Without staging a preview is promoted nowhere.
	if _, err := f.base.DB.Exec(`UPDATE deploy_environments SET archived_at = 1 WHERE id = ?`, f.staging); err != nil {
		t.Fatal(err)
	}
	if tasks, mount, err := f.runs.promotionTargetNeeds(ctx, f.projectID, preview.EnvironmentID); err != nil || len(tasks) != 0 || mount != "" {
		t.Fatalf("a preview's targets with no staging = %q %q %v", tasks, mount, err)
	}
}
