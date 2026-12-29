package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/go-chi/chi/v5"
)

const vmInstallBase = "/api/v1/vms/"

// The actual router must reject these requests before it asks anything
// about the host. The success paths below use a synthetic host instead.
func TestVMInstallRequiresAdminSessionAndCSRF(t *testing.T) {
	admin, s := newClient(t)
	limited := &client{t: t, h: admin.h, cookie: signInAs(t, s, "vm-operator", auth.RoleLimited)}
	reader := &client{t: t, h: admin.h, cookie: signInAs(t, s, "vm-reader", auth.RoleReadOnly)}
	token := &client{t: t, h: admin.h}
	for _, tc := range []struct {
		client  *client
		headers map[string]string
		status  int
		code    string
	}{
		{reader, nil, 403, "forbidden"},
		{limited, nil, 403, "forbidden"},
		{token, map[string]string{"Authorization": "Bearer " + apiTokenFor(t, s, "tester")}, 403, "session_required"},
		{admin, map[string]string{httpx.CSRFHeader: ""}, 403, "csrf_required"},
		{admin, nil, 400, "bad_request"},
	} {
		w := tc.client.do(http.MethodPost, vmInstallBase+"libvirt/install", "{}", tc.headers)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.code) {
			t.Errorf("want %d %s, got %d %s", tc.status, tc.code, w.Code, w.Body)
		}
	}
	if len(s.modules.jobs.List()) != 0 || auditCount(t, s, "path=? AND success=0", vmInstallBase+"libvirt/install") != 5 {
		t.Fatal("a refused installation started or escaped the audit trail")
	}
}

func vmInstallerRouter(i vmInstaller) http.Handler {
	r := chi.NewRouter()
	r.Use(i.s.Authn.Authenticate, httpx.AuditMutations(i.s.Audit), httpx.RequireCSRF)
	r.Route("/api/v1/vms", func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapRead))
		i.mount(r)
	})
	return r
}

func readVMSetup(t *testing.T, c *client, provider string) VMSetup {
	t.Helper()
	w := c.do(http.MethodGet, vmInstallBase+provider+"/setup", "", nil)
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "first-boot") ||
		strings.Contains(w.Body.String(), "sha256") || strings.Contains(w.Body.String(), "--apply=") || strings.Contains(w.Body.String(), "import apt") {
		t.Fatalf("setup = %d %s", w.Code, w.Body)
	}
	var result VMSetup
	decodeJSON(t, w.Body.Bytes(), &result)
	return result
}

func TestVMInstallRejectsUnexpectedInputAndStalePlans(t *testing.T) {
	s := testServer(t)
	h := vmTestHost()
	i := vmTestInstaller(s, h)
	i.inspect = func(string) (vmInstallHost, error) { return h, nil }
	c := &client{t: t, h: vmInstallerRouter(i), cookie: signIn(t, s)}
	offer := readVMSetup(t, c, "incus")
	if !offer.CanInstall || offer.Plan == "" {
		t.Fatal(offer)
	}
	body := fmt.Sprintf(`{"plan":%q}`, offer.Plan)
	for _, tc := range []struct {
		path, body, code string
		want             int
	}{
		{"unknown/install", body, "not_found", 404},
		{"proxmox/install", body, "vm_install_unavailable", 409},
		{"multipass/install", body, "vm_install_unavailable", 409},
		{"lxd/install", body, "vm_setup_changed", 409},
		{"incus/install", `{"plan":"different"}`, "vm_setup_changed", 409},
		{"incus/install", `{"plan":""}`, "bad_request", 400},
		{"incus/install", `null`, "bad_request", 400},
		{"incus/install", `{"plan":{}}`, "bad_request", 400},
		{"incus/install", strings.Replace(body, "plan", "Plan", 1), "bad_request", 400},
		{"incus/install", `{"plan":"stale",` + body[1:], "bad_request", 400},
		{"incus/install", body + ` {}`, "bad_request", 400},
		{"incus/install?command=ignored", body, "bad_request", 400},
	} {
		w := c.do(http.MethodPost, vmInstallBase+tc.path, tc.body, nil)
		if w.Code != tc.want || !strings.Contains(w.Body.String(), tc.code) {
			t.Errorf("%s with %s = %d %s", tc.path, tc.body, w.Code, w.Body)
		}
	}
	for _, field := range []string{"packages", "package", "additions", "version", "action", "url", "path", "command", "args", "env", "provider", "manager"} {
		req := fmt.Sprintf(`{"plan":%q,%q:"untrusted"}`, offer.Plan, field)
		if w := c.do(http.MethodPost, vmInstallBase+"incus/install", req, nil); w.Code != http.StatusBadRequest {
			t.Errorf("unexpected %s field = %d %s", field, w.Code, w.Body)
		}
	}
	h.BootID = "new-boot"
	if w := c.do(http.MethodPost, vmInstallBase+"incus/install", body, nil); w.Code != 409 || !strings.Contains(w.Body.String(), "vm_setup_changed") {
		t.Errorf("changed host = %d %s", w.Code, w.Body)
	}
	h.Tool = true
	if w := c.do(http.MethodPost, vmInstallBase+"incus/install", body, nil); w.Code != 409 || !strings.Contains(w.Body.String(), "vm_install_unavailable") {
		t.Errorf("already installed = %d %s", w.Code, w.Body)
	}
	if len(s.modules.jobs.List()) != 0 || auditCount(t, s, "action='vm.install' AND detail LIKE ?", "%"+offer.Plan+"%") != 0 {
		t.Fatal("refused plan was executed or copied to the audit log")
	}
}

func TestVMInstallIsExclusiveAuditedAndVisibleToHub(t *testing.T) {
	s := testServer(t)
	i := vmTestInstaller(s, vmTestHost())
	started := make(chan vmInstallPlan, 1)
	release := make(chan struct{})
	defer close(release)
	i.run = func(ctx context.Context, out jobs.Emitter, p vmInstallPlan) error {
		started <- p
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-release:
			return nil
		}
	}
	router := vmInstallerRouter(i)
	admin := &client{t: t, h: router, cookie: signIn(t, s)}
	reader := &client{t: t, h: router, cookie: signInAs(t, s, "vm-reader", auth.RoleReadOnly)}
	offer := readVMSetup(t, reader, "lxd")
	if !offer.CanInstall || offer.Method != "snap" || offer.Command != "/usr/bin/snap install lxd" {
		t.Fatalf("reader got %+v", offer)
	}
	body := fmt.Sprintf(`{"plan":%q}`, offer.Plan)
	w := admin.do(http.MethodPost, vmInstallBase+"lxd/install", body, nil)
	if w.Code != http.StatusAccepted {
		t.Fatalf("install = %d %s", w.Code, w.Body)
	}
	var job jobs.Job
	decodeJSON(t, w.Body.Bytes(), &job)
	if job.Kind != "packages.install" || job.Target != "lxd" || job.StartedBy != "tester" || job.Title != "Installing LXD" ||
		job.Status != jobs.StatusRunning || job.Capability != auth.CapSystemAdmin {
		t.Fatalf("job = %+v", job)
	}
	select {
	case p := <-started:
		if p.Plan != offer.Plan || strings.Join(p.argv, " ") != offer.Command {
			t.Fatalf("ran %+v for %+v", p, offer)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("installer did not start")
	}
	if _, running := (&hubPatch{jobs: s.modules.jobs}).PackageJobRunning(t.Context()); !running {
		t.Fatal("hub cannot see package job")
	}
	if w := admin.do(http.MethodPost, vmInstallBase+"lxd/install", body, nil); w.Code != 409 || !strings.Contains(w.Body.String(), "vm_busy") {
		t.Fatalf("duplicate install = %d %s", w.Code, w.Body)
	}
	release <- struct{}{}
	if final := waitForJob(t, s, job.ID); final.Status != jobs.StatusSucceeded {
		t.Fatalf("final = %+v", final)
	}
	for _, action := range []string{"vm.install", "vm.install.result"} {
		if n := auditCount(t, s, "action=? AND username='tester' AND target='lxd' AND success=1 AND detail LIKE ?", action, "%"+job.ID+"%"); n != 1 {
			t.Errorf("%s entries = %d", action, n)
		}
	}
}

func TestVMInstallAdoptionRecordsOneTrustedResult(t *testing.T) {
	// An earlier boot exercises the real adoption path without asking a
	// host service manager about any unit.
	if boot, err := os.ReadFile("/proc/sys/kernel/random/boot_id"); err != nil || strings.TrimSpace(string(boot)) == "" {
		t.Skip("a kernel boot ID is required for the synthetic reboot")
	}
	s := testServer(t)
	job := jobs.Job{ID: "0ccf170a481729bd", Kind: "packages.install", Target: "libvirt", StartedBy: "forged",
		Capability: auth.CapSystemAdmin, StartedAt: time.Now().UTC(), Status: jobs.StatusRunning}
	accepted := audit.Entry{
		UserID: 43, Username: "operator", Role: "admin", IP: "192.0.2.13", Actor: "hub-session", SessionID: "fixture-session", HubUser: "fixture-user",
		Action: "vm.install", Target: job.Target, Method: http.MethodPost, Path: vmInstallBase + "libvirt/install",
		Status: http.StatusAccepted, Success: true, Detail: audit.Detail(map[string]string{"jobId": job.ID}),
	}
	raw, err := json.Marshal(map[string]any{
		"job": job, "recorder": "vm.install", "shown": []string{"private-command-text"},
		"deadline": time.Now().Add(time.Hour), "bootId": "synthetic-earlier-boot",
	})
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(s.Cfg.DataDir, "jobs")
	path := filepath.Join(dir, job.ID+".json")
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	// Exercise the original request's recorder before the response middleware
	// has written the acceptance, with the real detached job cleanup wrapper.
	if _, err := s.Store.DB.ExecContext(t.Context(), `
		CREATE TRIGGER block_vm_result BEFORE INSERT ON audit_log WHEN NEW.action = 'vm.install.result'
		BEGIN SELECT RAISE(ABORT, 'temporary result write failure'); END`); err != nil {
		t.Fatal(err)
	}
	before := jobs.New(s.Log)
	t.Cleanup(before.Shutdown)
	if err := before.Detach(dir); err != nil {
		t.Fatal(err)
	}
	before.AdoptWithRecorder(s.modules.updates.BeginMutation, func(string, jobs.Job) jobs.Recorder {
		return s.vmInstallRecorder(&accepted)
	})
	waitForJob(t, &Server{modules: moduleSet{jobs: before}}, job.ID)
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("failed audit write lost the recovery record: %v", err)
	}
	if n := auditCount(t, s, "action = 'vm.install.result'"); n != 0 {
		t.Fatalf("failed audit write left %d results", n)
	}
	s.Audit.Record(t.Context(), accepted)
	if _, err := s.Store.DB.ExecContext(t.Context(), "DROP TRIGGER block_vm_result"); err != nil {
		t.Fatal(err)
	}
	s.modules.jobs.AdoptWithRecorder(s.modules.updates.BeginMutation, s.adoptVMInstallRecorder)
	final := waitForJob(t, s, job.ID)
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected recovery record after a committed result: %v", err)
	}
	if final.Status != jobs.StatusFailed || !strings.Contains(final.Error, "server restarted") {
		t.Fatalf("adopted job did not record the reboot: %+v", final)
	}
	got := lastAudit(t, s, "vm.install.result")
	if got.Success || got.Status != http.StatusConflict || got.Target != accepted.Target || got.Method != accepted.Method || got.Path != accepted.Path ||
		got.UserID != accepted.UserID || got.Username != accepted.Username || got.Role != accepted.Role || got.IP != accepted.IP ||
		got.Actor != accepted.Actor || got.SessionID != accepted.SessionID || got.HubUser != accepted.HubUser ||
		got.Detail != audit.Detail(map[string]string{"jobId": job.ID, "status": "failed"}) {
		t.Fatalf("wrong adopted outcome or attribution: %+v", got)
	}
	// Replaying the same record, changing the target, or inventing a job
	// with no trusted acceptance must never create another result.
	record := s.adoptVMInstallRecorder("vm.install", final)
	final.Status = jobs.StatusSucceeded
	moved, invented, refused := final, final, final
	moved.Target, invented.ID, refused.ID = "lxd", "unaccepted", "refused"
	accepted.Status, accepted.Success = http.StatusConflict, false
	accepted.Detail = audit.Detail(map[string]string{"jobId": refused.ID})
	s.Audit.Record(t.Context(), accepted)
	for _, attempt := range []jobs.Job{final, moved, invented, refused} {
		if err := record(attempt, []jobs.Line{{Text: "private-output"}}); err != nil {
			t.Fatal(err)
		}
	}
	if n := auditCount(t, s, "action = 'vm.install.result'"); n != 1 {
		t.Fatalf("got %d results for one adopted installer", n)
	}
	if s.adoptVMInstallRecorder("other", job) != nil {
		t.Fatal("unrecognized marker restored an installer recorder")
	}
	job.Kind = "updates.apply"
	if s.adoptVMInstallRecorder("vm.install", job) != nil {
		t.Fatal("a different class of job received an installer recorder")
	}
}

func TestVMInstallRefusesPendingHubReboot(t *testing.T) {
	s, _, admin := hubServer(t, false)
	i := vmTestInstaller(s, vmTestHost())
	admin.h = vmInstallerRouter(i)
	offer := readVMSetup(t, admin, "incus")
	command := accountlink.CommandContext{ID: "01JB0000000000000000000077", Kind: hublink.KindHostReboot, ServerID: "server-1"}
	reboot, err := s.modules.hubLink.StartJob(t.Context(), command, "rebooting", nil)
	if err != nil {
		t.Fatal(err)
	}
	blocked := readVMSetup(t, admin, "incus")
	if blocked.CanInstall || blocked.Plan != "" || !strings.Contains(blocked.Reason, "reboot") {
		t.Fatalf("plan during reboot = %+v", blocked)
	}
	w := admin.do(http.MethodPost, vmInstallBase+"incus/install", fmt.Sprintf(`{"plan":%q}`, offer.Plan), nil)
	if w.Code != 409 || !strings.Contains(w.Body.String(), "hub_reboot_pending") || len(s.modules.jobs.List()) != 0 {
		t.Fatalf("install during reboot = %d %s", w.Code, w.Body)
	}
	if err := reboot.Fail(t.Context(), "", "cancelled by test"); err != nil {
		t.Fatal(err)
	}
}

func TestVMInstallRechecksAfterReservation(t *testing.T) {
	s := testServer(t)
	i := vmTestInstaller(s, vmTestHost())
	var reads, writes atomic.Int32
	i.inspect = func(string) (vmInstallHost, error) {
		h := vmTestHost()
		h.Tool = reads.Add(1) >= 3
		return h, nil
	}
	i.run = func(context.Context, jobs.Emitter, vmInstallPlan) error {
		writes.Add(1)
		return nil
	}
	c := &client{t: t, h: vmInstallerRouter(i), cookie: signIn(t, s)}
	offer := readVMSetup(t, c, "libvirt")
	w := c.do(http.MethodPost, vmInstallBase+"libvirt/install", fmt.Sprintf(`{"plan":%q}`, offer.Plan), nil)
	if w.Code != http.StatusAccepted {
		t.Fatalf("install = %d %s", w.Code, w.Body)
	}
	var job jobs.Job
	decodeJSON(t, w.Body.Bytes(), &job)
	if final := waitForJob(t, s, job.ID); final.Status != jobs.StatusFailed || writes.Load() != 0 {
		t.Fatalf("host changed after review, executed %d times: %+v", writes.Load(), final)
	}
	if auditCount(t, s, "action='vm.install.result' AND target='libvirt' AND success=0") != 1 {
		t.Fatal("missing failure audit")
	}
}

type vmDetachedRecorder struct {
	jobs.Emitter
	shown, argv []string
	status      string
	code        int
}

func (d *vmDetachedRecorder) Status(format string, args ...any) {
	d.status = fmt.Sprintf(format, args...)
}

func (d *vmDetachedRecorder) RunDetached(_ context.Context, env, shown []string, name string, args ...string) (int, error) {
	if len(env) != 0 {
		return -1, errors.New("unexpected inherited environment")
	}
	d.shown, d.argv = shown, append([]string{name}, args...)
	return d.code, nil
}

func TestVMInstallRunsOnlyReviewedDetachedArgv(t *testing.T) {
	i := vmTestInstaller(&Server{}, vmTestHost())
	for _, provider := range []string{"libvirt", "incus", "lxd"} {
		p, err := i.plan(t.Context(), provider)
		if err != nil || !p.CanInstall {
			t.Fatal(p, err)
		}
		d := &vmDetachedRecorder{}
		if err := runVMInstall(t.Context(), d, p); err != nil {
			t.Fatal(err)
		}
		want := append([]string{"/usr/bin/env", "-i"}, p.env...)
		want = append(want, p.argv...)
		if !slices.Equal(d.argv, want) || strings.Join(d.shown, " ") != p.Command {
			t.Errorf("shown %v, executed %v", d.shown, d.argv)
		}
		if p.Method == "apt" && (!strings.Contains(d.status, "manual equivalent") || slices.Contains(d.argv, "/usr/bin/apt-get")) {
			t.Errorf("unverified manual command used for automatic install: %s", d.status)
		}
		d.code = 17
		var exit *jobs.ExitError
		if err := runVMInstall(t.Context(), d, p); !errors.As(err, &exit) || exit.Code != 17 {
			t.Fatalf("non-zero exit = %v", err)
		}
	}
}

func TestVMInstallRefusesPackageJobStartedDuringReview(t *testing.T) {
	s := testServer(t)
	cookie := signIn(t, s)
	for _, kind := range append(slices.Clone(packageJobKinds), "packages.refresh") {
		t.Run(kind, func(t *testing.T) {
			i := vmTestInstaller(s, vmTestHost())
			release := make(chan struct{})
			defer close(release)
			var competing jobs.Job
			probe := i.probe
			var calls atomic.Int32
			i.probe = func(ctx context.Context, name string, args ...string) (string, error) {
				if calls.Add(1) == 2 {
					// The synchronous review is in flight, after any possible
					// initial check of the list. The reservation must catch it.
					var started bool
					competing, started = s.modules.jobs.StartExclusive(kind, jobs.Spec{Kind: kind}, func(ctx context.Context, _ jobs.Emitter) error {
						select {
						case <-release:
							return nil
						case <-ctx.Done():
							return ctx.Err()
						}
					})
					if !started {
						t.Fatal("could not start competing job")
					}
				}
				return probe(ctx, name, args...)
			}
			c := &client{t: t, h: vmInstallerRouter(i), cookie: cookie}
			offer := readVMSetup(t, c, "incus")
			body := fmt.Sprintf(`{"plan":%q}`, offer.Plan)
			w := c.do(http.MethodPost, vmInstallBase+"incus/install", body, nil)
			if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "vm_busy") || calls.Load() != 2 {
				t.Fatalf("installation during %s = %d %s", kind, w.Code, w.Body)
			}
			release <- struct{}{}
			if job := waitForJob(t, s, competing.ID); job.Status != jobs.StatusSucceeded {
				t.Fatalf("competing job was changed: %+v", job)
			}
		})
	}
}
