package deploy

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// A Node recipe image is built for its own environment's plan: a start
// command that is next start alone runs Next.js's standalone server, which
// carries none of the rest of the application and works from
// .next/standalone, and any other server leaves out the development
// dependencies nothing it runs needs (build_node_prune.go). Both are decided
// from the plan: a volume mounted inside /app keeps next start over the whole
// application, and a release task that runs in the image keeps its tools.
//
// A promotion runs that image under another environment's plan: staging
// takes a preview's image, production takes staging's, and the target's own
// volumes and release tasks go with it. A preview is built with no release
// task at all, so the image would not have staging's migration tool. So a
// staging or preview build plans for the environments its image can be
// promoted into as well as its own (promotionTargetNeeds): their volumes
// inside /app and their image release tasks count as its own. That makes the
// usual promotion right with nothing to do.
//
// What is left is a target whose plan changed after the source was built: a
// volume or a release task added to production once staging's image existed.
// The image cannot change in a promotion, which builds nothing, so the
// promotion is refused in words that say what to do, and building the
// source again plans for the target's new plan (promotedImageFits).

// NodeImageFacts is what a Node recipe image leaves out, recorded on the
// prepared build so a promotion can tell whether the image fits the
// target's plan. A build recorded before these facts existed, or one that
// leaves nothing out, records none.
type NodeImageFacts struct {
	// Standalone says the image runs Next.js's standalone server in place of
	// a start command that was next start: the server changes its working
	// directory to .next/standalone, and the image has none of the rest of
	// the application.
	Standalone bool `json:"standalone,omitempty"`
	// Pruned says the image's node_modules leave development dependencies
	// out, except what the start command and ReleaseTasks run.
	Pruned bool `json:"pruned,omitempty"`
	// ReleaseTasks are digests of the commands of the release tasks that run
	// in the image whose tools the build kept (releaseTaskCommandDigest).
	ReleaseTasks []string `json:"releaseTasks,omitempty"`
}

// nodeImageFactsOf records a Node server image's layout, or nil when it
// leaves nothing out that a promotion target could need.
func nodeImageFactsOf(layout nodeImageLayout) *NodeImageFacts {
	// serving.start is set only where the image runs the standalone server
	// in place of next start, which changes its working directory whether
	// the runtime stage copies the standalone folder alone or not.
	standalone := layout.serving.start != ""
	if !standalone && !layout.prune {
		return nil
	}
	facts := &NodeImageFacts{Standalone: standalone, Pruned: layout.prune}
	if layout.prune {
		for _, command := range layout.serving.keptTasks {
			facts.ReleaseTasks = append(facts.ReleaseTasks, releaseTaskCommandDigest(command))
		}
	}
	return facts
}

// releaseTaskCommandDigest names a release task's command without storing
// it: the build's record and the target's plan are compared by it.
func releaseTaskCommandDigest(command string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(command)))
	return hex.EncodeToString(sum[:12])
}

// promotedImageFits says whether an image whose build recorded facts can
// run under a target plan with these release tasks and volumes. source and
// target name the two sides in the refusal, as "staging release #4" and
// "production"; rebuild says what builds the source again.
func promotedImageFits(facts *NodeImageFacts, tasks []ReleaseTaskConfig, mounts []RuntimeMount, source, target, rebuild string) error {
	if facts == nil {
		return nil
	}
	if facts.Standalone {
		if mount := runtimeAppMount(mounts); mount != "" {
			return fmt.Errorf("%w: %s runs Next.js's standalone server, which works from .next/standalone, and %s mounts a volume at %s inside the application, where what the server writes by a relative path would miss the volume; a new build keeps next start for it, so %s",
				ErrPromotionIncompatible, source, target, mount, rebuild)
		}
	}
	for _, task := range tasks {
		if task.Runner != ReleaseTaskRunnerImage || strings.TrimSpace(task.Command) == "" {
			continue
		}
		switch {
		case facts.Standalone:
			return fmt.Errorf("%w: %s runs Next.js's standalone server, which has none of the application's tools or files, and %s's release task %q runs in the image; a new build keeps the whole application for it, so %s",
				ErrPromotionIncompatible, source, target, task.Name, rebuild)
		case facts.Pruned && !slices.Contains(facts.ReleaseTasks, releaseTaskCommandDigest(task.Command)):
			return fmt.Errorf("%w: %s was built without the development dependencies nothing it ran needed, and %s's release task %q, which runs in the image, was not part of that build; a new build keeps that task's tools, so %s",
				ErrPromotionIncompatible, source, target, task.Name, rebuild)
		}
	}
	return nil
}

// stagingImageFits is promotedImageFits for a staging release's image
// promoted into production. A redeploy starts the release's own image again,
// so the sentence names the verb that builds one.
func stagingImageFits(source *PromotionSource, tasks []ReleaseTaskConfig, mounts []RuntimeMount) error {
	return promotedImageFits(releaseNodeImageFacts(source.Release.Release), tasks, mounts,
		fmt.Sprintf("staging release #%d's image", source.Release.Release.Number), "production",
		"build staging again with Rebuild without cache (a redeploy starts this same image) and promote the new release")
}

// releaseNodeImageFacts is what a release's build recorded of its Node
// image, from the release's provenance.
func releaseNodeImageFacts(release Release) *NodeImageFacts {
	var provenance struct {
		Builder PreparedBuild `json:"builder"`
	}
	if json.Unmarshal(release.Provenance, &provenance) != nil {
		return nil
	}
	return provenance.Builder.NodeImage
}

// environmentPlansAt reads an environment's build and runtime plans at a
// revision, the desired one when revision is not positive.
func environmentPlansAt(ctx context.Context, q promotionQuery, environmentID int64, revision int) (BuildPlanConfig, RuntimePlanConfig, error) {
	var build BuildPlanConfig
	var runtime RuntimePlanConfig
	if revision <= 0 {
		if err := q.QueryRowContext(ctx, `SELECT desired_revision FROM deploy_environments WHERE id = ?`, environmentID).Scan(&revision); err != nil {
			if err == sql.ErrNoRows {
				return build, runtime, ErrEnvironmentNotFound
			}
			return build, runtime, err
		}
	}
	var buildJSON, runtimeJSON string
	if err := q.QueryRowContext(ctx, `
		SELECT b.config_json, r.config_json FROM deploy_build_plans b
		  JOIN deploy_runtime_plans r ON r.environment_id = b.environment_id AND r.revision = b.revision
		 WHERE b.environment_id = ? AND b.revision = ?`, environmentID, revision).Scan(&buildJSON, &runtimeJSON); err != nil {
		if err == sql.ErrNoRows {
			return build, runtime, fmt.Errorf("%w: the plan is missing", ErrInvalidPlan)
		}
		return build, runtime, err
	}
	if json.Unmarshal([]byte(buildJSON), &build) != nil || json.Unmarshal([]byte(runtimeJSON), &runtime) != nil {
		return build, runtime, ErrInvalidPlan
	}
	return build, runtime, nil
}

// promotionTargetNeeds are the image release task commands and the first
// volume inside /app of the environments an image built for environmentID
// can be promoted into, from their desired plans: production for staging,
// and staging and then production for a preview, when the project has a
// staging environment. Production is promoted into nothing.
func (s *OrchestrationStore) promotionTargetNeeds(ctx context.Context, projectID, environmentID int64) ([]string, string, error) {
	var kind EnvironmentKind
	if err := s.db.QueryRowContext(ctx, `SELECT kind FROM deploy_environments WHERE id = ?`, environmentID).Scan(&kind); err != nil {
		return nil, "", err
	}
	var targets []EnvironmentKind
	switch kind {
	case EnvironmentStaging:
		targets = []EnvironmentKind{EnvironmentProduction}
	case EnvironmentPreview:
		targets = []EnvironmentKind{EnvironmentStaging, EnvironmentProduction}
	default:
		return nil, "", nil
	}
	tasks, mount := []string{}, ""
	for _, target := range targets {
		var targetID int64
		err := s.db.QueryRowContext(ctx, `SELECT id FROM deploy_environments WHERE project_id = ? AND kind = ? AND archived_at = 0 ORDER BY id LIMIT 1`,
			projectID, target).Scan(&targetID)
		if err == sql.ErrNoRows {
			if target == EnvironmentStaging {
				// A preview reaches production only through staging.
				break
			}
			continue
		}
		if err != nil {
			return nil, "", err
		}
		build, runtime, err := environmentPlansAt(ctx, s.db, targetID, 0)
		if errors.Is(err, ErrInvalidPlan) || errors.Is(err, ErrEnvironmentNotFound) {
			// A target whose plan cannot be read is not this build's to
			// refuse: its promotion reads the plan again and says why.
			continue
		}
		if err != nil {
			return nil, "", err
		}
		for _, command := range imageReleaseTasks(build.ReleaseTasks) {
			if !slices.Contains(tasks, command) {
				tasks = append(tasks, command)
			}
		}
		if mount == "" {
			mount = runtimeAppMount(runtime.Mounts)
		}
	}
	return tasks, mount, nil
}
