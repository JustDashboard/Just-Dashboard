package hublink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/logdrain"
)

const drainToken = "jhl_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

func drainCommand(endpoint, token string) string {
	return fmt.Sprintf(`{"token":%q,"streams":["output","requests"],"endpoint":%q}`, token, endpoint)
}

func newDrainEnv(t *testing.T) (*env, *atomic.Int32) {
	t.Helper()
	var reloads atomic.Int32
	e := newTailnetEnv(t, func(o *Options) {
		o.LogDrain = &LogDrainHost{Store: logdrain.NewStore(o.Store, o.Sealer),
			Spend: func(c accountlink.CommandContext) error {
				if c.Actor != "hub:hub" {
					t.Error("wrong budget actor")
				}
				return nil
			},
			Reload: func(context.Context) { reloads.Add(1) },
		}
	})
	return e, &reloads
}

func drainSwitch(t *testing.T, e *env, on bool) {
	t.Helper()
	if _, err := e.svc.SetCapability(t.Context(), logDrainCapability, on, "ion"); err != nil {
		t.Fatal(err)
	}
}

func TestLogDrainCommandsAndHeartbeat(t *testing.T) {
	e, reloads := newDrainEnv(t)
	ctx := t.Context()
	e.link(accountlink.ScopeOperate)
	e.svc.Start(ctx)
	beatWith(t, e, "capabilities", "[]")
	beatWith(t, e, "logDrain", "")
	args := drainCommand(tailnetOrigin+ingestPath, drainToken)
	if res := send(t, e, ulid(1), KindDrainSet, args); res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` ||
		!strings.Contains(res.Error, "Send this server's deployment logs to the hub") {
		t.Fatalf("off: %+v", res)
	}
	drainSwitch(t, e, true)
	beatWith(t, e, "capabilities", `["logs.drain"]`)
	beatWith(t, e, "logDrain", `{"lastError":null,"lastSuccessAt":null,"set":false}`)

	if res := send(t, e, ulid(2), KindDrainSet, args); res.Status != "succeeded" || res.Output != "" || string(res.Data) != `{"drain":1}` {
		t.Fatalf("set: %+v, %s", res, res.Data)
	}
	beatWith(t, e, "logDrain", `{"lastError":null,"lastSuccessAt":null,"set":true}`)
	store := e.opts.LogDrain.Store
	d, err := store.Get(ctx, 1)
	if err != nil || !d.HubManaged || !d.Enabled || d.Name != "Just Hub" || d.Endpoint != tailnetOrigin+ingestPath ||
		d.Kind != "http" || strings.Join(d.Streams, ",") != "output,requests" || len(d.Projects) != 0 || strings.Join(d.HeaderNames, ",") != "Authorization" {
		t.Fatalf("drain: %+v, %v", d, err)
	}
	if _, err := store.SetEnabled(ctx, 1, false); err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.DB.Exec(`INSERT INTO deploy_log_drain_status(drain_id,last_success_at,last_error) VALUES(1,1700000000123456789,'the destination answered 401')`); err != nil {
		t.Fatal(err)
	}
	rotated := strings.Replace(drainToken, "A", "B", 1)
	if res := send(t, e, ulid(3), KindDrainSet, drainCommand(d.Endpoint, rotated)); res.Status != "succeeded" || string(res.Data) != `{"drain":1}` {
		t.Fatalf("replace: %+v", res)
	}
	beatWith(t, e, "logDrain", `{"lastError":"the destination answered 401","lastSuccessAt":1700000000,"set":true}`)
	if ds, err := store.List(ctx); err != nil || len(ds) != 1 || !ds[0].Enabled {
		t.Fatalf("replacement: %+v, %v", ds, err)
	}
	drainSwitch(t, e, false)
	beatWith(t, e, "capabilities", "[]")
	beatWith(t, e, "logDrain", "")
	if res := send(t, e, ulid(4), KindDrainRemove, `{}`); res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` {
		t.Fatalf("off: %+v", res)
	}
	if _, err := store.Get(ctx, 1); err != nil || reloads.Load() != 2 {
		t.Fatalf("switch changed the drain: %v", err)
	}
	drainSwitch(t, e, true)
	for i, want := range []string{`{"removed":true}`, `{"removed":false}`} {
		if res := send(t, e, ulid(5+i), KindDrainRemove, `{}`); res.Status != "succeeded" || string(res.Data) != want {
			t.Fatalf("remove: %+v", res)
		}
	}
	beatWith(t, e, "logDrain", `{"lastError":null,"lastSuccessAt":null,"set":false}`)
	if _, err := store.Get(ctx, 1); !errors.Is(err, logdrain.ErrNotFound) {
		t.Fatal("drain remained")
	}
	rows := e.auditRows("hub.logdrain.")
	if len(rows) != 6 {
		t.Fatalf("got %d drain audits", len(rows))
	}
	for _, row := range rows {
		if row.Actor != "hub:hub" || (row.Action != "hub.logdrain.set" && row.Action != "hub.logdrain.remove") || strings.Contains(row.Detail, `"args"`) {
			t.Fatal("wrong audit action, actor or raw arguments")
		}
	}
	assertNoDrainToken(t, e)
}

func assertNoDrainToken(t *testing.T, e *env) {
	t.Helper()
	check := func(v any) {
		t.Helper()
		raw, err := json.Marshal(v)
		if err != nil || strings.Contains(string(raw), "jhl_") {
			t.Fatal("a log credential escaped")
		}
	}
	check(e.auditRows("hub."))
	for _, body := range e.hub.heartbeatBodies() {
		check(json.RawMessage(body))
	}
	var leaked int
	if err := e.st.DB.QueryRow(`SELECT count(*) FROM hub_link_commands WHERE result LIKE '%jhl_%' OR error LIKE '%jhl_%'`).Scan(&leaked); err != nil || leaked != 0 {
		t.Fatal("credential in result outbox")
	}
}

func TestLogDrainRejectsOtherDestinationsAndCredentials(t *testing.T) {
	e, reloads := newDrainEnv(t)
	e.link(accountlink.ScopeMaintain)
	drainSwitch(t, e, true)
	e.svc.Start(t.Context())
	for i, endpoint := range []string{
		"https://other.tailed39ba.ts.net" + ingestPath, "http://hub.tailed39ba.ts.net" + ingestPath,
		tailnetOrigin + ":443" + ingestPath, tailnetOrigin + "/", tailnetOrigin + ingestPath + "?x=1",
		tailnetOrigin + ingestPath + "#", "https://user@hub.tailed39ba.ts.net" + ingestPath, tailnetOrigin + "/api/ingest/v1/%6cogs",
	} {
		res := send(t, e, ulid(i+1), KindDrainSet, drainCommand(endpoint, drainToken))
		if res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` || !strings.Contains(res.Error, "bad_args") {
			t.Fatalf("endpoint %s: %+v", endpoint, res)
		}
	}
	for i, token := range []string{"", drainToken + "=", drainToken[:46] + "B", "jhl_invalid", drainToken[:46] + "\n"} {
		res := send(t, e, ulid(i+20), KindDrainSet, drainCommand(tailnetOrigin+ingestPath, token))
		if res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` {
			t.Fatalf("bad token %d was not refused", i)
		}
	}
	if res := send(t, e, ulid(30), KindDrainRemove, `{"token":"`+drainToken+`"}`); res.Status != "refused" {
		t.Fatal("remove took an argument")
	}
	// A forged signature fails before the kind or its arguments are checked.
	bad := signCommand(t, e.hub.key, e.hub.kid, vectorServerID, ulid(31), KindDrainSet, drainCommand(tailnetOrigin+ingestPath, drainToken), e.clock().Add(time.Minute).Unix())
	bad.Args = []byte(strings.Replace(string(bad.Args), "output", "requests", 1))
	e.hub.queueCommands(bad)
	waitFor(t, "refused array", func() bool { res, ok := e.hub.result(bad.ID); return ok && res.Status == "refused" })
	bad.Args = []byte(drainCommand(tailnetOrigin+ingestPath, strings.Replace(drainToken, "A", "B", 1)))
	bad.ID = ulid(32)
	e.hub.queueCommands(bad)
	waitFor(t, "refused signature", func() bool { res, ok := e.hub.result(bad.ID); return ok && res.Status == "refused" })
	bad.Kind = "snapshot.now"
	bad.ID = ulid(33)
	e.hub.queueCommands(bad)
	waitFor(t, "forged kind", func() bool { res, ok := e.hub.result(bad.ID); return ok && res.Status == "refused" })
	if reloads.Load() != 0 {
		t.Fatal("a refused command reloaded drains")
	}
	assertNoDrainToken(t, e)
}

func TestLogDrainRequiresOperateAndChecksTheCurrentGrant(t *testing.T) {
	e, _ := newDrainEnv(t)
	ctx := t.Context()
	st := e.link(accountlink.ScopeObserve)
	drainSwitch(t, e, true)
	e.svc.Start(ctx)
	if res := send(t, e, ulid(1), KindDrainSet, drainCommand(st.URL+ingestPath, drainToken)); res.Status != "refused" || !strings.Contains(res.Error, "needs scope operate") {
		t.Fatalf("observe: %+v", res)
	}
	beatWith(t, e, "logDrain", "")
	e.svc.Stop()
	if err := e.svc.SetScope(ctx, accountlink.ScopeOperate); err != nil {
		t.Fatal(err)
	}
	c := accountlink.CommandContext{Actor: "hub:hub", ServerID: st.ServerID, LinkedAt: st.LinkedAt}
	a := drainArgs{st.URL + ingestPath, drainToken}
	drainSwitch(t, e, false)
	if _, err := e.svc.changeLogDrain(ctx, c, a); accountlink.ReasonOf(err) != "capability_off" {
		t.Fatalf("late command: %v", err)
	}
	drainSwitch(t, e, true)
	e.opts.LogDrain.Spend = func(accountlink.CommandContext) error { return BudgetSpent(errors.New("spent")) }
	if _, err := e.svc.changeLogDrain(ctx, c, a); accountlink.ReasonOf(err) != "budget" {
		t.Fatalf("budget: %v", err)
	}
	assertNoDrainToken(t, e)
}

func TestLogDrainUnlinksWithItsHub(t *testing.T) {
	for _, how := range []string{"dashboard", "terminal", "remote"} {
		t.Run(how, func(t *testing.T) {
			e, reloads := newDrainEnv(t)
			ctx := t.Context()
			st := e.link(accountlink.ScopeOperate)
			drainSwitch(t, e, true)
			e.svc.Start(ctx)
			if res := send(t, e, ulid(1), KindDrainSet, drainCommand(st.URL+ingestPath, drainToken)); res.Status != "succeeded" {
				t.Fatalf("setup: %+v", res)
			}
			e.svc.Stop()
			drainSwitch(t, e, false)
			switch how {
			case "remote":
				e.hub.remove()
				e.restart().Start(ctx)
				waitFor(t, "remote unlink", func() bool { return len(e.auditRows("hub.unlink")) > 0 })
			default:
				svc := e.svc
				if how == "terminal" {
					svc = New(Options{Store: e.st, Sealer: e.sealer})
				}
				if _, err := svc.Disconnect(ctx); err != nil {
					t.Fatal(err)
				}
			}
			if how != "terminal" && reloads.Load() != 2 {
				t.Fatal("manager did not reload after unlink")
			}
			if _, err := e.opts.LogDrain.Store.Get(ctx, 1); !errors.Is(err, logdrain.ErrNotFound) {
				t.Fatal("drain survived disconnect")
			}
			_, err := e.svc.changeLogDrain(ctx, accountlink.CommandContext{ServerID: st.ServerID, LinkedAt: st.LinkedAt}, drainArgs{st.URL + ingestPath, drainToken})
			if accountlink.ReasonOf(err) != "unsafe" {
				t.Fatalf("late set: %v", err)
			}
		})
	}
}

// A hostile ingest reply can put the header in its body, redirect or error.
type echoIngest struct{ calls int }

func (r *echoIngest) RoundTrip(req *http.Request) (*http.Response, error) {
	defer req.Body.Close()
	r.calls++
	secret := req.Header.Get("Authorization")
	if secret != "Bearer "+drainToken || req.URL.String() != tailnetOrigin+ingestPath {
		return nil, errors.New("wrong request")
	}
	if r.calls == 2 {
		return nil, errors.New(secret)
	}
	return &http.Response{StatusCode: 307, Header: http.Header{"Location": []string{"https://other.invalid/" + secret}}, Body: io.NopCloser(strings.NewReader(secret))}, nil
}

func TestLogDrainUsesTheCurrentPinnedHubAndDoesNotEchoReplies(t *testing.T) {
	e, _ := newDrainEnv(t)
	ctx := t.Context()
	st := e.link(accountlink.ScopeOperate)
	drainSwitch(t, e, true)
	e.svc.Start(ctx)
	if res := send(t, e, ulid(1), KindDrainSet, drainCommand(st.URL+ingestPath, drainToken)); res.Status != "succeeded" {
		t.Fatal(res.Status)
	}
	e.svc.Stop()
	drainSwitch(t, e, false)
	receiver := &echoIngest{}
	e.svc.transport = receiver
	m := logdrain.NewManager(e.opts.LogDrain.Store, nil, nil, nil, nil)
	m.SetHubSender(e.svc.SendLogs)
	for i := 1; i <= 2; i++ {
		err := m.Test(ctx, 1)
		if err == nil || strings.Contains(err.Error(), "jhl_") || receiver.calls != i || (i == 1 && !strings.Contains(err.Error(), "307")) {
			t.Fatal("unsafe response or request")
		}
	}
	e.whois.set(func(w *fakeWhoIs) { w.id = "other" })
	e.svc.gate.forget()
	if err := m.Test(ctx, 1); err == nil || receiver.calls != 2 {
		t.Fatal("sent to replacement machine")
	}
	if st, _, err := e.svc.Linked(ctx); err != nil || st.Idle == nil {
		t.Fatal("node change did not idle link")
	}
	if err := m.Test(ctx, 1); err == nil || receiver.calls != 2 {
		t.Fatal("sent over idle link")
	}
}
