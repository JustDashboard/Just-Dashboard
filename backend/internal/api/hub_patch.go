package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostpower"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/updates"
)

// The host of packages.upgrade and host.reboot (hub-link-protocol.md 7.9.1;
// hublink/kind_patch.go). The upgrade is the Packages page's own job,
// started with the hub as the one who started it; the reboot is hostpower's.

// hubPatch is hublink.PatchHost over the dashboard's services. Each field is
// what one part needs, so the tests can stand in for the host.
type hubPatch struct {
	spend func(actor string) error
	// check is the Packages page's check; command its UpgradeCommand.
	check   func(ctx context.Context) (*updates.Report, error)
	command func(ctx context.Context, securityOnly bool) (string, []string, []string, error)
	jobs    *jobs.Manager
	run     func(name string, args, env []string) jobs.Runner
	// waitEvery is how often WaitUpgrade looks at the job.
	waitEvery time.Duration
	power     power
	// rebootRequired is the Packages page's reboot flag, read now.
	rebootRequired func(ctx context.Context) bool
}

// power is what hostpower.Host does.
type power interface {
	Supported(ctx context.Context) error
	Reboot(ctx context.Context) error
	BootTime() (time.Time, error)
	BootID() string
}

// hubPatchHost is the host, or nil without the Packages page's service.
func (s *Server) hubPatchHost() hublink.PatchHost {
	u := s.modules.updates
	if u == nil || s.modules.jobs == nil {
		return nil
	}
	return &hubPatch{
		spend: s.allowDestructive, check: u.Check, command: u.UpgradeCommand,
		jobs: s.modules.jobs, run: s.packageUpgradeRun, waitEvery: time.Second,
		power: hostpower.New(), rebootRequired: u.RebootRequired,
	}
}

func (h *hubPatch) Spend(c accountlink.CommandContext) error {
	return hublink.BudgetSpent(h.spend(c.Actor))
}

// PlanUpgrade is what the Packages page's Upgrade checks, with the hub's
// words for each refusal.
func (h *hubPatch) PlanUpgrade(ctx context.Context, securityOnly bool) (hublink.UpgradePlan, error) {
	rep, err := h.check(ctx)
	if errors.Is(err, updates.ErrNotSupported) {
		return hublink.UpgradePlan{}, accountlink.RefuseWith(accountlink.ReasonNotSupported,
			"this server has no package manager the dashboard knows")
	}
	if err != nil || rep.Error != "" {
		// A running upgrade holds the package manager's lock, which is one
		// reason the listing fails: that is busy, the answer 7.9.1 puts first.
		if what, running := h.runningPackageJob(true); running {
			return hublink.UpgradePlan{}, accountlink.RefuseWith(accountlink.ReasonBusy,
				"%s is already running here", what)
		}
		if err != nil {
			return hublink.UpgradePlan{}, fmt.Errorf("the pending packages could not be read: %w", err)
		}
		return hublink.UpgradePlan{}, fmt.Errorf("the pending packages could not be read: %s", rep.Error)
	}
	if securityOnly && !rep.SecurityFiltering {
		return hublink.UpgradePlan{}, accountlink.RefuseWith(accountlink.ReasonNotSupported,
			"%s cannot tell a security update from any other, so it cannot upgrade only those", rep.Manager)
	}
	if what, running := h.runningPackageJob(true); running {
		return hublink.UpgradePlan{}, accountlink.RefuseWith(accountlink.ReasonBusy,
			"%s is already running here", what)
	}
	name, args, env, err := h.command(ctx, securityOnly)
	if errors.Is(err, updates.ErrNotSupported) {
		return hublink.UpgradePlan{}, accountlink.RefuseWith(accountlink.ReasonNotSupported,
			"this server has no package manager the dashboard knows")
	}
	if err != nil {
		return hublink.UpgradePlan{}, err
	}
	before := map[string]string{}
	for _, p := range rep.Packages {
		if !securityOnly || p.Security {
			before[p.Name] = p.Current
		}
	}
	return hublink.UpgradePlan{SecurityOnly: securityOnly, Name: name, Args: args, Env: env, Before: before}, nil
}

// packageJobKinds are the jobs that change the host's installed packages:
// the Packages page's upgrade (a person's or the hub's), install and removal,
// and the Certificates page's certbot install, which runs the same package
// manager. A reboot in the middle of any of them leaves packages half
// installed, and a second package manager run beside one waits on its lock
// or fails on it, by manager. The index refresh is not one: it
// changes no package, and cutting it off loses nothing.
var packageJobKinds = []string{"updates.apply", "packages.install", "packages.remove", "certbot.install"}

// refuseWhileHubReboots is the other half of host.reboot's busy (7.9.1): a job
// of packageJobKinds a person starts while a hub's reboot job runs, before the
// reboot is asked for or in the minutes the host takes to go down after, is
// cut off halfway by the shutdown. The Packages page's upgrade, install and
// removal and the Certificates page's certbot install call it before they
// start. Nil when no reboot is under way; an error when the jobs could not
// be read, rather than a package change the reboot may cut off.
func (s *Server) refuseWhileHubReboots(ctx context.Context) error {
	if s.modules.hubLink == nil {
		return nil
	}
	j, ok, err := s.modules.hubLink.RunningJob(ctx, hublink.KindHostReboot)
	if err != nil {
		return fmt.Errorf("whether Just Hub has asked for a reboot could not be read: %w", err)
	}
	if !ok {
		return nil
	}
	return httpx.Err(http.StatusConflict, "hub_reboot_pending", fmt.Sprintf(
		"Just Hub asked at %s for this server to reboot, and a package change now would be cut off halfway. "+
			"Try again once the server is back up, or once Just Hub shows the reboot ended.",
		j.StartedAt.UTC().Format(time.RFC3339)))
}

// PackageJobRunning is whether one of packageJobKinds runs now, and names it
// with who started it.
func (h *hubPatch) PackageJobRunning(context.Context) (string, bool) {
	return h.runningPackageJob(false)
}

// Refreshes contend with upgrades for the manager, but can safely be
// interrupted by a reboot.
func (h *hubPatch) runningPackageJob(includeRefresh bool) (string, bool) {
	for _, j := range h.jobs.List() {
		if j.Status == jobs.StatusRunning && (slices.Contains(packageJobKinds, j.Kind) || includeRefresh && j.Kind == "packages.refresh") {
			return fmt.Sprintf("%q, which %s started,", j.Title, j.StartedBy), true
		}
	}
	return "", false
}

func (h *hubPatch) StartUpgrade(plan hublink.UpgradePlan, actor string, admit func(id string) error) error {
	spec := packageUpgradeSpec(plan.Name, plan.SecurityOnly)
	spec.StartedBy = actor
	job, started, err := h.jobs.StartExclusiveWithAdmission("packages.", spec, admit, h.run(plan.Name, plan.Args, plan.Env))
	if err != nil {
		return err
	}
	if !started {
		return accountlink.RefuseWith(accountlink.ReasonBusy, "%q, which %s started, is already running here", job.Title, job.StartedBy)
	}
	return nil
}

func (h *hubPatch) WaitUpgrade(ctx context.Context, id string) error {
	t := time.NewTicker(h.waitEvery)
	defer t.Stop()
	for {
		j, _, ok := h.jobs.Get(id)
		if !ok {
			return hublink.ErrUpgradeGone
		}
		switch j.Status {
		case jobs.StatusSucceeded:
			return nil
		case jobs.StatusFailed, jobs.StatusCancelled:
			if j.Error != "" {
				return errors.New(j.Error)
			}
			return fmt.Errorf("it ended %s", j.Status)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C:
		}
	}
}

func (h *hubPatch) Pending(ctx context.Context) (map[string]string, bool, error) {
	rep, err := h.check(ctx)
	if err != nil {
		return nil, false, err
	}
	if rep.Error != "" {
		return nil, false, errors.New(rep.Error)
	}
	out := make(map[string]string, len(rep.Packages))
	for _, p := range rep.Packages {
		out[p.Name] = p.Current
	}
	return out, rep.RebootRequired, nil
}

func (h *hubPatch) RebootSupported(ctx context.Context) error {
	if err := h.power.Supported(ctx); err != nil {
		return accountlink.RefuseWith(accountlink.ReasonNotSupported, "%v", err)
	}
	return nil
}

func (h *hubPatch) RebootRequired(ctx context.Context) (bool, error) {
	return h.rebootRequired(ctx), nil
}

func (h *hubPatch) Reboot(ctx context.Context) error { return h.power.Reboot(ctx) }

func (h *hubPatch) BootTime() (time.Time, error) { return h.power.BootTime() }

func (h *hubPatch) BootID() string { return h.power.BootID() }
