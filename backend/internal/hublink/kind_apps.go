package hublink

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// The kinds of hub 0.8 (hub-link-protocol.md 7.10): copying an app's
// definition between servers, stopping and starting a project, the key a
// server answers so another can seal its archive key to it, and deploying from
// the catalogue this build carries. What they do runs on the dashboard's own
// deployment code, which the api package hands over as an AppsHost; this file
// is the wire: the arguments each kind takes, the data it answers, and the
// refusals that are the protocol's rather than the work's.
//
// Nothing secret travels. A template leaves with its secret values left out
// (each is a secret input), a person types every secret on this server's own
// pages, and the only key answered is the public half of one this server
// keeps sealed.

// The two capabilities of these kinds (protocol 7.5).
const (
	CapabilityAppsTransfer = "apps.transfer"
	CapabilityAppsDeploy   = "apps.deploy"
)

// appsDataRoom is the 48 KiB of data a kind that says LargeData may answer
// (7.3.1): project.export, blueprint.list and blueprint.get.
const appsDataRoom = 48 << 10

// The limits of the arguments (7.10).
const (
	maxTemplateArg    = 48 << 10
	maxInputs         = 64
	maxInputValue     = 4096
	maxEnvironmentArg = 64
	maxVersionArg     = 32
	// maxEnvironmentsCount is the most project.stop and project.start
	// count, the hub's range for both (protocol 7.10.3).
	maxEnvironmentsCount = 8
	// The canonical arguments of a command are at most maxArgs, and at most
	// maxTemplateArgs for one that carries a template (7.10, Sizes).
	maxArgs         = 8 << 10
	maxTemplateArgs = 64 << 10
)

// The bounds of what the copy and catalogue kinds answer (7.10.1, 7.10.4).
const (
	// MaxExportSecrets is the most secret inputs a template the hub carries
	// may ask for.
	MaxExportSecrets   = 200
	maxBlueprints      = 400
	maxBlueprintInputs = 64
	maxChoices         = 50
)

var (
	// A project's name, as deployments name it (deploy's projectNameRe).
	projectArgPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	// A blueprint's id and an input's name, as the catalogue names them.
	blueprintIDPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$`)
	// A blueprint's version, at most maxVersionArg characters.
	blueprintVersionPattern = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
)

// AppsHost is what the kinds of hub 0.8 run on: the dashboard's deployments,
// templates and catalogue (api/hub_apps.go). Each method's error is the
// result's: a refusal or failure with a word (accountlink.RefuseWith,
// FailWith), or a failure. Each that changes something records it as a
// person's action is recorded, with c.Actor as who did it.
type AppsHost interface {
	// ExportProject is "Save as template" of the live release of a project's
	// environment, without storing it: the definition in its stored form.
	// keepDomain gives the domain input the environment's domain as its
	// default (a move); otherwise it has none (a copy).
	ExportProject(ctx context.Context, c accountlink.CommandContext, project, environment string, keepDomain bool) (ProjectTemplate, error)
	// Apps is every project that is not archived, by name, as the apps
	// heartbeat key lists them (apps_key.go).
	Apps(ctx context.Context) ([]AppFact, error)
	// ImportProject keeps template as a template of this server's and opens
	// a project named name from it (7.10.2).
	ImportProject(ctx context.Context, c accountlink.CommandContext, template, name string) (AppOutcome, error)
	// StopProject stops every environment of a project that is not a
	// preview and has something running, waits until each has stopped, and
	// remembers which it stopped. It spends the destructive budget when it
	// stops one.
	StopProject(ctx context.Context, c accountlink.CommandContext, project string) (StopOutcome, error)
	// StartProject starts what StopProject remembered and forgets it,
	// answering how many it started.
	StartProject(ctx context.Context, c accountlink.CommandContext, project string) (int, error)
	// Blueprints is the catalogue this server deploys for a hub: the
	// built-ins this build carries and the server's own templates, leaving
	// out what it cannot deploy and what is privileged or uses the host's
	// network.
	Blueprints(ctx context.Context) ([]BlueprintEntry, error)
	// Blueprint is one blueprint of that catalogue and what it asks for.
	Blueprint(ctx context.Context, id string) (BlueprintInfo, error)
	// DeployBlueprint opens a project from a blueprint of the catalogue
	// (7.10.5). It spends the destructive budget first, unless the command
	// is asked again for what it already made.
	DeployBlueprint(ctx context.Context, c accountlink.CommandContext, d BlueprintDeploy) (AppOutcome, error)
	// RestoreHost runs backup.key.recipient, backup.key.seal and
	// project.restore (kind_apps_restore.go).
	RestoreHost
}

// ProjectTemplate is an exported definition: its stored JSON, and how many
// secret inputs a server importing it asks a person for.
type ProjectTemplate struct {
	Template string
	Secrets  int
}

// ExactProjectExport identifies the partner job the Hub will run after
// stopping the project. A different job covering the same app cannot vouch
// for this job's sources or recovery plan.
type ExactProjectExport struct {
	Project, Environment, Keeper string
	JobID                        int64
}

type exactProjectExporter interface {
	exactAppsHost
	ExportExactProject(context.Context, accountlink.CommandContext, ExactProjectExport) (ProjectTemplate, error)
}

// AppOutcome is where an import or a deployment from the catalogue ended:
// committed and deploying, or a draft a person finishes on this server.
type AppOutcome struct {
	// Deployed is true once the project exists and its first deployment is
	// queued; Project is then its name.
	Deployed bool
	Project  string
	// Path is the page on this dashboard: the project's, or the draft's.
	Path string
	// Why is the draft's reason, one of the Draft* words, and Detail the
	// sentence that says it for a person: the output's, never data.
	Why, Detail string
}

// Why a draft was left for a person (7.10.2).
const (
	DraftSecrets   = "secrets"
	DraftInputs    = "inputs"
	DraftBlocked   = "blocked"
	DraftUnchecked = "unchecked"
)

// StopOutcome is what project.stop did: the environments it stopped, and
// those it found with nothing running (said in the output, not the data).
type StopOutcome struct {
	Stopped, Skipped int
}

// BlueprintEntry is one blueprint of the list (7.10.4). Origin is
// OriginBuiltin or OriginUser; MemoryMB is 0 when it does not say.
type BlueprintEntry struct {
	ID, Name, Version, Category, Origin string
	MemoryMB                            int64
}

// Where a blueprint of the list comes from.
const (
	OriginBuiltin = "builtin"
	OriginUser    = "user"
)

// BlueprintInfo is one blueprint and the inputs it asks for.
type BlueprintInfo struct {
	ID, Name, Version, Category, Description string
	MemoryMB                                 int64
	Inputs                                   []BlueprintInput
}

// BlueprintInput is one input as the hub may show it. A secret input carries
// its name, kind, label, description and whether it is required, and never a
// value.
type BlueprintInput struct {
	Name, Kind, Label, Description string
	Required, Advanced             bool
	Default                        string
	// Minimum and Maximum bound a number or a memory input; nil when unset.
	Minimum, Maximum *int64
	// Pattern is the expression a text value must match.
	Pattern string
	Choices []BlueprintChoice
	// AcceptURL is the agreement an accept input refers to.
	AcceptURL string
}

// BlueprintChoice is one value of a choice input.
type BlueprintChoice struct {
	Value, Label string
}

// BlueprintDeploy is deploy.blueprint's arguments.
type BlueprintDeploy struct {
	Blueprint, Version, Name string
	Inputs                   map[string]string
}

// appsKinds are the kinds of hub 0.8 this build runs; none without a host.
// It also makes the apps heartbeat key's reading (apps_key.go), which each of
// them that can change the key has taken again after it, with a heartbeat
// when that reading lands.
func (s *Service) appsKinds(h AppsHost) []Kind {
	if h == nil {
		return nil
	}
	s.apps = newAppsReport(h, func() { s.engine.HeartbeatSoon() })
	kinds := []Kind{
		{Kind: accountlink.Kind{
			Name: "project.export", Scope: accountlink.ScopeOperate, Capability: CapabilityAppsTransfer,
			Parse: argsWithin(maxArgs, parseProjectExport), LargeData: true, Target: exportTarget,
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				a := v.(projectExportArgs)
				var t ProjectTemplate
				var err error
				if a.Exact {
					host, supports := h.(exactProjectExporter)
					if !supports || !c.Scope.Includes(accountlink.ScopeMaintain) || !host.ExactRecoverySupported(ctx, c.ServerID) {
						return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonNotSupported, "verified recovery is unavailable on this link")
					}
					if a.Keeper == c.ServerID {
						return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonUnsafe, "the keeper must be another server")
					}
					t, err = host.ExportExactProject(ctx, c, a.ExactProjectExport)
				} else {
					t, err = h.ExportProject(ctx, c, a.Project, a.Environment, a.KeepDomain)
				}
				if err != nil {
					return accountlink.Answer{}, err
				}
				return exportAnswer(a, t)
			},
		}},
		{Kind: accountlink.Kind{
			Name: "project.import", Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse:  argsWithin(maxTemplateArgs, parseProjectImport),
			Target: func(v any) string { return v.(projectImportArgs).Name },
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				a := v.(projectImportArgs)
				out, err := h.ImportProject(ctx, c, a.Template, a.Name)
				if err != nil {
					return accountlink.Answer{}, err
				}
				return outcomeAnswer(out), nil
			},
		}},
		{Kind: accountlink.Kind{
			Name: "project.stop", Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse: parseProjectOnly, Target: func(v any) string { return v.(string) },
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				out, err := h.StopProject(ctx, c, v.(string))
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{
					Output: fmt.Sprintf("%s: %s stopped, %s with nothing running", v.(string),
						environments(out.Stopped), environments(out.Skipped)),
					Data: map[string]any{"stopped": min(out.Stopped, maxEnvironmentsCount)},
				}, nil
			},
		}},
		{Kind: accountlink.Kind{
			Name: "project.start", Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse: parseProjectOnly, Target: func(v any) string { return v.(string) },
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				n, err := h.StartProject(ctx, c, v.(string))
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{
					Output: fmt.Sprintf("%s: %s asked to start", v.(string), environments(n)),
					Data:   map[string]any{"started": min(n, maxEnvironmentsCount)},
				}, nil
			},
		}},
		{Kind: accountlink.Kind{
			Name: "blueprint.list", Scope: accountlink.ScopeOperate, Capability: CapabilityAppsDeploy,
			Parse: argsWithin(maxArgs, parseNoArgs), LargeData: true,
			Run: func(ctx context.Context, _ accountlink.CommandContext, _ any) (accountlink.Answer, error) {
				list, err := h.Blueprints(ctx)
				if err != nil {
					return accountlink.Answer{}, err
				}
				return blueprintListAnswer(list), nil
			},
		}},
		{Kind: accountlink.Kind{
			Name: "blueprint.get", Scope: accountlink.ScopeOperate, Capability: CapabilityAppsDeploy,
			Parse: argsWithin(maxArgs, parseBlueprintGet), LargeData: true, Target: func(v any) string { return v.(string) },
			Run: func(ctx context.Context, _ accountlink.CommandContext, v any) (accountlink.Answer, error) {
				b, err := h.Blueprint(ctx, v.(string))
				if err != nil {
					return accountlink.Answer{}, err
				}
				return blueprintAnswer(b)
			},
		}},
		{Kind: accountlink.Kind{
			Name: "deploy.blueprint", Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsDeploy,
			Parse: argsWithin(maxArgs, parseDeployBlueprint), Target: func(v any) string { return v.(BlueprintDeploy).Name },
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				out, err := h.DeployBlueprint(ctx, c, v.(BlueprintDeploy))
				if err != nil {
					return accountlink.Answer{}, err
				}
				return outcomeAnswer(out), nil
			},
		}},
	}
	kinds = append(kinds, restoreKinds(h)...)
	if _, ok := h.(exactAppsHost); ok {
		kinds = append(kinds, Kind{Kind: accountlink.Kind{
			Name: "project.inventory", Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse: argsWithin(maxArgs, parseProjectInventory), Target: exportTarget, Run: s.requestInventory,
		}})
	}
	for i := range kinds {
		if readsAgain[kinds[i].Name] {
			kinds[i].Run = s.apps.refreshAfter(kinds[i].Run)
		}
	}
	return kinds
}

func environments(n int) string {
	if n == 1 {
		return "1 environment"
	}
	return fmt.Sprintf("%d environments", n)
}

// ----- Arguments (7.2 step 12) -----

type projectExportArgs struct {
	ExactProjectExport
	KeepDomain bool
	Exact      bool
}

type projectImportArgs struct{ Template, Name string }

func exportTarget(v any) string {
	a := v.(projectExportArgs)
	return a.Project + "/" + a.Environment
}

// onlyArgs is exactly the keys named, no more and no fewer.
func onlyArgs(a map[string]any, keys ...string) error {
	if len(a) != len(keys) {
		return fmt.Errorf("takes exactly %s", argList(keys))
	}
	for _, k := range keys {
		if _, ok := a[k]; !ok {
			return fmt.Errorf("takes exactly %s", argList(keys))
		}
	}
	return nil
}

func argList(keys []string) string {
	if len(keys) == 0 {
		return "no arguments"
	}
	return strings.Join(keys, ", ")
}

// argsWithin holds a kind's canonical arguments to limit bytes before parse
// reads them (7.10, Sizes); the hub signs nothing larger.
func argsWithin(limit int, parse func(map[string]any) (any, error)) func(map[string]any) (any, error) {
	return func(a map[string]any) (any, error) {
		canonical, err := accountlink.CanonicalValue(a)
		if err != nil {
			return nil, err
		}
		if len(canonical) > limit {
			return nil, fmt.Errorf("the arguments are %d bytes, over the %d KiB this kind takes", len(canonical), limit>>10)
		}
		return parse(a)
	}
}

func parseNoArgs(a map[string]any) (any, error) {
	return nil, onlyArgs(a)
}

// stringArg is a's key as a string that pattern matches.
func stringArg(a map[string]any, key string, pattern *regexp.Regexp) (string, error) {
	s, ok := a[key].(string)
	if !ok || !pattern.MatchString(s) {
		return "", fmt.Errorf("%s must match %s", key, pattern)
	}
	return s, nil
}

func parseProjectOnly(a map[string]any) (any, error) {
	if err := onlyArgs(a, "project"); err != nil {
		return nil, err
	}
	return stringArg(a, "project", projectArgPattern)
}

func parseProjectExport(a map[string]any) (any, error) {
	keys := []string{"project", "environment", "keepDomain"}
	exact, present := a["exactRecovery"]
	if present {
		if exact != true || a["keepDomain"] != true {
			return nil, errors.New("exact recovery requires keepDomain and exactRecovery true")
		}
		keys = append(keys, "exactRecovery", "jobId", "keeper")
	}
	if err := onlyArgs(a, keys...); err != nil {
		return nil, err
	}
	keep, ok := a["keepDomain"].(bool)
	if !ok {
		return nil, errors.New("keepDomain must be true or false")
	}
	return projectEnvironment(a, keep, present)
}

func parseProjectInventory(a map[string]any) (any, error) {
	if err := onlyArgs(a, "project", "environment", "afterRestore"); err != nil {
		return nil, err
	}
	if _, err := stringArg(a, "afterRestore", moveULID); err != nil {
		return nil, err
	}
	return projectEnvironment(a, false, false)
}

func projectEnvironment(a map[string]any, keep, exact bool) (any, error) {
	project, err := stringArg(a, "project", projectArgPattern)
	if err != nil {
		return nil, err
	}
	env, ok := a["environment"].(string)
	if !ok || !textRule(env, 1, maxEnvironmentArg) {
		return nil, fmt.Errorf("environment must be an environment's name, 1 to %d characters of plain text", maxEnvironmentArg)
	}
	out := projectExportArgs{ExactProjectExport: ExactProjectExport{Project: project, Environment: env}, KeepDomain: keep, Exact: exact}
	if exact {
		if out.JobID, err = intArg(a, "jobId", 1, maxSafeInt); err != nil {
			return nil, err
		}
		if out.Keeper, err = stringArg(a, "keeper", serverIDPattern); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func parseProjectImport(a map[string]any) (any, error) {
	if err := onlyArgs(a, "template", "name"); err != nil {
		return nil, err
	}
	name, err := stringArg(a, "name", projectArgPattern)
	if err != nil {
		return nil, err
	}
	t, ok := a["template"].(string)
	if !ok || !validTemplate(t) {
		return nil, fmt.Errorf("template must be one JSON object of at most %d bytes", maxTemplateArg)
	}
	return projectImportArgs{Template: t, Name: name}, nil
}

func parseBlueprintGet(a map[string]any) (any, error) {
	if err := onlyArgs(a, "id"); err != nil {
		return nil, err
	}
	return stringArg(a, "id", blueprintIDPattern)
}

func parseDeployBlueprint(a map[string]any) (any, error) {
	if err := onlyArgs(a, "blueprint", "version", "name", "inputs"); err != nil {
		return nil, err
	}
	var d BlueprintDeploy
	var err error
	if d.Blueprint, err = stringArg(a, "blueprint", blueprintIDPattern); err != nil {
		return nil, err
	}
	if d.Version, err = stringArg(a, "version", blueprintVersionPattern); err != nil {
		return nil, err
	}
	if len(d.Version) > maxVersionArg {
		return nil, fmt.Errorf("version is at most %d characters", maxVersionArg)
	}
	if d.Name, err = stringArg(a, "name", projectArgPattern); err != nil {
		return nil, err
	}
	raw, ok := a["inputs"].(map[string]any)
	if !ok {
		return nil, errors.New("inputs must be an object of strings")
	}
	if len(raw) > maxInputs {
		return nil, fmt.Errorf("inputs holds at most %d values", maxInputs)
	}
	d.Inputs = make(map[string]string, len(raw))
	for k, v := range raw {
		if !blueprintIDPattern.MatchString(k) {
			return nil, fmt.Errorf("inputs has a key that is not an input's name")
		}
		s, ok := v.(string)
		if !ok {
			return nil, fmt.Errorf("inputs.%s must be a string", k)
		}
		if !noControl(s) || utf8.RuneCountInString(s) > maxInputValue {
			return nil, fmt.Errorf("inputs.%s must be text of at most %d characters with no control character", k, maxInputValue)
		}
		d.Inputs[k] = s
	}
	return d, nil
}

// ----- Data (7.3.1) -----

// exportAnswer is project.export's data. A template the hub could not carry
// is refused with a word the hub reads as about this app, never the server.
func exportAnswer(a projectExportArgs, t ProjectTemplate) (accountlink.Answer, error) {
	if t.Secrets > MaxExportSecrets {
		return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonInvalid,
			"%s asks for %d secrets, and a copy through the hub carries at most %d; copy it with the Templates pages of the two dashboards",
			a.Project, t.Secrets, MaxExportSecrets)
	}
	data := exportData(t.Template, t.Secrets)
	if a.Exact {
		if t.Secrets != 0 {
			return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonInvalid, "verified recovery cannot require secrets")
		}
		data["exactTemplateSha256"] = data["sha256"]
	}
	if n := encodedSize(data); len(t.Template) > maxTemplateArg || n > appsDataRoom {
		return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonTooLarge,
			"the template of %s is %d KiB once encoded, and at most %d KiB travels through the hub; copy it with the Templates pages of the two dashboards",
			a.Project, (n+1023)>>10, appsDataRoom>>10)
	}
	return accountlink.Answer{
		Output: fmt.Sprintf("Template of %s (%s), %d bytes, %d secret %s to type where it is imported",
			a.Project, a.Environment, len(t.Template), t.Secrets, plural(t.Secrets, "input", "inputs")),
		Data: data,
	}, nil
}

func exportData(template string, secrets int) map[string]any {
	sum := sha256.Sum256([]byte(template))
	return map[string]any{"template": template, "sha256": hex.EncodeToString(sum[:]), "secrets": secrets}
}

// TemplateFits reports whether project.export can answer template: it is at
// most 48 KiB, and so is the data that carries it, escapes counted. The apps
// key's copy says too_large when it cannot.
func TemplateFits(template string, secrets int) bool {
	return len(template) <= maxTemplateArg && encodedSize(exportData(template, secrets)) <= appsDataRoom
}

// validTemplate is a template as the copy kinds carry it: at most
// maxTemplateArg bytes of UTF-8 holding one JSON object.
func validTemplate(t string) bool {
	if len(t) == 0 || len(t) > maxTemplateArg || !utf8.ValidString(t) {
		return false
	}
	var obj map[string]json.RawMessage
	return json.Unmarshal([]byte(t), &obj) == nil && obj != nil
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

// outcomeAnswer is project.import's and deploy.blueprint's data: state, the
// page, and the project once it is committed. Why a draft waits is said in
// the output for a person; the data carries only what the hub reads.
func outcomeAnswer(o AppOutcome) accountlink.Answer {
	if o.Deployed {
		return accountlink.Answer{
			Output: fmt.Sprintf("%s is created and its first deployment is queued", o.Project),
			Data:   map[string]any{"state": "deployed", "project": o.Project, "path": o.Path},
		}
	}
	why := map[string]string{
		DraftSecrets:   "a secret has to be typed on this server",
		DraftInputs:    "a required value has no default",
		DraftBlocked:   "its checks need a person's decision",
		DraftUnchecked: "its source could not be checked",
	}[o.Why]
	if o.Detail != "" {
		why += " (" + o.Detail + ")"
	}
	return accountlink.Answer{
		Output: "Left as a draft to finish on this server: " + why,
		Data:   map[string]any{"state": "draft", "path": o.Path},
	}
}

// Listable reports whether a blueprint of the list passes every rule the hub
// reads it by (7.10.4), so the hub keeps every element JD sends and the hash
// it works out is the one apps.catalogue says.
func Listable(b BlueprintEntry) bool {
	return blueprintIDPattern.MatchString(b.ID) && textRule(b.Name, 1, 80) &&
		len(b.Version) <= maxVersionArg && blueprintVersionPattern.MatchString(b.Version) &&
		slices.Contains(blueprintCategories, b.Category) &&
		(b.Origin == OriginBuiltin || b.Origin == OriginUser) &&
		b.MemoryMB >= 0 && b.MemoryMB <= 1<<31-1
}

// The categories a blueprint of the list may name.
var blueprintCategories = []string{"http", "database", "tool", "automation", "game"}

// blueprintListData is blueprint.list's data: the blueprints by id, those
// past 400 or past the 48 KiB cut from the end and counted in more. It is
// also what apps.catalogue hashes.
func blueprintListData(list []BlueprintEntry) map[string]any {
	list = slices.DeleteFunc(slices.Clone(list), func(b BlueprintEntry) bool { return !Listable(b) })
	slices.SortFunc(list, func(a, b BlueprintEntry) int { return strings.Compare(a.ID, b.ID) })
	entries := make([]map[string]any, 0, len(list))
	for _, b := range list {
		e := map[string]any{"id": b.ID, "name": b.Name, "version": b.Version, "category": b.Category, "origin": b.Origin}
		if b.MemoryMB > 0 {
			e["memoryMb"] = b.MemoryMB
		}
		entries = append(entries, e)
	}
	more := 0
	if len(entries) > maxBlueprints {
		entries, more = entries[:maxBlueprints], len(entries)-maxBlueprints
	}
	for {
		data := map[string]any{"blueprints": entries, "more": more}
		if encodedSize(data) <= appsDataRoom || len(entries) == 0 {
			return data
		}
		cut := max(1, len(entries)/8)
		entries, more = entries[:len(entries)-cut], more+cut
	}
}

func blueprintListAnswer(list []BlueprintEntry) accountlink.Answer {
	data := blueprintListData(list)
	n := len(data["blueprints"].([]map[string]any))
	output := fmt.Sprintf("%d blueprints this server can deploy", n)
	if more := data["more"].(int); more > 0 {
		output += fmt.Sprintf(", and %d more on its own New project page", more)
	}
	return accountlink.Answer{Output: output, Data: data}
}

// catalogueHash is apps.catalogue: the first 16 hex characters of the
// SHA-256 of the canonical JSON of blueprint.list's data.
func catalogueHash(list []BlueprintEntry) (string, error) {
	canonical, err := accountlink.CanonicalValue(blueprintListData(list))
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:])[:16], nil
}

// The kinds of input the hub shows.
var blueprintInputKinds = []string{"text", "secret", "number", "boolean", "choice", "domain", "memory", "accept"}

// inputData is one input of blueprint.get as the hub reads it. A field that
// would fail the hub's rule is left out rather than sent, and an input whose
// name, kind or label would fail is left out whole (nil). A secret's
// default is never in it.
func inputData(in BlueprintInput) map[string]any {
	label := in.Label
	if !textRule(label, 1, 120) {
		label = in.Name
	}
	if !blueprintIDPattern.MatchString(in.Name) || !slices.Contains(blueprintInputKinds, in.Kind) || !textRule(label, 1, 120) {
		return nil
	}
	m := map[string]any{"name": in.Name, "kind": in.Kind, "label": label, "required": in.Required}
	if textRule(in.Description, 1, 600) {
		m["description"] = in.Description
	}
	if in.Advanced {
		m["advanced"] = true
	}
	if in.Kind == "secret" {
		return m
	}
	if in.Default != "" && noControl(in.Default) && utf8.RuneCountInString(in.Default) <= 1024 {
		m["default"] = in.Default
	}
	if in.Minimum != nil && *in.Minimum >= -maxSafeInt && *in.Minimum <= maxSafeInt {
		m["minimum"] = *in.Minimum
	}
	if in.Maximum != nil && *in.Maximum >= -maxSafeInt && *in.Maximum <= maxSafeInt {
		m["maximum"] = *in.Maximum
	}
	if in.Pattern != "" && noControl(in.Pattern) && utf8.RuneCountInString(in.Pattern) <= 256 {
		m["pattern"] = in.Pattern
	}
	choices := make([]map[string]any, 0, len(in.Choices))
	for _, ch := range in.Choices {
		if len(choices) < maxChoices && textRule(ch.Value, 1, 120) && textRule(ch.Label, 1, 120) {
			choices = append(choices, map[string]any{"value": ch.Value, "label": ch.Label})
		}
	}
	if len(choices) > 0 {
		m["choices"] = choices
	}
	if validAcceptURL(in.AcceptURL) {
		m["acceptUrl"] = in.AcceptURL
	}
	return m
}

// validAcceptURL is an https URL of at most 512 characters with a host and
// no user name: the terms an accept input links to.
func validAcceptURL(s string) bool {
	if !textRule(s, 1, 512) {
		return false
	}
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil
}

// noControl is valid UTF-8 with no control character.
func noControl(s string) bool {
	if !utf8.ValidString(s) {
		return false
	}
	return !strings.ContainsFunc(s, unicode.IsControl)
}

func blueprintAnswer(b BlueprintInfo) (accountlink.Answer, error) {
	inputs := make([]map[string]any, 0, len(b.Inputs))
	for _, in := range b.Inputs {
		if m := inputData(in); m != nil && len(inputs) < maxBlueprintInputs {
			inputs = append(inputs, m)
		}
	}
	data := map[string]any{"id": b.ID, "name": b.Name, "version": b.Version, "category": b.Category, "inputs": inputs}
	if textRule(b.Description, 1, 600) {
		data["description"] = b.Description
	}
	if b.MemoryMB > 0 && b.MemoryMB <= 1<<31-1 {
		data["memoryMb"] = b.MemoryMB
	}
	if n := encodedSize(data); n > appsDataRoom {
		return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonTooLarge,
			"%s asks for more than %d KiB of inputs", b.ID, appsDataRoom>>10)
	}
	secrets := slices.IndexFunc(b.Inputs, func(in BlueprintInput) bool { return in.Kind == "secret" }) >= 0
	output := fmt.Sprintf("%s %s asks for %d %s", b.ID, b.Version, len(inputs), plural(len(inputs), "input", "inputs"))
	if secrets {
		output += "; a secret is typed on this server's own dashboard"
	}
	return accountlink.Answer{Output: output, Data: data}, nil
}

func encodedSize(v any) int {
	raw, err := json.Marshal(v)
	if err != nil {
		return 1 << 30
	}
	return len(raw)
}
