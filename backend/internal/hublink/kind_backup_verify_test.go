package hublink

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// backup.verify through the engine, with a host that does what it is told:
// what the hub sees of every refusal, of the job, and of a restart. What the
// host does on this server is api/hub_backup_verify_test.go.

type fakeVerifyHost struct {
	e *env

	mu      sync.Mutex
	refuse  error
	asked   []int64
	jobs    []*Job
	resumed []string
}

func (f *fakeVerifyHost) StartRestoreTest(ctx context.Context, c accountlink.CommandContext, jobID int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, jobID)
	if f.refuse != nil {
		return f.refuse
	}
	j, err := f.e.svc.StartJob(ctx, c, "restoring", map[string]int64{"runId": 11})
	if err != nil {
		return err
	}
	f.jobs = append(f.jobs, j)
	return nil
}

func (f *fakeVerifyHost) ResumeRestoreTest(ctx context.Context, j *Job) error {
	f.mu.Lock()
	f.resumed = append(f.resumed, j.ID)
	f.mu.Unlock()
	return j.Succeed(ctx, map[string]any{"state": "passed", "runId": 11, "bytes": 2048, "entries": 3})
}

func (f *fakeVerifyHost) set(err error) {
	f.mu.Lock()
	f.refuse = err
	f.mu.Unlock()
}

func (f *fakeVerifyHost) lastJob() *Job {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.jobs[len(f.jobs)-1]
}

func verifyEnv(t *testing.T, host *fakeVerifyHost) *env {
	t.Helper()
	e := newEnv(t, func(o *Options) { o.BackupVerify = host })
	host.e = e
	return e
}

func TestBackupVerifyIsOffUntilItsCapabilityIsOnAndNeedsOperate(t *testing.T) {
	host := &fakeVerifyHost{}
	e := verifyEnv(t, host)
	e.link(accountlink.ScopeOperate)
	e.svc.Start(t.Context())
	res := send(t, e, ulid(1), KindBackupVerify, `{"jobId":3}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` ||
		!strings.Contains(res.Error, `backup.verify is turned off on this server; turn on "Test that backups restore" in Settings, Hub`) {
		t.Fatalf("off = %+v (%s)", res, res.Data)
	}
	// The capability is offered because the kind names it.
	if _, err := e.svc.SetCapability(t.Context(), "backups.verify", true, "ion"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "capabilities", `["backups.verify"]`)

	// Scope is step 11, before the capability: an observe link may not ask,
	// and is told so with protocol 1's words.
	low := &fakeVerifyHost{}
	o := verifyEnv(t, low)
	o.link(accountlink.ScopeObserve)
	o.svc.Start(t.Context())
	if res := send(t, o, ulid(2), KindBackupVerify, `{"jobId":3}`); res.Status != "refused" || len(res.Data) != 0 ||
		!strings.Contains(res.Error, "needs scope operate") {
		t.Fatalf("at observe = %+v (%s)", res, res.Data)
	}
	if len(host.asked)+len(low.asked) != 0 {
		t.Fatalf("a host was asked %v %v", host.asked, low.asked)
	}
}

func TestBackupVerifyTakesExactlyAJobID(t *testing.T) {
	host := &fakeVerifyHost{}
	e := verifyEnv(t, host)
	e.link(accountlink.ScopeOperate)
	e.svc.Start(t.Context())
	if _, err := e.svc.SetCapability(t.Context(), "backups.verify", true, "ion"); err != nil {
		t.Fatal(err)
	}
	for n, args := range []string{
		`{}`, `{"jobId":"3"}`, `{"jobId":0}`, `{"jobId":-3}`,
		`{"jobId":3,"runId":4}`, `{"job":3}`, `{"jobId":true}`,
	} {
		res := send(t, e, ulid(n+1), KindBackupVerify, args)
		if res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` {
			t.Errorf("%s = %+v (%s)", args, res, res.Data)
		}
	}
	if len(host.asked) != 0 {
		t.Fatalf("the host was asked %v", host.asked)
	}
	// The largest id the rules allow reaches the host.
	host.set(accountlink.RefuseWith(accountlink.ReasonNotFound, "backup job %d does not exist", int64(1<<53-1)))
	if res := send(t, e, ulid(20), KindBackupVerify, `{"jobId":9007199254740991}`); res.Status != "refused" ||
		string(res.Data) != `{"reason":"not_found"}` || len(host.asked) != 1 || host.asked[0] != 1<<53-1 {
		t.Fatalf("2^53 - 1 = %+v (%s) asked %v", res, res.Data, host.asked)
	}
}

func TestBackupVerifyRefusalsSayWhyInAWord(t *testing.T) {
	host := &fakeVerifyHost{}
	e := verifyEnv(t, host)
	e.link(accountlink.ScopeOperate)
	e.svc.Start(t.Context())
	if _, err := e.svc.SetCapability(t.Context(), "backups.verify", true, "ion"); err != nil {
		t.Fatal(err)
	}
	for n, reason := range []string{accountlink.ReasonNotFound, accountlink.ReasonNotSupported, accountlink.ReasonBusy} {
		host.set(accountlink.RefuseWith(reason, "refused: %s", reason))
		res := send(t, e, ulid(n+1), KindBackupVerify, `{"jobId":3}`)
		if res.Status != "refused" || string(res.Data) != `{"reason":"`+reason+`"}` || res.Error != "refused: "+reason {
			t.Errorf("%s = %+v (%s)", reason, res, res.Data)
		}
	}
	rows := e.auditRows("hub.command.backup.verify")
	if len(rows) != 3 || rows[0].Success || rows[0].Actor != "hub:hub" || rows[0].Target != "job:3" {
		t.Fatalf("audit = %+v", rows)
	}
	if _, running, err := e.svc.RunningJob(t.Context(), KindBackupVerify); err != nil || running {
		t.Fatalf("a refused test left a job: %v", err)
	}
}

func TestBackupVerifyReportsItsTestAsAJob(t *testing.T) {
	host := &fakeVerifyHost{}
	e := verifyEnv(t, host)
	e.link(accountlink.ScopeOperate)
	e.svc.Start(t.Context())
	if _, err := e.svc.SetCapability(t.Context(), "backups.verify", true, "ion"); err != nil {
		t.Fatal(err)
	}
	res := send(t, e, ulid(1), KindBackupVerify, `{"jobId":3}`)
	if res.Status != "succeeded" || string(res.Data) != `{"job":true}` || res.Output != "a restore test of backup job 3 started" {
		t.Fatalf("result = %+v (%s)", res, res.Data)
	}
	started := e.clock().Unix()
	beatWith(t, e, "jobs", fmt.Sprintf(`[{"commandId":"%s","kind":"backup.verify","state":"running","startedAt":%d,"phase":"restoring"}]`, ulid(1), started))
	rows := e.auditRows("hub.command.backup.verify")
	if len(rows) != 1 || !rows[0].Success || rows[0].Actor != "hub:hub" || rows[0].Target != "job:3" {
		t.Fatalf("audit = %+v", rows)
	}

	// The job store holds one test at a time as well.
	if res := send(t, e, ulid(2), KindBackupVerify, `{"jobId":4}`); res.Status != "refused" || string(res.Data) != `{"reason":"busy"}` {
		t.Fatalf("a second while one runs = %+v (%s)", res, res.Data)
	}

	// A test that ran and did not pass is the job's success.
	j := host.lastJob()
	if err := j.Phase(t.Context(), "checking"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "jobs", fmt.Sprintf(`[{"commandId":"%s","kind":"backup.verify","state":"running","startedAt":%d,"phase":"checking"}]`, ulid(1), started))
	if err := j.Succeed(t.Context(), map[string]any{"state": "failed", "runId": 11, "bytes": 0, "entries": 0,
		"detail": "the backup artifact changed or could not be read"}); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "jobs", fmt.Sprintf(`[{"commandId":"%s","kind":"backup.verify","state":"succeeded","startedAt":%d,"finishedAt":%d,`+
		`"data":{"bytes":0,"detail":"the backup artifact changed or could not be read","entries":0,"runId":11,"state":"failed"}}]`, ulid(1), started, started))
}

func TestABackupVerifyRunningAtStartIsSettledByItsHost(t *testing.T) {
	host := &fakeVerifyHost{}
	e := verifyEnv(t, host)
	st := e.link(accountlink.ScopeOperate)
	c := accountlink.CommandContext{ID: ulid(1), Kind: KindBackupVerify, ServerID: st.ServerID}
	if _, err := e.svc.StartJob(t.Context(), c, "restoring", map[string]int64{"runId": 11}); err != nil {
		t.Fatal(err)
	}
	e.restart(func(o *Options) { o.BackupVerify = host })
	host.e = e
	e.svc.Start(t.Context())
	if len(host.resumed) != 1 || host.resumed[0] != ulid(1) {
		t.Fatalf("resumed = %v", host.resumed)
	}
	jobs, err := e.svc.jobsFor(t.Context(), st.ServerID)
	if err != nil || len(jobs) != 1 || jobs[0].State != JobSucceeded ||
		string(jobs[0].Data) != `{"bytes":2048,"entries":3,"runId":11,"state":"passed"}` {
		t.Fatalf("jobs = %+v %v", jobs, err)
	}
}

// Without backups there is no host, and no kind: the hub is told it is not
// one this dashboard runs, and no capability is offered for it.
func TestNoBackupVerifyWithoutAHost(t *testing.T) {
	e := newEnv(t)
	if len(backupVerifyKinds(nil)) != 0 {
		t.Fatal("a kind with no host")
	}
	if e.svc.engine.HasKind(KindBackupVerify) {
		t.Fatal("the engine runs backup.verify with no host")
	}
	if _, err := e.svc.SetCapability(t.Context(), "backups.verify", true, "ion"); err == nil {
		t.Fatal("backups.verify was offered with no kind")
	}
}

// The signed vector of 7.9.4 is taken as it is by a dashboard that runs the
// kind: the hub's signature over the canonical arguments, at operate.
func TestTheBackupVerifyVectorRunsWhereTheKindIsRegistered(t *testing.T) {
	sigs := loadP2Vectors(t).Protocol2.CommandSignatures
	found := -1
	for i, c := range sigs {
		if c.Kind == KindBackupVerify && c.Scope == "operate" {
			found = i
		}
	}
	if found < 0 {
		t.Fatal("no backup.verify vector at operate")
	}
	vec := sigs[found]
	host := &fakeVerifyHost{}
	e := verifyEnv(t, host)
	e.link(accountlink.ScopeOperate)
	e.svc.Start(t.Context())
	if _, err := e.svc.SetCapability(t.Context(), "backups.verify", true, "ion"); err != nil {
		t.Fatal(err)
	}
	host.set(accountlink.RefuseWith(accountlink.ReasonBusy, "a restore test is already running here"))
	e.hub.queueCommands(accountlink.Command{
		ID: vec.CommandID, Kind: vec.Kind, Args: []byte(vec.Args), IssuedBy: "owner", IssuedAt: vec.ExpiresAt - 600,
		ExpiresAt: vec.ExpiresAt, Kid: vec.Kid, Signature: vec.Signature,
	})
	waitFor(t, "the result of "+vec.CommandID, func() bool { _, ok := e.hub.result(vec.CommandID); return ok })
	res, _ := e.hub.result(vec.CommandID)
	if res.Status != "refused" || string(res.Data) != `{"reason":"busy"}` || len(host.asked) != 1 || host.asked[0] != 12 {
		t.Fatalf("vector = %+v (%s), asked %v", res, res.Data, host.asked)
	}
}
