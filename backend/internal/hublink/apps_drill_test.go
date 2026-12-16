package hublink

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

func TestExactRestoreSignedArguments(t *testing.T) {
	f := &fakeApps{}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	cases := []func(map[string]any, map[string]any){
		nil, func(a, p map[string]any) { a["drill"] = false },
		func(a, p map[string]any) { a["notBefore"] = 1 },
		func(a, p map[string]any) { delete(a, "drill") },
		func(a, p map[string]any) { a["drill"] = "true" },
		func(a, p map[string]any) { p["sender"] = vectorServerID },
		func(a, p map[string]any) { p["jobId"] = 4 },
		func(a, p map[string]any) { p["project"] = "other" },
		func(a, p map[string]any) { p["runId"] = 1 << 53 },
		func(a, p map[string]any) { p["sha256"] = strings.Repeat("A", 64) },
		func(a, p map[string]any) { p["archiveId"] = "newest" },
		func(a, p map[string]any) { p["archiveId"] = strings.Repeat("Z", 26) },
		func(a, p map[string]any) { p["extra"] = "unexpected" },
		func(a, p map[string]any) { delete(p, "commandId") },
	}
	for i, change := range cases {
		p := map[string]any{"sender": sealPeer, "keeper": vectorServerID, "jobId": 3, "runId": 7, "project": "shop",
			"archiveId": ulid(72), "commandId": ulid(73), "sha256": strings.Repeat("a", 64)}
		a := map[string]any{"sender": sealPeer, "jobId": 3, "template": `{"name":"shop","id":"user-shop"}`, "name": "shop", "archive": p, "drill": true}
		if change != nil {
			change(a, p)
		}
		raw, _ := json.Marshal(a)
		if i > 2 {
			dec := json.NewDecoder(strings.NewReader(string(raw)))
			dec.UseNumber()
			var args map[string]any
			if err := dec.Decode(&args); err != nil {
				t.Fatal(err)
			}
			if _, err := parseProjectRestore(args); err == nil {
				t.Fatalf("accepted %s", raw)
			}
			continue
		}
		result := send(t, e, ulid(i+1), KindProjectRestore, string(raw))
		if (i < 2 && result.Status != "succeeded") || (i >= 2 && result.Status != "refused") {
			t.Errorf("case %d: %+v", i, result)
		}
	}
	calls := f.called()
	if len(calls) != 2 || !calls[0].Args[0].(RestoreArgs).Drill || calls[1].Args[0].(RestoreArgs).Drill {
		t.Fatalf("calls %+v", calls)
	}
}

type drillApps struct{ *fakeApps }

func (*drillApps) ExactRecoverySupported(context.Context, string) bool          { return true }
func (*drillApps) ConfirmInventoryWriter(context.Context, string, string) error { return nil }

func TestExactRestoreSignedFreshInventory(t *testing.T) {
	ctx := t.Context()
	f := &drillApps{&fakeApps{}}
	e := newEnv(t, func(o *Options) { o.Apps = f; o.BackupPeers = &fakePeers{} })
	st := e.link(accountlink.ScopeMaintain)
	for _, capability := range []string{CapabilityAppsTransfer, capBackupsPartner} {
		if _, err := e.svc.SetCapability(ctx, capability, true, "owner"); err != nil {
			t.Fatal(err)
		}
	}
	a := e.svc.apps
	a.spawn = func(fn func()) { fn() }
	f.apps = []AppFact{{Name: "before", Copy: CopyOK, Data: DataNone}}
	a.changed()
	var pending func()
	a.spawn = func(fn func()) { pending = fn }
	a.changed()
	c := accountlink.CommandContext{Kind: KindProjectRestore, ServerID: st.ServerID, ID: ulid(21)}
	j, err := e.svc.StartJob(ctx, c, RestoreRestoring, nil)
	if err != nil {
		t.Fatal(err)
	}
	data := map[string]any{"project": "shop", "state": "verified"}
	for _, bad := range []AppFact{{Name: "shop", Copy: CopyOK, Data: DataNone}, {Name: "unread", Unread: true}, {Name: "limited", Copy: CopyOK, Data: DataNone, Environments: []AppEnvironment{{Kind: "bad"}}}} {
		f.apps = []AppFact{bad}
		if err := j.SucceedDrill(ctx, st.ServerID, "shop", data); err == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
	f.apps = []AppFact{{Name: "after", Copy: CopyOK, Data: DataNone}}
	if err := j.SucceedDrill(ctx, st.ServerID, "shop", data); err != nil {
		t.Fatal(err)
	}
	f.apps = []AppFact{{Name: "stale", Copy: CopyOK, Data: DataNone}}
	pending() // the previous turn cannot replace the post-cleanup reading
	check := func(name string) {
		t.Helper()
		if err := e.svc.Sync(ctx); err != nil {
			t.Fatal(err)
		}
		bodies := e.hub.heartbeatBodies()
		var body struct {
			Apps     appsValue
			Jobs     []wireJob
			JobsMore int
		}
		raw := bodies[len(bodies)-1]
		if err := json.Unmarshal(raw, &body); err != nil || !body.Apps.ExactRecovery || body.Apps.AfterRestore != j.ID ||
			len(body.Apps.List) != 1 || body.Apps.List[0].Name != name {
			t.Fatalf("inventory in signed heartbeat: %s, %v", raw, err)
		}
		if name == "shop" {
			if len(body.Jobs) != 0 || body.JobsMore != 1 {
				t.Fatal("reported success despite keeper project")
			}
		} else if len(body.Jobs) != 1 || body.Jobs[0].State != JobSucceeded || body.Jobs[0].CommandID != j.ID {
			t.Fatalf("signed heartbeat: %s, %v", raw, err)
		}
	}
	// A local rename or unarchive can happen between the cleanup read
	// and the heartbeat, without a change notification.
	f.apps = []AppFact{{Name: "renamed", Copy: CopyOK, Data: DataNone}}
	check("renamed")
	f.apps = []AppFact{{Name: "shop", Copy: CopyOK, Data: DataNone}}
	check("shop")
	f.apps = []AppFact{{Name: "restarted", Copy: CopyOK, Data: DataNone}}
	e.restart()
	check("restarted")
	c.ID = ulid(22)
	if _, err := e.svc.StartJob(ctx, c, RestoreImporting, nil); err != nil {
		t.Fatal(err)
	}
	v, ok, err := e.svc.appsKey().Read(ctx, st)
	if err != nil || !ok || v.(appsValue).AfterRestore != "" {
		t.Fatalf("prior marker survived another restore: %+v %v", v, err)
	}
}
