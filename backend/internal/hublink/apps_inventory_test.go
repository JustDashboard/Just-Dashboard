package hublink

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

func newInventoryEnv(t *testing.T, host AppsHost) *env {
	t.Helper()
	e := newEnv(t, func(o *Options) { o.Apps = host; o.BackupPeers = &fakePeers{} })
	e.link(accountlink.ScopeMaintain)
	for _, name := range []string{CapabilityAppsTransfer, capBackupsPartner} {
		if _, err := e.svc.SetCapability(t.Context(), name, true, "owner"); err != nil {
			t.Fatal(err)
		}
	}
	return e
}

func TestExactSourceInventoryBarrier(t *testing.T) {
	ctx := t.Context()
	f := &drillApps{&fakeApps{}}
	set := func(state string) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.apps = []AppFact{{Name: "shop", Copy: CopyOK, Data: DataVolumes,
			Environments: []AppEnvironment{{Name: "Production", Kind: EnvProduction, State: state}}}}
	}
	set(EnvLive)
	e := newInventoryEnv(t, f)
	a := e.svc.apps
	a.spawn = func(fn func()) { fn() }
	a.changed()
	var pending func()
	a.spawn = func(fn func()) { pending = fn }
	a.changed()
	set(EnvStopped)
	e.svc.Start(ctx)
	request := ulid(91)
	args := `{"project":"shop","environment":"Production","afterRestore":"` + ulid(90) + `"}`
	if got := send(t, e, request, "project.inventory", args); got.Status != "succeeded" {
		t.Fatalf("request: %+v", got)
	}
	check := func(state string) {
		t.Helper()
		// Sync can coalesce with a heartbeat already in flight. Wait for
		// the first new signed acknowledgement, including after restart.
		before := len(e.hub.heartbeatBodies())
		waitFor(t, "the requested source inventory", func() bool {
			if err := e.svc.Sync(ctx); err != nil {
				t.Fatal(err)
			}
			bodies := e.hub.heartbeatBodies()
			for _, raw := range bodies[before:] {
				var body struct{ Apps appsValue }
				if err := json.Unmarshal(raw, &body); err != nil {
					t.Fatal(err)
				}
				if body.Apps.AfterInventory != request {
					continue
				}
				if !body.Apps.ExactRecovery || body.Apps.AfterRestore != "" || len(body.Apps.List) != 1 ||
					len(body.Apps.List[0].Environments) != 1 || body.Apps.List[0].Environments[0].State != state {
					t.Fatalf("signed heartbeat: %s", raw)
				}
				return true
			}
			return false
		})
	}
	check(EnvStopped)
	set(EnvLive)
	pending() // a previously scheduled reading must not replace the new one
	check(EnvStopped)
	e.restart()
	check(EnvLive) // only the request survived, so sample again
	set("unknown")
	e.restart()
	st, _, _ := e.svc.Linked(ctx)
	v, ok, err := e.svc.appsKey().Read(ctx, st)
	if err != nil || !ok || !v.(appsValue).Incomplete || v.(appsValue).AfterInventory != "" {
		t.Fatalf("partial reading acknowledged the request: %+v %v", v, err)
	}
}

type exactExporter struct{ *drillApps }

func (f *exactExporter) ExportExactProject(_ context.Context, c accountlink.CommandContext, a ExactProjectExport) (ProjectTemplate, error) {
	if c.ServerID != vectorServerID || a != (ExactProjectExport{Project: "shop", Environment: "Production", Keeper: sealPeer, JobID: 3}) || f.template.Template != `{"id":"shop"}` {
		return ProjectTemplate{}, accountlink.RefuseWith(accountlink.ReasonNotSupported, "ineligible template or partner job")
	}
	return f.template, nil
}

func TestExactExportNegotiation(t *testing.T) {
	template := `{"id":"shop"}`
	f := &exactExporter{&drillApps{&fakeApps{template: ProjectTemplate{Template: template}}}}
	e := newInventoryEnv(t, f)
	e.svc.Start(t.Context())
	ordinary := `{"project":"shop","environment":"Production","keepDomain":true}`
	exact := strings.TrimSuffix(ordinary, "}") + `,"exactRecovery":true,"jobId":3,"keeper":"` + sealPeer + `"}`
	res := send(t, e, ulid(81), "project.export", exact)
	sum := fmt.Sprintf("%x", sha256.Sum256([]byte(template)))
	var data map[string]any
	if res.Status != "succeeded" || json.Unmarshal(res.Data, &data) != nil || data["template"] != template ||
		data["sha256"] != sum || data["exactTemplateSha256"] != sum || data["secrets"] != float64(0) {
		t.Fatalf("export: %+v %s", res, res.Data)
	}
	f.template.Secrets = 1
	if res := send(t, e, ulid(82), "project.export", exact); res.Status != "refused" {
		t.Fatal("attested secret inputs")
	}
	f.template = ProjectTemplate{Template: `{"id":"tag-only"}`}
	if res := send(t, e, ulid(83), "project.export", exact); res.Status != "refused" {
		t.Fatal("ignored the source template check")
	}
	if res := send(t, e, ulid(84), "project.export", ordinary); res.Status != "succeeded" || strings.Contains(string(res.Data), "exactTemplateSha256") {
		t.Fatalf("ordinary export: %+v", res)
	}
	if res := send(t, e, ulid(85), "project.export", strings.Replace(exact, sealPeer, vectorServerID, 1)); res.Status != "refused" || string(res.Data) != `{"reason":"unsafe"}` {
		t.Fatalf("self as keeper: %+v", res)
	}
	for _, bad := range []string{
		strings.Replace(exact, "true", "false", 1),
		strings.Replace(exact, `"exactRecovery":true`, `"exactRecovery":false`, 1),
		strings.Replace(exact, `"exactRecovery":true`, `"exactRecovery":"true"`, 1),
		strings.Replace(exact, `,"exactRecovery":true`, "", 1),
		strings.Replace(exact, `,"jobId":3`, "", 1),
		strings.Replace(exact, `,"keeper":"`+sealPeer+`"`, "", 1),
		strings.Replace(exact, sealPeer, "x", 1),
		strings.Replace(exact, `"jobId":3`, `"jobId":"3"`, 1),
		strings.Replace(exact, `"jobId":3`, `"jobId":0`, 1),
		strings.Replace(exact, `"jobId":3`, `"jobId":1.5`, 1),
		strings.Replace(exact, `"jobId":3`, `"jobId":9007199254740992`, 1),
	} {
		var a map[string]any
		dec := json.NewDecoder(strings.NewReader(bad))
		dec.UseNumber()
		if err := dec.Decode(&a); err != nil {
			t.Fatal(err)
		}
		if _, err := parseProjectExport(a); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
	if _, err := parseProjectInventory(map[string]any{"project": "shop", "environment": "Production", "afterRestore": "latest"}); err == nil {
		t.Fatal("accepted an inventory request with no restore ID")
	}
}
