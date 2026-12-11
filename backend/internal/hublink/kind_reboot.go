package hublink

import (
	"context"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// host.reboot (hub-link-protocol.md 7.9.1). A reboot ends the process that
// would report it, so the order is the protocol's: the job is written, the
// result {"job": true} is reported, a heartbeat lists the job running with
// phase rebooting, and only then, at least five seconds after the hub took
// the result, is the reboot asked for. A result that cannot be delivered
// holds the reboot back a minute at most; the outbox sends it after the boot.
// After the boot, Resume ends the job: succeeded with bootedAt when the host
// came up after the job began, failed when only the dashboard restarted.
//
// The wait is also when the owner can still say no: a reboot whose switch was
// turned off, or whose link ended, before it was asked for is not asked for.
// And a reboot is never asked for while packages are being changed, which
// would leave them half installed.

// rebootTiming is how long each step of the order may take. Tests shorten it.
type rebootTiming struct {
	// resultWait is the longest the reboot waits for its result to be taken,
	// from the job's start.
	resultWait time.Duration
	// settle is how long after the result was taken the reboot waits.
	settle time.Duration
	// beatWait is the longest it waits, after the result was taken, for a
	// heartbeat that lists the job running.
	beatWait time.Duration
	// poll is how often it looks.
	poll time.Duration
	// stillUp is how long after asking the process may still be here before
	// the job fails: a host that was asked and did not go down.
	stillUp time.Duration
}

var rebootTimes = rebootTiming{
	resultWait: time.Minute, settle: 5 * time.Second, beatWait: 30 * time.Second,
	poll: 250 * time.Millisecond, stillUp: 10 * time.Minute,
}

// rebootCredit is how long after asking a boot can still be the one a job
// failed as still up asked for: systemd gives a stuck shutdown 30 minutes
// (reboot.target's JobTimeoutSec) before it forces the reboot, and firmware
// takes some minutes more. A boot later than that is someone else's reboot.
const rebootCredit = time.Hour

// rebootResume is what a host.reboot job keeps: when the reboot was asked
// for, in unix seconds, 0 before, and the kernel's name for the boot the job
// began under ("" when the host does not say). StillUp marks a job failed
// because the host was still up long after asking, for the next start to look
// at once (reconsiderReboot).
type rebootResume struct {
	AskedAt int64  `json:"askedAt"`
	BootID  string `json:"bootId,omitempty"`
	StillUp bool   `json:"stillUp,omitempty"`
}

// upgrading is the refusal for a reboot while packages are being changed:
// the hub's own upgrade, or a person's upgrade, install or removal.
func (p *patch) upgrading(ctx context.Context) error {
	if j, ok, err := p.svc.RunningJob(ctx, KindPackagesUpgrade); err != nil {
		return err
	} else if ok {
		return accountlink.RefuseWith(accountlink.ReasonBusy,
			"packages are being upgraded here, since %s; a reboot now would leave them half installed",
			j.StartedAt.UTC().Format(time.RFC3339))
	}
	if what, running := p.host.PackageJobRunning(ctx); running {
		return accountlink.RefuseWith(accountlink.ReasonBusy,
			"%s is running here; a reboot now would leave packages half installed", what)
	}
	return nil
}

// upgradingFailure is how a reboot job fails when upgrading stops it right
// before it asks: busy for a package change that has begun, and no reason
// for a look that failed, since nothing was seen to begin.
func upgradingFailure(err error) (reason, text string) {
	if reason := accountlink.ReasonOf(err); reason != "" {
		return reason, "the server stays up: " + err.Error()
	}
	return "", "whether packages are being changed could not be read, so the server stays up: " + err.Error()
}

func (p *patch) runReboot(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
	ifRequired := v.(bool)
	if err := p.host.RebootSupported(ctx); err != nil {
		return accountlink.Answer{}, err
	}
	if ifRequired {
		need, err := p.host.RebootRequired(ctx)
		if err != nil {
			return accountlink.Answer{}, err
		}
		if !need {
			return accountlink.Answer{
				Output: "no reboot is waiting, so the server was not rebooted",
				Data:   map[string]any{"job": false, "rebooted": false},
			}, nil
		}
	}
	if err := p.busy(ctx, c.Kind); err != nil {
		return accountlink.Answer{}, err
	}
	if err := p.upgrading(ctx); err != nil {
		return accountlink.Answer{}, err
	}
	if err := p.host.Spend(c); err != nil {
		return accountlink.Answer{}, err
	}
	keep := rebootResume{BootID: p.host.BootID()}
	j, err := p.svc.StartJob(ctx, c, "rebooting", keep)
	if err != nil {
		return accountlink.Answer{}, err
	}
	go func() {
		if err := safego.Try(nil, "hub link reboot", func() error { p.rebootInTurn(j, keep); return nil }); err != nil {
			_ = j.Fail(context.Background(), "", "the reboot was not asked for: %v", err)
		}
	}()
	return JobStarted("the server reboots once the hub has this answer"), nil
}

// rebootInTurn waits for the order of 7.9.1 and then asks for the reboot.
func (p *patch) rebootInTurn(j *Job, keep rebootResume) {
	ctx := context.Background()
	t := rebootTimes
	until := func(deadline time.Time, done func() bool) bool {
		for {
			if done() {
				return true
			}
			if !time.Now().Before(deadline) {
				return false
			}
			time.Sleep(t.poll)
		}
	}
	start := time.Now()
	if until(start.Add(t.resultWait), func() bool { return p.svc.ResultSent(ctx, j.ID) }) {
		taken, takenOn := time.Now(), p.svc.now()
		// The job is listed running with phase rebooting from its start;
		// this asks for a heartbeat that carries it now, and waits for one
		// that ended after the hub took the result.
		_ = j.Phase(ctx, "rebooting")
		until(taken.Add(t.beatWait), func() bool {
			h := p.svc.engine.Health(ctx)
			return h.LastHeartbeatAt != nil && h.LastHeartbeatAt.After(takenOn)
		})
		if wait := time.Until(taken.Add(t.settle)); wait > 0 {
			time.Sleep(wait)
		}
	}
	// What was true when the command was taken is checked again now, up to
	// a minute later: the owner may have turned the switch off or ended the
	// link, and an upgrade may have begun on the Packages page.
	if on, err := p.svc.On(ctx, "reboot"); err != nil || !on {
		_ = j.Fail(ctx, accountlink.ReasonCapabilityOff,
			"the reboot was turned off on this server before it was asked for, so the server stays up")
		return
	}
	if err := p.upgrading(ctx); err != nil {
		reason, text := upgradingFailure(err)
		_ = j.Fail(ctx, reason, "%s", text)
		return
	}
	keep.AskedAt = p.svc.now().Unix()
	if err := j.SetResume(ctx, keep); err != nil {
		_ = j.Fail(ctx, "", "the reboot was not asked for: %v", err)
		return
	}
	if err := p.host.Reboot(ctx); err != nil {
		_ = j.Fail(ctx, "", "the reboot could not be asked for, and the server stays up: %v", err)
		return
	}
	// This process ends with the host. One still here long after is a
	// reboot that did not happen.
	time.Sleep(t.stillUp)
	keep.StillUp = true
	_ = j.SetResume(ctx, keep)
	_ = j.Fail(ctx, "", "the server was asked to reboot %s ago and is still up", t.stillUp)
}

// rebootedSince is whether the host came up since job j began, and when it
// last came up. The kernel's name for the boot decides where both are known:
// the boot time is the wall clock less the uptime, and moves with the clock.
func (p *patch) rebootedSince(j *Job, keep rebootResume) (time.Time, bool, error) {
	booted, err := p.host.BootTime()
	if err != nil {
		return time.Time{}, false, err
	}
	rebooted := booted.Unix() > j.StartedAt.Unix()
	if now := p.host.BootID(); now != "" && keep.BootID != "" {
		rebooted = now != keep.BootID
	}
	return booted, rebooted, nil
}

// afterBoot is what follows a job that ended with the host's boot: a new
// process has no os.updates reading yet, so the first heartbeat leaves it out
// ("not known") rather than sending the reboot it no longer needs; the reading
// follows at once.
func (p *patch) afterBoot() {
	go func() {
		p.svc.refreshOSUpdates(context.Background())
		p.svc.engine.HeartbeatSoon()
	}()
}

// reconsiderReboot looks once, at the first start after it, at a job failed
// because the host was still up ten minutes after asking. A host slow to go
// down (stop jobs that take their time) does reboot after that, and the boot
// is the one the job asked for: the job is given that end, succeeded with
// bootedAt, as the hub records a job's later end (protocol 7.9.1). The mark is
// taken off either way, so a start in the same boot leaves the job failed, and
// only a boot that came up within rebootCredit of asking is credited: a reboot
// later in the same day, with no start between, is not this job's.
func (p *patch) reconsiderReboot(ctx context.Context, j *Job) error {
	var keep rebootResume
	if ok, err := j.ResumeState(&keep); err != nil || !ok || !keep.StillUp {
		return err
	}
	keep.StillUp = false
	if err := j.KeepAfterEnd(ctx, keep); err != nil {
		return err
	}
	booted, rebooted, err := p.rebootedSince(j, keep)
	if err != nil || !rebooted {
		return err
	}
	// The first start after the failure can be in any later boot while the
	// job is listed (a day): only one that came up soon enough after asking
	// is the reboot this job asked for.
	if keep.AskedAt == 0 || booted.Unix() > keep.AskedAt+int64(rebootCredit/time.Second) {
		return nil
	}
	if err := j.SucceedAfterFailing(ctx, map[string]any{"bootedAt": booted.Unix()}); err != nil {
		return err
	}
	p.afterBoot()
	return nil
}

// resumeReboot ends a host.reboot job that was running when this process
// started. Coming up after the job began is its success; the dashboard alone
// restarting is not.
func (p *patch) resumeReboot(ctx context.Context, j *Job) error {
	var keep rebootResume
	_, _ = j.ResumeState(&keep)
	booted, rebooted, err := p.rebootedSince(j, keep)
	if err != nil {
		return err
	}
	if rebooted {
		if err := j.Succeed(ctx, map[string]any{"bootedAt": booted.Unix()}); err != nil {
			return err
		}
		p.afterBoot()
		return nil
	}
	up := booted.UTC().Format(time.RFC3339)
	if keep.AskedAt == 0 {
		return j.Fail(ctx, "", "the dashboard restarted before it asked for the reboot, so the server did not reboot (up since %s)", up)
	}
	return j.Fail(ctx, "", "the server was asked to reboot but did not: it has been up since %s", up)
}
