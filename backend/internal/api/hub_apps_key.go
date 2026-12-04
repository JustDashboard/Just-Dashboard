package api

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"sync"

	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// The apps heartbeat key on this side (hub-link-protocol.md 7.8.6): every
// project of the Deploy page that is not archived, what project.export of its
// production environment would answer now, what that environment keeps, and
// which backup jobs cover all of it as the deploy backup gate reads covered.
//
// copy, data and the volumes a release writes are worked out once per live
// release and kept until it changes; which jobs cover them is read again at
// every reading, since a job can change without a release.

// hubAppRelease is what is kept of one live release.
type hubAppRelease struct {
	copy, data string
	// persistent and databases are what the release writes, as the backup
	// gate reads them; known is false when a Compose release's volumes could
	// not be read (none of its containers is there), which lists no job.
	persistent []string
	databases  []int64
	known      bool
	domains    []string
}

// hubAppsCache holds hubAppRelease by release id.
type hubAppsCache struct {
	mu       sync.Mutex
	releases map[int64]hubAppRelease
}

// hubAppsRuns reads the apps key again when a deployment run ends: a
// deploy, a stop, a start or a removal of an environment's containers.
type hubAppsRuns struct{ s *Server }

func (o hubAppsRuns) RunStarted(context.Context, deploy.EngineRun) {}

func (o hubAppsRuns) RunFinished(context.Context, deploy.EngineRun) { o.s.hubAppsChanged() }

// hubAppsChanged tells the hub link that a project was made, stopped,
// started or removed.
func (s *Server) hubAppsChanged() {
	if s.modules.hubLink != nil {
		s.modules.hubLink.AppsChanged()
	}
}

func (h *hubApps) Apps(ctx context.Context) ([]hublink.AppFact, error) {
	rows, err := h.s.Store.DB.QueryContext(ctx,
		`SELECT id FROM deploy_projects WHERE archived_at = 0 ORDER BY name`)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	jobs := h.backupJobs(ctx)
	out := make([]hublink.AppFact, 0, len(ids))
	for _, id := range ids {
		p, err := h.s.modules.deployStore.Get(ctx, id)
		if err != nil {
			return nil, err
		}
		fact, err := h.app(ctx, p, jobs)
		if err != nil {
			return nil, err
		}
		out = append(out, fact)
	}
	return out, nil
}

// app is one project's entry.
func (h *hubApps) app(ctx context.Context, p *deploy.Project, jobs hubCoverage) (hublink.AppFact, error) {
	fact := hublink.AppFact{Name: p.Name, Copy: hublink.CopyNoRelease, Data: hublink.DataNone}
	envs, err := h.environments(ctx, p.ID)
	if err != nil {
		return fact, err
	}
	var production *hubAppEnvironment
	var productionRelease int64
	for _, env := range envs {
		if env.Kind == deploy.EnvironmentPreview {
			continue
		}
		state, release, err := h.environmentState(ctx, p.ID, env.ID)
		if err != nil {
			return fact, err
		}
		kind := hublink.EnvStaging
		if env.Kind == deploy.EnvironmentProduction {
			kind = hublink.EnvProduction
		}
		e := hublink.AppEnvironment{Name: env.Name, Kind: kind, State: state}
		if kind == hublink.EnvProduction && production == nil {
			production, productionRelease = &env, release
			fact.Environments = append([]hublink.AppEnvironment{e}, fact.Environments...)
			continue
		}
		fact.Environments = append(fact.Environments, e)
	}
	if production == nil || productionRelease == 0 {
		return fact, nil
	}
	r, err := h.appRelease(ctx, p, *production, productionRelease)
	if err != nil {
		return fact, err
	}
	fact.Copy, fact.Data, fact.Domains = r.copy, r.data, r.domains
	if r.data != hublink.DataNone && r.known {
		fact.Jobs = jobs.covering(ctx, r.persistent, r.databases)
	}
	return fact, nil
}

// environmentState is live, stopped or none, and the live release.
func (h *hubApps) environmentState(ctx context.Context, projectID, environmentID int64) (string, int64, error) {
	runs := h.s.modules.deployRuns
	target, err := runs.EnvironmentExecutionTarget(ctx, projectID, environmentID)
	if errors.Is(err, deploy.ErrEnvironmentNotFound) {
		return hublink.EnvNone, 0, nil
	}
	if err != nil {
		return "", 0, err
	}
	if target.LiveReleaseID == 0 {
		return hublink.EnvNone, 0, nil
	}
	runtime, err := runs.RuntimeForRelease(ctx, target.LiveReleaseID)
	switch {
	case errors.Is(err, deploy.ErrArtifactMissing):
		// An older Compose deployment keeps no runtime record: it runs
		// until its stack is stopped on the Docker page.
		return hublink.EnvLive, target.LiveReleaseID, nil
	case err != nil:
		return "", 0, err
	case runtime.State == "stopped":
		return hublink.EnvStopped, target.LiveReleaseID, nil
	}
	return hublink.EnvLive, target.LiveReleaseID, nil
}

// appRelease is the kept reading of a live release, worked out the first time.
func (h *hubApps) appRelease(ctx context.Context, p *deploy.Project, env hubAppEnvironment, releaseID int64) (hubAppRelease, error) {
	h.apps.mu.Lock()
	r, ok := h.apps.releases[releaseID]
	h.apps.mu.Unlock()
	if ok {
		return r, nil
	}
	r, cache, err := h.readRelease(ctx, p, env, releaseID)
	if err != nil {
		return r, err
	}
	if cache {
		h.apps.mu.Lock()
		if h.apps.releases == nil {
			h.apps.releases = map[int64]hubAppRelease{}
		}
		// Only the live releases matter; one that is no longer live is
		// never asked for again.
		if len(h.apps.releases) > 4*hubMaxApps {
			clear(h.apps.releases)
		}
		h.apps.releases[releaseID] = r
		h.apps.mu.Unlock()
	}
	return r, nil
}

// hubMaxApps is the most projects the key lists.
const hubMaxApps = 100

// readRelease works a live release out: copy from the export's own code,
// data and its storage from the backup gate's reading of the plan, and the
// domains it answers on. cache is false when what it read may change while
// the release stays live (a Compose release whose containers were not there).
func (h *hubApps) readRelease(ctx context.Context, p *deploy.Project, env hubAppEnvironment, releaseID int64) (hubAppRelease, bool, error) {
	r := hubAppRelease{copy: hublink.CopyOK, data: hublink.DataNone, known: true}
	definition, raw, err := h.exportTemplate(ctx, p, env, false, "hub")
	var refusal *exportRefusal
	switch {
	case errors.As(err, &refusal):
		r.copy = refusal.copy
	case err != nil:
		return r, false, err
	case secretInputs(definition) > hublink.MaxExportSecrets:
		r.copy = hublink.CopySettings
	case !hublink.TemplateFits(string(raw), secretInputs(definition)):
		r.copy = hublink.CopyTooLarge
	}
	runs := h.s.modules.deployRuns
	release, err := runs.Release(ctx, releaseID)
	if err != nil {
		return r, false, err
	}
	run, err := runs.Run(ctx, release.Release.RunID)
	if err != nil {
		return r, false, err
	}
	plan, err := runs.ExecutionPlan(ctx, *run)
	if err != nil {
		return r, false, err
	}
	cache := true
	if storage, err := deploy.PlanStorage(plan); err != nil {
		// What the gate could not resolve is never called covered.
		r.data, r.known = hublink.DataVolumes, false
	} else {
		r.persistent, r.databases = storage.Persistent, storage.Databases
		if storage.Compose {
			sources, found := h.composeVolumes(ctx, releaseID)
			r.persistent = append(r.persistent, sources...)
			if !found {
				r.known, cache = false, false
			}
		}
		slices.Sort(r.persistent)
		r.persistent = slices.Compact(r.persistent)
		switch {
		case len(r.databases) > 0:
			r.data = hublink.DataLinked
		case len(r.persistent) > 0 || !r.known:
			r.data = hublink.DataVolumes
		}
	}
	if domains, err := deploy.PlanDomains(plan); err == nil {
		r.domains = domains
	}
	return r, cache, nil
}

// composeVolumes are the writable volumes and host paths of a Compose
// release's containers, by the release label the runtime gives them; found is
// false when none of its containers is there to read.
func (h *hubApps) composeVolumes(ctx context.Context, releaseID int64) ([]string, bool) {
	docker := h.s.modules.docker
	if docker == nil {
		return nil, false
	}
	containers, err := docker.ListContainers(ctx, true)
	if err != nil {
		return nil, false
	}
	id := strconv.FormatInt(releaseID, 10)
	var out []string
	found := false
	for _, c := range containers {
		if c.Labels["io.just-dashboard.release-id"] != id {
			continue
		}
		found = true
		for _, m := range c.Mounts {
			switch {
			case !m.RW:
			case m.Type == "volume" && m.Name != "":
				out = append(out, m.Name)
			case m.Type == "bind" && m.Source != "":
				out = append(out, m.Source)
			}
		}
	}
	return out, found
}

// hubCoverage answers which backup jobs cover what a release writes.
type hubCoverage struct {
	gate *deploymentBackupGate
	jobs []int64
}

// backupJobs is this reading's backup jobs, by id; none without Backups.
func (h *hubApps) backupJobs(ctx context.Context) hubCoverage {
	m := &h.s.modules
	if m.backupStore == nil {
		return hubCoverage{}
	}
	list, err := m.backupStore.List(ctx)
	if err != nil {
		return hubCoverage{}
	}
	out := hubCoverage{gate: newDeploymentBackupGate(m.backupStore, m.backupRunner, m.docker).WithDatabaseSources(h.s.databaseBackupSources)}
	for _, j := range list {
		out.jobs = append(out.jobs, j.ID)
	}
	slices.Sort(out.jobs)
	return out
}

// covering are the jobs that each cover every persistent source and linked
// database, as the deploy backup gate's coverage reads it.
func (c hubCoverage) covering(ctx context.Context, persistent []string, databases []int64) []int64 {
	if c.gate == nil {
		return nil
	}
	var out []int64
	for _, id := range c.jobs {
		job, err := c.gate.store.Get(ctx, id)
		if err != nil {
			continue
		}
		if _, _, _, err := c.gate.coverage(ctx, job, persistent, databases); err == nil {
			out = append(out, id)
		}
	}
	return out
}
