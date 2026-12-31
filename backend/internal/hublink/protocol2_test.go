package hublink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec/hostexectest"
)

// Protocol 2's machinery, proved with kinds only tests register: a kind set
// that is the hub link's own, capabilities, results with data, the result
// outbox, jobs and the new heartbeat keys (hub-link-protocol.md 7.3 to 7.8).

// testKinds are the kinds the tests run: one that answers with data, one that
// refuses or fails with the word it is asked for, and a long one that makes a
// job. e is read when a kind runs, so it may be filled in after the options.
func testKinds(e **env, resume func(context.Context, *Job) error) []Kind {
	noArgs := func(a map[string]any) (any, error) {
		if len(a) != 0 {
			return nil, errors.New("takes no arguments")
		}
		return nil, nil
	}
	return []Kind{
		{Kind: accountlink.Kind{
			Name: "test.answer", Scope: accountlink.ScopeObserve, Capability: "packages",
			Parse: func(a map[string]any) (any, error) {
				n, ok := a["n"].(json.Number)
				if len(a) != 1 || !ok {
					return nil, errors.New("takes exactly n")
				}
				return n.Int64()
			},
			Run: func(_ context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				return accountlink.Answer{Output: "answered " + c.Actor, Data: map[string]any{
					"n": v.(int64), "words": []string{"a", "b"}, "deep": map[string]any{"ok": true},
				}}, nil
			},
			Target: func(v any) string { return fmt.Sprintf("n:%d", v.(int64)) },
		}},
		{Kind: accountlink.Kind{
			Name: "test.refuse", Scope: accountlink.ScopeObserve, Capability: "packages",
			Parse: func(a map[string]any) (any, error) {
				word, ok := a["reason"].(string)
				fail, fok := a["fail"].(bool)
				if len(a) != 2 || !ok || !fok {
					return nil, errors.New("takes exactly reason and fail")
				}
				return [2]any{word, fail}, nil
			},
			Run: func(_ context.Context, _ accountlink.CommandContext, v any) (accountlink.Answer, error) {
				p := v.([2]any)
				if p[1].(bool) {
					return accountlink.Answer{}, accountlink.FailWith(p[0].(string), "failed: %s", p[0])
				}
				return accountlink.Answer{}, accountlink.RefuseWith(p[0].(string), "refused: %s", p[0])
			},
		}},
		{Kind: accountlink.Kind{
			Name: "test.float", Scope: accountlink.ScopeObserve, Capability: "packages", Parse: noArgs,
			Run: func(context.Context, accountlink.CommandContext, any) (accountlink.Answer, error) {
				return accountlink.Answer{Data: map[string]any{"ratio": 0.5}}, nil
			},
		}},
		{
			Kind: accountlink.Kind{
				Name: "test.long", Scope: accountlink.ScopeMaintain, Capability: "reboot", Parse: noArgs,
				Run: func(ctx context.Context, c accountlink.CommandContext, _ any) (accountlink.Answer, error) {
					if _, err := (*e).svc.StartJob(ctx, c, "starting", map[string]string{"run": "r-" + c.ID}); err != nil {
						return accountlink.Answer{}, err
					}
					return JobStarted("started"), nil
				},
			},
			Resume: resume,
		},
	}
}

// newProtocol2Env is a hub link whose build runs the test kinds.
func newProtocol2Env(t *testing.T, opts ...envOption) *env {
	t.Helper()
	var e *env
	all := append([]envOption{func(o *Options) { o.TestKinds = testKinds(&e, nil) }}, opts...)
	e = newEnv(t, all...)
	return e
}

// beatWith waits for a heartbeat whose key holds exactly want.
func beatWith(t *testing.T, e *env, key, want string) {
	t.Helper()
	waitFor(t, "a heartbeat with "+key+" "+want, func() bool {
		bodies := e.hub.heartbeatBodies()
		if len(bodies) == 0 {
			return false
		}
		var m map[string]json.RawMessage
		_ = json.Unmarshal(bodies[len(bodies)-1], &m)
		return string(m[key]) == want
	})
}

func send(t *testing.T, e *env, id, kind, args string) accountlink.CommandResult {
	t.Helper()
	e.hub.command(id, kind, args, e.clock().Add(10*time.Minute))
	waitFor(t, "the result of "+id, func() bool { _, ok := e.hub.result(id); return ok })
	res, _ := e.hub.result(id)
	return res
}

func TestAProtocol2KindIsRefusedWhileItsCapabilityIsOff(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	res := send(t, e, ulid(1), "test.answer", `{"n":7}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` ||
		!strings.Contains(res.Error, `test.answer is turned off on this server; turn on "Install system updates on this server" in Settings, Hub`) {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	rows := e.auditRows("hub.command.test.answer")
	if len(rows) != 1 || rows[0].Success || rows[0].Actor != "hub:hub" {
		t.Fatalf("audit = %+v", rows)
	}
}

func TestACapabilityTurnsOnShowsInTheHeartbeatAndRunsItsKinds(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	beatWith(t, e, "capabilities", `[]`)
	ctx := t.Context()

	if changed, err := e.svc.SetCapability(ctx, "packages", true, "ion"); err != nil || !changed {
		t.Fatalf("on: %v %v", changed, err)
	}
	beatWith(t, e, "capabilities", `["packages"]`)
	if _, err := e.svc.SetCapability(ctx, "reboot", true, "ion"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "capabilities", `["packages","reboot"]`)
	// A name no registered kind names is offered nowhere.
	if _, err := e.svc.SetCapability(ctx, "ssh.keys", true, "ion"); !errors.Is(err, ErrUnknownCapability) {
		t.Fatalf("ssh.keys with no kind = %v", err)
	}

	st, err := e.svc.Status(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	caps := st.Admin.Link.Capabilities
	if len(caps) != 2 || caps[0].Name != "packages" || !caps[0].On || caps[0].By != "ion" || caps[0].Since == nil ||
		caps[1].Name != "reboot" || caps[0].Words != "Install system updates on this server" || caps[0].Honest == "" {
		t.Fatalf("status capabilities = %+v", caps)
	}

	res := send(t, e, ulid(1), "test.answer", `{"n":7}`)
	if res.Status != "succeeded" || string(res.Data) != `{"deep":{"ok":true},"n":7,"words":["a","b"]}` || res.Output != "answered hub:hub" {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	rows := e.auditRows("hub.command.test.answer")
	if len(rows) != 1 || !rows[0].Success || rows[0].Target != "n:7" {
		t.Fatalf("audit = %+v", rows)
	}

	// Off takes effect for the next command.
	if changed, err := e.svc.SetCapability(ctx, "packages", false, "ion"); err != nil || !changed {
		t.Fatalf("off: %v %v", changed, err)
	}
	beatWith(t, e, "capabilities", `["reboot"]`)
	if res := send(t, e, ulid(2), "test.answer", `{"n":7}`); res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` {
		t.Fatalf("after off = %+v", res)
	}
}

func TestEveryReasonTravelsAsAWordInData(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if _, err := e.svc.SetCapability(t.Context(), "packages", true, "ion"); err != nil {
		t.Fatal(err)
	}
	words := []string{"not_supported", "not_found", "busy", "invalid", "unsafe", "too_large", "budget", "capability_off"}
	n := 10
	for _, word := range words {
		for _, fail := range []bool{false, true} {
			n++
			res := send(t, e, ulid(n), "test.refuse", fmt.Sprintf(`{"reason":%q,"fail":%v}`, word, fail))
			want := map[bool]string{false: "refused", true: "failed"}[fail]
			if res.Status != want || string(res.Data) != `{"reason":"`+word+`"}` {
				t.Errorf("%s fail=%v: %+v (%s)", word, fail, res, res.Data)
			}
		}
	}
	// A word outside the list is never sent: the peer reads no word as a
	// failure like any other.
	if res := send(t, e, ulid(40), "test.refuse", `{"reason":"tired","fail":true}`); res.Status != "failed" || len(res.Data) != 0 {
		t.Fatalf("an unknown word = %+v (%s)", res, res.Data)
	}
	// A float in data is not something a result may carry.
	if res := send(t, e, ulid(41), "test.float", `{}`); res.Status != "failed" || string(res.Data) != `{"reason":"too_large"}` {
		t.Fatalf("a float = %+v (%s)", res, res.Data)
	}
}

func TestArgumentsAndScopeOfAProtocol2Kind(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeObserve)
	e.svc.Start(t.Context())
	for _, name := range []string{"packages", "reboot"} {
		if _, err := e.svc.SetCapability(t.Context(), name, true, "ion"); err != nil {
			t.Fatal(err)
		}
	}
	if res := send(t, e, ulid(1), "test.answer", `{"n":"seven"}`); res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` ||
		!strings.Contains(res.Error, "invalid arguments: test.answer") {
		t.Fatalf("bad arguments = %+v (%s)", res, res.Data)
	}
	// Scope is step 11 and capability 11a: a scope refusal is protocol 1's,
	// with no word.
	if res := send(t, e, ulid(2), "test.long", `{}`); res.Status != "refused" || len(res.Data) != 0 ||
		!strings.Contains(res.Error, "needs scope maintain") {
		t.Fatalf("below its scope = %+v (%s)", res, res.Data)
	}
}

func TestAProtocol1KindNeverCarriesData(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if res := send(t, e, ulid(1), "container.restart", `{"container":"shop-web"}`); res.Status != "succeeded" {
		t.Fatalf("result = %+v", res)
	}
	if raw := e.hub.rawResult(ulid(1)); strings.Contains(string(raw), `"data"`) {
		t.Fatalf("a protocol 1 result carried data: %s", raw)
	}
	if res := send(t, e, ulid(2), "container.restart", `{"container":""}`); res.Status != "refused" || len(res.Data) != 0 {
		t.Fatalf("a protocol 1 refusal = %+v (%s)", res, res.Data)
	}
}

func TestUnlinkingTurnsEveryCapabilityOff(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	ctx := t.Context()
	if _, err := e.svc.SetCapability(ctx, "packages", true, "ion"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Disconnect(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.SetCapability(ctx, "packages", true, "ion"); !errors.Is(err, ErrNotLinked) {
		t.Fatalf("a capability with no link = %v", err)
	}
	e.hub.label = "hub"
	e.link(accountlink.ScopeMaintain)
	if on, err := e.svc.CapabilitiesOn(ctx); err != nil || len(on) != 0 {
		t.Fatalf("after linking again: %v %v", on, err)
	}
}

// The hub removing the server ends its link too, and the capabilities with it.
// A switch is turned on for one link. Should the stored link ever be another
// one while the switches were left behind, by a path that did not clear them,
// none of them counts: nothing is reported and the kind is refused.
func TestACapabilityCountsOnlyForTheLinkItWasTurnedOnFor(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	if _, err := e.svc.SetCapability(t.Context(), "packages", true, "admin"); err != nil {
		t.Fatal(err)
	}
	if on, err := e.svc.On(t.Context(), "packages"); err != nil || !on {
		t.Fatalf("on = %v, %v", on, err)
	}
	// The stored link becomes another server's, with the switches untouched.
	var raw string
	if err := e.st.DB.QueryRow(`SELECT value FROM settings WHERE key = 'hub.link.state'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	other := strings.Replace(raw, vectorServerID, "7a0d3c1e-0000-4000-8000-000000000009", 1)
	if other == raw {
		t.Fatal("the stored link does not name the vectors' server")
	}
	if _, err := e.st.DB.Exec(`UPDATE settings SET value = ? WHERE key = 'hub.link.state'`, other); err != nil {
		t.Fatal(err)
	}
	if on, err := e.svc.On(t.Context(), "packages"); err != nil || on {
		t.Fatalf("a switch of another link counts: on = %v, %v", on, err)
	}
	if on, err := e.svc.CapabilitiesOn(t.Context()); err != nil || len(on) != 0 {
		t.Fatalf("capabilities reported for another link: %v, %v", on, err)
	}
}

func TestARemovalInTheHubTurnsEveryCapabilityOff(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	if _, err := e.svc.SetCapability(t.Context(), "reboot", true, "ion"); err != nil {
		t.Fatal(err)
	}
	e.hub.remove()
	e.svc.Start(t.Context())
	waitFor(t, "the link to be cleared", func() bool { _, linked, _ := e.svc.Linked(t.Context()); return !linked })
	if _, ok, _ := e.st.Setting(t.Context(), keyCapabilities); ok {
		t.Fatal("the capabilities outlived the link")
	}
}

func TestTheHeartbeatSaysItSpeaksProtocol2(t *testing.T) {
	size := int64(5 << 20)
	e := newProtocol2Env(t, func(o *Options) {
		o.BackupJobs = func(context.Context) ([]BackupJobFact, error) {
			return []BackupJobFact{
				{ID: 3, Target: "sftp", Encrypted: true, Recovery: true, Bytes: &size, VerifiedAt: 1764800000, Verified: "passed"},
				{ID: 4, Target: "floppy"},
			}, nil
		}
	})
	e.link(accountlink.ScopeObserve)
	if err := e.svc.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	beat := lastBeat(t, e)
	for key, want := range map[string]string{"protocol": "1", "protocolVersions": "[1,2]", "capabilities": "[]", "jobs": "[]"} {
		if string(beat[key]) != want {
			t.Errorf("%s = %s, want %s", key, beat[key], want)
		}
	}
	if _, ok := beat["backupJobs"]; ok {
		t.Error("backupJobs was sent at observe")
	}
	if got := e.hub.lastHeaders().Get("X-JD-Link-Protocol"); got != "1" {
		t.Errorf("protocol header = %q", got)
	}
	if err := e.svc.SetScope(t.Context(), accountlink.ScopeOperate); err != nil {
		t.Fatal(err)
	}
	e.advance(time.Minute)
	if err := e.svc.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	beat = lastBeat(t, e)
	want := `[{"id":3,"target":"sftp","encrypted":true,"recovery":true,"bytes":5242880,"verifiedAt":1764800000,"verified":"passed"}]`
	if string(beat["backupJobs"]) != want {
		t.Fatalf("backupJobs = %s, want %s", beat["backupJobs"], want)
	}
	if _, ok := beat["backupJobsMore"]; ok {
		t.Fatal("nothing was cut, and backupJobsMore says otherwise")
	}
}

func TestALongKindReportsItsJobInTheHeartbeat(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if _, err := e.svc.SetCapability(t.Context(), "reboot", true, "ion"); err != nil {
		t.Fatal(err)
	}
	res := send(t, e, ulid(1), "test.long", `{}`)
	if res.Status != "succeeded" || string(res.Data) != `{"job":true}` {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	started := e.clock().Unix()
	beatWith(t, e, "jobs", fmt.Sprintf(`[{"commandId":"%s","kind":"test.long","state":"running","startedAt":%d,"phase":"starting"}]`, ulid(1), started))

	// One job of a kind at a time.
	if res := send(t, e, ulid(2), "test.long", `{}`); res.Status != "refused" || string(res.Data) != `{"reason":"busy"}` {
		t.Fatalf("a second while one runs = %+v (%s)", res, res.Data)
	}
	job, ok, err := e.svc.RunningJob(t.Context(), "test.long")
	if err != nil || !ok || job.ID != ulid(1) {
		t.Fatalf("running job = %+v %v %v", job, ok, err)
	}
	var kept map[string]string
	if ok, err := job.ResumeState(&kept); !ok || err != nil || kept["run"] != "r-"+ulid(1) {
		t.Fatalf("resume state = %v %v %v", kept, ok, err)
	}
	if err := job.Phase(t.Context(), "rebooting"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "jobs", fmt.Sprintf(`[{"commandId":"%s","kind":"test.long","state":"running","startedAt":%d,"phase":"rebooting"}]`, ulid(1), started))
	e.advance(time.Minute)
	if err := job.Succeed(t.Context(), map[string]any{"bootedAt": 1764850100}); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "jobs", fmt.Sprintf(`[{"commandId":"%s","kind":"test.long","state":"succeeded","startedAt":%d,"finishedAt":%d,"data":{"bootedAt":1764850100}}]`,
		ulid(1), started, started+60))
	// Finished, it makes room for the next; a day later it is not listed.
	if res := send(t, e, ulid(3), "test.long", `{}`); res.Status != "succeeded" {
		t.Fatalf("after the first finished = %+v", res)
	}
	j3, _, _ := e.svc.RunningJob(t.Context(), "test.long")
	if err := j3.Fail(t.Context(), "unsafe", "it would lock %s out", "root"); err != nil {
		t.Fatal(err)
	}
	e.advance(25 * time.Hour)
	jobs, err := e.svc.jobsFor(t.Context(), vectorServerID)
	if err != nil || len(jobs) != 0 {
		t.Fatalf("a day later: %+v %v", jobs, err)
	}
}

// Its command was answered when it began: what it did since shows at once.
func TestWhatAFinishedJobChangedIsNotHiddenByAnEarlierRead(t *testing.T) {
	ask := hostexectest.SharedAnswer(t)
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if _, err := e.svc.SetCapability(t.Context(), "reboot", true, "ion"); err != nil {
		t.Fatal(err)
	}
	if res := send(t, e, ulid(1), "test.long", `{}`); res.Status != "succeeded" {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	job, ok, err := e.svc.RunningJob(t.Context(), "test.long")
	if err != nil || !ok {
		t.Fatalf("running job = %+v %v %v", job, ok, err)
	}
	before := ask()
	if err := job.Succeed(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	if after := ask(); after == before {
		t.Fatalf("asked after it: still the answer of run %s", after)
	}
}

func TestAJobRunningAtStartIsSettledByItsKindOrFailed(t *testing.T) {
	var resumed atomic.Int32
	var e *env
	e = newEnv(t, func(o *Options) { o.TestKinds = testKinds(&e, nil) })
	st := e.link(accountlink.ScopeMaintain)
	c := accountlink.CommandContext{ID: ulid(1), Kind: "test.long", ServerID: st.ServerID}
	if _, err := e.svc.StartJob(t.Context(), c, "", nil); err != nil {
		t.Fatal(err)
	}
	// A kind with no Resume: failed, with the reason the spec gives.
	e.restart()
	e.svc.Start(t.Context())
	waitFor(t, "the job to be failed", func() bool {
		_, running, err := e.svc.RunningJob(t.Context(), "test.long")
		return err == nil && !running
	})
	jobs, _ := e.svc.jobsFor(t.Context(), st.ServerID)
	if len(jobs) != 1 || jobs[0].State != JobFailed || jobs[0].Error != errRestarted {
		t.Fatalf("jobs = %+v", jobs)
	}

	// A kind with one: it decides.
	c.ID = ulid(2)
	if _, err := e.svc.StartJob(t.Context(), c, "rebooting", nil); err != nil {
		t.Fatal(err)
	}
	e.restart(func(o *Options) {
		o.TestKinds = testKinds(&e, func(ctx context.Context, j *Job) error {
			resumed.Add(1)
			return j.Succeed(ctx, map[string]any{"bootedAt": 1764850100})
		})
	})
	e.svc.Start(t.Context())
	if resumed.Load() != 1 {
		t.Fatalf("resumed %d times", resumed.Load())
	}
	jobs, _ = e.svc.jobsFor(t.Context(), st.ServerID)
	if len(jobs) != 2 || jobs[0].ID() != ulid(2) || jobs[0].State != JobSucceeded || string(jobs[0].Data) != `{"bootedAt":1764850100}` {
		t.Fatalf("jobs = %+v", jobs)
	}
}

// ID is the job's command id, for tests that read it off the wire form.
func (j wireJob) ID() string { return j.CommandID }

// A process that ends between finishing a command and the hub accepting its
// result still delivers the result after a restart (protocol 4.5): the
// dashboard.restart window.
func TestAResultSurvivesARestartBeforeTheHubTookIt(t *testing.T) {
	e := newEnv(t)
	e.link(accountlink.ScopeMaintain)
	e.hub.setResultsDown(true)
	e.svc.Start(t.Context())
	e.hub.command(ulid(1), "dashboard.restart", `{"rebuild":false}`, e.clock().Add(10*time.Minute))
	waitFor(t, "the result to be tried", func() bool { return e.hub.resultTries(ulid(1)) > 0 })
	waitFor(t, "the record to be finished", func() bool {
		var status, result string
		var reported int64
		err := e.st.DB.QueryRow(`SELECT status, result, reported_at FROM hub_link_commands WHERE id = ?`, ulid(1)).Scan(&status, &result, &reported)
		return err == nil && status == "succeeded" && strings.Contains(result, `"status":"succeeded"`) && reported == 0
	})
	// The process ends here, as dashboard.restart ends it.
	e.svc.Stop()
	if _, ok := e.hub.result(ulid(1)); ok {
		t.Fatal("the hub took a result it was refusing")
	}
	e.hub.setResultsDown(false)
	e.restart()
	e.svc.Start(t.Context())
	waitFor(t, "the result after the restart", func() bool { _, ok := e.hub.result(ulid(1)); return ok })
	res, _ := e.hub.result(ulid(1))
	if res.Status != "succeeded" || res.Output != "restarting" {
		t.Fatalf("result = %+v", res)
	}
	waitFor(t, "the record to say the hub took it", func() bool { return e.svc.ResultSent(t.Context(), ulid(1)) })
	tries := e.hub.resultTries(ulid(1))
	e.svc.Sync(t.Context())
	time.Sleep(50 * time.Millisecond)
	if got := e.hub.resultTries(ulid(1)); got != tries {
		t.Fatalf("a result the hub took was sent again: %d, then %d", tries, got)
	}
}

// A result the hub refuses for what it is (400 bad_request) is set aside:
// it is not sent again, it does not count as taken, and the results after it
// still reach the hub (protocol 7.3.3).
func TestAResultTheHubRefusesDoesNotHoldBackTheNext(t *testing.T) {
	e := newEnv(t)
	e.link(accountlink.ScopeMaintain)
	e.hub.refuseResultOf(ulid(1))
	e.svc.Start(t.Context())
	e.hub.command(ulid(1), "snapshot.now", `{}`, e.clock().Add(10*time.Minute))
	waitFor(t, "the refused result to be tried", func() bool { return e.hub.resultTries(ulid(1)) > 0 })
	e.hub.command(ulid(2), "snapshot.now", `{}`, e.clock().Add(10*time.Minute))
	waitFor(t, "the next result", func() bool { _, ok := e.hub.result(ulid(2)); return ok })
	if _, ok := e.hub.result(ulid(1)); ok {
		t.Fatal("the hub took the result it refused")
	}
	if e.svc.ResultSent(t.Context(), ulid(1)) {
		t.Fatal("a result the hub refused counts as taken")
	}
	var reported int64
	if err := e.st.DB.QueryRow(`SELECT reported_at FROM hub_link_commands WHERE id = ?`, ulid(1)).Scan(&reported); err != nil || reported != -1 {
		t.Fatalf("reported_at = %d, %v; want the refused mark", reported, err)
	}
	tries := e.hub.resultTries(ulid(1))
	e.hub.command(ulid(3), "snapshot.now", `{}`, e.clock().Add(10*time.Minute))
	waitFor(t, "a third result", func() bool { _, ok := e.hub.result(ulid(3)); return ok })
	if got := e.hub.resultTries(ulid(1)); got != tries {
		t.Fatalf("the refused result was sent again: %d, then %d", tries, got)
	}
}

// A result a hub never took goes only to that link's hub: after a
// disconnect and a new link, it is not sent to the new one.
func TestAnOwedResultGoesOnlyToItsOwnLink(t *testing.T) {
	e := newEnv(t)
	e.link(accountlink.ScopeMaintain)
	e.hub.setResultsDown(true)
	e.svc.Start(t.Context())
	e.hub.command(ulid(1), "snapshot.now", `{}`, e.clock().Add(10*time.Minute))
	waitFor(t, "the result to be tried", func() bool { return e.hub.resultTries(ulid(1)) > 0 })
	e.svc.Stop()
	if _, err := e.svc.Disconnect(t.Context()); err != nil {
		t.Fatal(err)
	}
	e.hub.setResultsDown(false)
	e.hub.mu.Lock()
	e.hub.serverID = "7a0d3c1e-0000-4000-8000-000000000009"
	e.hub.mu.Unlock()
	e.restart()
	e.link(accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if err := e.svc.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	e.hub.command(ulid(2), "snapshot.now", `{}`, e.clock().Add(10*time.Minute))
	waitFor(t, "the new link's result", func() bool { _, ok := e.hub.result(ulid(2)); return ok })
	if _, ok := e.hub.result(ulid(1)); ok {
		t.Fatal("the old link's result was sent on the new link")
	}
}

func TestTheSharedKeysFitTheirBudget(t *testing.T) {
	var many []BackupJobFact
	for i := 1; i <= 100; i++ {
		many = append(many, BackupJobFact{ID: int64(i), Target: "s3", Encrypted: true})
	}
	e := newProtocol2Env(t, func(o *Options) {
		o.BackupJobs = func(context.Context) ([]BackupJobFact, error) { return many, nil }
	})
	st := e.link(accountlink.ScopeMaintain)
	ctx := t.Context()
	// Twenty finished jobs carrying near 1 KiB each, and one running.
	for i := 1; i <= 20; i++ {
		j, err := e.svc.StartJob(ctx, accountlink.CommandContext{ID: ulid(i), Kind: "test.long", ServerID: st.ServerID}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		e.advance(time.Second)
		if err := j.Succeed(ctx, map[string]any{"note": strings.Repeat("x", 1000)}); err != nil {
			t.Fatal(err)
		}
	}
	e.advance(time.Second)
	if _, err := e.svc.StartJob(ctx, accountlink.CommandContext{ID: ulid(21), Kind: "test.long", ServerID: st.ServerID}, "", nil); err != nil {
		t.Fatal(err)
	}
	out := map[string]json.RawMessage{}
	if err := e.svc.protocol2Extra(ctx, st, out); err != nil {
		t.Fatal(err)
	}
	if n := len(out["jobs"]) + len(out["backupJobs"]); n > maxSharedBytes {
		t.Fatalf("shared keys = %d bytes", n)
	}
	var jobs []wireJob
	if err := json.Unmarshal(out["jobs"], &jobs); err != nil {
		t.Fatal(err)
	}
	if jobs[0].CommandID != ulid(21) || jobs[0].State != JobRunning {
		t.Fatalf("the running job was cut: %+v", jobs[0])
	}
	var more int
	if err := json.Unmarshal(out["jobsMore"], &more); err != nil || more+len(jobs) != 20 {
		t.Fatalf("jobsMore = %s with %d listed", out["jobsMore"], len(jobs))
	}
	if _, cut := out["backupJobsMore"]; cut {
		t.Fatalf("backupJobs (%d bytes) was cut while jobs was longer", len(out["backupJobs"]))
	}
}

func TestBackupJobsCutPartnerJobsLastAndCountWhatIsPastTheBound(t *testing.T) {
	var in []BackupJobFact
	for i := 1; i <= 130; i++ {
		f := BackupJobFact{ID: int64(i), Target: "local"}
		if i > 120 {
			// Partner jobs are made last, so they sit at the end of the list.
			f.Target, f.Peer, f.SourceJobID = "sftp", "7a0d3c1e-0000-4000-8000-000000000002", int64(i-120)
		}
		in = append(in, f)
	}
	kept := keepBackupJobs(in)
	if len(kept) != 130 {
		t.Fatalf("kept %d of 130 valid jobs before the bound", len(kept))
	}
	v, cut := boundBackupJobs(kept)
	bounded := v.([]BackupJobFact)
	if cut != 30 || len(bounded) != maxBackupJobs {
		t.Fatalf("bound = %d entries, %d counted", len(bounded), cut)
	}
	partners := func(l []BackupJobFact) (n int) {
		for _, f := range l {
			if f.Peer != "" {
				n++
			}
		}
		return n
	}
	if partners(bounded) != 10 || bounded[0].ID != 1 || bounded[89].ID != 90 || bounded[90].ID != 121 {
		t.Fatalf("the bound cut a partner job or changed the order: %d partners, ids %d %d %d",
			partners(bounded), bounded[0].ID, bounded[89].ID, bounded[90].ID)
	}
	for len(bounded) > 0 {
		before := partners(bounded)
		v, n := halveBackupJobs(bounded)
		next := v.([]BackupJobFact)
		if n == 0 || len(next)+n != len(bounded) {
			t.Fatalf("halving %d gave %d and counted %d", len(bounded), len(next), n)
		}
		if plain := len(bounded) - before; partners(next) != before && n <= plain {
			t.Fatalf("halving %d cut a partner job while %d plain ones were left", len(bounded), plain)
		}
		bounded = next
	}
	if v, n := boundBackupJobs(kept[:100]); n != 0 || len(v.([]BackupJobFact)) != 100 {
		t.Fatal("a list at the bound was cut")
	}
}

func TestHalvingJobsNeverCutsARunningOne(t *testing.T) {
	in := []wireJob{{CommandID: "a", State: JobRunning}, {CommandID: "b", State: JobSucceeded}, {CommandID: "c", State: JobFailed}, {CommandID: "d", State: JobSucceeded}}
	v, n := halveJobs(in)
	out := v.([]wireJob)
	if n != 2 || len(out) != 2 || out[0].CommandID != "a" || out[1].CommandID != "b" {
		t.Fatalf("halved = %+v, %d cut", out, n)
	}
	if _, n := halveJobs([]wireJob{{CommandID: "a", State: JobRunning}}); n != 0 {
		t.Fatal("a running job was cut")
	}
}

// A job that runs for long is never pushed out of the twenty by newer jobs of
// other kinds that have already finished (protocol 7.8.3): the hub fails a job
// it has not seen listed for ten minutes.
func TestARunningJobIsListedWhateverFinishedAfterIt(t *testing.T) {
	e := newProtocol2Env(t)
	st := e.link(accountlink.ScopeMaintain)
	ctx := t.Context()
	if _, err := e.svc.StartJob(ctx, accountlink.CommandContext{ID: ulid(1), Kind: "test.slow", ServerID: st.ServerID}, "installing", nil); err != nil {
		t.Fatal(err)
	}
	for i := 2; i <= maxJobsListed+2; i++ {
		e.advance(time.Second)
		j, err := e.svc.StartJob(ctx, accountlink.CommandContext{ID: ulid(i), Kind: "test.long", ServerID: st.ServerID}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := j.Succeed(ctx, nil); err != nil {
			t.Fatal(err)
		}
	}
	jobs, err := e.svc.jobsFor(ctx, st.ServerID)
	if err != nil {
		t.Fatal(err)
	}
	if len(jobs) != maxJobsListed {
		t.Fatalf("listed %d jobs, want %d", len(jobs), maxJobsListed)
	}
	last := jobs[len(jobs)-1]
	if last.CommandID != ulid(1) || last.State != JobRunning {
		t.Fatalf("the running job was pushed out: last listed is %+v", last)
	}
	if jobs[0].CommandID != ulid(maxJobsListed+2) {
		t.Fatalf("not newest first: %+v", jobs[0])
	}
}

// RunningJob says when it could not look, rather than read that as no job
// running.
func TestRunningJobSaysWhenItCouldNotLook(t *testing.T) {
	e := newProtocol2Env(t)
	st := e.link(accountlink.ScopeMaintain)
	ctx := t.Context()
	if _, err := e.svc.StartJob(ctx, accountlink.CommandContext{ID: ulid(1), Kind: "test.long", ServerID: st.ServerID}, "", nil); err != nil {
		t.Fatal(err)
	}
	if j, ok, err := e.svc.RunningJob(ctx, "test.long"); err != nil || !ok || j.ID != ulid(1) {
		t.Fatalf("RunningJob = %v %v %v", j, ok, err)
	}
	if _, ok, err := e.svc.RunningJob(ctx, "test.slow"); err != nil || ok {
		t.Fatalf("RunningJob of a kind with none = %v %v", ok, err)
	}
	gone, cancel := context.WithCancel(ctx)
	cancel()
	if _, ok, err := e.svc.RunningJob(gone, "test.long"); err == nil || ok {
		t.Fatalf("RunningJob that could not look = %v %v", ok, err)
	}
}

// With JD_HUB_LINK=false nothing about the link changes, a switch included:
// one turned on while the link is switched off would apply the moment it is
// switched back on, without the page ever having shown it.
func TestNoCapabilityChangesWhileTheLinkIsSwitchedOff(t *testing.T) {
	e := newProtocol2Env(t)
	e.link(accountlink.ScopeMaintain)
	// A link stored before the operator set JD_HUB_LINK=false.
	e.svc.enabled = false
	if _, err := e.svc.SetCapability(t.Context(), "reboot", true, "ion"); !errors.Is(err, ErrDisabled) {
		t.Fatalf("turned on while switched off: %v", err)
	}
	if on, err := e.svc.CapabilitiesOn(t.Context()); err != nil || len(on) != 0 {
		t.Fatalf("on = %v %v", on, err)
	}
}

// Any 4xx about the result itself sets it aside, as 400 bad_request does: the
// peer will refuse it again, and holding the round on it would keep every
// later result from the peer for the seven days its record is kept. A 4xx
// about the exchange (401: the signature, the clock; one with no code, from
// something in front of the peer) is not the result's fault and keeps it owed
// (protocol 7.3.3).
func TestEveryRefusalOfTheResultItselfSetsItAside(t *testing.T) {
	for _, tc := range []struct {
		status int
		code   string
		aside  bool
	}{
		{403, "forbidden", true},
		{409, "conflict", true},
		{413, "too_large", true},
		{422, "invalid_result", true},
		{400, "something_else", true},
		{401, "bad_signature", false},
		{429, "rate_limited", false},
		{408, "timeout", false},
		{404, "not_found", false},
		// Not the peer's own answer (a proxy or a firewall in front of it
		// writes no code), or the protocol header every result carries.
		{403, "", false},
		{400, "", false},
		{400, "unsupported_protocol", false},
		{413, "", true},
	} {
		t.Run(fmt.Sprintf("%d %s", tc.status, tc.code), func(t *testing.T) {
			e := newEnv(t)
			e.link(accountlink.ScopeMaintain)
			e.hub.failResultOf(ulid(1), tc.status, tc.code)
			e.svc.Start(t.Context())
			e.hub.command(ulid(1), "snapshot.now", `{}`, e.clock().Add(10*time.Minute))
			waitFor(t, "the result to be tried", func() bool { return e.hub.resultTries(ulid(1)) > 0 })
			read := func() (int64, int) {
				var at int64
				var tries int
				if err := e.st.DB.QueryRow(`SELECT reported_at, report_tries FROM hub_link_commands WHERE id = ?`, ulid(1)).Scan(&at, &tries); err != nil {
					t.Fatal(err)
				}
				return at, tries
			}
			if tc.aside {
				waitFor(t, "the result to be set aside", func() bool { at, _ := read(); return at == -1 })
				if e.svc.ResultSent(t.Context(), ulid(1)) {
					t.Fatal("a result set aside counts as taken")
				}
				return
			}
			waitFor(t, "a failed attempt to be counted", func() bool { _, tries := read(); return tries > 0 })
			if at, _ := read(); at != 0 {
				t.Fatalf("reported_at = %d: a refusal of the exchange set the result aside", at)
			}
		})
	}
}

// A result the peer keeps failing on for a reason that may pass (a 5xx, a
// timeout) keeps the order for maxBlockingRounds attempts, then lets the
// results after it go, and is still tried until the peer takes it.
func TestAResultThatKeepsFailingStopsHoldingBackTheNext(t *testing.T) {
	e := newEnv(t)
	e.link(accountlink.ScopeMaintain)
	e.hub.failResultOf(ulid(1), 503, "unavailable")
	e.svc.Start(t.Context())
	e.hub.command(ulid(1), "snapshot.now", `{}`, e.clock().Add(10*time.Minute))
	waitFor(t, "the result to be tried", func() bool { return e.hub.resultTries(ulid(1)) > 0 })
	e.hub.command(ulid(2), "snapshot.now", `{}`, e.clock().Add(10*time.Minute))
	waitFor(t, "the next result", func() bool { _, ok := e.hub.result(ulid(2)); return ok })
	if tries := e.hub.resultTries(ulid(1)); tries < 10 {
		t.Fatalf("the next result went after %d attempts at the one before it, want the order kept for 10", tries)
	}
	if e.svc.ResultSent(t.Context(), ulid(1)) {
		t.Fatal("a result the hub never took counts as taken")
	}
	// Still owed, and still tried: once the hub takes it, it is delivered.
	e.hub.failResultOf(ulid(1), 0, "")
	waitFor(t, "the stuck result", func() bool { _, ok := e.hub.result(ulid(1)); return ok })
	waitFor(t, "the outbox to record it", func() bool { return e.svc.ResultSent(t.Context(), ulid(1)) })
}
