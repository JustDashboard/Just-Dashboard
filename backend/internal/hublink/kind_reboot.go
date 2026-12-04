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

// rebootResume is what a host.reboot job keeps: when the reboot was asked
// for, in unix seconds, 0 before.
type rebootResume struct {
	AskedAt int64 `json:"askedAt"`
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
	if err := p.host.Spend(c); err != nil {
		return accountlink.Answer{}, err
	}
	j, err := p.svc.StartJob(ctx, c, "rebooting", rebootResume{})
	if err != nil {
		return accountlink.Answer{}, err
	}
	go func() {
		if err := safego.Try(nil, "hub link reboot", func() error { p.rebootInTurn(j); return nil }); err != nil {
			_ = j.Fail(context.Background(), "", "the reboot was not asked for: %v", err)
		}
	}()
	return JobStarted("the server reboots once the hub has this answer"), nil
}

// rebootInTurn waits for the order of 7.9.1 and then asks for the reboot.
func (p *patch) rebootInTurn(j *Job) {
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
	if err := j.SetResume(ctx, rebootResume{AskedAt: p.svc.now().Unix()}); err != nil {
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
	_ = j.Fail(ctx, "", "the server was asked to reboot %s ago and is still up", t.stillUp)
}

// resumeReboot ends a host.reboot job that was running when this process
// started. Coming up after the job began is its success; the dashboard alone
// restarting is not.
func (p *patch) resumeReboot(ctx context.Context, j *Job) error {
	booted, err := p.host.BootTime()
	if err != nil {
		return err
	}
	if booted.Unix() > j.StartedAt.Unix() {
		if err := j.Succeed(ctx, map[string]any{"bootedAt": booted.Unix()}); err != nil {
			return err
		}
		// A new process has no os.updates reading yet, so this first
		// heartbeat leaves it out ("not known") rather than sending the
		// reboot it no longer needs; the reading follows at once.
		go func() {
			p.svc.refreshOSUpdates(context.Background())
			p.svc.engine.HeartbeatSoon()
		}()
		return nil
	}
	var keep rebootResume
	_, _ = j.ResumeState(&keep)
	up := booted.UTC().Format(time.RFC3339)
	if keep.AskedAt == 0 {
		return j.Fail(ctx, "", "the dashboard restarted before it asked for the reboot, so the server did not reboot (up since %s)", up)
	}
	return j.Fail(ctx, "", "the server was asked to reboot but did not: it has been up since %s", up)
}
