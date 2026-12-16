package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
)

// The kinds of hub 0.8 on this side (hub-link-protocol.md 7.10): what
// project.export, project.import, project.stop, project.start,
// blueprint.list, blueprint.get and deploy.blueprint do, through the code the
// deployment pages run. A draft, a commit, a run asked for and a template
// imported are recorded as the page records them, with the hub as who did it.

// hubApps is the hub link's AppsHost.
type hubApps struct {
	s *Server
	// observer is preflight's view of the host: the page's own.
	observer deploy.PreflightObserver
	// mu holds the read-change-write of what project.stop remembers, and of
	// what project.restore records.
	mu sync.Mutex
	// restore is what backup.key.seal and project.restore run on beside the
	// deployment code (hub_apps_restore.go).
	restore hubRestoreDeps
	// apps keeps what the apps key read of each live release (hub_apps_key.go).
	apps hubAppsCache
	// naming is held by a restore from committing or finding its project
	// until its record names it, and after a restart from before the link
	// takes a command until it has looked, longer when a project of the name
	// is open; an ask for project.restore reads under it. One for every name
	// (hub_apps_restore.go, nameHold).
	naming nameHold
}

// hubAppsHost is the host, or none on a build without deployments. It also
// has every deployment run's end read the apps key again (hub_apps_key.go).
func (s *Server) hubAppsHost() hublink.AppsHost {
	m := &s.modules
	if m.deployPlanning == nil || m.deployRuns == nil || m.deployStore == nil || m.deploySources == nil {
		return nil
	}
	if m.deployEngine != nil {
		m.deployEngine.WithObservers(hubAppsRuns{s})
	}
	h := &hubApps{s: s, restore: s.restoreDeps()}
	if m.deployPreflight != nil {
		h.observer = m.deployPreflight
	}
	return h
}

// hubAppEnvironment is one environment of a project, as these kinds read it.
type hubAppEnvironment struct {
	ID         int64
	Name, Slug string
	Kind       deploy.EnvironmentKind
}

// project is the project of that name that is not archived.
func (h *hubApps) project(ctx context.Context, name string) (*deploy.Project, error) {
	var id int64
	err := h.s.Store.DB.QueryRowContext(ctx,
		`SELECT id FROM deploy_projects WHERE name = ? AND archived_at = 0`, name).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, accountlink.RefuseWith(accountlink.ReasonNotFound, "there is no project named %s on this server", name)
	}
	if err != nil {
		return nil, err
	}
	return h.s.modules.deployStore.Get(ctx, id)
}

// environments are a project's environments that are not archived, oldest
// first.
func (h *hubApps) environments(ctx context.Context, projectID int64) ([]hubAppEnvironment, error) {
	rows, err := h.s.Store.DB.QueryContext(ctx,
		`SELECT id, name, slug, kind FROM deploy_environments WHERE project_id = ? AND archived_at = 0 ORDER BY id`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []hubAppEnvironment
	for rows.Next() {
		var e hubAppEnvironment
		if err := rows.Scan(&e.ID, &e.Name, &e.Slug, &e.Kind); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (h *hubApps) record(ctx context.Context, c accountlink.CommandContext, action, target string, detail map[string]any) {
	if h.s.Audit == nil {
		return
	}
	e := audit.Entry{Actor: c.Actor, Action: action, Target: target, Success: true}
	if len(detail) > 0 {
		detail["command"] = c.ID
		if raw, err := json.Marshal(detail); err == nil {
			e.Detail = string(raw)
		}
	}
	h.s.Audit.Record(context.WithoutCancel(ctx), e)
}

// ----- project.export (7.10.1) -----

// exportRefusal is why an environment's live release makes no template, as a
// word of the apps key's copy (7.8.6) and the refusal project.export answers.
type exportRefusal struct {
	copy string
	err  error
}

func (e *exportRefusal) Error() string { return e.err.Error() }
func (e *exportRefusal) Unwrap() error { return e.err }

// exportTemplate is "Save as template" of an environment's live release,
// without keeping it. A refusal that is about this app is an *exportRefusal
// carrying the apps key's word and project.export's refusal; anything else
// is a failure.
func (h *hubApps) exportTemplate(ctx context.Context, p *deploy.Project, env hubAppEnvironment, keepDomain bool, actor string) (*blueprint.Blueprint, []byte, error) {
	return h.exportRelease(ctx, p, env, keepDomain, actor, 0)
}

// A nonzero release pins the production plan being checked for exact recovery.
func (h *hubApps) exportRelease(ctx context.Context, p *deploy.Project, env hubAppEnvironment, keepDomain bool, actor string, release int64) (*blueprint.Blueprint, []byte, error) {
	runs := h.s.modules.deployRuns
	live, err := runs.LiveRelease(ctx, env.ID)
	if errors.Is(err, deploy.ErrArtifactMissing) || errors.Is(err, deploy.ErrEnvironmentNotFound) {
		return nil, nil, &exportRefusal{hublink.CopyNoRelease, accountlink.RefuseWith(accountlink.ReasonInvalid,
			"%s of %s has never gone live; a template is made from the plan a running release was deployed with", env.Name, p.Name)}
	}
	if err != nil {
		return nil, nil, err
	}
	run, err := runs.Run(ctx, live.Release.RunID)
	if err != nil {
		return nil, nil, err
	}
	plan, err := runs.ExecutionPlan(ctx, *run)
	if err != nil {
		return nil, nil, err
	}
	definition, raw, err := h.s.modules.deployPlanning.DeploymentTemplate(ctx, plan, run.ID, env.ID,
		deploy.DeploymentTemplateRequest{
			DeploymentID: p.ID, EnvironmentID: env.ID, Name: p.Name, Slug: p.Name,
			Description: "Copied from the project " + p.Name + " (" + env.Name + ") of another server by the hub.",
		}, actor)
	if errors.Is(err, deploy.ErrInvalidTemplate) {
		word := hublink.CopySettings
		if deploy.BuildsFromSource(plan.SourceConfig) {
			word = hublink.CopySource
		}
		return nil, nil, &exportRefusal{word, accountlink.RefuseWith(accountlink.ReasonInvalid, "%s", deploy.TemplateRefusal(err))}
	}
	if err != nil {
		return nil, nil, err
	}
	if keepDomain {
		if definition, raw, err = keepTheDomain(plan, definition, raw); err != nil {
			return nil, nil, err
		}
	}
	// namedForRestore fills From using the frozen managed volume names.
	definition, raw, err = namedForRestore(plan, definition, raw)
	if err != nil {
		return nil, nil, err
	}
	if release != 0 && (live.Release.ID != release || !exactRuntimeMatches(plan, definition)) {
		return nil, nil, accountlink.RefuseWith(accountlink.ReasonNotSupported, "the exported definition differs from the production runtime")
	}
	return definition, raw, nil
}

// keepTheDomain gives the template's domain inputs, as their default, the
// domain the release's plan answers on (the one the template made its input):
// a move arrives with its domain set, and the owner moves only its DNS
// record (7.10.1).
func keepTheDomain(plan *deploy.StoredExecutionPlan, definition *blueprint.Blueprint, raw []byte) (*blueprint.Blueprint, []byte, error) {
	domains, err := deploy.PlanDomains(plan)
	if err != nil {
		return nil, nil, err
	}
	domain := ""
	if len(domains) > 0 {
		domain = domains[0]
	}
	changed := false
	for i := range definition.Inputs {
		if domain != "" && definition.Inputs[i].Kind == blueprint.InputDomain && definition.Inputs[i].Default == "" {
			definition.Inputs[i].Default, changed = domain, true
		}
	}
	if !changed {
		return definition, raw, nil
	}
	raw, err = blueprint.PrepareUserTemplate(definition)
	if err != nil {
		return nil, nil, &exportRefusal{hublink.CopySettings, accountlink.RefuseWith(accountlink.ReasonInvalid,
			"the template with its domain kept is not one this server can keep: %s",
			deploy.TemplateRefusal(fmt.Errorf("%w: %v", deploy.ErrInvalidTemplate, err)))}
	}
	return definition, raw, nil
}

// environmentNamed is a project's environment by the name project.export names
// it: its name, failing that its slug, failing that a name that differs only
// in case (a committed project's first environment is named "production",
// which a hub may show as Production).
func environmentNamed(envs []hubAppEnvironment, name string) *hubAppEnvironment {
	for _, match := range []func(hubAppEnvironment) bool{
		func(e hubAppEnvironment) bool { return e.Name == name },
		func(e hubAppEnvironment) bool { return e.Slug == name },
		func(e hubAppEnvironment) bool { return strings.EqualFold(e.Name, name) },
	} {
		for i := range envs {
			if match(envs[i]) {
				return &envs[i]
			}
		}
	}
	return nil
}

func (h *hubApps) ExportProject(ctx context.Context, c accountlink.CommandContext, name, environment string, keepDomain bool) (hublink.ProjectTemplate, error) {
	p, err := h.project(ctx, name)
	if err != nil {
		return hublink.ProjectTemplate{}, err
	}
	envs, err := h.environments(ctx, p.ID)
	if err != nil {
		return hublink.ProjectTemplate{}, err
	}
	env := environmentNamed(envs, environment)
	if env == nil {
		return hublink.ProjectTemplate{}, accountlink.RefuseWith(accountlink.ReasonNotFound,
			"%s has no environment named %s", name, environment)
	}
	if env.Kind == deploy.EnvironmentPreview {
		return hublink.ProjectTemplate{}, accountlink.RefuseWith(accountlink.ReasonNotFound,
			"%s of %s is a preview, which is never copied; name the environment it previews", env.Name, name)
	}
	definition, raw, err := h.exportTemplate(ctx, p, *env, keepDomain, c.Actor)
	if err != nil {
		var refusal *exportRefusal
		if errors.As(err, &refusal) {
			return hublink.ProjectTemplate{}, refusal.err
		}
		return hublink.ProjectTemplate{}, err
	}
	if keepDomain {
		// keepDomain is a move. What its last step on the other server
		// would refuse of this template is refused here, before the hub
		// stops the app and takes its final backup.
		if err := h.moveRefusal(ctx, p, *env, definition, string(raw)); err != nil {
			return hublink.ProjectTemplate{}, err
		}
	}
	return hublink.ProjectTemplate{Template: string(raw), Secrets: secretInputs(definition)}, nil
}

// moveRefusal is why a move of this export could not end, nil when it can. A
// move of an app that keeps data ends in project.restore, which holds the
// template to movableTemplate. One that keeps none ends in project.import,
// which takes a Compose template as a copy does, so only a database of this
// server's Databases page stands in its way. What the app keeps is what the
// apps key says of it (7.8.6), which is what the hub chooses the last step by.
func (h *hubApps) moveRefusal(ctx context.Context, p *deploy.Project, env hubAppEnvironment, definition *blueprint.Blueprint, raw string) error {
	_, release, err := h.environmentState(ctx, p.ID, env.ID)
	if err != nil {
		return err
	}
	if release != 0 {
		r, err := h.appRelease(ctx, p, env, release, &hubAppsReading{h: h})
		if err != nil {
			return err
		}
		if r.data == hublink.DataNone {
			return noLinkedDatabase(definition, raw)
		}
	}
	return movableTemplate(definition, raw)
}

func secretInputs(definition *blueprint.Blueprint) int {
	n := 0
	for _, in := range definition.Inputs {
		if in.Kind == blueprint.InputSecret {
			n++
		}
	}
	return n
}

// needsPerson is why a definition cannot be committed from the hub with the
// values given: a secret input (typed only on this server), or a required
// input with no value and no default. Empty when nothing is missing.
func needsPerson(definition *blueprint.Blueprint, values map[string]string) string {
	if secretInputs(definition) > 0 {
		return hublink.DraftSecrets
	}
	for _, in := range definition.Inputs {
		if in.Required && strings.TrimSpace(values[in.Name]) == "" && strings.TrimSpace(in.Default) == "" {
			return hublink.DraftInputs
		}
	}
	return ""
}

// ----- project.import (7.10.2) -----

func (h *hubApps) ImportProject(ctx context.Context, c accountlink.CommandContext, template, name string) (hublink.AppOutcome, error) {
	definition, err := decodeHubTemplate(template)
	if err != nil {
		return hublink.AppOutcome{}, err
	}
	id, err := h.placeTemplate(ctx, c, definition)
	if err != nil {
		return hublink.AppOutcome{}, err
	}
	definition.ID = id
	return h.openApp(ctx, c, appRequest{
		Name: name, Definition: definition, Why: needsPerson(definition, nil),
		Source: deploy.DraftSourceConfig{
			Kind: deploy.BlueprintSourceKind(definition), Mode: deploy.SourceModeBlueprint,
			BlueprintID: id, BlueprintVersion: definition.Version,
		},
	})
}

// decodeHubTemplate reads a template as the Templates page's import does, and
// gives one with no id the id its name makes; one this server would not keep
// is refused with invalid.
func decodeHubTemplate(template string) (*blueprint.Blueprint, error) {
	definition, err := blueprint.DecodeUserTemplate([]byte(template))
	if err != nil {
		return nil, accountlink.RefuseWith(accountlink.ReasonInvalid, "the template is not one this server can keep: %s",
			deploy.TemplateRefusal(fmt.Errorf("%w: %v", deploy.ErrInvalidTemplate, err)))
	}
	if definition.ID == "" {
		if definition.ID, err = blueprint.UserID(definition.Name); err != nil {
			return nil, accountlink.RefuseWith(accountlink.ReasonInvalid, "the template has no id and its name makes none")
		}
	}
	return definition, nil
}

// maxTemplateSuffix bounds the names tried for an imported template whose id
// is taken by a different one.
const maxTemplateSuffix = 20

// placeTemplate keeps the definition as a template of this server's and
// answers its id: the template already kept under its id or a numbered one
// when that one is the same definition, else a new one under the first id
// that is free. An owner's template is never changed.
func (h *hubApps) placeTemplate(ctx context.Context, c accountlink.CommandContext, definition *blueprint.Blueprint) (string, error) {
	// From names a volume of the server the template was exported on, for
	// a restore to find its data by. The definition kept and opened here is
	// this server's, and a template downloaded from its Templates page must
	// not carry another server's volume names.
	for i := range definition.Volumes {
		definition.Volumes[i].From = ""
	}
	base := definition.ID
	for n := 1; n <= maxTemplateSuffix; n++ {
		id := base
		if n > 1 {
			suffix := "-" + strconv.Itoa(n)
			id = strings.TrimRight(base[:min(len(base), 64-len(suffix))], "-") + suffix
		}
		definition.ID = id
		want, err := blueprint.PrepareUserTemplate(definition)
		if err != nil {
			return "", accountlink.RefuseWith(accountlink.ReasonInvalid, "the template is not one this server can keep: %s",
				deploy.TemplateRefusal(fmt.Errorf("%w: %v", deploy.ErrInvalidTemplate, err)))
		}
		var stored string
		err = h.s.Store.DB.QueryRowContext(ctx, `SELECT definition_json FROM deploy_templates WHERE slug = ?`, id).Scan(&stored)
		if err == nil {
			if stored == string(want) {
				return id, nil
			}
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
		encoded, err := json.Marshal(definition)
		if err != nil {
			return "", err
		}
		created, err := h.s.modules.deployPlanning.ImportTemplate(ctx, encoded, c.Actor)
		if errors.Is(err, deploy.ErrInvalidTemplate) {
			return "", accountlink.RefuseWith(accountlink.ReasonInvalid, "the template is not one this server can keep: %s", deploy.TemplateRefusal(err))
		}
		if err != nil {
			return "", err
		}
		h.record(ctx, c, "deploy.template.import", created.ID, map[string]any{"version": created.Version})
		return created.ID, nil
	}
	return "", accountlink.RefuseWith(accountlink.ReasonInvalid,
		"%d templates named like %s are already on this server and each differs from this one; remove some on the Templates page", maxTemplateSuffix, base)
}

// ----- What import and deploy.blueprint share -----

// appRequest is a project to open from a definition: its name, the source a
// draft saves, and why a person must finish it, when the caller already knows.
type appRequest struct {
	Name       string
	Definition *blueprint.Blueprint
	Source     deploy.DraftSourceConfig
	Why        string
	// NoDeploy commits without queueing the first deployment, and Opened,
	// when set, hears the project it made or found: project.restore writes
	// the new project's volumes before anything starts on them.
	NoDeploy bool
	Fresh    bool // exact recovery never takes over a matching project or draft
	Opened   *openedApp
	// Naming, when set, is taken just before the commit, or before a project
	// of the name found already opened is answered, and the caller lets it
	// go: project.restore holds the name from then until its record names
	// the project.
	Naming func(ctx context.Context) error
}

// openedApp is the committed project an appRequest made or found.
type openedApp struct {
	ProjectID, EnvironmentID int64
	PlanRevision             int
}

// draftOwner is the account a draft the hub leaves belongs to: the oldest
// administrator that is not disabled, whose New project page then offers it
// among its unfinished setups. Any administrator opens it by its path. The
// draft's maker is recorded as the hub (owner_username), which is also how a
// command asked again finds the draft it left.
func (h *hubApps) draftOwner(ctx context.Context) (int64, error) {
	var id int64
	err := h.s.Store.DB.QueryRowContext(ctx,
		`SELECT id FROM users WHERE role = ? AND disabled = 0 ORDER BY id LIMIT 1`, string(auth.RoleAdmin)).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, accountlink.RefuseWith(accountlink.ReasonNotSupported,
			"this server has no administrator to leave a draft to; add one first")
	}
	return id, err
}

func draftPath(id string) string { return "/deploy/new?draft=" + id }

func projectPath(id int64) string { return "/deploy/" + strconv.FormatInt(id, 10) }

// openApp makes the draft the page would make, checks it as the page does and
// commits it when nothing is left for a person (7.10.2). Asked again for the
// same name and template, it answers what it answered before.
func (h *hubApps) openApp(ctx context.Context, c accountlink.CommandContext, req appRequest) (hublink.AppOutcome, error) {
	if out, done, err := h.alreadyOpened(ctx, c, req); done || err != nil {
		if done && req.Fresh {
			return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonUnsafe, "this project or draft already exists")
		}
		return out, err
	}
	planning := h.s.modules.deployPlanning
	owner, err := h.draftOwner(ctx)
	if err != nil {
		return hublink.AppOutcome{}, err
	}
	draft, err := planning.Create(ctx, owner, c.Actor)
	if err != nil {
		return hublink.AppOutcome{}, err
	}
	h.record(ctx, c, "deploy.draft.create", draft.ID, map[string]any{"name": req.Name})
	profile := deploy.ProfileService
	switch {
	case req.Definition.Profile == blueprint.ProfileGame:
		profile = deploy.ProfileGame
	case req.Definition.IsCompose():
		profile = deploy.ProfileCompose
	}
	draft, err = planning.Save(ctx, draft.ID, owner, true, deploy.DraftSaveRequest{
		Revision: draft.Revision, Step: deploy.DraftIntent,
		Intent: &deploy.DraftIntentConfig{Name: req.Name, Profile: profile},
	})
	if err == nil {
		source := req.Source
		draft, err = planning.Save(ctx, draft.ID, owner, true, deploy.DraftSaveRequest{
			Revision: draft.Revision, Step: deploy.DraftSource, Source: &source,
		})
	}
	if err != nil {
		// A name or source the page would refuse is the command's to fix,
		// so no half-made draft is left behind for it.
		_ = planning.Discard(ctx, draft.ID, owner, true)
		return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonInvalid, "%s", deployRefusal(err))
	}
	left := func(why string, cause ...error) (hublink.AppOutcome, error) {
		out := hublink.AppOutcome{Path: draftPath(draft.ID), Why: why}
		if len(cause) > 0 && cause[0] != nil {
			out.Detail = deployRefusal(cause[0])
		}
		return out, nil
	}
	// What a person must fill is the reason when there is one: a source
	// that cannot be checked without it is checked again once they have.
	unchecked := hublink.DraftUnchecked
	if req.Why != "" {
		unchecked = req.Why
	}
	detection, err := h.s.modules.deploySources.Analyze(ctx, *draft.Data.Source)
	if err != nil {
		return left(unchecked, err)
	}
	if draft, err = planning.SaveDetection(ctx, draft.ID, owner, true, draft.Revision, detection); err != nil {
		return left(unchecked, err)
	}
	// The page takes the selected candidate's profile once detection names
	// one (draft.ts, detectAndResolve); the preflight reads it, so a web app
	// checked as a service would be refused a strategy the page allows.
	if candidate := selectedCandidate(&detection); candidate != nil && candidate.Profile != draft.Data.Intent.Profile {
		intent := *draft.Data.Intent
		intent.Profile = candidate.Profile
		if draft, err = planning.Save(ctx, draft.ID, owner, true, deploy.DraftSaveRequest{
			Revision: draft.Revision, Step: deploy.DraftIntent, Intent: &intent,
		}); err != nil {
			return left(unchecked, err)
		}
	}
	if req.Why != "" {
		return left(req.Why)
	}
	// The hub holds no host authority: a plan that asks for it is blocked here
	// as it is for a deploy key, and waits for the owner.
	preflight, err := deploy.PreflightDraftWithSource(ctx, draft, h.observer, h.s.deploymentSourceInspector(), false)
	if err != nil {
		return left(hublink.DraftUnchecked, err)
	}
	if draft, err = planning.SavePreflight(ctx, draft.ID, owner, true, draft.Revision, preflight); err != nil {
		return left(hublink.DraftUnchecked, err)
	}
	if why, err := h.domainHeld(ctx, draft.Data.Configuration); err != nil {
		return left(hublink.DraftUnchecked, err)
	} else if why != "" {
		return left(hublink.DraftBlocked, errors.New(why))
	}
	acknowledged := []string{}
	for _, f := range preflight.Findings {
		switch f.Severity {
		case deploy.PreflightBlocked, deploy.PreflightDecision:
			return left(hublink.DraftBlocked, errors.New(f.Title))
		case deploy.PreflightWarning:
			acknowledged = append(acknowledged, f.Code)
		}
	}
	if req.Naming != nil {
		if err := req.Naming(ctx); err != nil {
			return hublink.AppOutcome{}, err
		}
	}
	commitCtx := ctx
	if req.Fresh {
		// The local template may have been edited or replaced since import.
		// Compare the actual frozen source that the commit will persist.
		if !verifiedRestoreSource(draft.Data.Source, req) {
			return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonUnsafe, "the verified template changed before commit")
		}
		commitCtx = deploy.WithHubRestore(ctx, c.ID, req.Name)
	}
	result, err := planning.Commit(commitCtx, draft.ID, owner, true,
		deploy.DraftCommitRequest{Revision: draft.Revision, AcknowledgedWarnings: acknowledged})
	if errors.Is(err, deploy.ErrPreflightBlocked) {
		return left(hublink.DraftBlocked)
	}
	if err != nil {
		return hublink.AppOutcome{}, fmt.Errorf("the draft %s could not be committed: %s", draft.ID, deployRefusal(err))
	}
	scheduled := h.s.blueprintSchedules(ctx, draft, result)
	h.s.registerStackAs(ctx, c.Actor, draft, result)
	h.record(ctx, c, "deploy.create", strconv.FormatInt(result.ProjectID, 10), map[string]any{
		"draftId": draft.ID, "environmentId": result.EnvironmentID, "planRevision": result.PlanRevision,
		"created": result.Created, "blueprintSchedules": scheduled, "acknowledgedWarnings": acknowledged,
	})
	out := hublink.AppOutcome{Deployed: true, Project: req.Name, Path: projectPath(result.ProjectID)}
	if req.Opened != nil {
		*req.Opened = openedApp{ProjectID: result.ProjectID, EnvironmentID: result.EnvironmentID, PlanRevision: result.PlanRevision}
	}
	if req.NoDeploy {
		return out, nil
	}
	project, err := h.s.modules.deployStore.Get(ctx, result.ProjectID)
	if err != nil {
		return out, err
	}
	run, err := h.s.enqueueNormalizedDeploymentAtSource(ctx, project, result.EnvironmentID, deploy.OperationDeploy, 0,
		deploy.TriggerManual, c.Actor, "hub-"+c.ID, nil, "", "", 0)
	if err != nil {
		return out, fmt.Errorf("%s is created, but its first deployment could not be queued: %s; deploy it from its page", req.Name, deployRefusal(err))
	}
	h.record(ctx, c, "deploy.run.request", strconv.FormatInt(run.ID, 10), map[string]any{
		"deploymentId": result.ProjectID, "environmentId": result.EnvironmentID, "operation": deploy.OperationDeploy,
	})
	return out, nil
}

// domainHeld is why a plan the hub opens may not take one of its domains
// without a person: the name this dashboard is reached by, which the
// preflight's claims (the host proxy's sites) do not hold, or a domain
// another project's plan names and does not serve yet. Empty when neither.
func (h *hubApps) domainHeld(ctx context.Context, configuration *deploy.PlanConfiguration) (string, error) {
	if configuration == nil {
		return "", nil
	}
	own := proxysvc.DashboardHost(h.s.Cfg.Site)
	for _, d := range configuration.Domains {
		name := strings.ToLower(strings.TrimSuffix(d.Hostname, "."))
		if own != "" && (name == own || (strings.HasPrefix(name, "*.") && strings.Count(own, ".") == strings.Count(name, ".") &&
			strings.HasSuffix(own, name[1:]))) {
			return name + " is the name this dashboard is reached by; a person decides on this server whether an app answers on it", nil
		}
		var project string
		err := h.s.Store.DB.QueryRowContext(ctx, `SELECT p.name FROM deploy_dependencies d
			JOIN deploy_environments e ON e.id = d.environment_id
			JOIN deploy_projects p ON p.id = e.project_id
			WHERE d.kind = 'domain' AND lower(d.resource_id) = ? AND e.archived_at = 0 AND p.archived_at = 0
			LIMIT 1`, name).Scan(&project)
		switch {
		case err == nil:
			return name + " is a domain of the project " + project + " on this server", nil
		case !errors.Is(err, sql.ErrNoRows):
			return "", err
		}
	}
	return "", nil
}

// alreadyOpened answers a command that asks again for what it already got: a
// project of that name made from the same template or blueprint, version and
// inputs, or a draft the hub left for it that nobody has finished. A project
// of that name made otherwise is refused. A draft of that name made with
// other inputs is not this ask: a corrected deploy.blueprint after a draft
// that blocked opens a new one.
func (h *hubApps) alreadyOpened(ctx context.Context, c accountlink.CommandContext, req appRequest) (hublink.AppOutcome, bool, error) {
	var projectID int64
	err := h.s.Store.DB.QueryRowContext(ctx,
		`SELECT id FROM deploy_projects WHERE name = ? AND archived_at = 0`, req.Name).Scan(&projectID)
	switch {
	case err == nil:
		runs := h.s.modules.deployRuns
		if env, revision, err := runs.ProductionEnvironment(ctx, projectID); err == nil {
			if source, err := runs.SourceConfiguration(ctx, env, revision); err == nil && sameAsk(source, req) {
				if req.Naming != nil {
					// Found is as good as made for a restore: until its record
					// names the project, an ask would read it as nobody's.
					if err := req.Naming(ctx); err != nil {
						return hublink.AppOutcome{}, true, err
					}
				}
				if req.Opened != nil {
					*req.Opened = openedApp{ProjectID: projectID, EnvironmentID: env}
				}
				return hublink.AppOutcome{Deployed: true, Project: req.Name, Path: projectPath(projectID)}, true, nil
			}
		}
		return hublink.AppOutcome{}, true, accountlink.RefuseWith(accountlink.ReasonInvalid,
			"a project named %s is already on this server; choose another name", req.Name)
	case !errors.Is(err, sql.ErrNoRows):
		return hublink.AppOutcome{}, true, err
	}
	rows, err := h.s.Store.DB.QueryContext(ctx, `SELECT id, data_json FROM deploy_drafts
		WHERE owner_username = ? AND key_id = 0 AND committed_project_id = 0 AND expires_at > ?
		ORDER BY created_at DESC`, c.Actor, time.Now().Unix())
	if err != nil {
		return hublink.AppOutcome{}, true, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			return hublink.AppOutcome{}, true, err
		}
		var data deploy.DraftData
		if json.Unmarshal([]byte(raw), &data) != nil || data.Intent == nil || data.Source == nil {
			continue
		}
		if data.Intent.Name != req.Name || !sameAsk(*data.Source, req) {
			continue
		}
		why := req.Why
		if why == "" {
			why = hublink.DraftBlocked
			if data.Detection == nil {
				why = hublink.DraftUnchecked
			}
		}
		return hublink.AppOutcome{Path: draftPath(id), Why: why}, true, nil
	}
	return hublink.AppOutcome{}, false, rows.Err()
}

// sameAsk reports whether a saved source is what req asks for: the same
// blueprint or template, version and inputs. A secret input is typed on this
// server and never sent through the hub, so it is not compared: a draft a
// person finished is still the hub's ask.
func sameAsk(saved deploy.DraftSourceConfig, req appRequest) bool {
	if saved.Mode != deploy.SourceModeBlueprint || saved.BlueprintID != req.Source.BlueprintID ||
		saved.BlueprintVersion != req.Source.BlueprintVersion {
		return false
	}
	secret := map[string]bool{}
	if req.Definition != nil {
		for _, in := range req.Definition.Inputs {
			if in.Kind == blueprint.InputSecret {
				secret[in.Name] = true
			}
		}
	}
	sent := func(inputs map[string]string) map[string]string {
		out := map[string]string{}
		for name, value := range inputs {
			if !secret[name] {
				out[name] = value
			}
		}
		return out
	}
	return maps.Equal(sent(saved.BlueprintInputs), sent(req.Source.BlueprintInputs))
}

// deployRefusal is the sentence the deployment code gave, without the word
// its sentinel puts in front.
func deployRefusal(err error) string {
	msg := err.Error()
	for _, sentinel := range []error{
		deploy.ErrInvalidPlan, deploy.ErrInvalidSource, deploy.ErrUnsupportedSource, deploy.ErrInvalidTemplate,
	} {
		msg = strings.TrimPrefix(msg, sentinel.Error()+": ")
	}
	return msg
}

// ----- blueprint.list, blueprint.get and deploy.blueprint (7.10.4, 7.10.5) -----

// hubEntry is a blueprint as the list carries it.
func hubEntry(b *blueprint.Blueprint) hublink.BlueprintEntry {
	origin := hublink.OriginBuiltin
	if blueprint.IsUserID(b.ID) {
		origin = hublink.OriginUser
	}
	return hublink.BlueprintEntry{
		ID: b.ID, Name: b.Name, Version: b.Version, Category: string(b.Category), Origin: origin,
		MemoryMB: blueprintMemory(b),
	}
}

// blueprintMemory is the memory a blueprint asks for: its own, or for a
// Compose template what its services ask for together; 0 when none says.
func blueprintMemory(b *blueprint.Blueprint) int64 {
	if b.Resources.MemoryMB > 0 {
		return int64(b.Resources.MemoryMB)
	}
	total := int64(0)
	for _, svc := range b.Services {
		total += int64(max(svc.Resources.MemoryMB, 0))
	}
	return total
}

// offered reports whether the hub may deploy b: this server can, it is not
// retired, it asks for neither privileged mode nor the host's network, the
// list can carry it, and its plan is one the preflight lets through without
// host authority, which the hub never has. The list, blueprint.get and
// deploy.blueprint all hold a blueprint to it.
func offered(b *blueprint.Blueprint) bool {
	if ok, _ := blueprint.DeploymentSupport(b); !ok || b.Retired != "" || b.Security.Privileged || b.Security.HostNetwork {
		return false
	}
	return hublink.Listable(hubEntry(b)) && withoutHostAuthority(b)
}

// builtinAuthority keeps withoutHostAuthority's answer for each built-in, by
// id and version: what this binary ships does not change while it runs.
var builtinAuthority sync.Map

// withoutHostAuthority reports whether some render of b the blueprint itself
// vouches for (its fixtures) passes the preflight's test of host authority,
// so deploying it is not always blocked for the hub. One whose every render
// would be blocked is not offered; deploy.blueprint holds the inputs it is
// sent to the same test before anything is spent.
func withoutHostAuthority(b *blueprint.Blueprint) bool {
	key := b.ID + "@" + b.Version
	builtin := !blueprint.IsUserID(b.ID)
	if builtin {
		if v, ok := builtinAuthority.Load(key); ok {
			return v.(bool)
		}
	}
	ok := false
	for _, fixture := range b.Fixtures {
		if !deploy.BlueprintRequiresHostAuthority(b, fixture.Inputs) {
			ok = true
			break
		}
	}
	if builtin {
		builtinAuthority.Store(key, ok)
	}
	return ok
}

// catalogue is every blueprint the hub may be offered: the built-ins this
// build carries and the server's own templates.
func (h *hubApps) catalogue(ctx context.Context) ([]*blueprint.Blueprint, error) {
	builtins, err := blueprint.Catalog()
	if err != nil {
		return nil, err
	}
	out := make([]*blueprint.Blueprint, 0, len(builtins))
	for _, b := range builtins {
		if offered(b) {
			out = append(out, b)
		}
	}
	templates, err := h.s.modules.deployPlanning.UserTemplates(ctx)
	if err != nil {
		return nil, err
	}
	for _, t := range templates {
		if t.Summary.UnavailableReason != "" {
			continue
		}
		b, err := h.s.modules.deployPlanning.ResolveTemplate(ctx, t.ID, "")
		if err != nil {
			continue
		}
		if offered(b) {
			out = append(out, b)
		}
	}
	return out, nil
}

func (h *hubApps) Blueprints(ctx context.Context) ([]hublink.BlueprintEntry, error) {
	catalogue, err := h.catalogue(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]hublink.BlueprintEntry, 0, len(catalogue))
	for _, b := range catalogue {
		out = append(out, hubEntry(b))
	}
	return out, nil
}

// resolve is the blueprint of that id in the catalogue: a built-in, or one of
// this server's templates. One that is not there is not_found; one the list
// leaves out is answered with offered false.
func (h *hubApps) resolve(ctx context.Context, id string) (*blueprint.Blueprint, bool, error) {
	b, err := h.s.modules.deployPlanning.ResolveTemplate(ctx, id, "")
	if errors.Is(err, blueprint.ErrNotFound) {
		return nil, false, accountlink.RefuseWith(accountlink.ReasonNotFound, "the catalogue of this server has no blueprint %s", id)
	}
	if err != nil {
		return nil, false, err
	}
	return b, offered(b), nil
}

func (h *hubApps) Blueprint(ctx context.Context, id string) (hublink.BlueprintInfo, error) {
	b, ok, err := h.resolve(ctx, id)
	if err != nil {
		return hublink.BlueprintInfo{}, err
	}
	if !ok {
		// The hub is offered nothing the list leaves out, so it has no form.
		return hublink.BlueprintInfo{}, accountlink.RefuseWith(accountlink.ReasonNotFound,
			"the catalogue this server offers the hub has no blueprint %s", id)
	}
	info := hublink.BlueprintInfo{
		ID: b.ID, Name: b.Name, Version: b.Version, Category: string(b.Category),
		Description: b.Description, MemoryMB: blueprintMemory(b),
	}
	for _, in := range b.Inputs {
		out := hublink.BlueprintInput{
			Name: in.Name, Kind: string(in.Kind), Label: in.Label, Description: in.Description,
			Required: in.Required, Advanced: in.Advanced,
		}
		if in.Kind != blueprint.InputSecret {
			out.Default, out.AcceptURL = in.Default, in.AcceptURL
			if in.Kind == blueprint.InputText {
				out.Pattern = in.Pattern
			}
			// Render holds a value to a bound that is not 0 (blueprint.Render).
			if in.Kind == blueprint.InputNumber || in.Kind == blueprint.InputMemory {
				if in.Minimum != 0 {
					out.Minimum = ptr(int64(in.Minimum))
				}
				if in.Maximum != 0 {
					out.Maximum = ptr(int64(in.Maximum))
				}
			}
			for _, ch := range in.Choices {
				out.Choices = append(out.Choices, hublink.BlueprintChoice{Value: ch.Value, Label: ch.Label})
			}
		}
		info.Inputs = append(info.Inputs, out)
	}
	return info, nil
}

func (h *hubApps) DeployBlueprint(ctx context.Context, c accountlink.CommandContext, d hublink.BlueprintDeploy) (hublink.AppOutcome, error) {
	b, ok, err := h.resolve(ctx, d.Blueprint)
	if err != nil {
		return hublink.AppOutcome{}, err
	}
	if !ok {
		return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonUnsafe,
			"%s is not offered to the hub: it asks for access to the host (privileged mode, the host's network, the Docker socket, capabilities or devices), or this server cannot run it; deploy it on this server's own New project page", b.ID)
	}
	if b.Version != d.Version {
		return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonNotFound,
			"The catalogue changed: this server carries %s %s, not %s; ask blueprint.list again", b.ID, b.Version, d.Version)
	}
	declared := map[string]blueprint.Input{}
	for _, in := range b.Inputs {
		declared[in.Name] = in
	}
	for name := range d.Inputs {
		in, ok := declared[name]
		switch {
		case !ok:
			return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonInvalid, "%s is not an input of %s", name, b.ID)
		case in.Kind == blueprint.InputSecret:
			return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonInvalid,
				"%s is a secret, which is typed on this server's own dashboard and never sent through the hub", name)
		}
	}
	// The values are held to the blueprint's own rules before anything is
	// made or spent: a wrong one is the command's to fix.
	if _, err := blueprint.Render(b, d.Inputs); err != nil {
		return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonInvalid, "%s",
			strings.TrimPrefix(err.Error(), blueprint.ErrInvalidInput.Error()+": "))
	}
	// With these inputs the preflight would block it for the hub: refused
	// before a budget is spent or a draft left that only blocks.
	if deploy.BlueprintRequiresHostAuthority(b, d.Inputs) {
		return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonUnsafe,
			"%s with these inputs asks for access to the host, which the hub never has; deploy it on this server's own New project page", b.ID)
	}
	req := appRequest{
		Name: d.Name, Definition: b, Why: needsPerson(b, d.Inputs),
		Source: deploy.DraftSourceConfig{
			Kind: deploy.BlueprintSourceKind(b), Mode: deploy.SourceModeBlueprint,
			BlueprintID: b.ID, BlueprintVersion: b.Version, BlueprintInputs: d.Inputs,
		},
	}
	// Asked again, it answers what it made and spends nothing more: it
	// starts nothing new.
	if out, done, err := h.alreadyOpened(ctx, c, req); done || err != nil {
		if done && req.Fresh {
			return hublink.AppOutcome{}, accountlink.RefuseWith(accountlink.ReasonUnsafe, "this project or draft already exists")
		}
		return out, err
	}
	if err := h.s.hubSpend(c); err != nil {
		return hublink.AppOutcome{}, err
	}
	return h.openApp(ctx, c, req)
}

// selectedCandidate is the candidate detection selected, or its first.
func selectedCandidate(d *deploy.DetectionResult) *deploy.DetectedCandidate {
	if d == nil || len(d.Candidates) == 0 {
		return nil
	}
	for i := range d.Candidates {
		if d.Candidates[i].ID == d.SelectedID {
			return &d.Candidates[i]
		}
	}
	return &d.Candidates[0]
}
