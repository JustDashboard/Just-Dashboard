package api

import (
	"context"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"log/slog"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostpower"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/updates"
)

// The host of packages.upgrade and host.reboot over stand-ins for the
// Packages page's service and the machine: nothing here upgrades or reboots.

type fakePower struct {
	supported error
	rebooted  int
	boot      time.Time
	bootID    string
}

func (p *fakePower) Supported(context.Context) error { return p.supported }
func (p *fakePower) Reboot(context.Context) error    { p.rebooted++; return nil }
func (p *fakePower) BootTime() (time.Time, error)    { return p.boot, nil }
func (p *fakePower) BootID() string                  { return p.bootID }

func aptReport() *updates.Report {
	return &updates.Report{
		Available: true, Manager: "apt", SecurityFiltering: true, RebootRequired: true,
		Packages: []updates.Package{
			{Name: "openssl", Current: "3.0.13-1", Candidate: "3.0.13-2", Security: true},
			{Name: "curl", Current: "8.5.0-2", Candidate: "8.5.0-3"},
		},
	}
}

func newHubPatch(t *testing.T, rep func() (*updates.Report, error), run jobs.Runner) (*hubPatch, *jobs.Manager, *fakePower) {
	t.Helper()
	m := jobs.New(slog.New(slog.DiscardHandler))
	pw := &fakePower{}
	return &hubPatch{
		spend: func(string) error { return nil },
		check: func(context.Context) (*updates.Report, error) { return rep() },
		command: func(_ context.Context, securityOnly bool) (string, []string, []string, error) {
			if securityOnly {
				return "apt-get", []string{"install", "openssl=3.0.13-2"}, nil, nil
			}
			return "apt-get", []string{"upgrade"}, nil, nil
		},
		jobs: m, run: func(string, []string, []string) jobs.Runner { return run }, waitEvery: 5 * time.Millisecond,
		power: pw, rebootRequired: func(context.Context) bool { return true },
	}, m, pw
}

func TestHubPatchPlansWhatThePackagesPageWouldUpgrade(t *testing.T) {
	h, _, _ := newHubPatch(t, func() (*updates.Report, error) { return aptReport(), nil }, nil)
	all, err := h.PlanUpgrade(t.Context(), false)
	if err != nil || len(all.Before) != 2 || all.Name != "apt-get" || strings.Join(all.Args, " ") != "upgrade" {
		t.Fatalf("every package = %+v %v", all, err)
	}
	sec, err := h.PlanUpgrade(t.Context(), true)
	if err != nil || len(sec.Before) != 1 || sec.Before["openssl"] != "3.0.13-1" || !sec.SecurityOnly {
		t.Fatalf("security only = %+v %v", sec, err)
	}
}

func TestHubPatchRefusesWithTheProtocolsWords(t *testing.T) {
	cases := []struct {
		name string
		rep  func() (*updates.Report, error)
		sec  bool
		want string
	}{
		{"no package manager", func() (*updates.Report, error) { return &updates.Report{}, updates.ErrNotSupported }, false, accountlink.ReasonNotSupported},
		{"security on apk", func() (*updates.Report, error) {
			return &updates.Report{Available: true, Manager: "apk"}, nil
		}, true, accountlink.ReasonNotSupported},
	}
	for _, tc := range cases {
		h, _, _ := newHubPatch(t, tc.rep, nil)
		_, err := h.PlanUpgrade(t.Context(), tc.sec)
		if accountlink.ReasonOf(err) != tc.want {
			t.Errorf("%s = %v (%q)", tc.name, err, accountlink.ReasonOf(err))
		}
	}
	// apk upgrades every package; only security-only is refused.
	h, _, _ := newHubPatch(t, cases[1].rep, nil)
	if _, err := h.PlanUpgrade(t.Context(), false); err != nil {
		t.Fatalf("every package on apk = %v", err)
	}
	// A listing that failed is a failure with no word.
	h, _, _ = newHubPatch(t, func() (*updates.Report, error) {
		return &updates.Report{Available: true, Error: "E: Could not get lock"}, nil
	}, nil)
	if _, err := h.PlanUpgrade(t.Context(), false); err == nil || accountlink.ReasonOf(err) != "" {
		t.Fatalf("failed listing = %v", err)
	}
}

func TestHubPatchIsBusyWhileAPersonsUpgradeRuns(t *testing.T) {
	release := make(chan struct{})
	h, m, _ := newHubPatch(t, func() (*updates.Report, error) { return aptReport(), nil }, nil)
	spec := packageUpgradeSpec("apt-get", false)
	spec.StartedBy = "ion"
	m.Start(spec, func(context.Context, jobs.Emitter) error { <-release; return nil })
	_, err := h.PlanUpgrade(t.Context(), false)
	if accountlink.ReasonOf(err) != accountlink.ReasonBusy || !strings.Contains(err.Error(), `"Upgrading packages with apt-get", which ion started, is already running here`) {
		t.Fatalf("while ion's runs = %v", err)
	}
	if what, running := h.PackageJobRunning(t.Context()); !running || what != `"Upgrading packages with apt-get", which ion started,` {
		t.Fatalf("running = %q %v", what, running)
	}
	// A listing that fails while one runs is busy too, the answer 7.9.1
	// puts before a listing that could not be read.
	h.check = func(context.Context) (*updates.Report, error) { return nil, errors.New("could not get lock") }
	if _, err := h.PlanUpgrade(t.Context(), false); accountlink.ReasonOf(err) != accountlink.ReasonBusy {
		t.Fatalf("a failed listing while ion's runs = %v", err)
	}
	close(release)
	waitUntil := time.Now().Add(5 * time.Second)
	for time.Now().Before(waitUntil) {
		if _, running := h.PackageJobRunning(t.Context()); !running {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if _, err := h.PlanUpgrade(t.Context(), false); err == nil || accountlink.ReasonOf(err) != "" {
		t.Fatalf("a failed listing with none running = %v", err)
	}
}

// An install or a removal a person started changes packages as an upgrade
// does: a reboot in its middle leaves them half installed, and an upgrade
// beside it fights it for the package manager's lock. A refresh holds off
// the upgrade too, but is safe for a reboot to interrupt.
func TestHubPatchIsBusyWhileAPersonChangesPackages(t *testing.T) {
	for _, kind := range []string{"packages.install", "packages.remove", "certbot.install"} {
		release := make(chan struct{})
		h, m, _ := newHubPatch(t, func() (*updates.Report, error) { return aptReport(), nil }, nil)
		j := m.Start(jobs.Spec{Kind: kind, Title: "Installing nginx", StartedBy: "ion"},
			func(context.Context, jobs.Emitter) error { <-release; return nil })
		what, running := h.PackageJobRunning(t.Context())
		if !running || what != `"Installing nginx", which ion started,` {
			t.Errorf("%s: running = %q %v", kind, what, running)
		}
		if _, err := h.PlanUpgrade(t.Context(), false); accountlink.ReasonOf(err) != accountlink.ReasonBusy {
			t.Errorf("%s: an upgrade beside it = %v", kind, err)
		}
		close(release)
		waitUntil := time.Now().Add(5 * time.Second)
		for time.Now().Before(waitUntil) {
			if got, _, _ := m.Get(j.ID); got.Status != jobs.StatusRunning {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	release := make(chan struct{})
	defer close(release)
	h, m, _ := newHubPatch(t, func() (*updates.Report, error) { return aptReport(), nil }, nil)
	m.Start(jobs.Spec{Kind: "packages.refresh", Title: "Refreshing the package index with apt-get", StartedBy: "ion"},
		func(context.Context, jobs.Emitter) error { <-release; return nil })
	if what, running := h.PackageJobRunning(t.Context()); running {
		t.Fatalf("an index refresh counted as a package job: %q", what)
	}
	if _, err := h.PlanUpgrade(t.Context(), false); accountlink.ReasonOf(err) != accountlink.ReasonBusy {
		t.Fatalf("upgrade during an index refresh = %v", err)
	}
}

// The hub planned with a free package manager. A provider can have taken it
// before the link has finished its other checks.
func TestHubPatchRefusesAProviderInstallThatWonAfterPlanning(t *testing.T) {
	h, m, _ := newHubPatch(t, func() (*updates.Report, error) { return aptReport(), nil }, nil)
	plan, err := h.PlanUpgrade(t.Context(), false)
	if err != nil {
		t.Fatal(err)
	}
	release := make(chan struct{})
	defer close(release)
	m.StartExclusive("packages.", jobs.Spec{Kind: "packages.install", Title: "Installing LXD", StartedBy: "ion"},
		func(context.Context, jobs.Emitter) error { <-release; return nil })
	err = h.StartUpgrade(plan, "hub:hub", func(string) error {
		t.Error("a busy upgrade reached the budget and hub job")
		return nil
	})
	if accountlink.ReasonOf(err) != accountlink.ReasonBusy || !strings.Contains(err.Error(), "Installing LXD") || len(m.List()) != 1 {
		t.Fatalf("upgrade after a provider took the package manager = %v, jobs = %+v", err, m.List())
	}
}

// The hub's upgrade is the Packages page's job, started by the hub.
func TestHubPatchStartsThePackagesPagesJobAndWaitsForIt(t *testing.T) {
	finish := make(chan error, 1)
	h, m, _ := newHubPatch(t, func() (*updates.Report, error) { return aptReport(), nil },
		func(context.Context, jobs.Emitter) error { return <-finish })
	plan, err := h.PlanUpgrade(t.Context(), true)
	if err != nil {
		t.Fatal(err)
	}
	var id string
	admit := func(jobID string) error { id = jobID; return nil }
	if err := h.StartUpgrade(plan, "hub:hub", admit); err != nil {
		t.Fatal(err)
	}
	j, _, ok := m.Get(id)
	if !ok || j.Kind != "updates.apply" || j.StartedBy != "hub:hub" || j.Title != "Installing security updates with apt-get" ||
		j.Capability != packageUpgradeSpec("apt-get", true).Capability {
		t.Fatalf("job = %+v", j)
	}
	if got, started := m.StartExclusive("packages.", jobs.Spec{Kind: "packages.install"},
		func(context.Context, jobs.Emitter) error { return nil }); started || got.ID != id {
		t.Fatalf("provider install passed the hub's upgrade: %+v", got)
	}
	finish <- nil
	if err := h.WaitUpgrade(t.Context(), id); err != nil {
		t.Fatalf("wait = %v", err)
	}

	if err := h.StartUpgrade(plan, "hub:hub", admit); err != nil {
		t.Fatal(err)
	}
	finish <- errors.New("apt-get exited 100")
	if err := h.WaitUpgrade(t.Context(), id); err == nil || err.Error() != "apt-get exited 100" {
		t.Fatalf("failed wait = %v", err)
	}
	if err := h.WaitUpgrade(t.Context(), "nothing"); !errors.Is(err, hublink.ErrUpgradeGone) {
		t.Fatalf("no such job = %v", err)
	}
	pending, reboot, err := h.Pending(t.Context())
	if err != nil || !reboot || pending["curl"] != "8.5.0-2" || len(pending) != 2 {
		t.Fatalf("pending = %v %v %v", pending, reboot, err)
	}
}

func TestHubPatchRebootIsHostpowers(t *testing.T) {
	h, _, pw := newHubPatch(t, func() (*updates.Report, error) { return aptReport(), nil }, nil)
	if err := h.RebootSupported(t.Context()); err != nil {
		t.Fatal(err)
	}
	pw.supported = errors.Join(hostpower.ErrNotSupported, errors.New("systemd is not its service manager"))
	if err := h.RebootSupported(t.Context()); accountlink.ReasonOf(err) != accountlink.ReasonNotSupported {
		t.Fatalf("unsupported = %v", err)
	}
	if need, err := h.RebootRequired(t.Context()); !need || err != nil {
		t.Fatalf("required = %v %v", need, err)
	}
	pw.boot, pw.bootID = time.Unix(1764850000, 0), "5f0c9d6e-2f0e-4a57-9d0b-0f3a8a1c2b3d"
	if got, _ := h.BootTime(); !got.Equal(pw.boot) || h.BootID() != pw.bootID {
		t.Fatalf("boot = %v %q", got, h.BootID())
	}
	if err := h.Reboot(t.Context()); err != nil || pw.rebooted != 1 {
		t.Fatalf("reboot = %v, asked %d", err, pw.rebooted)
	}
}

func TestHubPatchSpendsUnderTheHubsActor(t *testing.T) {
	h, _, _ := newHubPatch(t, func() (*updates.Report, error) { return aptReport(), nil }, nil)
	var by string
	h.spend = func(actor string) error { by = actor; return errors.New("too many destructive actions") }
	err := h.Spend(accountlink.CommandContext{Actor: "hub:hub"})
	if by != "hub:hub" || accountlink.ReasonOf(err) != accountlink.ReasonBudget {
		t.Fatalf("spent by %q: %v", by, err)
	}
}

// A person's package change while a hub's reboot job runs is cut off halfway by
// the shutdown, the other half of host.reboot's busy: it is refused with a word
// that names the reboot, and allowed again once the job has ended.
func TestAPersonsPackageChangeWaitsForAHubsReboot(t *testing.T) {
	s, _, _ := hubServer(t, false)
	if err := s.refuseWhileHubReboots(t.Context()); err != nil {
		t.Fatalf("with no reboot = %v", err)
	}
	c := accountlink.CommandContext{ID: "01JB0000000000000000000077", Kind: hublink.KindHostReboot, ServerID: "server-1"}
	j, err := s.modules.hubLink.StartJob(t.Context(), c, "rebooting", nil)
	if err != nil {
		t.Fatal(err)
	}
	err = s.refuseWhileHubReboots(t.Context())
	var api *httpx.APIError
	if !errors.As(err, &api) || api.Status != http.StatusConflict || api.Code != "hub_reboot_pending" ||
		!strings.Contains(api.Message, "Just Hub asked at") || !strings.Contains(api.Message, "to reboot") {
		t.Fatalf("while the hub's reboot runs = %#v", err)
	}
	if err := j.Fail(t.Context(), "", "the server stays up"); err != nil {
		t.Fatal(err)
	}
	if err := s.refuseWhileHubReboots(t.Context()); err != nil {
		t.Fatalf("after the reboot job ended = %v", err)
	}
	// No hub link at all refuses nothing.
	s.modules.hubLink = nil
	if err := s.refuseWhileHubReboots(t.Context()); err != nil {
		t.Fatalf("without a hub link = %v", err)
	}
}

// A look at the hub's jobs that fails refuses the package change, rather
// than let it start under a reboot it could not see.
func TestAPackageChangeIsRefusedWhenTheHubsJobsCannotBeRead(t *testing.T) {
	s, _, _ := hubServer(t, false)
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	if err := s.refuseWhileHubReboots(gone); !errors.Is(err, context.Canceled) {
		t.Fatalf("with the jobs unreadable = %v", err)
	}
}

// Calling the handlers would run the host's package manager if the refusal
// were missing, so the wiring is read from the source. Every function of the
// package that builds a package manager command (updates' UpgradeCommand,
// InstallCommand or RemoveCommand) must first ask, as a statement of its own
// whose refusal is returned, before the statement that builds it: a call
// after the job started, in a closure or merely named would not stop it. The
// four known handlers must be among them, so the scan cannot pass by finding
// nothing.
func TestEveryPackageJobHandlerAsksAboutAHubsReboot(t *testing.T) {
	builders := map[string]bool{"UpgradeCommand": true, "InstallCommand": true, "RemoveCommand": true}
	isCallTo := func(n ast.Node, names func(string) bool) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return false
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		return ok && names(sel.Sel.Name)
	}
	contains := func(n ast.Node, names func(string) bool) bool {
		hit := false
		ast.Inspect(n, func(m ast.Node) bool {
			if !hit && isCallTo(m, names) {
				hit = true
			}
			return !hit
		})
		return hit
	}
	asks := func(stmt ast.Stmt) bool {
		ifs, ok := stmt.(*ast.IfStmt)
		if !ok || ifs.Init == nil {
			return false
		}
		init, ok := ifs.Init.(*ast.AssignStmt)
		if !ok || len(init.Lhs) != 1 || len(init.Rhs) != 1 ||
			!isCallTo(init.Rhs[0], func(n string) bool { return n == "refuseWhileHubReboots" }) {
			return false
		}
		refusal, ok := init.Lhs[0].(*ast.Ident)
		if !ok {
			return false
		}
		for _, s := range ifs.Body.List {
			if ret, ok := s.(*ast.ReturnStmt); ok && len(ret.Results) == 1 {
				if id, ok := ret.Results[0].(*ast.Ident); ok && id.Name == refusal.Name {
					return true
				}
			}
		}
		return false
	}
	paths, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range f.Decls {
			fn, ok := d.(*ast.FuncDecl)
			if !ok || fn.Body == nil || !contains(fn.Body, func(n string) bool { return builders[n] }) {
				continue
			}
			seen[fn.Name.Name] = true
			guarded := false
			for _, stmt := range fn.Body.List {
				if contains(stmt, func(n string) bool { return builders[n] }) {
					break
				}
				if asks(stmt) {
					guarded = true
					break
				}
			}
			if !guarded {
				t.Errorf("%s in %s builds a package manager command without first returning refuseWhileHubReboots' refusal", fn.Name.Name, path)
			}
		}
	}
	for _, name := range []string{"handlePackageUpgrade", "handlePackageInstall", "handlePackageRemove", "handleCertbotInstall"} {
		if !seen[name] {
			t.Errorf("%s no longer builds a package manager command: point this test at what does", name)
		}
	}
	if !slices.Equal(packageJobKinds, []string{"updates.apply", "packages.install", "packages.remove", "certbot.install"}) {
		t.Fatalf("packageJobKinds changed to %v: make sure each new kind's handler asks refuseWhileHubReboots first", packageJobKinds)
	}
}
