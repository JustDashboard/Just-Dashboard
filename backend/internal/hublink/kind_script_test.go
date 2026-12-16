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
)

func scriptEnv(t *testing.T, host *ScriptHost) (*env, string, ScriptRef) {
	t.Helper()
	if host.Stop == nil {
		host.Stop = func(ScriptUnit) bool { return true }
	}
	if host.Spend == nil {
		host.Spend = func(accountlink.CommandContext) error { return nil }
	}
	if host.Files == nil {
		host.Files = func() ([]ScriptFile, error) {
			return []ScriptFile{{ID: "weekly-check", Source: "echo local-only\n", Stamp: "1"}}, nil
		}
	}
	e := newEnv(t, func(o *Options) { o.Scripts = host })
	if _, err := e.svc.st.DB.Exec("INSERT INTO users(id, username, password_hash, role, created_at) VALUES(1, 'owner', 'x', 'admin', 1)"); err != nil {
		t.Fatal(err)
	}
	link := e.link(accountlink.ScopeMaintain)
	if _, err := e.svc.SetCapability(t.Context(), KindScriptRun, true, "owner"); err != nil {
		t.Fatal(err)
	}
	list, err := e.svc.Scripts(t.Context(), link.ServerID)
	if err != nil || len(list.Scripts) != 1 {
		t.Fatalf("list: %+v %v", list, err)
	}
	return e, link.ServerID, list.Scripts[0].ScriptRef
}

func approveScript(t *testing.T, s *Service, link string, ref ScriptRef) {
	t.Helper()
	for _, approve := range []bool{false, true} {
		if err := s.SaveScript(t.Context(), link, ref, approve, false); err != nil {
			t.Fatal(err)
		}
	}
}

func TestScriptPinsFollowFileAndPolicyAndNeverFollowAnotherLink(t *testing.T) {
	ctx := t.Context()
	file := ScriptFile{ID: "check-storage", Source: "df -h\n", Stamp: "inode:ctime"}
	host := &ScriptHost{Policy: []string{"private"}, Files: func() ([]ScriptFile, error) { return []ScriptFile{file}, nil }}
	e, link, ref := scriptEnv(t, host)
	if !ref.Valid() {
		t.Fatal(ref)
	}
	if err := e.svc.SaveScript(ctx, link, ref, true, false); !errors.Is(err, ErrScriptChanged) {
		t.Fatalf("approve before saving: %v", err)
	}
	if err := e.svc.SaveScript(ctx, "old-link", ref, false, false); !errors.Is(err, ErrScriptLink) {
		t.Fatalf("wrong link: %v", err)
	}
	approveScript(t, e.svc, link, ref)
	check := func(want bool) {
		t.Helper()
		list, err := e.svc.Scripts(ctx, link)
		if err != nil || len(list.Scripts) != 1 || list.Scripts[0].Approved != want || list.Scripts[0].Saved != want {
			t.Fatalf("saved/approved %v: %+v %v", want, list, err)
		}
	}
	check(true)
	file.Source = "df -i\n"
	check(false)
	if err := e.svc.SaveScript(ctx, link, ref, true, false); !errors.Is(err, ErrScriptChanged) {
		t.Fatalf("stale approval: %v", err)
	}
	file.Source = "df -h\n"
	file.Stamp = "new change"
	check(false)
	approveScript(t, e.svc, link, ref)
	host.Policy = []string{"new limits"}
	check(false)
	host.Policy = []string{"private"}
	if _, err := e.svc.SetCapability(ctx, KindScriptRun, false, "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.SetCapability(ctx, KindScriptRun, true, "owner"); err != nil {
		t.Fatal(err)
	}
	check(false)
	approveScript(t, e.svc, link, ref)
	if _, err := e.svc.Disconnect(ctx); err != nil {
		t.Fatal(err)
	}
	e.hub.label = "new"
	link = e.link(accountlink.ScopeMaintain).ServerID
	if _, err := e.svc.SetCapability(ctx, KindScriptRun, true, "owner"); err != nil {
		t.Fatal(err)
	}
	check(false)
}

func TestScriptCommandAndHeartbeat(t *testing.T) {
	ctx := t.Context()
	var launches atomic.Int32
	done := make(chan error, 2)
	host := &ScriptHost{Launch: func(run context.Context, _ ScriptUnit, source string) (func() error, error) {
		launches.Add(1)
		if source != "echo local-only\n" {
			t.Errorf("source %q", source)
		}
		deadline, ok := run.Deadline()
		if !ok || time.Until(deadline) > ScriptDeadline {
			t.Error("missing local deadline")
		}
		return func() error {
			select {
			case err := <-done:
				return err
			case <-run.Done():
				return run.Err()
			}
		}, nil
	}}
	e, link, ref := scriptEnv(t, host)
	args := mustJSON(t, ref)
	e.svc.Start(ctx)
	beatWith(t, e, "approvedScripts", "[]")
	refused := func(n int, raw, reason string) {
		t.Helper()
		r := send(t, e, ulid(n), KindScriptRun, raw)
		if r.Status != "refused" || string(r.Data) != `{"reason":"`+reason+`"}` {
			t.Fatalf("want %s: %+v %s", reason, r, r.Data)
		}
	}
	refused(1, args, "not_found")
	approveScript(t, e.svc, link, ref)
	beatWith(t, e, "approvedScripts", "["+args+"]")
	beatWith(t, e, "capabilities", `["script.run"]`)
	refused(2, strings.TrimSuffix(args, "}")+`,"parameters":{}}`, "invalid")
	refused(3, strings.Replace(args, ref.Revision, strings.Repeat("a", 64), 1), "not_found")
	run := func(n int) {
		t.Helper()
		res := send(t, e, ulid(n), KindScriptRun, args)
		if res.Status != "succeeded" || string(res.Data) != `{"job":true}` || res.Output != "" {
			t.Fatalf("%+v %s", res, res.Data)
		}
	}
	run(4)
	refused(5, args, "busy")
	finished := func(n int, state string) wireJob {
		t.Helper()
		var result wireJob
		waitFor(t, "script job "+state, func() bool {
			jobs, err := e.svc.jobsFor(ctx, link)
			if err != nil {
				t.Fatal(err)
			}
			for _, j := range jobs {
				if j.CommandID == ulid(n) && j.State == state {
					result = j
					return true
				}
			}
			return false
		})
		if result.Error != "" || result.Phase != "" || result.FinishedAt == 0 {
			t.Fatalf("unsafe job: %+v", result)
		}
		return result
	}
	done <- nil
	finished(4, JobSucceeded)
	// Deliver the same signed command again. A later command is a barrier
	// on the single poll loop, so the assertion does not rely on a sleep.
	e.hub.command(ulid(4), KindScriptRun, args, e.clock().Add(10*time.Minute))
	run(6)
	done <- errors.New("local-only private process diagnostic")
	job := finished(6, JobFailed)
	if string(job.Data) != `{"reason":"invalid"}` {
		t.Errorf("failure data: %s", job.Data)
	}
	if err := e.svc.SaveScript(ctx, link, ref, false, true); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "approvedScripts", "[]")
	refused(7, args, "not_found")
	if _, err := e.svc.SetCapability(ctx, KindScriptRun, false, "owner"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "approvedScripts", "")
	refused(8, args, "capability_off")
	if launches.Load() != 2 {
		t.Fatalf("launched %d times", launches.Load())
	}
	for _, body := range e.hub.heartbeatBodies() {
		if strings.Contains(string(body), "local-only") {
			t.Fatal("script or output escaped in a heartbeat")
		}
	}
	if rows := e.auditRows("hub.script.finish"); len(rows) != 2 {
		t.Fatalf("missing outcomes: %v", rows)
	}
}

func TestScriptRevalidatesAfterAdmission(t *testing.T) {
	for _, change := range []string{"budget", "disable", "demote", "revoke", "downgrade", "unlink", "revise", "cancel", "start error"} {
		t.Run(change, func(t *testing.T) {
			ctx := t.Context()
			var started atomic.Bool
			files := []ScriptFile{{ID: "job", Source: "true", Stamp: "1"}}
			host := &ScriptHost{
				Files: func() ([]ScriptFile, error) { return files, nil },
				Launch: func(run context.Context, _ ScriptUnit, _ string) (func() error, error) {
					if change == "start error" {
						return nil, errors.New("private host details")
					}
					started.Store(true)
					return func() error { <-run.Done(); return run.Err() }, nil
				},
			}
			e, link, ref := scriptEnv(t, host)
			approveScript(t, e.svc, link, ref)
			e.svc.scriptRuns.begin(ctx)
			host.Spend = func(accountlink.CommandContext) error {
				switch change {
				case "budget":
					return errors.New("spent")
				case "demote":
					_, err := e.svc.st.DB.Exec("UPDATE users SET role = 'limited' WHERE id = 1")
					return err
				case "disable":
					_, err := e.svc.SetCapability(ctx, KindScriptRun, false, "owner")
					return err
				case "revoke":
					return e.svc.SaveScript(ctx, link, ref, false, true)
				case "downgrade":
					return e.svc.SetScope(ctx, accountlink.ScopeOperate)
				case "unlink":
					_, err := e.svc.Disconnect(ctx)
					return err
				case "revise":
					files[0].Source = "false"
				}
				return nil
			}
			c := accountlink.CommandContext{Kind: KindScriptRun, ID: ulid(1), Scope: accountlink.ScopeMaintain, ServerID: link}
			_, err := e.svc.runScript(ctx, c, ref)
			if change == "cancel" {
				if err != nil || !started.Load() {
					t.Fatalf("not started: %v", err)
				}
				e.svc.Stop()
				js, err := e.svc.jobsFor(ctx, link)
				if err != nil || len(js) != 1 || js[0].State != JobFailed || js[0].Error != "" || string(js[0].Data) != `{"reason":"unsafe"}` {
					t.Fatalf("cancellation: %v %v", js, err)
				}
				return
			}
			if jobs, err := e.svc.jobsFor(ctx, link); err != nil || len(jobs) != 0 {
				t.Fatalf("unstarted job advertised: %v %v", jobs, err)
			}
			if err == nil || started.Load() || strings.Contains(err.Error(), "private") {
				t.Fatalf("ran or leaked: %v", err)
			}
			want := map[string]string{"demote": "capability_off", "disable": "capability_off", "downgrade": "capability_off", "unlink": "capability_off", "budget": "budget", "revoke": "not_found", "revise": "not_found", "start error": "not_supported"}
			if accountlink.ReasonOf(err) != want[change] {
				t.Fatalf("%s: %v", change, err)
			}
			if change == "downgrade" {
				out := map[string]json.RawMessage{}
				if err := e.svc.protocol2Extra(ctx, accountlink.State{ServerID: link, Scope: accountlink.ScopeOperate}, out); err != nil || out["approvedScripts"] != nil {
					t.Errorf("downgrade: %v %v", err, out)
				}
			}
		})
	}
}

func TestScriptContractMatchesHubFixture(t *testing.T) {
	// Just Hub docs/approved-scripts.md, headed "Signed protocol 2 heartbeat".
	const fixture = `{"id":"check-storage","revision":"` + `7ca203167ca203167ca203167ca203167ca203167ca203167ca203167ca20316"}`
	var args map[string]any
	if err := json.Unmarshal([]byte(fixture), &args); err != nil {
		t.Fatal(err)
	}
	ref, err := parseScriptRef(args)
	if err != nil || mustJSON(t, ref) != fixture {
		t.Fatalf("Hub fixture: %v %v", ref, err)
	}
	for _, bad := range []map[string]any{
		{"id": "check-storage"}, {"id": "../job", "revision": args["revision"]}, {"id": "script", "revision": "a"},
		{"id": "script", "revision": strings.Repeat("A", 64)}, {"id": "script", "revision": args["revision"], "env": "extra"},
		{"id": 7, "revision": args["revision"]}, {"id": strings.Repeat("a", 65), "revision": args["revision"]},
	} {
		if _, err := parseScriptRef(bad); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
	host := &ScriptHost{}
	files := make([]ScriptFile, MaxScripts)
	for i := range files {
		files[i] = ScriptFile{ID: fmt.Sprintf("job-%d", i), Source: "true", Stamp: "1"}
	}
	host.Files = func() ([]ScriptFile, error) { return files, nil }
	s := &Service{scripts: host}
	if list, err := s.reviewScripts(capabilityGrant{}); err != nil || len(list) != MaxScripts {
		t.Fatalf("at bound: %v", err)
	}
	files = append(files, ScriptFile{ID: "extra", Source: "true", Stamp: "1"})
	if _, err := s.reviewScripts(capabilityGrant{}); err == nil {
		t.Fatal("accepted too many scripts")
	}
	files = files[:2]
	files[1] = files[0]
	if _, err := s.reviewScripts(capabilityGrant{}); err == nil {
		t.Fatal("accepted duplicate script IDs")
	}
}

func TestScriptRestartStopsTheRecordedServiceBeforeReleasingItsSlot(t *testing.T) {
	var stopped atomic.Bool
	unit := ScriptUnit{2, 5, 7}
	host := &ScriptHost{Stop: func(u ScriptUnit) bool { stopped.Store(u == unit); return true }}
	e, link, ref := scriptEnv(t, host)
	ctx := t.Context()
	c := accountlink.CommandContext{Kind: KindScriptRun, ID: ulid(1), Scope: accountlink.ScopeMaintain, ServerID: link}
	if _, err := e.svc.StartJob(ctx, c, "running", scriptResume{Unit: unit, Actor: "hub:linked", Ref: ref}); err != nil {
		t.Fatal(err)
	}
	e.svc.scriptRuns.begin(ctx)
	defer e.svc.scriptRuns.stop()
	e.svc.settleJobs(ctx)
	waitFor(t, "interrupted script cleanup", func() bool {
		jobs, err := e.svc.jobsFor(ctx, link)
		return err == nil && len(jobs) == 1 && jobs[0].State == JobFailed && jobs[0].Error == "" && string(jobs[0].Data) == `{"reason":"unsafe"}` && stopped.Load()
	})
	waitFor(t, "restart audit", func() bool { return len(e.auditRows("hub.script.finish")) == 1 })
	row := e.auditRows("hub.script.finish")[0]
	if row.Success || row.Actor != "hub:linked" || row.Target != ref.ID || !strings.Contains(row.Detail, ref.Revision) || !strings.Contains(row.Detail, c.ID) || strings.Contains(row.Detail, "local-only") {
		t.Fatalf("interruption audit: %+v", row)
	}
}

func TestScriptLosingTheLauncherKeepsTheSlotUntilStopIsConfirmed(t *testing.T) {
	ctx := t.Context()
	var attempts atomic.Int32
	var started ScriptUnit
	var stopped atomic.Bool
	host := &ScriptHost{
		Launch: func(_ context.Context, unit ScriptUnit, _ string) (func() error, error) {
			started = unit
			return func() error { return errors.New("launcher lost") }, nil
		},
		Stop: func(unit ScriptUnit) bool {
			if unit != started {
				t.Errorf("stopping another unit")
			}
			attempts.Add(1)
			return stopped.Load()
		},
	}
	e, link, ref := scriptEnv(t, host)
	approveScript(t, e.svc, link, ref)
	e.svc.scriptRuns.begin(ctx)
	defer e.svc.scriptRuns.stop()
	c := accountlink.CommandContext{Kind: KindScriptRun, ID: ulid(1), Scope: accountlink.ScopeMaintain, ServerID: link, Actor: "hub:linked"}
	if _, err := e.svc.runScript(ctx, c, ref); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "unit stop attempt", func() bool { return attempts.Load() > 0 })
	c.ID = ulid(2)
	if _, err := e.svc.runScript(ctx, c, ref); accountlink.ReasonOf(err) != accountlink.ReasonBusy {
		t.Fatalf("second run: %v", err)
	}
	e.svc.scriptRuns.stop()
	if _, running, err := e.svc.RunningJob(ctx, KindScriptRun); err != nil || !running {
		t.Fatalf("slot released at shutdown: %v", err)
	}
	e.advance(2 * ScriptDeadline)
	e.svc.scriptRuns.begin(ctx)
	e.svc.settleJobs(ctx)
	waitFor(t, "stop after clock change", func() bool { return attempts.Load() >= 2 })
	e.svc.scriptRuns.stop()
	if _, running, err := e.svc.RunningJob(ctx, KindScriptRun); err != nil || !running {
		t.Fatalf("elapsed reservation released the slot: %v", err)
	}
	stopped.Store(true)
	e.svc.scriptRuns.begin(ctx)
	e.svc.settleJobs(ctx)
	waitFor(t, "stop after restart", func() bool {
		_, running, err := e.svc.RunningJob(ctx, KindScriptRun)
		return !running && err == nil && attempts.Load() >= 3
	})
}

func TestScriptReservationStaysOutOfHeartbeat(t *testing.T) {
	e, link, ref := scriptEnv(t, &ScriptHost{})
	c := accountlink.CommandContext{Kind: KindScriptRun, ID: ulid(1), Scope: accountlink.ScopeMaintain, ServerID: link}
	job, err := e.svc.StartJob(t.Context(), c, scriptReserved, scriptResume{Ref: ref})
	if err != nil {
		t.Fatal(err)
	}
	if jobs, err := e.svc.jobsFor(t.Context(), link); err != nil || len(jobs) != 0 {
		t.Fatalf("reservation: %+v %v", jobs, err)
	}
	if err := job.Phase(t.Context(), "running"); err != nil {
		t.Fatal(err)
	}
	if jobs, err := e.svc.jobsFor(t.Context(), link); err != nil || len(jobs) != 1 || jobs[0].Phase != "running" {
		t.Fatalf("started: %+v %v", jobs, err)
	}
}

func TestScriptInterruptedReservationIsAuditedButNeverAdvertised(t *testing.T) {
	e, link, ref := scriptEnv(t, &ScriptHost{})
	ctx := t.Context()
	c := accountlink.CommandContext{Kind: KindScriptRun, ID: ulid(1), Scope: accountlink.ScopeMaintain, ServerID: link}
	if _, err := e.svc.StartJob(ctx, c, scriptReserved, scriptResume{Ref: ref, Actor: "hub:linked"}); err != nil {
		t.Fatal(err)
	}
	e.svc.scriptRuns.begin(ctx)
	defer e.svc.scriptRuns.stop()
	e.svc.settleJobs(ctx)
	waitFor(t, "interrupted reservation audit", func() bool { return len(e.auditRows("hub.script.finish")) == 1 })
	if jobs, err := e.svc.jobsFor(ctx, link); err != nil || len(jobs) != 0 {
		t.Fatalf("unstarted job: %+v %v", jobs, err)
	}
	if _, running, err := e.svc.RunningJob(ctx, KindScriptRun); err != nil || running {
		t.Fatalf("stale reservation: %v", err)
	}
}
