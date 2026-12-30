package hublink

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// packages.upgrade and host.reboot (hub-link-protocol.md 7.9.1), over
// a host that stands in for the machine: nothing here upgrades or reboots
// anything.

// fakePatch is PatchHost with every answer set by the test.
type fakePatch struct {
	mu sync.Mutex
	// spent is the actors the budget was spent under; spendErr spends none.
	spent    []string
	spendErr error
	// planErr refuses the upgrade; before is what it will upgrade.
	planErr error
	before  map[string]string
	plans   []UpgradePlan
	// startErr refuses a planned upgrade at admission.
	startErr error
	started  []string
	// done ends WaitUpgrade with what is sent; gone answers ErrUpgradeGone.
	done chan error
	gone bool
	// after and rebootPending are what Pending reads once it is over.
	after         map[string]string
	rebootPending bool

	supported   error
	required    bool
	rebootErr   error
	rebootedAt  []time.Time
	onReboot    func()
	boot        time.Time
	bootErr     error
	pendingRead int
	// packageJob names the package job running on the host now, "" for
	// none; bootID names the boot.
	packageJob string
	bootID     string
}

func newFakePatch() *fakePatch {
	return &fakePatch{
		before: map[string]string{"openssl": "3.0.13-1", "curl": "8.5.0-2", "tzdata": "2024a-1"},
		done:   make(chan error, 1), after: map[string]string{"tzdata": "2024a-1"},
	}
}

func (f *fakePatch) Spend(c accountlink.CommandContext) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.spendErr != nil {
		return BudgetSpent(f.spendErr)
	}
	f.spent = append(f.spent, c.Actor)
	return nil
}

func (f *fakePatch) PlanUpgrade(_ context.Context, securityOnly bool) (UpgradePlan, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.planErr != nil {
		return UpgradePlan{}, f.planErr
	}
	p := UpgradePlan{SecurityOnly: securityOnly, Name: "apt-get", Args: []string{"-y", "upgrade"}, Before: f.before}
	f.plans = append(f.plans, p)
	return p, nil
}

func (f *fakePatch) StartUpgrade(_ UpgradePlan, actor string, admit func(id string) error) error {
	if f.startErr != nil {
		return f.startErr
	}
	f.mu.Lock()
	id := fmt.Sprintf("run-%d", len(f.started)+1)
	f.mu.Unlock()
	if err := admit(id); err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.started = append(f.started, actor)
	return nil
}

func (f *fakePatch) WaitUpgrade(ctx context.Context, _ string) error {
	f.mu.Lock()
	gone := f.gone
	f.mu.Unlock()
	if gone {
		return ErrUpgradeGone
	}
	select {
	case err := <-f.done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (f *fakePatch) Pending(context.Context) (map[string]string, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pendingRead++
	return f.after, f.rebootPending, nil
}

func (f *fakePatch) RebootSupported(context.Context) error { return f.supported }

func (f *fakePatch) RebootRequired(context.Context) (bool, error) { return f.required, nil }

func (f *fakePatch) Reboot(context.Context) error {
	f.mu.Lock()
	f.rebootedAt = append(f.rebootedAt, time.Now())
	hook, err := f.onReboot, f.rebootErr
	f.mu.Unlock()
	if hook != nil {
		hook()
	}
	return err
}

func (f *fakePatch) BootTime() (time.Time, error) { return f.boot, f.bootErr }

func (f *fakePatch) BootID() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.bootID
}

func (f *fakePatch) PackageJobRunning(context.Context) (string, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.packageJob, f.packageJob != ""
}

func (f *fakePatch) setPackageJob(what string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.packageJob = what
}

func (f *fakePatch) reboots() []time.Time {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]time.Time(nil), f.rebootedAt...)
}

func (f *fakePatch) spentBy() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.spent...)
}

// osSource is an os.updates source that counts its readings, and says whether
// the upgrade job was still running at each.
type osSource struct {
	mu      sync.Mutex
	pending int
	reads   int
	during  []bool
	running func() bool
}

func (o *osSource) read(context.Context) (*OSUpdates, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.reads++
	if o.running != nil {
		o.during = append(o.during, o.running())
	}
	return &OSUpdates{Pending: o.pending, CheckedAt: vectorNow}, nil
}

func (o *osSource) set(pending int) {
	o.mu.Lock()
	o.pending = pending
	o.mu.Unlock()
}

func (o *osSource) readings() (int, []bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.reads, append([]bool(nil), o.during...)
}

// newPatchEnv is a hub link that runs the two kinds over f, linked at scope
// and with both capabilities on unless off names them.
func newPatchEnv(t *testing.T, f *fakePatch, scope accountlink.Scope, off ...string) (*env, *osSource) {
	t.Helper()
	src := &osSource{pending: 3}
	e := newEnv(t, func(o *Options) {
		o.Patch = f
		o.Fleet = &FleetSources{OSUpdates: src.read}
	})
	src.running = func() bool {
		_, running, _ := e.svc.RunningJob(context.Background(), KindPackagesUpgrade)
		return running
	}
	e.link(scope)
	for _, name := range []string{"packages", "reboot"} {
		if !contains(off, name) {
			if _, err := e.svc.SetCapability(t.Context(), name, true, "ion"); err != nil {
				t.Fatal(err)
			}
		}
	}
	return e, src
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

// fastReboot shortens the reboot's waits for one test.
func fastReboot(t *testing.T, tm rebootTiming) {
	t.Helper()
	was := rebootTimes
	rebootTimes = tm
	t.Cleanup(func() { rebootTimes = was })
}

// tick runs the test's clock forward, ten times as fast as the wall's, so the
// times the order of 7.9.1 compares move; the hub's clock moves with it.
func tick(t *testing.T, e *env) {
	t.Helper()
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			case <-time.After(5 * time.Millisecond):
				e.advance(50 * time.Millisecond)
			}
		}
	}()
	t.Cleanup(func() { close(stop); <-done })
}

func jobsOf(t *testing.T, e *env) []wireJob {
	t.Helper()
	jobs, err := e.svc.jobsFor(t.Context(), vectorServerID)
	if err != nil {
		t.Fatal(err)
	}
	return jobs
}

func waitJob(t *testing.T, e *env, kind, state string) wireJob {
	t.Helper()
	var got wireJob
	waitFor(t, kind+" "+state, func() bool {
		for _, j := range jobsOf(t, e) {
			if j.Kind == kind && j.State == state {
				got = j
				return true
			}
		}
		return false
	})
	return got
}

func TestBothKindsNeedTheirCapabilityAndScopeMaintain(t *testing.T) {
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain, "packages", "reboot")
	e.svc.Start(t.Context())
	for i, tc := range []struct{ kind, args, words string }{
		{KindPackagesUpgrade, `{"securityOnly":false}`, "Install system updates on this server"},
		{KindHostReboot, `{"ifRequired":false}`, "Reboot this server"},
	} {
		res := send(t, e, ulid(i+1), tc.kind, tc.args)
		if res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` ||
			!strings.Contains(res.Error, fmt.Sprintf(`%s is turned off on this server; turn on "%s" in Settings, Hub`, tc.kind, tc.words)) {
			t.Fatalf("%s off = %+v (%s)", tc.kind, res, res.Data)
		}
	}

	f2 := newFakePatch()
	e2, _ := newPatchEnv(t, f2, accountlink.ScopeOperate)
	e2.svc.Start(t.Context())
	for i, tc := range []struct{ kind, args string }{
		{KindPackagesUpgrade, `{"securityOnly":true}`}, {KindHostReboot, `{"ifRequired":true}`},
	} {
		res := send(t, e2, ulid(i+1), tc.kind, tc.args)
		if res.Status != "refused" || !strings.Contains(res.Error, "needs scope maintain") {
			t.Fatalf("%s at operate = %+v", tc.kind, res)
		}
	}
	if len(f.spentBy())+len(f2.spentBy()) != 0 || len(f.reboots())+len(f2.reboots()) != 0 || len(f.started)+len(f2.started) != 0 {
		t.Fatal("a refused command reached the host")
	}
}

func TestBothKindsTakeExactlyOneBoolean(t *testing.T) {
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	n := 0
	for kind, bad := range map[string][]string{
		KindPackagesUpgrade: {`{}`, `{"securityOnly":"yes"}`, `{"securityOnly":1}`, `{"securityOnly":true,"all":true}`, `{"ifRequired":true}`},
		KindHostReboot:      {`{}`, `{"ifRequired":"no"}`, `{"ifRequired":0}`, `{"ifRequired":true,"now":true}`, `{"securityOnly":true}`},
	} {
		for _, args := range bad {
			n++
			res := send(t, e, ulid(n), kind, args)
			if res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` {
				t.Errorf("%s %s = %+v (%s)", kind, args, res, res.Data)
			}
		}
	}
	if len(f.spentBy()) != 0 {
		t.Fatal("an invalid command spent the budget")
	}
}

func TestAnUpgradeRunsThePackagesPagesJobAndEndsWithWhatChanged(t *testing.T) {
	f := newFakePatch()
	f.rebootPending = true
	e, src := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())

	res := send(t, e, ulid(1), KindPackagesUpgrade, `{"securityOnly":true}`)
	if res.Status != "succeeded" || string(res.Data) != `{"job":true}` || !strings.Contains(res.Output, "security updates") {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	if got := f.spentBy(); len(got) != 1 || got[0] != "hub:hub" {
		t.Fatalf("budget spent by %v", got)
	}
	f.mu.Lock()
	if len(f.started) != 1 || f.started[0] != "hub:hub" || !f.plans[0].SecurityOnly {
		t.Fatalf("started %v, plans %+v", f.started, f.plans)
	}
	f.mu.Unlock()
	started := e.clock().Unix()
	beatWith(t, e, "jobs", fmt.Sprintf(`[{"commandId":"%s","kind":"packages.upgrade","state":"running","startedAt":%d,"phase":"upgrading"}]`, ulid(1), started))
	job, _, _ := e.svc.RunningJob(t.Context(), KindPackagesUpgrade)
	var kept upgradeResume
	if ok, err := job.ResumeState(&kept); !ok || err != nil || kept.Job != "run-1" || !kept.SecurityOnly || len(kept.Before) != 3 {
		t.Fatalf("kept %+v %v %v", kept, ok, err)
	}
	// A second while it runs is busy, and spends nothing.
	if res := send(t, e, ulid(2), KindPackagesUpgrade, `{"securityOnly":false}`); res.Status != "refused" || string(res.Data) != `{"reason":"busy"}` {
		t.Fatalf("a second = %+v (%s)", res, res.Data)
	}
	if len(f.spentBy()) != 1 {
		t.Fatal("a busy refusal spent the budget")
	}

	readsBefore, _ := src.readings()
	src.set(1)
	f.done <- nil
	end := waitJob(t, e, KindPackagesUpgrade, JobSucceeded)
	// openssl and curl are no longer pending; tzdata is pending from the
	// same version, so it did not change.
	if string(end.Data) != `{"rebootRequired":true,"upgraded":2}` {
		t.Fatalf("job data = %s", end.Data)
	}
	// os.updates was read again before the job was marked finished, so the
	// heartbeat that first lists it already says what is left.
	reads, during := src.readings()
	if reads <= readsBefore || !during[len(during)-1] {
		t.Fatalf("os.updates readings %d → %d, during the job %v", readsBefore, reads, during)
	}
	beatWith(t, e, "os", fmt.Sprintf(`{"updates":{"pending":1,"rebootRequired":false,"checkedAt":%d}}`, vectorNow))

	rows := e.auditRows("hub.command.packages.upgrade")
	if len(rows) != 2 || rows[1].Target != "security updates" || !rows[1].Success || rows[1].Actor != "hub:hub" {
		t.Fatalf("audit = %+v", rows)
	}
}

func TestAnUpgradeThatFailsFailsItsJob(t *testing.T) {
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if res := send(t, e, ulid(1), KindPackagesUpgrade, `{"securityOnly":false}`); res.Status != "succeeded" {
		t.Fatalf("result = %+v", res)
	}
	f.done <- errors.New("apt-get exited 100 — the last lines above say why")
	end := waitJob(t, e, KindPackagesUpgrade, JobFailed)
	if end.Error != "the upgrade failed: apt-get exited 100 — the last lines above say why" || len(end.Data) != 0 {
		t.Fatalf("job = %+v", end)
	}
}

func TestAnUpgradeTheHostCannotDoIsRefusedWithItsWord(t *testing.T) {
	for i, tc := range []struct {
		err  error
		want string
	}{
		{accountlink.RefuseWith(accountlink.ReasonNotSupported, "pacman cannot tell a security update from any other"), `{"reason":"not_supported"}`},
		{accountlink.RefuseWith(accountlink.ReasonBusy, `"Installing nginx", which ion started, is already running here`), `{"reason":"busy"}`},
	} {
		f := newFakePatch()
		f.planErr = tc.err
		e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
		e.svc.Start(t.Context())
		res := send(t, e, ulid(i+1), KindPackagesUpgrade, `{"securityOnly":true}`)
		if res.Status != "refused" || string(res.Data) != tc.want || res.Error != tc.err.Error() {
			t.Fatalf("%v = %+v (%s)", tc.err, res, res.Data)
		}
		if len(f.spentBy()) != 0 || len(f.started) != 0 || len(jobsOf(t, e)) != 0 {
			t.Fatal("a refused upgrade spent the budget, started or left a job")
		}
	}
}

func TestAnUpgradeLosingAdmissionSpendsNothingAndLeavesNoJob(t *testing.T) {
	f := newFakePatch()
	f.startErr = accountlink.RefuseWith(accountlink.ReasonBusy, "a package install started while planning")
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	res := send(t, e, ulid(1), KindPackagesUpgrade, `{"securityOnly":false}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"busy"}` || res.Error != f.startErr.Error() {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	if len(f.spentBy()) != 0 || len(f.started) != 0 || len(jobsOf(t, e)) != 0 {
		t.Fatal("losing admission spent the budget, started or left a job")
	}
}

func TestASpentBudgetStopsBothKindsBeforeTheHost(t *testing.T) {
	f := newFakePatch()
	f.spendErr = errors.New("too many")
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	for i, tc := range []struct{ kind, args string }{
		{KindPackagesUpgrade, `{"securityOnly":false}`}, {KindHostReboot, `{"ifRequired":false}`},
	} {
		res := send(t, e, ulid(i+1), tc.kind, tc.args)
		if res.Status != "failed" || string(res.Data) != `{"reason":"budget"}` {
			t.Fatalf("%s = %+v (%s)", tc.kind, res, res.Data)
		}
	}
	if len(f.started) != 0 || len(f.reboots()) != 0 || len(jobsOf(t, e)) != 0 {
		t.Fatal("a spent budget still reached the host")
	}
}

// A restart in the middle does not end the upgrade: Resume re-attaches to the
// Packages page's job, which the job manager took back under the same id.
func TestAnUpgradeOutlivesARestartOfTheDashboard(t *testing.T) {
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if res := send(t, e, ulid(1), KindPackagesUpgrade, `{"securityOnly":false}`); res.Status != "succeeded" {
		t.Fatalf("result = %+v", res)
	}
	waitJob(t, e, KindPackagesUpgrade, JobRunning)
	f2 := newFakePatch()
	e.restart(func(o *Options) { o.Patch = f2 })
	e.svc.Start(t.Context())
	// Still running after the restart: Resume found it again.
	time.Sleep(50 * time.Millisecond)
	if j := jobsOf(t, e); len(j) != 1 || j[0].State != JobRunning {
		t.Fatalf("after the restart = %+v", j)
	}
	f2.done <- nil
	end := waitJob(t, e, KindPackagesUpgrade, JobSucceeded)
	if string(end.Data) != `{"rebootRequired":false,"upgraded":2}` {
		t.Fatalf("job data = %s", end.Data)
	}

	// An upgrade that did not carry on without the dashboard (it ran as a
	// child of the process that ended) fails, saying so.
	if res := send(t, e, ulid(2), KindPackagesUpgrade, `{"securityOnly":false}`); res.Status != "succeeded" {
		t.Fatalf("second = %+v", res)
	}
	f3 := newFakePatch()
	f3.gone = true
	e.restart(func(o *Options) { o.Patch = f3 })
	e.svc.Start(t.Context())
	end = waitJob(t, e, KindPackagesUpgrade, JobFailed)
	if end.CommandID != ulid(2) || !strings.HasPrefix(end.Error, errRestarted) {
		t.Fatalf("gone = %+v", end)
	}
}

func TestARebootWithNothingWaitingDoesNothing(t *testing.T) {
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	res := send(t, e, ulid(1), KindHostReboot, `{"ifRequired":true}`)
	if res.Status != "succeeded" || string(res.Data) != `{"job":false,"rebooted":false}` {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	time.Sleep(50 * time.Millisecond)
	if len(f.reboots()) != 0 || len(f.spentBy()) != 0 || len(jobsOf(t, e)) != 0 {
		t.Fatal("ifRequired with nothing waiting did something")
	}
	// The same again answers the same.
	if res := send(t, e, ulid(2), KindHostReboot, `{"ifRequired":true}`); string(res.Data) != `{"job":false,"rebooted":false}` {
		t.Fatalf("again = %+v (%s)", res, res.Data)
	}
}

func TestARebootTheHostCannotAskForIsNotSupported(t *testing.T) {
	f := newFakePatch()
	f.supported = accountlink.RefuseWith(accountlink.ReasonNotSupported, "this server cannot be rebooted from the dashboard: systemd is not its service manager as the dashboard sees it")
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	res := send(t, e, ulid(1), KindHostReboot, `{"ifRequired":false}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"not_supported"}` || !strings.Contains(res.Error, "systemd") {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	if len(f.reboots()) != 0 || len(f.spentBy()) != 0 {
		t.Fatal("an unsupported reboot reached the host")
	}
}

// The order of 7.9.1: the job is written, the result is taken by the hub, a
// heartbeat lists the job running with phase rebooting, and only at least
// settle after the result was taken is the reboot asked for.
func TestARebootWaitsForItsResultAndAHeartbeatThatListsIt(t *testing.T) {
	settle := 300 * time.Millisecond
	fastReboot(t, rebootTiming{resultWait: 5 * time.Second, settle: settle, beatWait: 3 * time.Second, poll: 20 * time.Millisecond, stillUp: time.Hour})
	f := newFakePatch()
	f.required = true
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	tick(t, e)

	type seen struct {
		result bool
		beats  [][]byte
	}
	var mu sync.Mutex
	var atReboot seen
	f.onReboot = func() {
		_, ok := e.hub.result(ulid(1))
		mu.Lock()
		atReboot = seen{result: ok, beats: e.hub.heartbeatBodies()}
		mu.Unlock()
	}
	// Watch for the result before the dashboard starts sending.
	var takenAt time.Time
	var beatsAtResult int
	watched := make(chan struct{})
	go func() {
		defer close(watched)
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			if _, ok := e.hub.result(ulid(1)); ok {
				takenAt, beatsAtResult = time.Now(), len(e.hub.heartbeatBodies())
				return
			}
			time.Sleep(time.Millisecond)
		}
	}()
	e.svc.Start(t.Context())
	e.hub.command(ulid(1), KindHostReboot, `{"ifRequired":true}`, e.clock().Add(10*time.Minute))
	<-watched
	if takenAt.IsZero() {
		t.Fatal("no result")
	}
	if res, _ := e.hub.result(ulid(1)); res.Status != "succeeded" || string(res.Data) != `{"job":true}` {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	if len(f.reboots()) != 0 {
		t.Fatal("rebooted before the result was taken")
	}
	waitFor(t, "the reboot", func() bool { return len(f.reboots()) == 1 })
	rebootAt := f.reboots()[0]
	if gap := rebootAt.Sub(takenAt); gap < settle-30*time.Millisecond {
		t.Fatalf("rebooted %v after the result was taken, want at least %v", gap, settle)
	}
	mu.Lock()
	defer mu.Unlock()
	if !atReboot.result {
		t.Fatal("the reboot came before the hub had the result")
	}
	listed := false
	for _, b := range atReboot.beats[beatsAtResult:] {
		var m map[string]json.RawMessage
		_ = json.Unmarshal(b, &m)
		var jobs []wireJob
		_ = json.Unmarshal(m["jobs"], &jobs)
		for _, j := range jobs {
			if j.CommandID == ulid(1) && j.State == JobRunning && j.Phase == "rebooting" {
				listed = true
			}
		}
	}
	if !listed {
		t.Fatalf("no heartbeat after the result listed the job running and rebooting (%d after, of %d)", len(atReboot.beats)-beatsAtResult, len(atReboot.beats))
	}
	if got := f.spentBy(); len(got) != 1 || got[0] != "hub:hub" {
		t.Fatalf("budget spent by %v", got)
	}
	job, _, _ := e.svc.RunningJob(t.Context(), KindHostReboot)
	var kept rebootResume
	if ok, _ := job.ResumeState(&kept); !ok || kept.AskedAt == 0 {
		t.Fatalf("asked at was not kept: %+v", kept)
	}
}

// A result the hub cannot take holds the reboot back only so long; the outbox
// sends it after the boot.
func TestAnUndeliveredResultHoldsTheRebootBackOnlySoLong(t *testing.T) {
	wait := 400 * time.Millisecond
	fastReboot(t, rebootTiming{resultWait: wait, settle: time.Hour, beatWait: time.Hour, poll: 20 * time.Millisecond, stillUp: time.Hour})
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.hub.setResultsDown(true)
	e.svc.Start(t.Context())
	began := time.Now()
	e.hub.command(ulid(1), KindHostReboot, `{"ifRequired":false}`, e.clock().Add(10*time.Minute))
	waitFor(t, "the reboot", func() bool { return len(f.reboots()) == 1 })
	if gap := f.reboots()[0].Sub(began); gap < wait {
		t.Fatalf("rebooted after %v, before the %v a result may hold it", gap, wait)
	}
	if _, ok := e.hub.result(ulid(1)); ok {
		t.Fatal("the hub had the result")
	}
	// After the boot the outbox still owes it, and sends it.
	f2 := newFakePatch()
	f2.boot = e.clock().Add(time.Minute)
	e.hub.setResultsDown(false)
	e.restart(func(o *Options) { o.Patch = f2 })
	e.svc.Start(t.Context())
	waitFor(t, "the result after the boot", func() bool { _, ok := e.hub.result(ulid(1)); return ok })
	if res, _ := e.hub.result(ulid(1)); res.Status != "succeeded" || string(res.Data) != `{"job":true}` {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	end := waitJob(t, e, KindHostReboot, JobSucceeded)
	if string(end.Data) != fmt.Sprintf(`{"bootedAt":%d}`, f2.boot.Unix()) {
		t.Fatalf("job = %+v (%s)", end, end.Data)
	}
}

func TestARebootThatCannotBeAskedForFailsAndTheHostStaysUp(t *testing.T) {
	fastReboot(t, rebootTiming{resultWait: time.Second, settle: 10 * time.Millisecond, beatWait: 50 * time.Millisecond, poll: 10 * time.Millisecond, stillUp: time.Hour})
	f := newFakePatch()
	f.rebootErr = errors.New("systemctl reboot: Failed to reboot system via logind: Access denied")
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if res := send(t, e, ulid(1), KindHostReboot, `{"ifRequired":false}`); res.Status != "succeeded" {
		t.Fatalf("result = %+v", res)
	}
	end := waitJob(t, e, KindHostReboot, JobFailed)
	if !strings.Contains(end.Error, "the reboot could not be asked for, and the server stays up: systemctl reboot: Failed") {
		t.Fatalf("job = %+v", end)
	}
	// Failed, a new one may start.
	if res := send(t, e, ulid(2), KindHostReboot, `{"ifRequired":false}`); res.Status != "succeeded" {
		t.Fatalf("after a failed one = %+v", res)
	}
}

func TestAHostThatWasAskedAndStayedUpFailsTheJob(t *testing.T) {
	fastReboot(t, rebootTiming{resultWait: time.Second, settle: 10 * time.Millisecond, beatWait: 50 * time.Millisecond, poll: 10 * time.Millisecond, stillUp: 100 * time.Millisecond})
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if res := send(t, e, ulid(1), KindHostReboot, `{"ifRequired":false}`); res.Status != "succeeded" {
		t.Fatalf("result = %+v", res)
	}
	end := waitJob(t, e, KindHostReboot, JobFailed)
	if !strings.Contains(end.Error, "was asked to reboot 100ms ago and is still up") || len(f.reboots()) != 1 {
		t.Fatalf("job = %+v", end)
	}
}

// A host slow to go down fails the job as still up after ten minutes; when it
// does come back with a new boot, the next start gives the job its real end.
// It looks only once: a start in the same boot leaves the job failed, and a
// boot after that is not credited to it. Nor is a boot long after asking with
// no start between: that is someone else's reboot.
func TestAStillUpRebootThatHappenedAfterAllIsGivenItsRealEnd(t *testing.T) {
	const before, after = "5f0c9d6e-2f0e-4a57-9d0b-0f3a8a1c2b3d", "9a1b7c3e-6d2f-4c1a-8e5b-7f6d5c4b3a29"
	for _, tc := range []struct {
		name  string
		boots []string // the boot ids of the starts that follow
		gap   time.Duration
		state string
	}{
		{name: "came back with a new boot", boots: []string{after}, state: JobSucceeded},
		{name: "the dashboard restarted in the same boot first", boots: []string{before, after}, state: JobFailed},
		{name: "came back hours later", boots: []string{after}, gap: 3 * time.Hour, state: JobFailed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fastReboot(t, rebootTiming{resultWait: time.Second, settle: 10 * time.Millisecond, beatWait: 50 * time.Millisecond, poll: 10 * time.Millisecond, stillUp: 100 * time.Millisecond})
			f := newFakePatch()
			f.bootID = before
			e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
			e.svc.Start(t.Context())
			if res := send(t, e, ulid(1), KindHostReboot, `{"ifRequired":false}`); res.Status != "succeeded" {
				t.Fatalf("result = %+v", res)
			}
			failed := waitJob(t, e, KindHostReboot, JobFailed)
			if !strings.Contains(failed.Error, "is still up") {
				t.Fatalf("job = %+v", failed)
			}
			var last *fakePatch
			gap := cmp.Or(tc.gap, 5*time.Minute)
			for _, id := range tc.boots {
				e.advance(gap)
				last = newFakePatch()
				last.bootID, last.boot = id, e.clock().Add(-time.Minute)
				e.restart(func(o *Options) { o.Patch = last })
				e.svc.Start(t.Context())
			}
			// Start settles before its first heartbeat, so what is stored now
			// is what that heartbeat lists.
			jobs := jobsOf(t, e)
			if len(jobs) != 1 || jobs[0].State != tc.state {
				t.Fatalf("after the starts = %+v", jobs)
			}
			if tc.state == JobSucceeded {
				if string(jobs[0].Data) != fmt.Sprintf(`{"bootedAt":%d}`, last.boot.Unix()) || jobs[0].Error != "" ||
					jobs[0].FinishedAt <= failed.FinishedAt {
					t.Fatalf("corrected job = %+v (%s), failed at %d", jobs[0], jobs[0].Data, failed.FinishedAt)
				}
			}
			if len(last.reboots()) != 0 {
				t.Fatal("rebooted again after the boot")
			}
		})
	}
}

// After a restart, Resume tells a host that came back up from a dashboard that
// only restarted, by the host's boot time against the job's start.
func TestAfterTheBootTheJobSucceedsOnlyIfTheHostReallyRebooted(t *testing.T) {
	for _, tc := range []struct {
		name   string
		asked  bool
		boot   time.Duration // from the job's start
		state  string
		data   string
		errHas string
	}{
		{name: "rebooted", asked: true, boot: 40 * time.Second, state: JobSucceeded, data: "bootedAt"},
		{name: "only the dashboard, before asking", boot: -48 * time.Hour, state: JobFailed, errHas: "restarted before it asked for the reboot, so the server did not reboot"},
		{name: "asked, and the host stayed up", asked: true, boot: -48 * time.Hour, state: JobFailed, errHas: "was asked to reboot but did not"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFakePatch()
			e, src := newPatchEnv(t, f, accountlink.ScopeMaintain)
			c := accountlink.CommandContext{ID: ulid(1), Kind: KindHostReboot, ServerID: vectorServerID}
			j, err := e.svc.StartJob(t.Context(), c, "rebooting", rebootResume{})
			if err != nil {
				t.Fatal(err)
			}
			if tc.asked {
				if err := j.SetResume(t.Context(), rebootResume{AskedAt: e.clock().Unix()}); err != nil {
					t.Fatal(err)
				}
			}
			e.advance(2 * time.Minute)
			f2 := newFakePatch()
			f2.boot = j.StartedAt.Add(tc.boot)
			e.restart(func(o *Options) { o.Patch = f2 })
			e.svc.Start(t.Context())
			// Settled before the first heartbeat, which lists it finished.
			beatWith(t, e, "protocolVersions", `[1,2]`)
			first := e.hub.heartbeatBodies()[0]
			var m map[string]json.RawMessage
			_ = json.Unmarshal(first, &m)
			var jobs []wireJob
			_ = json.Unmarshal(m["jobs"], &jobs)
			if len(jobs) != 1 || jobs[0].State != tc.state {
				t.Fatalf("the first heartbeat lists %s", m["jobs"])
			}
			end := jobs[0]
			if tc.data != "" && string(end.Data) != fmt.Sprintf(`{"bootedAt":%d}`, f2.boot.Unix()) {
				t.Fatalf("data = %s", end.Data)
			}
			if tc.errHas != "" && !strings.Contains(end.Error, tc.errHas) {
				t.Fatalf("error = %q", end.Error)
			}
			if tc.state == JobSucceeded {
				waitFor(t, "os.updates read after the boot", func() bool { n, _ := src.readings(); return n > 0 })
			}
			if len(f2.reboots()) != 0 {
				t.Fatal("rebooted again after the boot")
			}
		})
	}
}

// The boot time is the wall clock less the uptime, so a clock that was set
// moves it. Where the kernel names its boots, the name decides.
func TestTheBootsNameDecidesOverItsTime(t *testing.T) {
	const before, after = "5f0c9d6e-2f0e-4a57-9d0b-0f3a8a1c2b3d", "9a1b7c3e-6d2f-4c1a-8e5b-7f6d5c4b3a29"
	for _, tc := range []struct {
		name  string
		id    string
		boot  time.Duration // from the job's start
		state string
	}{
		{name: "rebooted, and the clock went back", id: after, boot: -time.Hour, state: JobSucceeded},
		{name: "the same boot, and the clock went forward", id: before, boot: time.Hour, state: JobFailed},
		{name: "a host that names no boot goes by the time", id: "", boot: time.Hour, state: JobSucceeded},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFakePatch()
			e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
			c := accountlink.CommandContext{ID: ulid(1), Kind: KindHostReboot, ServerID: vectorServerID}
			j, err := e.svc.StartJob(t.Context(), c, "rebooting", rebootResume{BootID: before})
			if err != nil {
				t.Fatal(err)
			}
			if err := j.SetResume(t.Context(), rebootResume{AskedAt: e.clock().Unix(), BootID: before}); err != nil {
				t.Fatal(err)
			}
			f2 := newFakePatch()
			f2.boot, f2.bootID = j.StartedAt.Add(tc.boot), tc.id
			e.restart(func(o *Options) { o.Patch = f2 })
			e.svc.Start(t.Context())
			end := waitJob(t, e, KindHostReboot, tc.state)
			if tc.state == JobSucceeded && string(end.Data) != fmt.Sprintf(`{"bootedAt":%d}`, f2.boot.Unix()) {
				t.Fatalf("data = %s", end.Data)
			}
			if tc.state == JobFailed && !strings.Contains(end.Error, "was asked to reboot but did not") {
				t.Fatalf("error = %q", end.Error)
			}
		})
	}
}

// A reboot in the middle of an upgrade leaves packages half installed, so it
// is refused while one runs, the hub's or a person's, and nothing is spent.
func TestARebootIsRefusedWhilePackagesAreUpgraded(t *testing.T) {
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())

	f.setPackageJob(`"Installing nginx", which ion started,`)
	res := send(t, e, ulid(1), KindHostReboot, `{"ifRequired":false}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"busy"}` || !strings.Contains(res.Error, `"Installing nginx", which ion started, is running here`) {
		t.Fatalf("while a person's package job runs = %+v (%s)", res, res.Data)
	}
	f.setPackageJob("")

	if res := send(t, e, ulid(2), KindPackagesUpgrade, `{"securityOnly":false}`); res.Status != "succeeded" {
		t.Fatalf("upgrade = %+v", res)
	}
	spent := len(f.spentBy())
	res = send(t, e, ulid(3), KindHostReboot, `{"ifRequired":false}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"busy"}` || !strings.Contains(res.Error, "packages are being upgraded here") {
		t.Fatalf("while the hub's upgrade runs = %+v (%s)", res, res.Data)
	}
	if len(f.reboots()) != 0 || len(f.spentBy()) != spent {
		t.Fatal("a refused reboot reached the host or spent the budget")
	}
	f.done <- nil
	waitJob(t, e, KindPackagesUpgrade, JobSucceeded)
	if res := send(t, e, ulid(4), KindHostReboot, `{"ifRequired":false}`); res.Status != "succeeded" || string(res.Data) != `{"job":true}` {
		t.Fatalf("after the upgrade = %+v (%s)", res, res.Data)
	}
}

// The other way round: while a reboot job runs, before the reboot is asked
// for and in the minutes the host takes to go down after, an upgrade would be
// cut off halfway, so it is refused and spends nothing.
func TestAnUpgradeIsRefusedWhileARebootIsUnderWay(t *testing.T) {
	fastReboot(t, rebootTiming{resultWait: time.Second, settle: 10 * time.Millisecond, beatWait: 50 * time.Millisecond, poll: 10 * time.Millisecond, stillUp: time.Hour})
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	e.svc.Start(t.Context())
	if res := send(t, e, ulid(1), KindHostReboot, `{"ifRequired":false}`); res.Status != "succeeded" {
		t.Fatalf("reboot = %+v", res)
	}
	waitFor(t, "the reboot", func() bool { return len(f.reboots()) == 1 })
	spent := len(f.spentBy())
	res := send(t, e, ulid(2), KindPackagesUpgrade, `{"securityOnly":false}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"busy"}` || !strings.Contains(res.Error, "a reboot of this server is under way") {
		t.Fatalf("an upgrade while the reboot runs = %+v (%s)", res, res.Data)
	}
	f.mu.Lock()
	started := len(f.started)
	f.mu.Unlock()
	if started != 0 || len(f.spentBy()) != spent {
		t.Fatal("a refused upgrade started or spent the budget")
	}
}

// The wait before the reboot is when the owner can still say no: a switch
// turned off, or an upgrade begun, before the reboot is asked for stops it.
func TestWhatChangedDuringTheWaitStopsTheReboot(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(t *testing.T, e *env, f *fakePatch)
		reason string
		errHas string
	}{
		{
			name: "the switch was turned off",
			change: func(t *testing.T, e *env, _ *fakePatch) {
				if _, err := e.svc.SetCapability(t.Context(), "reboot", false, "ion"); err != nil {
					t.Fatal(err)
				}
			},
			reason: `{"reason":"capability_off"}`, errHas: "was turned off on this server before it was asked for",
		},
		{
			name: "an upgrade began",
			change: func(_ *testing.T, _ *env, f *fakePatch) {
				f.setPackageJob(`"Upgrading packages with apt-get", which ion started,`)
			},
			reason: `{"reason":"busy"}`, errHas: `"Upgrading packages with apt-get", which ion started, is running here`,
		},
		{
			name: "the hub's jobs could not be read",
			change: func(t *testing.T, e *env, _ *fakePatch) {
				// A running upgrade whose start does not read fails every
				// look for one; it is another server's, so this server's
				// job list still reads.
				if _, err := e.svc.st.DB.Exec(`INSERT INTO hub_link_jobs(command_id, kind, server_id, state, phase, started_at, resume)
					VALUES(?, ?, 'another-server', 'running', '', 'unreadable', '')`, ulid(2), KindPackagesUpgrade); err != nil {
					t.Fatal(err)
				}
			},
			reason: ``, errHas: "whether packages are being changed could not be read, so the server stays up",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fastReboot(t, rebootTiming{resultWait: 5 * time.Second, settle: 400 * time.Millisecond, beatWait: 50 * time.Millisecond, poll: 10 * time.Millisecond, stillUp: time.Hour})
			f := newFakePatch()
			e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
			e.svc.Start(t.Context())
			if res := send(t, e, ulid(1), KindHostReboot, `{"ifRequired":false}`); res.Status != "succeeded" || string(res.Data) != `{"job":true}` {
				t.Fatalf("result = %+v (%s)", res, res.Data)
			}
			tc.change(t, e, f)
			end := waitJob(t, e, KindHostReboot, JobFailed)
			if string(end.Data) != tc.reason || !strings.Contains(end.Error, tc.errHas) {
				t.Fatalf("job = %+v (%s)", end, end.Data)
			}
			if len(f.reboots()) != 0 {
				t.Fatal("the server was rebooted all the same")
			}
		})
	}
}

func TestABootTimeThatCannotBeReadFailsTheJob(t *testing.T) {
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	c := accountlink.CommandContext{ID: ulid(1), Kind: KindHostReboot, ServerID: vectorServerID}
	if _, err := e.svc.StartJob(t.Context(), c, "rebooting", rebootResume{}); err != nil {
		t.Fatal(err)
	}
	f2 := newFakePatch()
	f2.bootErr = errors.New("no /proc/stat")
	e.restart(func(o *Options) { o.Patch = f2 })
	e.svc.Start(t.Context())
	end := waitJob(t, e, KindHostReboot, JobFailed)
	if end.Error != errRestarted+": no /proc/stat" {
		t.Fatalf("job = %+v", end)
	}
}

func TestUpgradedCountsWhatChanged(t *testing.T) {
	before := map[string]string{"a": "1", "b": "1", "c": "1"}
	for _, tc := range []struct {
		after map[string]string
		want  int
	}{
		{map[string]string{}, 3},
		{map[string]string{"a": "1", "b": "1", "c": "1"}, 0},
		{map[string]string{"a": "2", "b": "1", "x": "1"}, 2},
	} {
		if got := upgradedCount(before, tc.after); got != tc.want {
			t.Errorf("after %v = %d, want %d", tc.after, got, tc.want)
		}
	}
}

// A reboot stopped right before it asks says busy only for a package change
// that has begun; a look that failed carries no reason.
func TestARebootStoppedByAFailedLookIsNotBusy(t *testing.T) {
	refused := accountlink.RefuseWith(accountlink.ReasonBusy, "packages are being upgraded here")
	if reason, text := upgradingFailure(refused); reason != accountlink.ReasonBusy || !strings.Contains(text, "stays up") {
		t.Fatalf("a package change = %q %q", reason, text)
	}
	if reason, text := upgradingFailure(context.Canceled); reason != "" || !strings.Contains(text, "could not be read") {
		t.Fatalf("a failed look = %q %q", reason, text)
	}
}

// A busy check that could not look for the running job fails, rather than
// read that as none running and start an upgrade or a reboot beside one.
func TestABusyCheckThatCouldNotLookFails(t *testing.T) {
	f := newFakePatch()
	e, _ := newPatchEnv(t, f, accountlink.ScopeMaintain)
	p := &patch{svc: e.svc, host: f}
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	checks := map[string]func(context.Context) error{
		"busy":      func(ctx context.Context) error { return p.busy(ctx, KindPackagesUpgrade) },
		"upgrading": p.upgrading,
		"rebooting": p.rebooting,
	}
	for name, check := range checks {
		if err := check(gone); !errors.Is(err, context.Canceled) {
			t.Errorf("%s that could not look = %v", name, err)
		}
	}
}
