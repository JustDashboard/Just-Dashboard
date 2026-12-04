package hublink

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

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
	maxInputsBytes    = 16 << 10
	maxEnvironmentArg = 64
)

var (
	// A project's name, as deployments name it (deploy's projectNameRe).
	projectArgPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	// A blueprint's id and an input's name, as the catalogue names them.
	blueprintIDPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$`)
	// A blueprint's version.
	blueprintVersionPattern = regexp.MustCompile(`^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$`)
)

// AppsHost is what the kinds of hub 0.8 run on: the dashboard's deployments,
// templates and catalogue (api/hub_apps.go). Each method's error is the
// result's: a refusal or failure with a word (accountlink.RefuseWith,
// FailWith), or a failure. Each that changes something records it as a
// person's action is recorded, with c.Actor as who did it.
type AppsHost interface {
	// ExportProject is "Save as template" of the live release of a project's
	// environment, without storing it: the definition in its stored form.
	ExportProject(ctx context.Context, c accountlink.CommandContext, project, environment string) (ProjectTemplate, error)
	// ImportProject keeps template as a template of this server's and opens
	// a project named name from it (7.10.2).
	ImportProject(ctx context.Context, c accountlink.CommandContext, template, name string) (AppOutcome, error)
	// StopProject stops every environment of a project that is not a
	// preview and has something running, and remembers which it stopped.
	// It spends the destructive budget when it stops one.
	StopProject(ctx context.Context, c accountlink.CommandContext, project string) (StopOutcome, error)
	// StartProject starts what StopProject remembered and forgets it,
	// answering how many it started.
	StartProject(ctx context.Context, c accountlink.CommandContext, project string) (int, error)
	// Blueprints is the catalogue this build carries that this server can
	// deploy, in the catalogue's order.
	Blueprints(ctx context.Context) ([]BlueprintEntry, error)
	// Blueprint is one built-in and what it asks for.
	Blueprint(ctx context.Context, id string) (BlueprintInfo, error)
	// DeployBlueprint opens a project from a built-in (7.10.5). It spends
	// the destructive budget first.
	DeployBlueprint(ctx context.Context, c accountlink.CommandContext, d BlueprintDeploy) (AppOutcome, error)
	// TransferRecipient is the public half of the key this server opens a
	// sealed archive key with, made once.
	TransferRecipient(ctx context.Context) (string, error)
	// RestoreHost runs backup.key.seal and project.restore
	// (kind_apps_restore.go).
	RestoreHost
}

// ProjectTemplate is an exported definition: its stored JSON, and how many
// secret inputs a server importing it asks a person for.
type ProjectTemplate struct {
	Template string
	Secrets  int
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
	// sentence that says it for a person (output only, never data).
	Why, Detail string
}

// Why a draft was left for a person (7.10.2).
const (
	DraftSecrets   = "secrets"
	DraftInputs    = "inputs"
	DraftBlocked   = "blocked"
	DraftUnchecked = "unchecked"
)

// StopOutcome is what project.stop did: the environments it asked to stop,
// and those it found with nothing running.
type StopOutcome struct {
	Stopped, Skipped int
}

// BlueprintEntry is one blueprint of the list (7.10.4).
type BlueprintEntry struct {
	ID, Name, Version, Category string
}

// BlueprintInfo is one blueprint and the inputs it asks for.
type BlueprintInfo struct {
	ID, Name, Version string
	Inputs            []BlueprintInput
}

// BlueprintInput is one input as the hub may show it. A secret input carries
// its name, kind, label and whether it is required, and nothing else.
type BlueprintInput struct {
	Name, Kind, Label string
	Required          bool
	Default           string
	Choices           []BlueprintChoice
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
func appsKinds(h AppsHost) []Kind {
	if h == nil {
		return nil
	}
	kinds := []Kind{
		{Kind: accountlink.Kind{
			Name: "project.export", Scope: accountlink.ScopeOperate, Capability: CapabilityAppsTransfer,
			Parse: parseProjectExport, LargeData: true, Target: exportTarget,
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				a := v.(projectExportArgs)
				t, err := h.ExportProject(ctx, c, a.Project, a.Environment)
				if err != nil {
					return accountlink.Answer{}, err
				}
				return exportAnswer(a, t)
			},
		}},
		{Kind: accountlink.Kind{
			Name: "project.import", Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse: parseProjectImport, Target: func(v any) string { return v.(projectImportArgs).Name },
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
					Output: fmt.Sprintf("%s: %s asked to stop, %s with nothing running", v.(string),
						environments(out.Stopped), environments(out.Skipped)),
					Data: map[string]any{"stopped": out.Stopped, "skipped": out.Skipped},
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
					Data:   map[string]any{"started": n},
				}, nil
			},
		}},
		{Kind: accountlink.Kind{
			Name: "backup.key.recipient", Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse: parseNoArgs,
			Run: func(ctx context.Context, _ accountlink.CommandContext, _ any) (accountlink.Answer, error) {
				r, err := h.TransferRecipient(ctx)
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{Output: "This server's key for receiving an archive key is ready",
					Data: map[string]any{"recipient": r}}, nil
			},
		}},
		{Kind: accountlink.Kind{
			Name: "blueprint.list", Scope: accountlink.ScopeOperate, Capability: CapabilityAppsDeploy,
			Parse: parseNoArgs, LargeData: true,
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
			Parse: parseBlueprintGet, LargeData: true, Target: func(v any) string { return v.(string) },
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
			Parse: parseDeployBlueprint, Target: func(v any) string { return v.(BlueprintDeploy).Name },
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				out, err := h.DeployBlueprint(ctx, c, v.(BlueprintDeploy))
				if err != nil {
					return accountlink.Answer{}, err
				}
				return outcomeAnswer(out), nil
			},
		}},
	}
	return append(kinds, restoreKinds(h)...)
}

func environments(n int) string {
	if n == 1 {
		return "1 environment"
	}
	return fmt.Sprintf("%d environments", n)
}

// ----- Arguments (7.2 step 12) -----

type projectExportArgs struct{ Project, Environment string }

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
	if err := onlyArgs(a, "project", "environment"); err != nil {
		return nil, err
	}
	project, err := stringArg(a, "project", projectArgPattern)
	if err != nil {
		return nil, err
	}
	env, ok := a["environment"].(string)
	if !ok || !textRule(env, 1, maxEnvironmentArg) || strings.TrimSpace(env) != env {
		return nil, fmt.Errorf("environment must be an environment's name or slug, 1 to %d characters", maxEnvironmentArg)
	}
	return projectExportArgs{Project: project, Environment: env}, nil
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
	if !ok || len(t) < 2 || len(t) > maxTemplateArg {
		return nil, fmt.Errorf("template must be a template's JSON, at most %d bytes", maxTemplateArg)
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal([]byte(t), &obj) != nil {
		return nil, errors.New("template must be a JSON object")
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
	size := 0
	for k, v := range raw {
		s, ok := v.(string)
		if !ok {
			return nil, fmt.Errorf("inputs.%s must be a string", k)
		}
		if !blueprintIDPattern.MatchString(k) {
			return nil, fmt.Errorf("inputs has a key that is not an input's name")
		}
		if len(s) > maxInputValue || strings.ContainsRune(s, 0) {
			return nil, fmt.Errorf("inputs.%s is longer than %d bytes or holds a NUL", k, maxInputValue)
		}
		size += len(k) + len(s)
		d.Inputs[k] = s
	}
	if size > maxInputsBytes {
		return nil, fmt.Errorf("inputs hold more than %d bytes", maxInputsBytes)
	}
	return d, nil
}

// ----- Data (7.3.1) -----

// exportAnswer is project.export's data, checked against the 48 KiB before
// it is sent so the refusal says what to do instead.
func exportAnswer(a projectExportArgs, t ProjectTemplate) (accountlink.Answer, error) {
	sum := sha256.Sum256([]byte(t.Template))
	data := map[string]any{"template": t.Template, "sha256": hex.EncodeToString(sum[:]), "secrets": t.Secrets}
	if n := encodedSize(data); n > appsDataRoom {
		return accountlink.Answer{}, accountlink.FailWith(accountlink.ReasonTooLarge,
			"the template of %s is %d KiB once encoded, and at most %d KiB travels through the hub; export it from the deployment's Save as template instead",
			a.Project, (n+1023)>>10, appsDataRoom>>10)
	}
	return accountlink.Answer{
		Output: fmt.Sprintf("Template of %s (%s), %d bytes, %d secret %s to type where it is imported",
			a.Project, a.Environment, len(t.Template), t.Secrets, plural(t.Secrets, "input", "inputs")),
		Data: data,
	}, nil
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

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
		Data:   map[string]any{"state": "draft", "path": o.Path, "why": o.Why},
	}
}

// blueprintListAnswer is blueprint.list's data. The catalogue a build carries
// fits the 48 KiB with room (a test measures it); one that did not would keep
// its first entries and count the rest in more.
func blueprintListAnswer(list []BlueprintEntry) accountlink.Answer {
	entries := make([]map[string]any, 0, len(list))
	for _, b := range list {
		entries = append(entries, map[string]any{"id": b.ID, "name": b.Name, "version": b.Version, "category": b.Category})
	}
	more := 0
	for {
		data := map[string]any{"blueprints": entries}
		if more > 0 {
			data["more"] = more
		}
		if encodedSize(data) <= appsDataRoom || len(entries) == 0 {
			return accountlink.Answer{
				Output: fmt.Sprintf("%d blueprints this server can deploy", len(entries)+more), Data: data,
			}
		}
		cut := max(1, len(entries)/8)
		entries, more = entries[:len(entries)-cut], more+cut
	}
}

func blueprintAnswer(b BlueprintInfo) (accountlink.Answer, error) {
	inputs := make([]map[string]any, 0, len(b.Inputs))
	for _, in := range b.Inputs {
		m := map[string]any{"name": in.Name, "kind": in.Kind, "label": in.Label, "required": in.Required}
		if in.Kind != "secret" {
			if in.Default != "" {
				m["default"] = in.Default
			}
			if len(in.Choices) > 0 {
				choices := make([]map[string]any, 0, len(in.Choices))
				for _, ch := range in.Choices {
					choices = append(choices, map[string]any{"value": ch.Value, "label": ch.Label})
				}
				m["choices"] = choices
			}
			if in.AcceptURL != "" {
				m["acceptUrl"] = in.AcceptURL
			}
		}
		inputs = append(inputs, m)
	}
	data := map[string]any{"id": b.ID, "name": b.Name, "version": b.Version, "inputs": inputs}
	if n := encodedSize(data); n > appsDataRoom {
		return accountlink.Answer{}, accountlink.FailWith(accountlink.ReasonTooLarge,
			"%s asks for more than %d KiB of inputs", b.ID, appsDataRoom>>10)
	}
	secrets := slices.IndexFunc(b.Inputs, func(in BlueprintInput) bool { return in.Kind == "secret" }) >= 0
	output := fmt.Sprintf("%s %s asks for %d %s", b.ID, b.Version, len(b.Inputs), plural(len(b.Inputs), "input", "inputs"))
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
