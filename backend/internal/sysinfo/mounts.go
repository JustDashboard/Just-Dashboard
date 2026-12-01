package sysinfo

import (
	"context"
	"fmt"
	"math"
	"math/bits"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v4/disk"
	"golang.org/x/sys/unix"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// mountStatTimeout is how long one pass waits for a filesystem to answer. A
// local filesystem answers statfs from memory in microseconds; one that has
// not answered in two seconds is a device or a server that went away, and the
// kernel may hold that call for minutes.
const mountStatTimeout = 2 * time.Second

// A share answers over the network, in anything from a millisecond to longer
// than mountStatTimeout, and what it says changes slowly. So its last answer is
// kept, and used until it is remoteFresh old without asking again. After that a
// pass asks and waits remotePatience for it, and goes on with the answer it had
// when there is none, until that is remoteKeep old. Without the last answer a
// share that is slow now and then would leave the sample and come back: a row
// that flickers on the page, and an alert that recovers and fires again.
const (
	remoteFresh    = 10 * time.Second
	remotePatience = 250 * time.Millisecond
	remoteKeep     = 5 * time.Minute
)

// mountProbe measures mount points where the mount table that names them is
// true: the host's mount namespace.
//
// The table comes from /proc/1/mountinfo, which is the host's because the
// backend shares the host's PID namespace. The paths in it mean something else
// inside this container: /boot here is an empty directory of the image, so a
// statfs of it answers with the container's root filesystem, and /boot/efi or
// a second disk at /data is not here at all. Measured in the container, /boot
// was recorded for weeks at the root disk's size, and a /boot that fills, the
// classic cause of a failed kernel upgrade, could never be seen.
//
// Each mount point is measured on a goroutine of its own, because statfs
// cannot be cancelled: a device that stopped answering holds the call, and the
// thread under it, until it comes back. One call per mount point is ever
// outstanding in the process, whoever asks. A caller waits for an answer until
// mountStatTimeout after the call began and then goes on without that mount,
// so a hung mount costs the recorder one short wait and then nothing, rather
// than every sample from then on.
type mountProbe struct {
	// run is hostexec.InHostMounts. Its error means the namespace could not
	// be entered and fn ran in this one, which is the best answer left.
	run func(fn func()) error
	// measure is one statfs, in whatever namespace it is called from.
	measure func(path string) (*disk.UsageStat, error)
	timeout time.Duration
	// fresh, patience and keep are the terms a share's last answer is used on.
	fresh, patience, keep time.Duration

	mu      sync.Mutex
	flights map[mountTarget]*mountFlight
	// last is what each share last answered. A disk of this server's is asked
	// every time and never in it.
	last map[mountTarget]mountAnswer
}

// mountTarget is one mount point to measure.
type mountTarget struct {
	path string
	// remote is the device number of a share, and empty for a disk. It is part
	// of which mount this is because a share whose server went away is often
	// unmounted and mounted again at the same path, and the call still out
	// against the old one must not stand for the new one.
	remote string
}

// mountAnswer is what a share last said, and when.
type mountAnswer struct {
	usage *disk.UsageStat
	at    time.Time
}

// mountFlight is one measurement of one mount point, from the moment it is
// asked for until the kernel answers.
type mountFlight struct {
	started time.Time
	done    chan struct{}
	// Written before done is closed and never after.
	usage *disk.UsageStat
	err   error
}

// hostMounts is the probe every Collector shares. The live socket makes a
// Collector per connection; were the outstanding calls theirs, a hung mount
// would hold a thread for each tab that was ever open.
var hostMounts = newMountProbe(hostexec.InHostMounts, statMount, mountStatTimeout)

func newMountProbe(run func(func()) error, measure func(string) (*disk.UsageStat, error), timeout time.Duration) *mountProbe {
	return &mountProbe{
		run: run, measure: measure, timeout: timeout,
		fresh: remoteFresh, patience: remotePatience, keep: remoteKeep,
		flights: map[mountTarget]*mountFlight{}, last: map[mountTarget]mountAnswer{},
	}
}

func statMount(path string) (*disk.UsageStat, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return nil, err
	}
	return usageFrom(st), nil
}

// usageFrom is gopsutil's reading of statfs, in the unit the call counts in.
// Blocks are f_frsize bytes each. gopsutil multiplies by f_bsize, the size the
// filesystem would like to be read in, which is the same on a disk and need not
// be on a share: sshfs hands on what the far server says, and one whose block
// is 4 KiB and whose reads are 128 KiB would be shown thirty-two times its size.
func usageFrom(st unix.Statfs_t) *disk.UsageStat {
	unit := uint64(max(st.Frsize, 0))
	if unit == 0 {
		unit = uint64(max(st.Bsize, 0))
	}
	u := &disk.UsageStat{
		Total: timesUnit(st.Blocks, unit), Free: timesUnit(st.Bavail, unit),
		InodesTotal: st.Files, InodesFree: st.Ffree,
	}
	if st.Blocks > st.Bfree {
		u.Used = timesUnit(st.Blocks-st.Bfree, unit)
	}
	// Of what can be used, as df has it: a disk's reserved blocks are neither
	// used nor free.
	if usable := float64(u.Used) + float64(u.Free); usable > 0 {
		u.UsedPercent = float64(u.Used) / usable * 100
	}
	if st.Files > st.Ffree {
		u.InodesUsed = st.Files - st.Ffree
		u.InodesUsedPercent = float64(u.InodesUsed) / float64(u.InodesTotal) * 100
	}
	return u
}

// timesUnit is blocks in bytes. Some that have no size say the most blocks
// there can be, which is past what the bytes can be counted in.
func timesUnit(blocks, unit uint64) uint64 {
	high, low := bits.Mul64(blocks, unit)
	if high != 0 {
		return math.MaxUint64
	}
	return low
}

// usages measures every mount point and returns the ones that answered in
// time, and the shares whose last answer still holds. One that failed or has
// not answered is absent, as a mount point that cannot be read always was.
func (p *mountProbe) usages(ctx context.Context, targets []mountTarget) map[string]*disk.UsageStat {
	type asked struct {
		target  mountTarget
		flight  *mountFlight
		timeout time.Duration
	}
	out := make(map[string]*disk.UsageStat, len(targets))
	// Every measurement is under way before the first is waited for, so the
	// pass is bounded by one timeout, not one per hung mount.
	waiting := make([]asked, 0, len(targets))
	for _, target := range targets {
		usage, age, ok := p.lastAnswer(target)
		if ok && age < p.fresh {
			out[target.path] = usage
			continue
		}
		timeout := p.timeout
		if ok {
			timeout = p.patience
		}
		waiting = append(waiting, asked{target, p.flight(target), timeout})
	}
	for _, a := range waiting {
		if usage, ok := a.flight.wait(ctx, a.timeout); ok {
			out[a.target.path] = usage
		} else if usage, _, ok := p.lastAnswer(a.target); ok {
			out[a.target.path] = usage
		}
	}
	return out
}

// lastAnswer is what a share last said and how long ago, while that holds.
func (p *mountProbe) lastAnswer(target mountTarget) (usage *disk.UsageStat, age time.Duration, ok bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	answer, ok := p.last[target]
	if !ok {
		return nil, 0, false
	}
	if age = time.Since(answer.at); age >= p.keep {
		return nil, 0, false
	}
	return answer.usage, age, true
}

// remember keeps what a share answered, or forgets the one that failed: a
// server that says no, or a FUSE program that died, has no last answer worth
// showing. The caller holds p.mu.
func (p *mountProbe) remember(target mountTarget, f *mountFlight) {
	if target.remote == "" {
		return
	}
	now := time.Now()
	for other, answer := range p.last {
		if now.Sub(answer.at) >= p.keep {
			delete(p.last, other)
		}
	}
	if f.err != nil || f.usage == nil {
		delete(p.last, target)
		return
	}
	p.last[target] = mountAnswer{usage: f.usage, at: now}
}

// flight is the measurement of a mount point now under way, started if there
// is none.
func (p *mountProbe) flight(target mountTarget) *mountFlight {
	p.mu.Lock()
	defer p.mu.Unlock()
	if f, ok := p.flights[target]; ok {
		return f
	}
	f := &mountFlight{started: time.Now(), done: make(chan struct{})}
	p.flights[target] = f
	go func() {
		defer func() {
			// A panic under run is re-raised here, on a goroutine nothing
			// else would recover: one unreadable mount is not worth the
			// process.
			if r := recover(); r != nil {
				f.usage, f.err = nil, fmt.Errorf("measure %s: panic: %v", target.path, r)
			}
			p.mu.Lock()
			delete(p.flights, target)
			p.remember(target, f)
			p.mu.Unlock()
			close(f.done)
		}()
		_ = p.run(func() { f.usage, f.err = p.measure(target.path) })
	}()
	return f
}

// wait is the flight's answer, if it arrives before the flight is timeout old.
// A flight already older than that is not waited for at all: it is the hung
// mount an earlier pass gave up on.
func (f *mountFlight) wait(ctx context.Context, timeout time.Duration) (*disk.UsageStat, bool) {
	select {
	case <-f.done:
		return f.usage, f.err == nil && f.usage != nil
	default:
	}
	left := time.Until(f.started.Add(timeout))
	if left <= 0 {
		return nil, false
	}
	timer := time.NewTimer(left)
	defer timer.Stop()
	select {
	case <-f.done:
		return f.usage, f.err == nil && f.usage != nil
	case <-timer.C:
	case <-ctx.Done():
	}
	return nil, false
}
