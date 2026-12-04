package hublink

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
)

// The kinds of hub 0.8 on the wire (hub-link-protocol.md 7.10): their
// arguments, their data, and the refusals that are the protocol's. What they do
// on the dashboard is the api package's, tested there.

type appsCall struct {
	Method, Actor string
	Args          []any
}

type fakeApps struct {
	mu    sync.Mutex
	calls []appsCall
	err   error

	template ProjectTemplate
	outcome  AppOutcome
	stop     StopOutcome
	started  int
	list     []BlueprintEntry
	info     BlueprintInfo
	sealed   string
	apps     []AppFact
}

func (f *fakeApps) call(method string, c accountlink.CommandContext, args ...any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, appsCall{Method: method, Actor: c.Actor, Args: args})
	return f.err
}

func (f *fakeApps) called() []appsCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]appsCall(nil), f.calls...)
}

func (f *fakeApps) ExportProject(_ context.Context, c accountlink.CommandContext, project, env string, keepDomain bool) (ProjectTemplate, error) {
	return f.template, f.call("ExportProject", c, project, env, keepDomain)
}

func (f *fakeApps) Apps(context.Context) ([]AppFact, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.apps, nil
}

func (f *fakeApps) ImportProject(_ context.Context, c accountlink.CommandContext, template, name string) (AppOutcome, error) {
	return f.outcome, f.call("ImportProject", c, template, name)
}

func (f *fakeApps) StopProject(_ context.Context, c accountlink.CommandContext, project string) (StopOutcome, error) {
	return f.stop, f.call("StopProject", c, project)
}

func (f *fakeApps) StartProject(_ context.Context, c accountlink.CommandContext, project string) (int, error) {
	return f.started, f.call("StartProject", c, project)
}

// Blueprints is not recorded: the apps key reads it in the background too.
func (f *fakeApps) Blueprints(context.Context) ([]BlueprintEntry, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.list, nil
}

func (f *fakeApps) Blueprint(_ context.Context, id string) (BlueprintInfo, error) {
	return f.info, f.call("Blueprint", accountlink.CommandContext{}, id)
}

func (f *fakeApps) DeployBlueprint(_ context.Context, c accountlink.CommandContext, d BlueprintDeploy) (AppOutcome, error) {
	return f.outcome, f.call("DeployBlueprint", c, d)
}

func (f *fakeApps) TransferRecipient(_ context.Context, c accountlink.CommandContext, sender string) (string, error) {
	return "age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq",
		f.call("TransferRecipient", c, sender)
}

func (f *fakeApps) SealArchiveKey(_ context.Context, c accountlink.CommandContext, a SealArgs) (string, error) {
	return f.sealed, f.call("SealArchiveKey", c, a)
}

func (f *fakeApps) StartRestore(_ context.Context, c accountlink.CommandContext, a RestoreArgs) error {
	return f.call("StartRestore", c, a)
}

func (f *fakeApps) ResumeRestore(_ context.Context, j *Job) error {
	return f.call("ResumeRestore", accountlink.CommandContext{ID: j.ID})
}

// newAppsEnv is a hub link whose build runs the kinds of hub 0.8 on f, linked
// at scope with both capabilities on.
func newAppsEnv(t *testing.T, f *fakeApps, scope accountlink.Scope) *env {
	t.Helper()
	e := newEnv(t, func(o *Options) { o.Apps = f })
	e.link(scope)
	e.svc.Start(t.Context())
	for _, name := range []string{CapabilityAppsTransfer, CapabilityAppsDeploy} {
		if _, err := e.svc.SetCapability(t.Context(), name, true, "ion"); err != nil {
			t.Fatal(err)
		}
	}
	return e
}

func TestTheAppsKindsAreOfferedOnlyWithAHost(t *testing.T) {
	if len((&Service{}).appsKinds(nil)) != 0 || len((&Service{}).registry(Options{})) != 0 {
		t.Fatal("a build without deployments registers the kinds of hub 0.8")
	}
	kinds := (&Service{}).registry(Options{Apps: &fakeApps{}})
	want := map[string][2]string{
		"project.export": {"operate", CapabilityAppsTransfer}, "project.import": {"maintain", CapabilityAppsTransfer},
		"project.stop": {"maintain", CapabilityAppsTransfer}, "project.start": {"maintain", CapabilityAppsTransfer},
		"backup.key.recipient": {"maintain", CapabilityAppsTransfer},
		"backup.key.seal":      {"maintain", CapabilityAppsTransfer}, "project.restore": {"maintain", CapabilityAppsTransfer},
		"blueprint.list": {"operate", CapabilityAppsDeploy}, "blueprint.get": {"operate", CapabilityAppsDeploy},
		"deploy.blueprint": {"maintain", CapabilityAppsDeploy},
	}
	if len(kinds) != len(want) {
		t.Fatalf("%d kinds, want %d", len(kinds), len(want))
	}
	for _, k := range kinds {
		w, ok := want[k.Name]
		if !ok || string(k.Scope) != w[0] || k.Capability != w[1] {
			t.Errorf("%s: scope %s capability %s", k.Name, k.Scope, k.Capability)
		}
		large := k.Name == "project.export" || k.Name == "blueprint.list" || k.Name == "blueprint.get"
		if k.LargeData != large {
			t.Errorf("%s: LargeData = %v", k.Name, k.LargeData)
		}
		if long := k.Name == KindProjectRestore; (k.Resume != nil) != long {
			t.Errorf("%s: Resume set = %v, long = %v", k.Name, k.Resume != nil, long)
		}
	}
	e := newEnv(t, func(o *Options) { o.Apps = &fakeApps{} })
	offered := e.svc.offered()
	if len(offered) != 2 || offered[0].Name != CapabilityAppsTransfer || offered[1].Name != CapabilityAppsDeploy {
		t.Fatalf("offered = %+v", offered)
	}
}

func TestEveryAppsKindIsRefusedWhileItsCapabilityIsOff(t *testing.T) {
	f := &fakeApps{}
	e := newEnv(t, func(o *Options) { o.Apps = f })
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	cases := []struct{ kind, args, words string }{
		{"project.export", `{"project":"shop","environment":"Production","keepDomain":false}`, "Copy or move apps between this server and others"},
		{"project.import", `{"template":"{}","name":"shop"}`, "Copy or move apps between this server and others"},
		{"project.stop", `{"project":"shop"}`, "Copy or move apps between this server and others"},
		{"project.start", `{"project":"shop"}`, "Copy or move apps between this server and others"},
		{"backup.key.recipient", `{"sender":"` + sealPeer + `"}`, "Copy or move apps between this server and others"},
		{"blueprint.list", `{}`, "Deploy apps from the catalogue"},
		{"blueprint.get", `{"id":"postgresql"}`, "Deploy apps from the catalogue"},
		{"deploy.blueprint", `{"blueprint":"postgresql","inputs":{},"name":"db","version":"1.0.0"}`, "Deploy apps from the catalogue"},
	}
	for i, tc := range cases {
		res := send(t, e, ulid(i+1), tc.kind, tc.args)
		if res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` ||
			!strings.Contains(res.Error, tc.kind+` is turned off on this server; turn on "`+tc.words+`" in Settings, Hub`) {
			t.Errorf("%s: %+v (%s)", tc.kind, res, res.Data)
		}
	}
	if calls := f.called(); len(calls) != 0 {
		t.Fatalf("a kind that is off reached the dashboard: %+v", calls)
	}
}

func TestTheAppsKindsAnswerTheirData(t *testing.T) {
	template := `{"id":"user-shop","name":"shop","version":"1.0.0"}`
	f := &fakeApps{
		template: ProjectTemplate{Template: template, Secrets: 2},
		outcome:  AppOutcome{Path: "/deploy/new?draft=d-1", Why: DraftSecrets, Detail: "TOKEN"},
		stop:     StopOutcome{Stopped: 2, Skipped: 1},
		started:  2,
		list: []BlueprintEntry{
			// Sent by id, whatever order the host gives.
			{ID: "uptime-kuma", Name: "Uptime Kuma", Version: "1.2.0", Category: "tool", Origin: OriginBuiltin},
			{ID: "postgresql", Name: "PostgreSQL", Version: "1.0.0", Category: "database", Origin: OriginBuiltin, MemoryMB: 512},
			{ID: "user-shop", Name: "shop", Version: "1.0.1", Category: "http", Origin: OriginUser},
			// One the hub would drop is never sent.
			{ID: "odd", Name: "Odd", Version: "1.0", Category: "tool", Origin: OriginBuiltin},
		},
		info: BlueprintInfo{ID: "postgresql", Name: "PostgreSQL", Version: "1.0.0", Category: "database",
			Description: "A database.", MemoryMB: 512, Inputs: []BlueprintInput{
				{Name: "database", Kind: "text", Label: "Database", Required: true, Default: "app", Pattern: "^[a-z]+$"},
				{Name: "edition", Kind: "choice", Label: "Edition", Choices: []BlueprintChoice{{Value: "a", Label: "A"}}},
				{Name: "eula", Kind: "accept", Label: "EULA", Required: true, AcceptURL: "https://example.com/eula"},
				{Name: "port", Kind: "number", Label: "Port", Advanced: true, Description: "Where it listens.",
					Minimum: ptr(int64(1)), Maximum: ptr(int64(65535)), Default: "5432"},
				// A secret's default and choices are never sent, whatever the host says.
				{Name: "token", Kind: "secret", Label: "Token", Required: true, Default: "leak", Choices: []BlueprintChoice{{Value: "x", Label: "x"}}},
			}},
	}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	cases := []struct {
		kind, args, data, output string
	}{
		{"project.export", `{"project":"shop","environment":"Production","keepDomain":true}`,
			`{"secrets":2,"sha256":"` + sha(template) + `","template":` + quote(template) + `}`,
			"Template of shop (Production), 50 bytes, 2 secret inputs to type where it is imported"},
		// Why a draft waits is the output's: the data carries what the hub reads.
		{"project.import", `{"name":"shop","template":` + quote(template) + `}`,
			`{"path":"/deploy/new?draft=d-1","state":"draft"}`,
			"Left as a draft to finish on this server: a secret has to be typed on this server (TOKEN)"},
		{"project.stop", `{"project":"shop"}`, `{"stopped":2}`,
			"shop: 2 environments stopped, 1 environment with nothing running"},
		{"project.start", `{"project":"shop"}`, `{"started":2}`, "shop: 2 environments asked to start"},
		{"backup.key.recipient", `{"sender":"` + sealPeer + `"}`, `{"recipient":"age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq"}`,
			"The key an archive key is sealed to is in the folder this server keeps for " + sealPeer},
		{"blueprint.list", `{}`,
			`{"blueprints":[{"category":"database","id":"postgresql","memoryMb":512,"name":"PostgreSQL","origin":"builtin","version":"1.0.0"},` +
				`{"category":"tool","id":"uptime-kuma","name":"Uptime Kuma","origin":"builtin","version":"1.2.0"},` +
				`{"category":"http","id":"user-shop","name":"shop","origin":"user","version":"1.0.1"}],"more":0}`,
			"3 blueprints this server can deploy"},
		{"blueprint.get", `{"id":"postgresql"}`,
			`{"category":"database","description":"A database.","id":"postgresql","inputs":[` +
				`{"default":"app","kind":"text","label":"Database","name":"database","pattern":"^[a-z]+$","required":true},` +
				`{"choices":[{"label":"A","value":"a"}],"kind":"choice","label":"Edition","name":"edition","required":false},` +
				`{"acceptUrl":"https://example.com/eula","kind":"accept","label":"EULA","name":"eula","required":true},` +
				`{"advanced":true,"default":"5432","description":"Where it listens.","kind":"number","label":"Port","maximum":65535,"minimum":1,"name":"port","required":false},` +
				`{"kind":"secret","label":"Token","name":"token","required":true}],"memoryMb":512,"name":"PostgreSQL","version":"1.0.0"}`,
			"postgresql 1.0.0 asks for 5 inputs; a secret is typed on this server's own dashboard"},
		{"deploy.blueprint", `{"blueprint":"postgresql","inputs":{"database":"shop"},"name":"db","version":"1.0.0"}`,
			`{"path":"/deploy/new?draft=d-1","state":"draft"}`,
			"Left as a draft to finish on this server: a secret has to be typed on this server (TOKEN)"},
	}
	for i, tc := range cases {
		res := send(t, e, ulid(i+1), tc.kind, tc.args)
		if res.Status != "succeeded" || string(res.Data) != tc.data || res.Output != tc.output {
			t.Errorf("%s:\n got %s %q\n %s\nwant %s %q", tc.kind, res.Status, res.Output, res.Data, tc.data, tc.output)
		}
	}
	// A committed outcome.
	f.outcome = AppOutcome{Deployed: true, Project: "db", Path: "/deploy/7"}
	res := send(t, e, ulid(20), "deploy.blueprint", `{"blueprint":"postgresql","inputs":{},"name":"db","version":"1.0.0"}`)
	if res.Status != "succeeded" || string(res.Data) != `{"path":"/deploy/7","project":"db","state":"deployed"}` {
		t.Fatalf("deployed = %+v (%s)", res, res.Data)
	}
	if calls := f.called(); calls[0].Method != "ExportProject" || calls[0].Args[2] != true {
		t.Fatalf("keepDomain did not reach the dashboard: %+v", calls[0])
	}
	// Who asked reaches the dashboard as hub:<name>, and the audit names the
	// thing each kind works on.
	for _, call := range f.called() {
		if call.Actor != "hub:hub" && call.Method != "Blueprints" && call.Method != "Blueprint" {
			t.Errorf("%s ran as %q", call.Method, call.Actor)
		}
	}
	targets := map[string]string{}
	for _, row := range e.auditRows("hub.command.") {
		targets[row.Action] = row.Target
	}
	for kind, want := range map[string]string{
		"project.export": "shop/Production", "project.import": "shop", "project.stop": "shop",
		"project.start": "shop", "blueprint.get": "postgresql", "deploy.blueprint": "db",
		"backup.key.recipient": sealPeer,
	} {
		if targets["hub.command."+kind] != want {
			t.Errorf("audit target of %s = %q, want %q", kind, targets["hub.command."+kind], want)
		}
	}
}

func sha(s string) string {
	sum := sha256.Sum256([]byte(s))
	return fmt.Sprintf("%x", sum)
}

func quote(s string) string {
	raw, _ := json.Marshal(s)
	return string(raw)
}

func TestTheAppsKindsTakeExactlyTheirArguments(t *testing.T) {
	f := &fakeApps{}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	big := strings.Repeat("x", 48<<10)
	manyInputs := map[string]string{}
	for i := 0; i < 65; i++ {
		manyInputs[fmt.Sprintf("in-%d", i)] = "v"
	}
	many, _ := json.Marshal(manyInputs)
	cases := []struct{ kind, args string }{
		{"project.export", `{"project":"shop","keepDomain":false}`},
		{"project.export", `{"project":"shop","environment":"Production"}`},
		{"project.export", `{"project":"shop","environment":"Production","keepDomain":"no"}`},
		{"project.export", `{"project":"shop","environment":"Production","keepDomain":false,"extra":true}`},
		{"project.export", `{"project":"-shop","environment":"Production","keepDomain":false}`},
		{"project.export", `{"project":"shop","environment":"","keepDomain":false}`},
		{"project.export", `{"project":"shop","environment":"a\u0000b","keepDomain":false}`},
		{"project.export", `{"project":"shop","environment":"` + strings.Repeat("e", 65) + `","keepDomain":false}`},
		{"project.import", `{"template":"{}"}`},
		{"project.import", `{"template":"","name":"shop"}`},
		{"project.import", `{"template":"not json","name":"shop"}`},
		{"project.import", `{"template":"[1]","name":"shop"}`},
		{"project.import", `{"template":"null","name":"shop"}`},
		{"project.import", `{"template":"{\"a\":\"` + big + `\"}","name":"shop"}`},
		{"project.import", `{"template":"{}","name":"shop/../x"}`},
		{"project.stop", `{"project":1}`},
		{"project.start", `{}`},
		{"backup.key.recipient", `{}`},
		{"backup.key.recipient", `{"sender":"../etc"}`},
		{"backup.key.recipient", `{"sender":"` + sealPeer + `","x":1}`},
		{"blueprint.list", `{"all":true}`},
		{"blueprint.get", `{"id":"Postgres"}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0","name":"db","inputs":{}}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.` + strings.Repeat("0", 29) + `","name":"db","inputs":{}}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":{"database":"a\u0007b"}}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":{"database":"a\u0085b"}}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":"a=b"}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":{"database":1}}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":{"database":{"x":"y"}}}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":{"Bad Name":"y"}}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":{"database":"` + strings.Repeat("y", 4097) + `"}}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":` + string(many) + `}`},
		{"deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db"}`},
	}
	for i, tc := range cases {
		res := send(t, e, ulid(i+1), tc.kind, tc.args)
		if res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` || !strings.Contains(res.Error, "invalid arguments: "+tc.kind) {
			t.Errorf("%s %s: %+v (%s)", tc.kind, tc.args, res, res.Data)
		}
	}
	if calls := f.called(); len(calls) != 0 {
		t.Fatalf("an argument that breaks its rule reached the dashboard: %+v", calls)
	}
	// The canonical arguments are at most 8 KiB: three inputs of 4000
	// characters each pass their own rule and not that one.
	inputs := map[string]string{}
	for i := 0; i < 3; i++ {
		inputs[fmt.Sprintf("in-%d", i)] = strings.Repeat("v", 4000)
	}
	raw, _ := json.Marshal(inputs)
	if res := send(t, e, ulid(50), "deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":`+string(raw)+`}`); res.Status != "refused" ||
		!strings.Contains(res.Error, "over the 8 KiB") {
		t.Fatalf("12 KB of inputs = %+v", res)
	}
	if calls := f.called(); len(calls) != 0 {
		t.Fatalf("arguments over their size reached the dashboard: %+v", calls)
	}
	// 4096 characters is the rule, not 4096 bytes; and a template of up to
	// 48 KiB passes project.import's 64 KiB.
	long := strings.Repeat("é", 2000)
	if res := send(t, e, ulid(51), "deploy.blueprint", `{"blueprint":"postgresql","version":"1.0.0","name":"db","inputs":{"database":"`+long+`"}}`); res.Status != "succeeded" {
		t.Fatalf("2000 two-byte characters = %+v", res)
	}
	template := `{"a":"` + strings.Repeat("x", 48<<10-8) + `"}`
	if res := send(t, e, ulid(52), "project.import", `{"name":"shop","template":`+quote(template)+`}`); res.Status != "succeeded" {
		t.Fatalf("a 48 KiB template = %+v", res)
	}
}

func ptr[T any](v T) *T { return &v }

func TestTheAppsKindsNeedTheirScope(t *testing.T) {
	f := &fakeApps{list: []BlueprintEntry{}}
	e := newAppsEnv(t, f, accountlink.ScopeOperate)
	for i, kind := range []string{"project.import", "project.stop", "project.start", "backup.key.recipient", "deploy.blueprint"} {
		args := map[string]string{
			"project.import": `{"template":"{}","name":"shop"}`, "project.stop": `{"project":"shop"}`,
			"project.start": `{"project":"shop"}`, "backup.key.recipient": `{"sender":"` + sealPeer + `"}`,
			"deploy.blueprint": `{"blueprint":"postgresql","inputs":{},"name":"db","version":"1.0.0"}`,
		}[kind]
		res := send(t, e, ulid(i+1), kind, args)
		if res.Status != "refused" || len(res.Data) != 0 || !strings.Contains(res.Error, "needs scope maintain") {
			t.Errorf("%s at operate: %+v (%s)", kind, res, res.Data)
		}
	}
	if res := send(t, e, ulid(10), "blueprint.list", `{}`); res.Status != "succeeded" || string(res.Data) != `{"blueprints":[],"more":0}` {
		t.Fatalf("blueprint.list at operate = %+v (%s)", res, res.Data)
	}
}

func TestTheDashboardsRefusalsTravelWithTheirWords(t *testing.T) {
	f := &fakeApps{}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	for i, word := range []string{accountlink.ReasonNotFound, accountlink.ReasonNotSupported, accountlink.ReasonInvalid, accountlink.ReasonBusy} {
		f.err = accountlink.RefuseWith(word, "refused for %s", word)
		res := send(t, e, ulid(i+1), "project.stop", `{"project":"shop"}`)
		if res.Status != "refused" || string(res.Data) != `{"reason":"`+word+`"}` || res.Error != "refused for "+word {
			t.Errorf("%s: %+v (%s)", word, res, res.Data)
		}
	}
	f.err = BudgetSpent(fmt.Errorf("spent"))
	if res := send(t, e, ulid(10), "deploy.blueprint", `{"blueprint":"postgresql","inputs":{},"name":"db","version":"1.0.0"}`); res.Status != "failed" ||
		string(res.Data) != `{"reason":"budget"}` || res.Error != "too many destructive actions; try again shortly" {
		t.Fatalf("budget = %+v (%s)", res, res.Data)
	}
}

func TestAnExportOverTheRoomIsTooLarge(t *testing.T) {
	// Escaping counts: a template of quotes takes twice its length in data.
	template := `{"x":"` + strings.Repeat(`\"`, 13<<10) + `"}`
	f := &fakeApps{template: ProjectTemplate{Template: template}}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	res := send(t, e, ulid(1), "project.export", `{"project":"shop","environment":"production","keepDomain":false}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"too_large"}` ||
		!strings.Contains(res.Error, "at most 48 KiB travels through the hub") {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	// Just under the room, it travels: 48 KiB of data, not of template.
	f.template.Template = `{"x":"` + strings.Repeat("y", appsDataRoom-200) + `"}`
	if res := send(t, e, ulid(2), "project.export", `{"project":"shop","environment":"production","keepDomain":false}`); res.Status != "succeeded" || len(res.Data) > appsDataRoom {
		t.Fatalf("result = %s %d bytes", res.Status, len(res.Data))
	}
	// More secrets than a copy carries is about this app: invalid, never
	// not_supported.
	f.template = ProjectTemplate{Template: `{}`, Secrets: MaxExportSecrets + 1}
	if res := send(t, e, ulid(3), "project.export", `{"project":"shop","environment":"production","keepDomain":false}`); res.Status != "refused" ||
		string(res.Data) != `{"reason":"invalid"}` {
		t.Fatalf("201 secrets = %+v (%s)", res, res.Data)
	}
}

func TestABlueprintListThatDoesNotFitKeepsItsHeadAndCountsTheRest(t *testing.T) {
	var list []BlueprintEntry
	for i := 0; i < 900; i++ {
		list = append(list, BlueprintEntry{ID: fmt.Sprintf("blueprint-%04d", i), Name: strings.Repeat("N", 70), Version: "1.0.0", Category: "tool", Origin: OriginBuiltin})
	}
	a := blueprintListAnswer(list)
	raw, err := accountlink.EncodeData(a.Data, appsDataRoom)
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Blueprints []struct{ ID string } `json:"blueprints"`
		More       int                   `json:"more"`
	}
	_ = json.Unmarshal(raw, &got)
	if got.More == 0 || len(got.Blueprints) > maxBlueprints || len(got.Blueprints)+got.More != 900 || got.Blueprints[0].ID != "blueprint-0000" {
		t.Fatalf("kept %d, more %d", len(got.Blueprints), got.More)
	}
	if last := got.Blueprints[len(got.Blueprints)-1].ID; last != fmt.Sprintf("blueprint-%04d", len(got.Blueprints)-1) {
		t.Fatalf("not the head of the list: last %s", last)
	}
}

// The catalogue this build carries fits blueprint.list's 48 KiB whole, with
// every blueprint in it, offered or not; and every blueprint's inputs fit
// blueprint.get's. The spec (7.10.4) records the size this measured.
func TestTheCatalogueFitsTheRoomOfItsKinds(t *testing.T) {
	catalogue, err := blueprint.All()
	if err != nil {
		t.Fatal(err)
	}
	list := make([]BlueprintEntry, 0, len(catalogue))
	largest, largestID := 0, ""
	for _, b := range catalogue {
		entry := BlueprintEntry{ID: b.ID, Name: b.Name, Version: b.Version, Category: string(b.Category), Origin: OriginBuiltin,
			MemoryMB: int64(b.Resources.MemoryMB)}
		if !Listable(entry) {
			t.Errorf("%s would be dropped by the hub: %+v", b.ID, entry)
		}
		list = append(list, entry)
		info := BlueprintInfo{ID: b.ID, Name: b.Name, Version: b.Version, Category: string(b.Category), Description: b.Description,
			MemoryMB: int64(b.Resources.MemoryMB)}
		for _, in := range b.Inputs {
			bi := BlueprintInput{Name: in.Name, Kind: string(in.Kind), Label: in.Label, Description: in.Description,
				Required: in.Required, Advanced: in.Advanced, Default: in.Default, AcceptURL: in.AcceptURL, Pattern: in.Pattern}
			if in.Minimum != 0 {
				bi.Minimum = ptr(int64(in.Minimum))
			}
			if in.Maximum != 0 {
				bi.Maximum = ptr(int64(in.Maximum))
			}
			for _, ch := range in.Choices {
				bi.Choices = append(bi.Choices, BlueprintChoice{Value: ch.Value, Label: ch.Label})
			}
			info.Inputs = append(info.Inputs, bi)
		}
		a, err := blueprintAnswer(info)
		if err != nil {
			t.Fatalf("%s: %v", b.ID, err)
		}
		// Every input of a built-in reaches the hub whole: nothing it shows
		// is dropped by a rule the catalogue breaks.
		if sent := a.Data["inputs"].([]map[string]any); len(sent) != len(b.Inputs) {
			t.Errorf("%s: %d of %d inputs sent", b.ID, len(sent), len(b.Inputs))
		}
		for i, in := range b.Inputs {
			sent := a.Data["inputs"].([]map[string]any)
			if i < len(sent) && in.Description != "" && sent[i]["description"] == nil {
				t.Errorf("%s.%s: its description breaks the hub's rule", b.ID, in.Name)
			}
		}
		if n := encodedSize(a.Data); n > largest {
			largest, largestID = n, b.ID
		}
	}
	a := blueprintListAnswer(list)
	if cut := a.Data["more"].(int); cut != 0 {
		t.Fatalf("the catalogue of %d blueprints does not fit: %v cut", len(list), a.Data["more"])
	}
	n := encodedSize(a.Data)
	if n > appsDataRoom*3/4 {
		t.Fatalf("blueprint.list is %d bytes for %d blueprints, over three quarters of the room", n, len(list))
	}
	t.Logf("blueprint.list: %d blueprints in %d bytes; the largest blueprint.get is %s, %d bytes", len(list), n, largestID, largest)
}

// Every signed command of 7.10 in the vectors takes arguments this build's own
// step 12 accepts, so a hub built against the vectors is not refused.
func TestTheAppsVectorsAreArgumentsThisBuildAccepts(t *testing.T) {
	kinds := map[string]Kind{}
	for _, k := range (&Service{}).registry(Options{Apps: &fakeApps{}}) {
		kinds[k.Name] = k
	}
	seen := 0
	for _, c := range loadP2Vectors(t).Protocol2.CommandSignatures {
		k, ok := kinds[c.Kind]
		if !ok || k.Capability == "" {
			continue
		}
		// As step 12 reads them: numbers as written.
		dec := json.NewDecoder(strings.NewReader(c.Args))
		dec.UseNumber()
		var args map[string]any
		if err := dec.Decode(&args); err != nil {
			t.Fatal(err)
		}
		if _, err := k.Parse(args); err != nil {
			t.Errorf("%s: the vector's args are refused: %v", c.Name, err)
		}
		if string(k.Scope) != c.Scope {
			t.Errorf("%s: scope %s, the vector says %s", c.Name, k.Scope, c.Scope)
		}
		seen++
	}
	if seen != 10 {
		t.Fatalf("%d commands of 7.10 in the vectors, want 10", seen)
	}
}
