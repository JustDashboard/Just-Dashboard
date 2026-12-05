package backuppeers

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// The keeper's disk floor (hub-link-protocol.md 7.9.3). A partner's folder
// has no quota of its own, and it shares a filesystem with the dashboard's
// store, so the dashboard's own data comes first: when what a partner
// account could still write falls under the floor, every partner account
// stops being let in, and what it has open is ended, until there is the
// floor and a margin free again. The margin keeps writes from being turned
// on and off around one figure.
//
// The way in is closed by writing the account's key file with no key in it,
// not by locking the account: sshd reads the file on every sign-in, the
// account and its folder stay as they are, and writing the key back is the
// whole of reopening it.

const (
	// spaceFloorBytes and spaceFloorPercent are the floor: the larger of 2
	// GiB and 5% of the filesystem.
	spaceFloorBytes   = 2 << 30
	spaceFloorPercent = 5
	// spaceMarginBytes and spaceMarginPercent are what must be free above the
	// floor before writes resume: the larger of 1 GiB and 2%.
	spaceMarginBytes   = 1 << 30
	spaceMarginPercent = 2
	// SpaceEvery is how often the floor is checked: a sender writing fast
	// fills a gigabyte in well under a minute.
	SpaceEvery = 15 * time.Second
)

// Space is a filesystem's size and what an account that is not root may
// still write on it, in bytes.
type Space struct {
	Avail, Total uint64
}

// statSpace reads the filesystem path is on. Avail is the space for
// accounts other than root, which is what a partner can use; ext4 keeps the
// rest for root, and so for the dashboard.
func statSpace(path string) (Space, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return Space{}, err
	}
	bsize := uint64(st.Bsize)
	return Space{Avail: st.Bavail * bsize, Total: st.Blocks * bsize}, nil
}

// spaceFloor is where writes stop, and spaceResume where they start again.
func spaceFloor(total uint64) uint64 {
	return max(uint64(spaceFloorBytes), total/100*spaceFloorPercent)
}

func spaceResume(total uint64) uint64 {
	return spaceFloor(total) + max(uint64(spaceMarginBytes), total/100*spaceMarginPercent)
}

// pause is the keeper's state of writes: changed under Keeper.mu and pmu
// both, read under either, so a heartbeat never waits for an accept.
type pause struct {
	// checked is false until the floor has been read once since start.
	checked bool
	on      bool
	// note says why, in words, while on.
	note string
}

func (k *Keeper) statfs(path string) (Space, error) {
	if k.Statfs != nil {
		return k.Statfs(path)
	}
	return statSpace(path)
}

// pausedKeyLine is a key file with no key in it: sshd lets nobody in with it.
const pausedKeyLine = "# Writes paused by Just Dashboard: this server's disk is nearly full.\n"

// keyLine is what rec's key file holds now.
func (k *Keeper) keyLine(key string) string {
	if k.pause.on {
		return pausedKeyLine
	}
	return keyOptions + " " + key + "\n"
}

// CheckSpace holds the partner accounts to the disk floor: it pauses their
// writes when what they could still write falls under it, and resumes them
// once the floor and its margin are free again. A keeper with no partner
// does nothing.
func (k *Keeper) CheckSpace(ctx context.Context) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	recs, err := k.load(ctx)
	if err != nil {
		return err
	}
	if len(recs) == 0 {
		k.pmu.Lock()
		k.pause = pause{}
		k.pmu.Unlock()
		return nil
	}
	sp, err := k.statfs(k.Root)
	if err != nil {
		return err
	}
	floor, resume := spaceFloor(sp.Total), spaceResume(sp.Total)
	was := k.pause
	on := was.on
	switch {
	case !was.checked:
		// After a start the files may still be paused from before; between
		// the floor and the margin they stay so.
		on = sp.Avail < resume
	case !was.on && sp.Avail < floor:
		on = true
	case was.on && sp.Avail >= resume:
		on = false
	}
	next := pause{checked: true, on: on}
	if on {
		next.note = fmt.Sprintf("Writes are paused: this server has %s free for them, under its floor of %s. They resume at %s free.",
			humanBytes(sp.Avail), humanBytes(floor), humanBytes(resume))
	}
	k.pmu.Lock()
	k.pause = next
	k.pmu.Unlock()
	if was.checked && was.on == on {
		return nil
	}
	// The key files say the new state, and on a pause what the accounts
	// have open is ended, so a write under way stops too.
	var first error
	for _, r := range recs {
		// A record with no key stored is a first accept that stopped after
		// its key file was written: on a pause it is shut like the rest,
		// and on a resume it waits for the accept that stores its key.
		if r.Key == "" && !on {
			continue
		}
		if err := k.writeKeyFile(r); err != nil && first == nil && (r.Key != "" || !os.IsNotExist(err)) {
			first = err
		}
		if on {
			if _, found, _ := k.Accounts.Lookup(r.User); found {
				if err := k.Accounts.EndSessions(ctx, r.User); err != nil && first == nil {
					first = err
				}
			}
		}
	}
	if first != nil {
		// The next check writes every file again rather than taking this
		// one as done.
		k.pmu.Lock()
		k.pause.checked = false
		k.pmu.Unlock()
	}
	if k.Log != nil && on != was.on {
		if on {
			k.Log.Warn("backup partners' writes paused for the disk floor", "free", sp.Avail, "floor", floor, "resume", resume)
		} else {
			k.Log.Info("backup partners' writes resumed", "free", sp.Avail, "resume", resume)
		}
	}
	k.usage.stale()
	return first
}

// underFloor says whether the filesystem the partners' folders are on, or
// will be on before the first is made, has less than the floor free. A
// reading that fails is not taken as full: the watch holds what it last read.
func (k *Keeper) underFloor() bool {
	dir := k.Root
	for {
		sp, err := k.statfs(dir)
		if err == nil {
			return sp.Avail < spaceFloor(sp.Total)
		}
		parent := filepath.Dir(dir)
		if !errors.Is(err, fs.ErrNotExist) || parent == dir {
			return false
		}
		dir = parent
	}
}

// writeKeyFile writes r's key file as the pause says, when it is not so yet.
func (k *Keeper) writeKeyFile(r record) error {
	want := k.keyLine(r.Key)
	if got, err := os.ReadFile(k.keysFile(r.User)); err == nil && string(got) == want {
		return nil
	}
	return writeRootFile(k.keysFile(r.User), want, k.chown)
}

// Watch checks the floor now and every SpaceEvery until ctx ends.
func (k *Keeper) Watch(ctx context.Context) {
	tick := time.NewTicker(SpaceEvery)
	defer tick.Stop()
	last := ""
	for {
		last = k.checkSpaceAndSay(ctx, last)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// checkSpaceAndSay is one of Watch's checks. last is what the one before it
// failed with, so a check that keeps failing is said once, not every 15
// seconds, and so is the first that works again.
func (k *Keeper) checkSpaceAndSay(ctx context.Context, last string) string {
	err := k.CheckSpace(ctx)
	msg := errText(err)
	if msg != last && k.Log != nil && ctx.Err() == nil {
		if err != nil {
			k.Log.Warn("backup partners' disk floor could not be checked", "error", err)
		} else {
			k.Log.Info("backup partners' disk floor is checked again")
		}
	}
	return msg
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// Paused says whether partners' writes are paused, and why in words.
func (k *Keeper) Paused() (bool, string) {
	k.pmu.Lock()
	defer k.pmu.Unlock()
	return k.pause.on, k.pause.note
}

func humanBytes(n uint64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := uint64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(n)/float64(div), "KMGTPE"[exp])
}
