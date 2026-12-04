package hublink

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// The apps heartbeat key (hub-link-protocol.md 7.8.6).

// p2Apps is 7.8.6 as a hub reads it: the whole key dropped when it is over
// 8 KiB or lacks list or more, an app dropped whole when its name,
// environments, copy or data fails, and each element of its lists dropped
// alone. It is written from the spec, not from keepApps.
func p2Apps(v any) (map[string]any, bool) {
	raw, _ := json.Marshal(v)
	o, ok := v.(map[string]any)
	if !ok || len(raw) > 8<<10 {
		return nil, false
	}
	list, okList := o["list"].([]any)
	_, okMore := p2Int(o["more"], 0, 1<<53-1)
	if !okList || !okMore {
		return nil, false
	}
	out := map[string]any{"list": []any{}, "more": o["more"]}
	if c, ok := o["catalogue"].(string); ok && regexp.MustCompile(`^[0-9a-f]{16}$`).MatchString(c) {
		out["catalogue"] = c
	}
	oneOf := func(v any, words ...string) bool { s, ok := v.(string); return ok && slices.Contains(words, s) }
	project := regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	dns := regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$`)
	for _, x := range list {
		e, ok := x.(map[string]any)
		if !ok {
			continue
		}
		name, _ := e["name"].(string)
		envs, okEnvs := e["environments"].([]any)
		if !project.MatchString(name) || !okEnvs || !oneOf(e["copy"], "ok", "no_release", "source", "settings", "too_large") ||
			!oneOf(e["data"], "none", "volumes", "linked") {
			continue
		}
		app := map[string]any{"name": name, "environments": []any{}, "copy": e["copy"], "data": e["data"]}
		for _, y := range envs {
			env, ok := y.(map[string]any)
			if !ok {
				continue
			}
			n, _ := env["name"].(string)
			if !textRule(n, 1, 64) || !oneOf(env["kind"], "production", "staging") || !oneOf(env["state"], "live", "stopped", "none") {
				continue
			}
			if len(app["environments"].([]any)) < 8 {
				app["environments"] = append(app["environments"].([]any), map[string]any{"name": n, "kind": env["kind"], "state": env["state"]})
			}
		}
		if jobs, ok := e["jobs"].([]any); ok {
			kept := []any{}
			for _, j := range jobs {
				if _, ok := p2Int(j, 1, 1<<53-1); ok && len(kept) < 8 {
					kept = append(kept, j)
				}
			}
			app["jobs"] = kept
		}
		if domains, ok := e["domains"].([]any); ok {
			kept := []any{}
			for _, d := range domains {
				if s, ok := d.(string); ok && len(s) <= 253 && dns.MatchString(s) && len(kept) < 4 {
					kept = append(kept, s)
				}
			}
			app["domains"] = kept
		}
		if l := out["list"].([]any); len(l) < 100 {
			out["list"] = append(l, app)
		}
	}
	return out, true
}

func appsVector(t *testing.T, name string) p2Entry {
	t.Helper()
	for _, c := range loadP2Vectors(t).Protocol2.HeartbeatBodies {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("no heartbeat vector %q", name)
	return p2Entry{}
}

func resultVector(t *testing.T, name string) p2Entry {
	t.Helper()
	for _, c := range loadP2Vectors(t).Protocol2.Results {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("no result vector %q", name)
	return p2Entry{}
}

// The apps vector is what this dashboard sends: its facts through keepApps
// give its body, and its catalogue is the hash of the blueprint.list vector's
// data, as the hub works it out from the canonical JSON.
func TestTheAppsVectorIsWhatThisDashboardSends(t *testing.T) {
	c := appsVector(t, "the apps key, as this dashboard sends it")
	if c.Body != c.Stored {
		t.Fatalf("the vector's stored form differs from its body")
	}
	var body struct {
		Apps struct {
			List []struct {
				Name         string
				Environments []AppEnvironment
				Copy, Data   string
				Jobs         []int64
				Domains      []string
			}
			More      int
			Catalogue string
		}
	}
	if err := json.Unmarshal([]byte(c.Body), &body); err != nil {
		t.Fatal(err)
	}
	var facts []AppFact
	for _, a := range body.Apps.List {
		facts = append(facts, AppFact{Name: a.Name, Environments: a.Environments, Copy: a.Copy, Data: a.Data, Jobs: a.Jobs, Domains: a.Domains})
	}
	v := keepApps(facts)
	v.Catalogue = body.Apps.Catalogue
	got, _ := json.Marshal(v)
	var want map[string]json.RawMessage
	_ = json.Unmarshal([]byte(c.Body), &want)
	if string(got) != string(want["apps"]) {
		t.Fatalf("this dashboard writes\n%s\nthe vector says\n%s", got, want["apps"])
	}

	list := resultVector(t, "blueprint.list")
	var res struct {
		Data struct {
			Blueprints []struct {
				ID, Name, Version, Category, Origin string
				MemoryMB                            int64 `json:"memoryMb"`
			}
			More int
		}
	}
	if err := json.Unmarshal([]byte(list.Body), &res); err != nil {
		t.Fatal(err)
	}
	var entries []BlueprintEntry
	for _, b := range res.Data.Blueprints {
		entries = append(entries, BlueprintEntry{ID: b.ID, Name: b.Name, Version: b.Version, Category: b.Category, Origin: b.Origin, MemoryMB: b.MemoryMB})
	}
	hash, err := catalogueHash(entries)
	if err != nil || hash != body.Apps.Catalogue || !strings.Contains(list.Note, hash) {
		t.Fatalf("catalogue = %s (%v); the apps vector says %s; the list's note: %s", hash, err, body.Apps.Catalogue, list.Note)
	}
}

func TestTheAppsKeyKeepsItsRulesAndItsSize(t *testing.T) {
	var facts []AppFact
	for i := range 150 {
		facts = append(facts, AppFact{
			Name: fmt.Sprintf("app-%03d", i), Copy: CopyOK, Data: DataVolumes, Jobs: []int64{1, 2, 3, 4, 5, 6, 7, 8, 9},
			Environments: []AppEnvironment{{Name: "production", Kind: EnvProduction, State: EnvLive}, {Name: "staging", Kind: EnvStaging, State: EnvNone}},
			Domains:      []string{"App.Example.com", "bad_domain", "b.example.com", "c.example.com", "d.example.com", "e.example.com"},
		})
	}
	facts = append(facts, AppFact{Name: "-bad", Copy: CopyOK, Data: DataNone})
	v := keepApps(facts)
	raw, _ := json.Marshal(v)
	if len(raw)+len(`,"catalogue":"0123456789abcdef"`) > 8<<10 {
		t.Fatalf("the key is %d bytes", len(raw))
	}
	if len(v.List)+v.More != len(facts) || v.List[0].Name != "app-000" {
		t.Fatalf("kept %d, more %d", len(v.List), v.More)
	}
	first := v.List[0]
	if len(first.Jobs) != 8 || len(first.Domains) != 4 || first.Domains[0] != "app.example.com" || first.Domains[1] != "b.example.com" {
		t.Fatalf("first = %+v", first)
	}
	// What the hub keeps of it is all of it.
	var decoded any
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	_ = dec.Decode(&decoded)
	kept, ok := p2Apps(decoded)
	keptRaw, _ := json.Marshal(kept)
	if !ok || !sameJSON(t, string(keptRaw), string(raw)) {
		t.Fatalf("the hub would drop part of it:\n%s\n%s", keptRaw, raw)
	}
	// An app with data none lists no job.
	if e, _ := keepApp(AppFact{Name: "x", Copy: CopyOK, Data: DataNone, Jobs: []int64{1}}); e.Jobs != nil {
		t.Fatalf("jobs with data none: %+v", e)
	}
	// Nothing to list is an empty list, never an absent one.
	if raw, _ := json.Marshal(keepApps(nil)); string(raw) != `{"list":[],"more":0}` {
		t.Fatalf("none = %s", raw)
	}
}

func TestTheAppsKeyIsSentWhileEitherSwitchIsOnAndAtOperate(t *testing.T) {
	f := &fakeApps{
		apps: []AppFact{{Name: "shop", Copy: CopyOK, Data: DataNone,
			Environments: []AppEnvironment{{Name: "production", Kind: EnvProduction, State: EnvLive}}}},
		list: []BlueprintEntry{{ID: "postgresql", Name: "PostgreSQL", Version: "1.0.0", Category: "database", Origin: OriginBuiltin}},
	}
	e := newEnv(t, func(o *Options) { o.Apps = f })
	ctx := t.Context()
	read := func(st accountlink.State) map[string]json.RawMessage {
		t.Helper()
		var out map[string]json.RawMessage
		// The first heartbeat starts the reading; the next one sends it.
		for range 200 {
			out = map[string]json.RawMessage{}
			if err := e.svc.protocol2Extra(ctx, st, out); err != nil {
				t.Fatal(err)
			}
			if _, ok := out["apps"]; ok {
				return out
			}
			if _, ok := e.svc.apps.get(); ok {
				continue
			}
			time.Sleep(10 * time.Millisecond)
		}
		return out
	}
	st := e.link(accountlink.ScopeOperate)
	if out := read(st); out["apps"] != nil {
		t.Fatalf("apps with both switches off: %s", out["apps"])
	}
	if _, err := e.svc.SetCapability(ctx, CapabilityAppsTransfer, true, "ion"); err != nil {
		t.Fatal(err)
	}
	out := read(st)
	if string(out["apps"]) != `{"list":[{"name":"shop","environments":[{"name":"production","kind":"production","state":"live"}],"copy":"ok","data":"none"}],"more":0}` {
		t.Fatalf("apps with apps.transfer on = %s", out["apps"])
	}
	if _, err := e.svc.SetCapability(ctx, CapabilityAppsDeploy, true, "ion"); err != nil {
		t.Fatal(err)
	}
	hash, _ := catalogueHash(f.list)
	if out := read(st); !strings.HasSuffix(string(out["apps"]), `"more":0,"catalogue":"`+hash+`"}`) {
		t.Fatalf("apps with apps.deploy on = %s", out["apps"])
	}
	st.Scope = accountlink.ScopeObserve
	if out := read(st); out["apps"] != nil {
		t.Fatalf("apps at observe: %s", out["apps"])
	}
}

// Every kind of hub 0.8 reads the key again before its result, so the
// heartbeat that follows says what it changed.
func TestAnAppsKindReadsTheKeyAgainBeforeItsResult(t *testing.T) {
	f := &fakeApps{outcome: AppOutcome{Deployed: true, Project: "db", Path: "/deploy/7"}}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	f.mu.Lock()
	f.apps = []AppFact{{Name: "db", Copy: CopyNoRelease, Data: DataNone}}
	f.mu.Unlock()
	res := send(t, e, ulid(1), "deploy.blueprint", `{"blueprint":"postgresql","inputs":{},"name":"db","version":"1.0.0"}`)
	if res.Status != "succeeded" {
		t.Fatalf("deploy = %+v", res)
	}
	r, ok := e.svc.apps.get()
	if !ok || len(r.value.List) != 1 || r.value.List[0].Name != "db" {
		t.Fatalf("after the command the key reads %+v (%v)", r.value, ok)
	}
	// AppsChanged reads it again and asks for a heartbeat.
	f.mu.Lock()
	f.apps = nil
	f.mu.Unlock()
	e.svc.AppsChanged()
	waitFor(t, "the reading after AppsChanged", func() bool { r, ok := e.svc.apps.get(); return ok && len(r.value.List) == 0 })
	var nilService *Service
	nilService.AppsChanged()
}

// A catalogue hash is the canonical JSON of what blueprint.list answers, so
// it does not depend on the order the host lists blueprints in.
func TestTheCatalogueHashFollowsTheAnswer(t *testing.T) {
	a := []BlueprintEntry{
		{ID: "b", Name: "B", Version: "1.0.0", Category: "tool", Origin: OriginBuiltin},
		{ID: "a", Name: "A", Version: "1.0.0", Category: "tool", Origin: OriginBuiltin, MemoryMB: 64},
	}
	h1, _ := catalogueHash(a)
	h2, _ := catalogueHash([]BlueprintEntry{a[1], a[0]})
	a[0].Version = "1.0.1"
	h3, _ := catalogueHash(a)
	if h1 != h2 || h1 == h3 || len(h1) != 16 {
		t.Fatalf("hashes %s %s %s", h1, h2, h3)
	}
	canonical, _ := accountlink.CanonicalValue(blueprintListData(a))
	if string(canonical) != `{"blueprints":[{"category":"tool","id":"a","memoryMb":64,"name":"A","origin":"builtin","version":"1.0.0"},{"category":"tool","id":"b","name":"B","origin":"builtin","version":"1.0.1"}],"more":0}` {
		t.Fatalf("canonical = %s", canonical)
	}
	_ = context.Background
}

// blueprint.list's and blueprint.get's vectors are what this dashboard's
// answers write for the same blueprints.
func TestTheBlueprintVectorsAreWhatThisDashboardAnswers(t *testing.T) {
	var list struct {
		Output string
		Data   struct{ Blueprints []BlueprintEntry }
	}
	c := resultVector(t, "blueprint.list")
	if err := json.Unmarshal([]byte(c.Body), &list); err != nil {
		t.Fatal(err)
	}
	a := blueprintListAnswer(list.Data.Blueprints)
	if got, _ := accountlink.EncodeData(a.Data, 64<<10); a.Output != list.Output || !strings.Contains(c.Body, `"data":`+string(got)+`}`) {
		t.Fatalf("blueprint.list writes %s: %s", a.Output, got)
	}

	var get struct {
		Output string
		Data   struct {
			BlueprintInfo
			Inputs []struct {
				BlueprintInput
				Minimum, Maximum *int64
			}
		}
	}
	c = resultVector(t, "blueprint.get with a secret input")
	if err := json.Unmarshal([]byte(c.Body), &get); err != nil {
		t.Fatal(err)
	}
	info := get.Data.BlueprintInfo
	info.Inputs = nil
	for _, in := range get.Data.Inputs {
		in.BlueprintInput.Minimum, in.BlueprintInput.Maximum = in.Minimum, in.Maximum
		info.Inputs = append(info.Inputs, in.BlueprintInput)
	}
	b, err := blueprintAnswer(info)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := accountlink.EncodeData(b.Data, 64<<10); b.Output != get.Output || !strings.Contains(c.Body, `"data":`+string(got)+`}`) {
		t.Fatalf("blueprint.get writes %s: %s", b.Output, got)
	}
}
