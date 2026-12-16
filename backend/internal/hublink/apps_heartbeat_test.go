package hublink

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// Block after the app list is sampled but before the reading can be published.
type blockedInventory struct {
	*drillApps
	blocked         atomic.Bool
	entered, resume chan struct{}
}

func (f *blockedInventory) Blueprints(ctx context.Context) ([]BlueprintEntry, error) {
	if f.blocked.CompareAndSwap(false, true) {
		close(f.entered)
		select {
		case <-f.resume:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return f.fakeApps.Blueprints(ctx)
}

func TestExactChangeDuringInventory(t *testing.T) {
	for _, side := range []string{"source", "keeper"} {
		t.Run(side, func(t *testing.T) {
			ctx := t.Context()
			f := &blockedInventory{drillApps: &drillApps{&fakeApps{}}, entered: make(chan struct{}), resume: make(chan struct{})}
			e := newInventoryEnv(t, f)
			st, _, _ := e.svc.Linked(ctx)
			c := accountlink.CommandContext{ServerID: st.ServerID, LinkedAt: st.LinkedAt, ID: ulid(91)}
			var read func() error
			switch side {
			case "source":
				var args projectExportArgs
				args.Project, args.Environment = "shop", "Production"
				if _, err := e.svc.requestInventory(ctx, c, args); err != nil {
					t.Fatal(err)
				}
				read = func() error { return e.svc.Sync(ctx) }
			case "keeper":
				c.Kind = KindProjectRestore
				j, err := e.svc.StartJob(ctx, c, RestoreRestoring, nil)
				if err != nil {
					t.Fatal(err)
				}
				read = func() error {
					return j.SucceedDrill(ctx, st.ServerID, "shop", map[string]any{"project": "shop", "state": "verified"})
				}
			}
			// Coalesce the next change into a background read that is
			// already scheduled. Its turn number alone cannot detect it.
			e.svc.apps.spawn = func(func()) {}
			e.svc.AppsChanged()
			done := make(chan error, 1)
			go func() { done <- read() }()
			select {
			case <-f.entered:
			case err := <-done:
				t.Fatalf("read ended early: %v", err)
			case <-time.After(5 * time.Second):
				close(f.resume)
				t.Fatal("inventory did not reach the catalogue")
			}
			f.mu.Lock()
			f.apps = []AppFact{{Name: "shop", Copy: CopyOK, Data: DataVolumes,
				Environments: []AppEnvironment{{Name: "Production", Kind: EnvProduction, State: EnvLive}}}}
			f.mu.Unlock()
			e.svc.AppsChanged()
			close(f.resume)
			err := <-done
			if side == "keeper" {
				if err == nil {
					t.Fatal("certified absence after the project appeared on the keeper")
				}
				if _, running, err := e.svc.RunningJob(ctx, KindProjectRestore); err != nil || !running {
					t.Fatalf("changed keeper reading committed a terminal result: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			var body struct{ Apps appsValue }
			raw := e.hub.heartbeatBodies()[0]
			if err := json.Unmarshal(raw, &body); err != nil || body.Apps.AfterInventory != c.ID ||
				len(body.Apps.List) != 1 || body.Apps.List[0].Name != "shop" {
				t.Fatalf("stale source acknowledgement: %s (%v)", raw, err)
			}
		})
	}
}

type inventoryHost struct {
	*drillApps
	appsErr, writerErr   error
	project, environment string
}

func (h *inventoryHost) Apps(ctx context.Context) ([]AppFact, error) {
	if h.appsErr != nil {
		return nil, h.appsErr
	}
	return h.fakeApps.Apps(ctx)
}

func (h *inventoryHost) ConfirmInventoryWriter(_ context.Context, project, environment string) error {
	h.project, h.environment = project, environment
	return h.writerErr
}

func TestExactSourceRechecksWriterOnCachedAndRestartedInventory(t *testing.T) {
	ctx := t.Context()
	h := &inventoryHost{drillApps: &drillApps{&fakeApps{apps: []AppFact{{Name: "shop", Copy: CopyOK, Data: DataVolumes,
		Environments: []AppEnvironment{{Name: "Production/blue", Kind: EnvProduction, State: EnvLive}}}}}}}
	e := newInventoryEnv(t, h)
	st, _, _ := e.svc.Linked(ctx)
	c := accountlink.CommandContext{ServerID: st.ServerID, LinkedAt: st.LinkedAt, ID: ulid(30)}
	var args projectExportArgs
	args.Project, args.Environment = "shop", "Production/blue"
	if _, err := e.svc.requestInventory(ctx, c, args); err != nil {
		t.Fatal(err)
	}
	check := func(id string) {
		t.Helper()
		h.project, h.environment = "", ""
		v, ok, err := e.svc.appsKey().Read(ctx, st)
		if err != nil || !ok || v.(appsValue).AfterInventory != id || len(v.(appsValue).List) != 1 ||
			h.project != args.Project || h.environment != args.Environment {
			t.Fatalf("writer %q/%q: inventory %+v, %v", h.project, h.environment, v, err)
		}
	}
	check(c.ID)
	h.writerErr = errors.New("writer paused")
	check("")
	e.restart()
	check("")
	h.writerErr = nil
	check(c.ID)
}

func TestExactHeartbeatDefersOnlyUnprovenDrillSuccess(t *testing.T) {
	ctx := t.Context()
	h := &inventoryHost{drillApps: &drillApps{&fakeApps{}}}
	e := newInventoryEnv(t, h)
	st, _, _ := e.svc.Linked(ctx)
	start := func(id int) *Job {
		t.Helper()
		j, err := e.svc.StartJob(ctx, accountlink.CommandContext{Kind: KindProjectRestore, ID: ulid(id), ServerID: st.ServerID}, RestoreRestoring, nil)
		if err != nil {
			t.Fatal(err)
		}
		return j
	}
	if err := start(71).Fail(ctx, "", "cleanup failed"); err != nil {
		t.Fatal(err)
	}
	if err := start(72).Succeed(ctx, map[string]any{"project": "site", "state": "deployed"}); err != nil {
		t.Fatal(err)
	}
	drill := start(73)
	if err := drill.SucceedDrill(ctx, st.ServerID, "shop", map[string]any{"project": "shop", "state": "verified"}); err != nil {
		t.Fatal(err)
	}

	check := func(wantMore, wantApps int) {
		t.Helper()
		e.restart()
		if err := e.svc.Sync(ctx); err != nil {
			t.Fatal(err)
		}
		bodies := e.hub.heartbeatBodies()
		raw := bodies[len(bodies)-1]
		var body struct {
			Apps     *appsValue
			Jobs     []wireJob
			JobsMore int
		}
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatal(err)
		}
		if len(body.Jobs) != 3-wantMore || body.JobsMore != wantMore ||
			body.Jobs[len(body.Jobs)-1].State != JobFailed || body.Jobs[len(body.Jobs)-2].CommandID != ulid(72) {
			t.Fatalf("jobs or omissions changed: %s", raw)
		}
		if wantApps < 0 && body.Apps != nil || wantApps >= 0 && (body.Apps == nil || len(body.Apps.List) != wantApps) {
			t.Fatalf("missing or stale inventory: %s", raw)
		}
		if wantMore == 0 && (body.Jobs[0].CommandID != drill.ID || body.Apps.AfterRestore != drill.ID) {
			t.Fatalf("drill and inventory did not travel together: %s", raw)
		}
	}
	h.appsErr = errors.New("unavailable")
	check(1, -1)
	h.appsErr = nil
	h.apps = []AppFact{{Unread: true}}
	check(1, 0)
	h.apps = []AppFact{{Name: "shop", Copy: CopyOK, Data: DataNone}}
	check(1, 1)
	h.apps = nil
	check(0, 0)
	if _, err := e.st.DB.ExecContext(ctx, "UPDATE settings SET value=? WHERE key=?", st.ServerID+"/"+ulid(74), afterRestoreKey); err != nil {
		t.Fatal(err)
	}
	check(1, 0)
}
