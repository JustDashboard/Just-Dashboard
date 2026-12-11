package dockerx

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// What pressing Deploy is going to do, before it does it.
//
// A compose deploy is the most consequential button in this product and the
// least predictable: `up` recreates whatever it decides has changed, and what
// it decides is invisible until afterwards. An operator pressing it on a
// Friday cannot tell whether one container restarts or four, whether a volume
// is about to be removed, or whether the image about to be pulled is a
// different one at all.
//
// This answers that from three sources that are all already available: the
// compose file as it is now, the compose file as it was at the last recorded
// deployment, and what is actually running. Everything it claims is derived
// from a comparison it can show; where it cannot know, it says so rather than
// guessing — an `up` can always decide to recreate something for a reason
// outside the file.

// DeployPreview is the expected impact of a deploy.
type DeployPreview struct {
	Project string `json:"project"`
	Action  string `json:"action"`

	// Services, one row each, with what is expected to happen to it.
	Services []ServiceChange `json:"services"`

	// The counts a summary line is made of.
	Recreate  int `json:"recreate"`
	Start     int `json:"start"`
	Unchanged int `json:"unchanged"`
	Create    int `json:"create"`
	Remove    int `json:"remove"`

	// VolumesRemoved is deliberately its own number and is almost always zero:
	// it is the one thing here that destroys data, and it should be readable
	// at a glance rather than inferred from a list.
	VolumesRemoved []string `json:"volumesRemoved"`
	VolumesKept    []string `json:"volumesKept"`

	// Diff is the compose file's own changes since the last recorded
	// deployment, in unified form. Empty when there is nothing to compare
	// against, which is itself worth saying.
	Diff        []DiffLine `json:"diff"`
	DiffAgainst string     `json:"diffAgainst,omitempty"`
	// Files are the stack's other compose files that changed since that
	// deployment, each with its own diff: a stack started from more than one
	// file is deployed from all of them.
	Files []FileDiff `json:"files"`
	// Summary is the sentence; Caveats are what this cannot know.
	Summary string   `json:"summary"`
	Caveats []string `json:"caveats"`
}

// ServiceChange is what a deploy is expected to do to one service.
type ServiceChange struct {
	Name string `json:"name"`
	// Change is "recreate", "start", "create", "remove" or "unchanged".
	Change string `json:"change"`
	// Reason says why, in a sentence an operator can check.
	Reason string `json:"reason"`
	// Fields names what differs — image, environment, ports, volumes — so a
	// row can be expanded without re-reading the whole file.
	Fields []string `json:"fields"`
	// ImageBefore and ImageAfter are set when the image itself changes.
	ImageBefore string `json:"imageBefore,omitempty"`
	ImageAfter  string `json:"imageAfter,omitempty"`
	// Inferred marks a row worked out by comparison rather than read from
	// Docker. Every "recreate" here is inferred: compose makes the final call.
	Inferred bool `json:"inferred"`
}

// DiffLine is one line of a unified diff.
type DiffLine struct {
	// Kind is "same", "added" or "removed".
	Kind string `json:"kind"`
	Text string `json:"text"`
	// Section is the top-level compose key the line belongs to, so a long
	// diff can be grouped by service.
	Section string `json:"section,omitempty"`
}

// FileDiff is one compose file's changes, by its path.
type FileDiff struct {
	Path string     `json:"path"`
	Diff []DiffLine `json:"diff"`
}

// PreviewFacts is what the preview knows beyond the two files and the
// containers, each part left empty where it was not read.
type PreviewFacts struct {
	// Others are the stack's compose files after its first as they are now,
	// in the order compose reads them, and Unread the ones that could not
	// be read.
	Others []ComposeFileText
	Unread []string
	// Hashes is Compose's own hash of each service the file enables now
	// (`docker compose config --hash "*"`): the value `up` compares with the
	// hash it labelled each container with, so where both are known the
	// preview says what Compose will decide rather than a guess from the
	// text. It also resolves includes, extends and the .env's variables, which
	// the text cannot. Asked for administrators only, as Compose evaluation is.
	Hashes map[string]string
	// Profiles are the profiles an `up` turns on (COMPOSE_PROFILES in the
	// project's .env), used where Hashes was not read.
	Profiles []string
	// EnvHash is the project's .env now, by HashConfig; empty with none.
	EnvHash string
}

// live is what is running for one service: replicas fold into one entry.
type live struct {
	containers  int
	running     bool
	image       string
	configHash  []string
	imageDigest []string
}

// PreviewDeploy works out what an `up` on this stack is expected to change.
//
// Compose recreates a container when the hash of its service's configuration
// or the image its reference names differs from what the container was made
// with, and nothing else (`--force-recreate` aside). So the rows follow the
// same two questions: the configuration from Compose's own hash where it was
// read, else from the file against the last recorded one, which leaves out
// what Compose leaves out of its hash (build, pull_policy, depends_on,
// profiles, scale and replicas); and the image from the id its reference has
// on this server now, which moves after a pull. A service a profile keeps off
// is left as it is, a scale is containers added or removed rather than a
// recreate, and a service no longer in the file is an orphan, removed.
func (c *Client) PreviewDeploy(
	ctx context.Context,
	st *ComposeStack,
	current string,
	previous *StackDeployment,
	action string,
	facts PreviewFacts,
) *DeployPreview {
	p := &DeployPreview{
		Project:        st.Name,
		Action:         action,
		Services:       []ServiceChange{},
		VolumesRemoved: []string{},
		VolumesKept:    []string{},
		Diff:           []DiffLine{},
		Files:          []FileDiff{},
		Caveats:        []string{},
	}

	// Services as all the files declare them together, so an override's
	// change is a change and a service only an override declares is no
	// orphan.
	now := mergedServices(current, facts.Others)
	var before map[string]map[string]any
	if previous != nil && previous.Config != "" {
		// A record from before the other files were kept is compared as if
		// they had not changed since, which a caveat says.
		was := previous.OtherFiles
		if was == nil {
			was = facts.Others
		}
		before = mergedServices(previous.Config, was)
		p.Diff = unifiedDiff(previous.Config, current)
		p.DiffAgainst = "the last deployment recorded by this dashboard, " + humanDuration(time.Since(previous.CreatedAt)) + " ago"
	} else {
		p.Caveats = append(p.Caveats,
			"No previous deployment of this stack is recorded, so there is nothing to compare the compose file against. What follows is based on what is running now.")
	}
	var notes []string
	p.Files, notes = otherFileChanges(previous, facts)
	p.Caveats = append(p.Caveats, notes...)
	envChanged := previous != nil && previous.EnvHash != facts.EnvHash &&
		(previous.EnvHash != "" || facts.EnvHash != "")
	if envChanged && facts.Hashes == nil {
		p.Caveats = append(p.Caveats,
			"The .env file changed since the last deployment, and a service that reads a variable from it is recreated.")
	}

	running := map[string]*live{}
	for _, svc := range st.Services {
		if svc.Missing {
			continue
		}
		l := running[svc.Name]
		if l == nil {
			l = &live{image: svc.Image}
			running[svc.Name] = l
		}
		l.containers++
		l.running = l.running || svc.State == "running"
		l.configHash = append(l.configHash, svc.configHash)
		l.imageDigest = append(l.imageDigest, svc.imageDigest)
	}

	seen := map[string]bool{}
	names := []string{}
	for name := range now {
		seen[name] = true
		names = append(names, name)
	}
	for name := range facts.Hashes {
		if !seen[name] {
			seen[name] = true
			names = append(names, name)
		}
	}
	sort.Strings(names)

	images := map[string]string{}
	for _, name := range names {
		svc := now[name]
		change := c.serviceChange(ctx, st.Name, name, svc, before, running[name], facts, envChanged, images)
		switch change.Change {
		case "create":
			p.Create++
		case "recreate":
			p.Recreate++
		case "start":
			p.Start++
		case "remove":
			p.Remove++
		default:
			p.Unchanged++
		}
		p.Services = append(p.Services, change)
	}

	// A service that is running and no longer in the file. `up
	// --remove-orphans` is what the dashboard runs, so this is a removal
	// rather than something left behind.
	for name := range running {
		if seen[name] {
			continue
		}
		p.Services = append(p.Services, ServiceChange{
			Name: name, Change: "remove", Inferred: true, Fields: []string{},
			Reason: "No longer in the compose file, so it is removed as an orphan.",
		})
		p.Remove++
	}
	sort.Slice(p.Services, func(i, j int) bool { return p.Services[i].Name < p.Services[j].Name })

	p.VolumesKept, p.VolumesRemoved = volumeImpact(before, now, action)
	p.Summary = summarizePreview(p)
	p.Caveats = append(p.Caveats,
		"Compose makes the final decision and can recreate a service for a reason outside the file — a changed base image, or a container removed by hand. This is what is expected, not a guarantee.")
	return p
}

// otherFileChanges is each of the stack's other compose files that changed
// since the record, with its diff — one the record did not hold is all
// added, and one the stack no longer starts with all removed — and what
// could not be compared.
func otherFileChanges(previous *StackDeployment, facts PreviewFacts) ([]FileDiff, []string) {
	files, notes := []FileDiff{}, []string{}
	switch unread := len(facts.Unread); {
	case unread == 0:
	case unread == 1:
		notes = append(notes, "Could not read "+facts.Unread[0]+", so its changes are not shown.")
	case unread > namedUnread:
		// A label may name any number of files: the note names a few.
		notes = append(notes, "Could not read "+join(facts.Unread[:namedUnread], ", ")+" and "+
			plural(unread-namedUnread, "more file", "more files")+", so their changes are not shown.")
	default:
		notes = append(notes, "Could not read "+join(facts.Unread, ", ")+", so their changes are not shown.")
	}
	if previous == nil {
		return files, notes
	}
	if previous.OtherFiles == nil {
		if previous.Config != "" && len(facts.Others)+len(facts.Unread) > 0 {
			notes = append(notes,
				"The last recorded deployment kept only the first compose file, so the other files' changes are not shown.")
		}
		return files, notes
	}
	was := map[string]string{}
	for _, file := range previous.OtherFiles {
		was[file.Path] = file.Content
	}
	seen := map[string]bool{}
	for _, path := range facts.Unread {
		seen[path] = true
	}
	add := func(path, before, after string) {
		if diff := unifiedDiff(before, after); diffChanges(diff) {
			files = append(files, FileDiff{Path: path, Diff: diff})
		}
	}
	for _, file := range facts.Others {
		if seen[file.Path] {
			continue
		}
		seen[file.Path] = true
		add(file.Path, was[file.Path], file.Content)
	}
	for _, file := range previous.OtherFiles {
		if !seen[file.Path] {
			seen[file.Path] = true
			add(file.Path, file.Content, "")
		}
	}
	return files, notes
}

// namedUnread is how many of the other files it could not read a preview's
// note names before it counts the rest.
const namedUnread = 3

func diffChanges(diff []DiffLine) bool {
	for _, line := range diff {
		if line.Kind == "added" || line.Kind == "removed" {
			return true
		}
	}
	return false
}

// mergedServices is the services the first file and the others after it
// declare together, each later file laid over the ones before it.
func mergedServices(first string, others []ComposeFileText) map[string]map[string]any {
	out := parseComposeServices(first)
	for _, file := range others {
		for name, svc := range parseComposeServices(file.Content) {
			merged, _ := mergeCompose(out[name], svc).(map[string]any)
			out[name] = merged
		}
	}
	return out
}

// mergeCompose lays a later file's value over an earlier one's, close enough
// to compose's merge to compare two versions of the same files: mappings
// merge key by key, a sequence is extended, and anything else is replaced.
// Compose merges some sequences by key instead; extending them means a
// change in any file still reads as a change, which is what a comparison
// needs.
func mergeCompose(base, over any) any {
	switch value := over.(type) {
	case nil:
		return base
	case map[string]any:
		under, ok := base.(map[string]any)
		if !ok {
			return value
		}
		out := make(map[string]any, len(under)+len(value))
		for key, v := range under {
			out[key] = v
		}
		for key, v := range value {
			out[key] = mergeCompose(under[key], v)
		}
		return out
	case []any:
		if under, ok := base.([]any); ok {
			return append(append([]any{}, under...), value...)
		}
		return value
	default:
		return over
	}
}

// serviceChange is one service's row: what an `up` does to it, and why.
func (c *Client) serviceChange(
	ctx context.Context,
	project, name string,
	svc map[string]any,
	before map[string]map[string]any,
	l *live,
	facts PreviewFacts,
	envChanged bool,
	images map[string]string,
) ServiceChange {
	change := ServiceChange{Name: name, Inferred: true, Fields: []string{}}
	exists := l != nil && l.containers > 0

	if !serviceEnabled(name, svc, facts) {
		change.Change = "unchanged"
		change.Reason = "Runs only with the " + join(stringList(svc["profiles"]), ", ") +
			" profile, which Deploy does not turn on, so it is left as it is."
		return change
	}
	replicas := serviceScale(svc)
	if replicas == 0 {
		if exists {
			change.Change, change.Reason = "remove", "Scaled to 0, so its containers are removed."
		} else {
			change.Change, change.Reason = "unchanged", "Scaled to 0, so nothing is created."
		}
		return change
	}
	if !exists {
		change.Change, change.Reason = "create",
			"No container exists for this service, so one will be created and started."
		return change
	}

	// What the file says changed against the last recorded file, which is
	// all there is to go on where Compose's own hash was not read.
	var fields []string
	if before != nil {
		fields = changedFields(before[name], svc)
		change.ImageBefore = stringField(before[name], "image")
		change.ImageAfter = stringField(svc, "image")
		if change.ImageBefore == change.ImageAfter {
			change.ImageBefore, change.ImageAfter = "", ""
		}
	}
	hash := facts.Hashes[name]
	known := hash != "" && allSet(l.configHash)
	configChanged := len(fields) > 0
	if known {
		configChanged = !allEqual(l.configHash, hash)
		change.Inferred = false
		if !configChanged {
			// Compose's hash is the answer: a file that differs only where the
			// hash does not look (a comment, depends_on) recreates nothing.
			fields, change.ImageBefore, change.ImageAfter = nil, "", ""
		} else if len(fields) == 0 {
			if envChanged {
				fields = []string{".env"}
			} else {
				fields = []string{"settings"}
			}
		}
	}

	ref := stringField(svc, "image")
	if ref == "" && svc != nil && svc["build"] != nil {
		ref = project + "-" + name
	}
	moved := ref != "" && allSet(l.imageDigest) && c.imageMoved(ctx, ref, l.imageDigest, images)

	switch {
	case configChanged || moved:
		change.Change = "recreate"
		change.Fields = append([]string{}, fields...)
		switch {
		case moved && !configChanged:
			change.Fields = []string{"image"}
			change.Reason = "A different image is tagged " + ref + " on this server now, so the container is replaced."
		case moved:
			change.Fields = appendOnce(change.Fields, "image")
			change.Reason = "Its " + join(change.Fields, ", ") + " changed, and " + ref + " is a different image now, so the container is replaced."
		default:
			change.Reason = "Its " + join(change.Fields, ", ") + " changed since the last deployment, so the container is replaced."
		}
		change.Reason += " Anything written inside it rather than into a volume is lost."
		return change
	case !known && before == nil:
		change.Change, change.Reason = "unchanged",
			"Nothing to compare against, so compose decides. It recreates a service only when its configuration or image differs from what is running."
	default:
		change.Change, change.Reason = "unchanged", "Its configuration is the one it runs."
	}
	switch {
	case replicas > l.containers:
		change.Change = "create"
		change.Reason = "Scaled to " + strconv.Itoa(replicas) + ", so " +
			plural(replicas-l.containers, "container is", "containers are") + " added."
	case replicas > 0 && replicas < l.containers && serviceScaled(svc):
		change.Change = "remove"
		change.Reason = "Scaled to " + strconv.Itoa(replicas) + ", so " +
			plural(l.containers-replicas, "container is", "containers are") + " removed."
	case !l.running:
		change.Change, change.Reason = "start", "Its container exists and is not running, so it will be started."
	}
	return change
}

// imageMoved says whether the image a reference names on this server now is
// not the one a container was made from: what a pull leaves behind, and what
// `up` replaces the container for. Unknown (no Docker, no such image) is no.
func (c *Client) imageMoved(ctx context.Context, ref string, made []string, cache map[string]string) bool {
	id, ok := cache[ref]
	if !ok {
		if cli, err := c.api(ctx); err == nil {
			if insp, err := cli.ImageInspect(ctx, ref); err == nil {
				id = insp.ID
			}
		}
		cache[ref] = id
	}
	if id == "" {
		return false
	}
	return !allEqual(made, id)
}

// serviceEnabled says whether an `up` with no --profile starts a service: one
// with no profiles always, one with profiles only when COMPOSE_PROFILES names
// one of them. Compose's own answer, where it was read, is whether it hashed
// the service.
func serviceEnabled(name string, svc map[string]any, facts PreviewFacts) bool {
	if facts.Hashes != nil {
		_, ok := facts.Hashes[name]
		return ok
	}
	profiles := stringList(svc["profiles"])
	if len(profiles) == 0 {
		return true
	}
	for _, profile := range profiles {
		for _, active := range facts.Profiles {
			if active == "*" || active == profile {
				return true
			}
		}
	}
	return false
}

// serviceScale is how many containers the file asks for: `scale`, else
// `deploy.replicas`, else one.
func serviceScale(svc map[string]any) int {
	if n, ok := asInt(svc["scale"]); ok {
		return n
	}
	if deploy, ok := svc["deploy"].(map[string]any); ok {
		if n, ok := asInt(deploy["replicas"]); ok {
			return n
		}
	}
	return 1
}

// serviceScaled says whether the file names a scale at all: without one,
// containers beyond the first were scaled by hand and `up` leaves them.
func serviceScaled(svc map[string]any) bool {
	if svc["scale"] != nil {
		return true
	}
	deploy, ok := svc["deploy"].(map[string]any)
	return ok && deploy["replicas"] != nil
}

func asInt(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, true
	case int64:
		return int(n), true
	case float64:
		return int(n), true
	case string:
		i, err := strconv.Atoi(strings.TrimSpace(n))
		return i, err == nil
	}
	return 0, false
}

func stringList(v any) []string {
	out := []string{}
	switch list := v.(type) {
	case []any:
		for _, item := range list {
			if s, ok := item.(string); ok && s != "" {
				out = append(out, s)
			}
		}
	case string:
		if list != "" {
			out = append(out, list)
		}
	}
	return out
}

func allSet(values []string) bool {
	for _, v := range values {
		if v == "" {
			return false
		}
	}
	return len(values) > 0
}

func allEqual(values []string, want string) bool {
	for _, v := range values {
		if v != want {
			return false
		}
	}
	return true
}

func appendOnce(list []string, item string) []string {
	for _, v := range list {
		if v == item {
			return list
		}
	}
	return append(list, item)
}

// ActiveProfiles reads COMPOSE_PROFILES from a project's .env: the profiles
// an `up` turns on. Only that one line is read, and no value leaves here.
func ActiveProfiles(env string) []string {
	out := []string{}
	for _, line := range strings.Split(env, "\n") {
		key, value, found := strings.Cut(strings.TrimSpace(line), "=")
		if !found || strings.TrimSpace(strings.TrimPrefix(key, "export ")) != "COMPOSE_PROFILES" {
			continue
		}
		value = strings.Trim(strings.TrimSpace(value), `"'`)
		out = out[:0]
		for _, profile := range strings.Split(value, ",") {
			if profile = strings.TrimSpace(profile); profile != "" {
				out = append(out, profile)
			}
		}
	}
	return out
}

func summarizePreview(p *DeployPreview) string {
	parts := []string{}
	if p.Recreate > 0 {
		parts = append(parts, plural(p.Recreate, "service will be recreated", "services will be recreated"))
	}
	if p.Create > 0 {
		parts = append(parts, plural(p.Create, "service will be created", "services will be created"))
	}
	if p.Start > 0 {
		parts = append(parts, plural(p.Start, "service will be started", "services will be started"))
	}
	if p.Remove > 0 {
		parts = append(parts, plural(p.Remove, "orphan will be removed", "orphans will be removed"))
	}
	if p.Unchanged > 0 {
		parts = append(parts, plural(p.Unchanged, "service will remain unchanged", "services will remain unchanged"))
	}
	if len(parts) == 0 {
		return "Nothing is expected to change."
	}
	out := join(parts, ", ")
	if len(p.VolumesRemoved) > 0 {
		out += ". " + plural(len(p.VolumesRemoved), "volume will be removed", "volumes will be removed") + " — this destroys data"
	} else {
		out += ". No volumes will be removed"
	}
	return out + "."
}

// volumeImpact says which named volumes survive and which do not.
//
// Only `down -v` removes a volume, and this dashboard's "stop and remove"
// deliberately does not pass it. Saying so explicitly is the point: the
// commonest fear about a compose deploy is that it eats the database, and the
// answer is almost always no.
func volumeImpact(before, now map[string]map[string]any, action string) (kept, removed []string) {
	kept, removed = []string{}, []string{}
	seen := map[string]bool{}
	collect := func(set map[string]map[string]any) {
		for _, svc := range set {
			for _, name := range serviceVolumeNames(svc) {
				if !seen[name] {
					seen[name] = true
					kept = append(kept, name)
				}
			}
		}
	}
	collect(now)
	collect(before)
	sort.Strings(kept)
	if action == "down-volumes" {
		return []string{}, kept
	}
	return kept, removed
}

// serviceVolumeNames pulls the named volumes out of a service's volume list.
// A bind mount is a path on this server and is not Docker's to remove.
func serviceVolumeNames(svc map[string]any) []string {
	out := []string{}
	raw, ok := svc["volumes"].([]any)
	if !ok {
		return out
	}
	for _, item := range raw {
		switch v := item.(type) {
		case string:
			source, _, found := strings.Cut(v, ":")
			if found && source != "" && !strings.HasPrefix(source, "/") && !strings.HasPrefix(source, ".") {
				out = append(out, source)
			}
		case map[string]any:
			if v["type"] == "volume" {
				if source, ok := v["source"].(string); ok && source != "" {
					out = append(out, source)
				}
			}
		}
	}
	return out
}

// unhashed are the service keys Compose leaves out of the hash it decides a
// recreate by: building, pulling, ordering, profiles and scale change no
// container that runs. `deploy` is compared without its replicas.
var unhashed = map[string]bool{
	"build": true, "pull_policy": true, "depends_on": true, "profiles": true, "scale": true,
}

// fieldWords names the keys a reader knows by another word.
var fieldWords = map[string]string{
	"env_file": "environment file", "healthcheck": "health check", "deploy": "resource limits",
	"mem_limit": "memory limit", "cpus": "CPU limit", "restart": "restart policy",
	"cap_add": "capabilities", "cap_drop": "capabilities", "privileged": "privileged flag",
}

// changedFields names what differs between two versions of one service, in
// the keys Compose hashes: every key but the unhashed ones and the file's own
// `x-` extensions.
func changedFields(before, now map[string]any) []string {
	if before == nil || now == nil {
		return []string{"definition"}
	}
	keys := map[string]bool{}
	for key := range before {
		keys[key] = true
	}
	for key := range now {
		keys[key] = true
	}
	sorted := make([]string, 0, len(keys))
	for key := range keys {
		if !unhashed[key] && !strings.HasPrefix(key, "x-") {
			sorted = append(sorted, key)
		}
	}
	sort.Strings(sorted)
	out := []string{}
	for _, key := range sorted {
		a, b := before[key], now[key]
		if key == "deploy" {
			a, b = withoutReplicas(a), withoutReplicas(b)
		}
		if sameYAML(a, b) {
			continue
		}
		word := key
		if w, ok := fieldWords[key]; ok {
			word = w
		}
		out = appendOnce(out, word)
	}
	return out
}

// withoutReplicas is a deploy block less its replicas, which scale rather
// than recreate; an empty remainder is no block at all.
func withoutReplicas(v any) any {
	deploy, ok := v.(map[string]any)
	if !ok {
		return v
	}
	out := map[string]any{}
	for key, value := range deploy {
		if key != "replicas" {
			out[key] = value
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// sameYAML compares two decoded compose values structurally. Re-marshalling is
// the cheapest correct comparison: compose accepts environment as both a map
// and a list, and comparing the decoded forms directly would call every
// reformat a change.
func sameYAML(a, b any) bool {
	if a == nil && b == nil {
		return true
	}
	left, err1 := yaml.Marshal(normalizeYAML(a))
	right, err2 := yaml.Marshal(normalizeYAML(b))
	if err1 != nil || err2 != nil {
		return false
	}
	return string(left) == string(right)
}

// normalizeYAML sorts what compose treats as unordered, so a reordered
// environment block is not reported as a change nobody made.
func normalizeYAML(v any) any {
	switch value := v.(type) {
	case []any:
		out := make([]string, 0, len(value))
		allStrings := true
		for _, item := range value {
			s, ok := item.(string)
			if !ok {
				allStrings = false
				break
			}
			out = append(out, s)
		}
		if allStrings {
			sort.Strings(out)
			return out
		}
		return value
	default:
		return v
	}
}

func stringField(svc map[string]any, key string) string {
	if svc == nil {
		return ""
	}
	s, _ := svc[key].(string)
	return s
}

// parseComposeServices decodes the services block. A file that does not parse
// yields nothing, and the caller reports that as "cannot compare" rather than
// as "nothing changed".
func parseComposeServices(content string) map[string]map[string]any {
	out := map[string]map[string]any{}
	if strings.TrimSpace(content) == "" {
		return out
	}
	var doc struct {
		Services map[string]map[string]any `yaml:"services"`
	}
	if err := yaml.Unmarshal([]byte(content), &doc); err != nil {
		return out
	}
	for name, svc := range doc.Services {
		if svc == nil {
			svc = map[string]any{}
		}
		out[name] = svc
	}
	return out
}

// diffCells is the most cells the line table may hold: 4M, 16 MiB of ints.
// Past it the changed middle is said as removed then added.
const diffCells = 4 << 20

// unifiedDiff produces a line diff of two compose files.
//
// A line-level longest-common-subsequence, which for a configuration file of a
// few dozen lines is instant and produces the diff a person expects. Anything
// cleverer — a semantic YAML diff — would be harder to check by eye, and being
// checkable by eye is the entire purpose.
//
// The table is quadratic, and any reader may ask for a preview of a file up
// to the read limit, so the lines both versions share at the head and the foot
// are matched first and only the middle between them is tabled — an edit of
// a few lines is a table of a few lines — and a middle past diffCells is not
// tabled at all.
func unifiedDiff(before, after string) []DiffLine {
	// No text is no lines, so a file new since the record is all added.
	lines := func(text string) []string {
		if text = strings.TrimRight(text, "\n"); text == "" {
			return nil
		}
		return strings.Split(text, "\n")
	}
	left, right := lines(before), lines(after)
	n, m := len(left), len(right)

	head := 0
	for head < n && head < m && left[head] == right[head] {
		head++
	}
	foot := 0
	for foot < n-head && foot < m-head && left[n-1-foot] == right[m-1-foot] {
		foot++
	}
	a, b := left[head:n-foot], right[head:m-foot]
	var lcs [][]int32
	if len(a)*len(b) <= diffCells {
		lcs = make([][]int32, len(a)+1)
		for i := range lcs {
			lcs[i] = make([]int32, len(b)+1)
		}
		for i := len(a) - 1; i >= 0; i-- {
			for j := len(b) - 1; j >= 0; j-- {
				if a[i] == b[j] {
					lcs[i][j] = lcs[i+1][j+1] + 1
				} else {
					lcs[i][j] = max(lcs[i+1][j], lcs[i][j+1])
				}
			}
		}
	}

	out := []DiffLine{}
	section := ""
	same := func(text string) {
		section = trackSection(section, text)
		out = append(out, DiffLine{Kind: "same", Text: text, Section: section})
	}
	removed := func(text string) {
		out = append(out, DiffLine{Kind: "removed", Text: text, Section: section})
	}
	added := func(text string) {
		section = trackSection(section, text)
		out = append(out, DiffLine{Kind: "added", Text: text, Section: section})
	}
	for _, text := range left[:head] {
		same(text)
	}
	i, j := 0, 0
	for lcs != nil && i < len(a) && j < len(b) {
		switch {
		case a[i] == b[j]:
			same(a[i])
			i, j = i+1, j+1
		case lcs[i+1][j] >= lcs[i][j+1]:
			removed(a[i])
			i++
		default:
			added(b[j])
			j++
		}
	}
	for ; i < len(a); i++ {
		removed(a[i])
	}
	for ; j < len(b); j++ {
		added(b[j])
	}
	for _, text := range left[n-foot:] {
		same(text)
	}
	return trimUnchangedContext(out)
}

// trackSection follows which service a diff line belongs to, from indentation.
func trackSection(current, line string) string {
	trimmed := strings.TrimRight(line, " \t")
	if trimmed == "" || strings.HasPrefix(strings.TrimSpace(trimmed), "#") {
		return current
	}
	indent := len(trimmed) - len(strings.TrimLeft(trimmed, " "))
	if indent == 0 {
		if key, _, found := strings.Cut(strings.TrimSpace(trimmed), ":"); found {
			return key
		}
		return current
	}
	if indent == 2 && strings.HasSuffix(strings.TrimSpace(trimmed), ":") {
		return strings.TrimSuffix(strings.TrimSpace(trimmed), ":")
	}
	return current
}

// trimUnchangedContext keeps three unchanged lines around each change, the way
// a diff normally reads. A compose file where two lines changed should not be
// shown as a hundred identical ones.
func trimUnchangedContext(lines []DiffLine) []DiffLine {
	const context = 3
	keep := make([]bool, len(lines))
	for i, line := range lines {
		if line.Kind == "same" {
			continue
		}
		for j := max(0, i-context); j <= min(len(lines)-1, i+context); j++ {
			keep[j] = true
		}
	}
	out := make([]DiffLine, 0, len(lines))
	gap := false
	for i, line := range lines {
		if keep[i] {
			if gap {
				out = append(out, DiffLine{Kind: "gap", Text: "…"})
				gap = false
			}
			out = append(out, line)
			continue
		}
		gap = len(out) > 0
	}
	return out
}
