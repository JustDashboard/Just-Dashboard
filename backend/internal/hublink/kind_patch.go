package hublink

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// packages.upgrade and host.reboot (hub-link-protocol.md 7.9.1): what
// the hub's "Patch in turn" sends to one server at a time. Both are long kinds
// of scope maintain that spend the destructive budget. The upgrade is the
// Packages page's own (the detached updates.apply job), so the page shows a
// hub's like a person's; the reboot is kind_reboot.go.

// The kinds' names.
const (
	KindPackagesUpgrade = "packages.upgrade"
	KindHostReboot      = "host.reboot"
)

// PatchHost is what the two kinds need of the dashboard (api/hub_patch.go).
// An error that should reach the hub as a word is made with
// accountlink.RefuseWith or FailWith.
type PatchHost interface {
	// Spend spends one of the destructive budget under c's actor, and is
	// BudgetSpent's failure when it is spent.
	Spend(c accountlink.CommandContext) error

	// PlanUpgrade checks that an upgrade can start now and says what it will
	// upgrade: not_supported on a host with no package manager the dashboard
	// knows, or for securityOnly on one that cannot tell a security update
	// (pacman, apk); busy while an upgrade a person started still runs.
	PlanUpgrade(ctx context.Context, securityOnly bool) (UpgradePlan, error)
	// StartUpgrade starts plan as the Packages page's Upgrade starts it, the
	// detached updates.apply job, with actor as the one who started it, and
	// returns that job's id. It cannot fail: what could is PlanUpgrade's.
	StartUpgrade(plan UpgradePlan, actor string) string
	// WaitUpgrade waits for the job id to end: nil when it succeeded, why
	// when it did not, ErrUpgradeGone when there is no such job (it ran
	// under a process that is gone and was not detached).
	WaitUpgrade(ctx context.Context, id string) error
	// PackageJobRunning is whether a job that changes the host's packages
	// runs now: an upgrade, the hub's or a person's, or an install or a
	// removal a person started. what names it and who started it.
	PackageJobRunning(ctx context.Context) (what string, running bool)
	// Pending is the packages waiting for an upgrade now, by name with the
	// version installed, and whether a reboot is waiting.
	Pending(ctx context.Context) (map[string]string, bool, error)

	// RebootSupported is nil when the host can be asked to reboot from
	// here, and not_supported when it cannot (kind_reboot.go).
	RebootSupported(ctx context.Context) error
	// RebootRequired is os.updates.rebootRequired, read now.
	RebootRequired(ctx context.Context) (bool, error)
	// Reboot asks the host to reboot. Nil means it was asked: the process
	// ends with the host soon after.
	Reboot(ctx context.Context) error
	// BootTime is when the host last came up.
	BootTime() (time.Time, error)
	// BootID names this boot of the host, a new name each boot, or "" when
	// the host does not say.
	BootID() string
}

// UpgradePlan is an upgrade PlanUpgrade found can start.
type UpgradePlan struct {
	SecurityOnly bool
	// Name, Args and Env are the command updates.UpgradeCommand gave.
	Name string
	Args []string
	Env  []string
	// Before is what it will upgrade: the packages pending, only the
	// security ones for SecurityOnly, by name with the version installed.
	// What differs from it afterwards is what was upgraded.
	Before map[string]string
}

// ErrUpgradeGone is WaitUpgrade's answer for an upgrade job that is not there.
var ErrUpgradeGone = errors.New("the upgrade is no longer running anywhere the dashboard can see")

// upgradeResume is what a packages.upgrade job keeps to find its upgrade
// again after a restart: the Packages page job's id, and what it was to
// upgrade. Names and versions only.
type upgradeResume struct {
	Job          string            `json:"job"`
	SecurityOnly bool              `json:"securityOnly"`
	Before       map[string]string `json:"before"`
}

// patch is the two kinds over their host.
type patch struct {
	svc  *Service
	host PatchHost
}

// patchKinds are packages.upgrade and host.reboot, or none without a host.
func (s *Service) patchKinds(h PatchHost) []Kind {
	if h == nil {
		return nil
	}
	p := &patch{svc: s, host: h}
	return []Kind{
		{
			Kind: accountlink.Kind{
				Name: KindPackagesUpgrade, Scope: accountlink.ScopeMaintain, Capability: "packages",
				Parse: oneBool("securityOnly"), Run: p.runUpgrade,
				Target: func(v any) string {
					if v.(bool) {
						return "security updates"
					}
					return "every package"
				},
			},
			Resume: p.resumeUpgrade,
		},
		{
			Kind: accountlink.Kind{
				Name: KindHostReboot, Scope: accountlink.ScopeMaintain, Capability: "reboot",
				Parse: oneBool("ifRequired"), Run: p.runReboot,
				Target: func(v any) string {
					if v.(bool) {
						return "if required"
					}
					return "now"
				},
			},
			Resume:     p.resumeReboot,
			Reconsider: p.reconsiderReboot,
		},
	}
}

// oneBool is the step 12 of a kind that takes exactly one boolean, key.
func oneBool(key string) func(map[string]any) (any, error) {
	return func(a map[string]any) (any, error) {
		v, ok := a[key].(bool)
		if len(a) != 1 || !ok {
			return nil, fmt.Errorf("takes exactly %s, a boolean", key)
		}
		return v, nil
	}
}

// busy is the refusal for a second job of kind while one runs.
func (p *patch) busy(ctx context.Context, kind string) error {
	if j, ok, err := p.svc.RunningJob(ctx, kind); err != nil {
		return err
	} else if ok {
		return accountlink.RefuseWith(accountlink.ReasonBusy, "%s is already running here, since %s",
			kind, j.StartedAt.UTC().Format(time.RFC3339))
	}
	return nil
}

// rebooting is the refusal for an upgrade while a reboot job runs, from its
// command until the host goes down or ten minutes after asking: an upgrade
// started then is cut off halfway by the shutdown, the half-installed
// packages the reboot itself avoids.
func (p *patch) rebooting(ctx context.Context) error {
	if j, ok, err := p.svc.RunningJob(ctx, KindHostReboot); err != nil {
		return err
	} else if ok {
		return accountlink.RefuseWith(accountlink.ReasonBusy,
			"a reboot of this server is under way, since %s; an upgrade now would be cut off halfway",
			j.StartedAt.UTC().Format(time.RFC3339))
	}
	return nil
}

func (p *patch) runUpgrade(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
	securityOnly := v.(bool)
	plan, err := p.host.PlanUpgrade(ctx, securityOnly)
	if err != nil {
		return accountlink.Answer{}, err
	}
	if err := p.busy(ctx, c.Kind); err != nil {
		return accountlink.Answer{}, err
	}
	if err := p.rebooting(ctx); err != nil {
		return accountlink.Answer{}, err
	}
	if err := p.host.Spend(c); err != nil {
		return accountlink.Answer{}, err
	}
	keep := upgradeResume{SecurityOnly: securityOnly, Before: plan.Before}
	j, err := p.svc.StartJob(ctx, c, "upgrading", keep)
	if err != nil {
		return accountlink.Answer{}, err
	}
	keep.Job = p.host.StartUpgrade(plan, c.Actor)
	// A restart before this is written leaves a job Resume cannot find
	// again, which it fails: the upgrade itself still runs to its end.
	if err := j.SetResume(context.WithoutCancel(ctx), keep); err != nil {
		p.svc.log.Warn("the hub's upgrade job could not keep its run's id", "command", c.ID, "err", err)
	}
	p.watchUpgrade(j, keep)
	what := "every pending package"
	if securityOnly {
		what = "the pending security updates"
	}
	return JobStarted(fmt.Sprintf("upgrading %s with %s; the Packages page shows it", what, plan.Name)), nil
}

// resumeUpgrade re-attaches to the Packages page job a restart left running:
// a detached upgrade carries on under the host's systemd, and the job
// manager takes it back under the same id before the hub link starts.
func (p *patch) resumeUpgrade(_ context.Context, j *Job) error {
	var keep upgradeResume
	if ok, err := j.ResumeState(&keep); err != nil || !ok || keep.Job == "" {
		return errors.New("the upgrade it started could not be found again")
	}
	p.watchUpgrade(j, keep)
	return nil
}

// watchUpgrade ends j when its upgrade ends, off the command's path: the job
// says how many packages changed and whether a reboot is waiting, after
// os.updates has been read again, so the heartbeat that first lists the job
// as finished already says what is left.
func (p *patch) watchUpgrade(j *Job, keep upgradeResume) {
	go func() {
		ctx := context.Background()
		var err error
		if tryErr := safego.Try(nil, "hub link upgrade watch", func() error {
			err = p.host.WaitUpgrade(ctx, keep.Job)
			return nil
		}); tryErr != nil {
			err = tryErr
		}
		if err != nil {
			p.svc.refreshOSUpdates(ctx)
			if errors.Is(err, ErrUpgradeGone) {
				_ = j.Fail(ctx, "", "%s, and the upgrade did not carry on without it", errRestarted)
				return
			}
			_ = j.Fail(ctx, "", "the upgrade failed: %v", err)
			return
		}
		after, reboot, err := p.host.Pending(ctx)
		p.svc.refreshOSUpdates(ctx)
		if err != nil {
			_ = j.Fail(ctx, "", "the upgrade ended, but what it changed could not be read: %v", err)
			return
		}
		_ = j.Succeed(ctx, map[string]any{"upgraded": upgradedCount(keep.Before, after), "rebootRequired": reboot})
	}()
}

// upgradedCount is the packages of before that changed: no longer pending, or
// pending from another installed version.
func upgradedCount(before, after map[string]string) int {
	n := 0
	for name, was := range before {
		if now, pending := after[name]; !pending || now != was {
			n++
		}
	}
	return n
}

// refreshOSUpdates reads os.updates again now rather than at its six-hour
// turn (protocol 7.9.1), for the heartbeat that follows a patch.
func (s *Service) refreshOSUpdates(ctx context.Context) {
	if s.fleet == nil || s.fleet.osUpdates == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	s.fleet.osUpdates.refresh(ctx, s.now())
}

// refresh reads the field now, in the caller, and keeps the answer as the
// newest reading.
func (c *cached[T]) refresh(ctx context.Context, now time.Time) {
	var v T
	err := safego.Try(nil, "hub link fleet reading", func() error {
		var err error
		v, err = c.read(ctx)
		return err
	})
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen++
	c.at, c.failed = now, err != nil
	if err != nil {
		var zero T
		c.val, c.ok = zero, false
		return
	}
	c.val, c.ok = v, true
}
