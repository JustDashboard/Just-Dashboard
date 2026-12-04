package api

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"runtime"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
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
	type row struct {
		id   int64
		name string
	}
	rows, err := h.s.Store.DB.QueryContext(ctx,
		`SELECT id, name FROM deploy_projects WHERE archived_at = 0 ORDER BY name`)
	if err != nil {
		return nil, err
	}
	var projects []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.name); err != nil {
			rows.Close()
			return nil, err
		}
		projects = append(projects, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	reading := &hubAppsReading{h: h, jobs: h.backupJobs(ctx)}
	out := make([]hublink.AppFact, 0, len(projects))
	var unread []string
	var firstErr error
	for _, p := range projects {
		fact, err := reading.project(ctx, p.id)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			// One project that cannot be read is left out and counted, not
			// the list: the others are still known.
			unread = append(unread, p.name)
			firstErr = cmp.Or(firstErr, err)
			fact = hublink.AppFact{Name: p.name, Unread: true}
		}
		out = append(out, fact)
	}
	if len(unread) > 0 {
		h.unreadLog(unread, firstErr)
	}
	return out, nil
}

// unreadLog says once per reading which projects the key left out. It names
// them and the first cause, and nothing of their settings.
func (h *hubApps) unreadLog(names []string, cause error) {
	log := h.s.Log
	if log == nil {
		log = slog.Default()
	}
	log.Warn("the hub's apps key left out projects it could not read", "count", len(names),
		"projects", strings.Join(names[:min(len(names), 5)], ", "), "err", cause)
}

// hubAppsReading is one reading of the key: the backup jobs and the
// containers are read once for every project of it.
type hubAppsReading struct {
	h    *hubApps
	jobs hubCoverage

	containersRead bool
	containers     []dockerx.Container
	containersErr  error
}

// project is one project's entry, or an error that leaves it out. A fault
// while reading it is that project's alone.
func (r *hubAppsReading) project(ctx context.Context, id int64) (fact hublink.AppFact, err error) {
	defer func() {
		if v := recover(); v != nil {
			// A value a panic carries is not logged unless it is the
			// runtime's own: it could hold what the project was reading.
			what := fmt.Sprintf("%T", v)
			if re, ok := v.(runtime.Error); ok {
				what = re.Error()
			}
			err = fmt.Errorf("a fault in the dashboard itself while reading project %d (%s)\n%s", id, what, debug.Stack())
		}
	}()
	p, err := r.h.s.modules.deployStore.Get(ctx, id)
	if err != nil {
		return fact, err
	}
	return r.h.app(ctx, p, r)
}

// listContainers is every container, read once per reading.
func (r *hubAppsReading) listContainers(ctx context.Context) ([]dockerx.Container, error) {
	if !r.containersRead {
		r.containersRead = true
		if docker := r.h.s.modules.docker; docker != nil {
			r.containers, r.containersErr = docker.ListContainers(ctx, true)
		} else {
			r.containersErr = errors.New("docker is not available")
		}
	}
	return r.containers, r.containersErr
}

// app is one project's entry.
func (h *hubApps) app(ctx context.Context, p *deploy.Project, reading *hubAppsReading) (hublink.AppFact, error) {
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
	r, err := h.appRelease(ctx, p, *production, productionRelease, reading)
	if err != nil {
		return fact, err
	}
	fact.Copy, fact.Data, fact.Domains = r.copy, r.data, r.domains
	if r.data != hublink.DataNone && r.known {
		fact.Jobs = reading.jobs.covering(ctx, r.persistent, r.databases)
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
func (h *hubApps) appRelease(ctx context.Context, p *deploy.Project, env hubAppEnvironment, releaseID int64, reading *hubAppsReading) (hubAppRelease, error) {
	h.apps.mu.Lock()
	r, ok := h.apps.releases[releaseID]
	h.apps.mu.Unlock()
	if ok {
		return r, nil
	}
	r, cache, err := h.readRelease(ctx, p, env, releaseID, reading)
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
func (h *hubApps) readRelease(ctx context.Context, p *deploy.Project, env hubAppEnvironment, releaseID int64, reading *hubAppsReading) (hubAppRelease, bool, error) {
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
			sources, found := reading.composeVolumes(ctx, releaseID)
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
func (r *hubAppsReading) composeVolumes(ctx context.Context, releaseID int64) ([]string, bool) {
	containers, err := r.listContainers(ctx)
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
	jobs []*backups.Job
}

// backupJobs is this reading's backup jobs, the ones the backupJobs key
// lists and backup.run takes, each read once; none without Backups. Its gate
// resolves each job's paths, each volume and each linked database once for
// the whole reading.
func (h *hubApps) backupJobs(ctx context.Context) hubCoverage {
	m := &h.s.modules
	if m.backupStore == nil {
		return hubCoverage{}
	}
	list, err := m.backupStore.List(ctx)
	if err != nil {
		return hubCoverage{}
	}
	out := hubCoverage{gate: newDeploymentBackupGate(m.backupStore, m.backupRunner, m.docker).
		WithDatabaseSources(h.s.databaseBackupSources).remembering()}
	for _, j := range list {
		// An imported job is another server's record: the hub is never told
		// of it and backup.run refuses it (hubBackupJobs).
		if !j.Imported {
			out.jobs = append(out.jobs, j)
		}
	}
	slices.SortFunc(out.jobs, func(a, b *backups.Job) int { return cmp.Compare(a.ID, b.ID) })
	return out
}

// covering are the jobs that each cover every persistent source and linked
// database, as the deploy backup gate's coverage reads it.
func (c hubCoverage) covering(ctx context.Context, persistent []string, databases []int64) []int64 {
	if c.gate == nil {
		return nil
	}
	var out []int64
	for _, job := range c.jobs {
		if _, _, _, err := c.gate.coverage(ctx, job, persistent, databases); err == nil {
			out = append(out, job.ID)
		}
	}
	return out
}
