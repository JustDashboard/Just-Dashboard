package netx

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
)

// An SSH configuration change can remove the way back into the machine, which
// is exactly what the network journal's temporary apply exists for. netsec
// keeps the plan, the lockout guards, the write, `sshd -t` and the reload;
// this file enrols that apply in the same journal, so the same independent
// host process restores the previous files and reloads sshd when nobody
// returns a fresh dashboard response within the deadline.
//
// The enrolment is deliberately narrower than a network change: its files are
// sshd's main file, the dashboard's own drop-in and the socket drop-in, and
// its undo is a closed vocabulary of systemctl calls. A journal naming any
// other file or command is refused before recovery touches anything.

const sshSubsystem = "sshd"

// sshBegun is an SSH change whose apply has not reached its write: its
// snapshot is taken and its watchdog armed, and HoldSSHChange moves it to
// prepared just before the first write. A begun change is settled without
// putting anything back (recoverSSHJournal): its files were never written by
// it, and its snapshot, taken before another save may have written, would
// undo that save. A journal from before this phase existed reads prepared
// and is put back as it always was.
const sshBegun = "begun"

// ErrSSHChangeSettled refuses the write of a change the watchdog or a
// recovery settled before the apply reached it. Nothing was written.
var ErrSSHChangeSettled = errors.New("the recovery watchdog settled this SSH change before its write, while another save held the files past its window. Review it again")

const (
	sshManagedDropIn = "00-just-dashboard.conf"
	// sshLegacyDropIn is where 0.9.2 and earlier wrote; an apply moves its
	// lines into sshManagedDropIn and removes it, so the journal keeps it too.
	sshLegacyDropIn     = "99-just-dashboard.conf"
	sshSocketDropIn     = "10-just-dashboard.conf"
	sshRecoveryReload   = "reload"
	sshRecoverySocket   = "socket"
	sshRecoveryDeadline = 30 * time.Second
)

var sshSocketUnits = []string{"ssh.socket", "sshd.socket"}

// sshServiceUnits are tried in order, as netsec's reload does: ssh on the
// Debian family, sshd elsewhere.
var sshServiceUnits = []string{"ssh", "sshd"}

// SSHFile is one file a pending SSH apply will write, with the bytes it will
// write. The candidate identifies the generation; the journal keeps only the
// prior contents.
type SSHFile struct {
	Path      string
	Candidate []byte
}

// SSHChange is a begun SSH apply. ID and ExpiresAt are what the response
// headers carry, as a network change's do.
type SSHChange struct {
	ID        string
	ExpiresAt time.Time
}

// sshJournalPaths are the only files an SSH journal may snapshot.
func sshJournalPaths(p Paths) map[string]bool {
	allowed := map[string]bool{}
	if p.SSH == "" || !filepath.IsAbs(p.SSH) {
		return allowed
	}
	allowed[filepath.Join(p.SSH, "sshd_config")] = true
	allowed[filepath.Join(p.SSH, "sshd_config.d", sshManagedDropIn)] = true
	allowed[filepath.Join(p.SSH, "sshd_config.d", sshLegacyDropIn)] = true
	if p.Unit != "" {
		for _, unit := range sshSocketUnits {
			allowed[filepath.Join(filepath.Dir(p.Unit), unit+".d", sshSocketDropIn)] = true
		}
	}
	return allowed
}

func validSSHRecoveryCommand(c recoveryCommand) bool {
	if c.Tool != sshSubsystem || len(c.Input) > 0 || c.AllowGone || c.AllowExists {
		return false
	}
	switch {
	case len(c.Args) == 1 && c.Args[0] == sshRecoveryReload:
		return true
	case len(c.Args) == 2 && c.Args[0] == sshRecoverySocket:
		return slices.Contains(sshSocketUnits, c.Args[1])
	}
	return false
}

// BeginSSHChange snapshots the files an SSH apply will write and arms the
// independent watchdog before any of them is written. It accepts only a
// pending apply owned by an interactive administrator: an SSH change has no
// network spec to save, so an immediate apply has nothing to journal.
func (s *Service) BeginSSHChange(ctx context.Context, files []SSHFile, socketUnit string) (*SSHChange, error) {
	owner := pendingOwner(ctx)
	if owner <= 0 {
		return nil, &ConfirmationError{"Only a pending apply from an administrator's session can enrol an SSH change."}
	}
	if len(files) == 0 {
		return nil, errors.New("an SSH change names no file")
	}
	allowed := sshJournalPaths(s.paths)
	commands := []recoveryCommand{}
	if socketUnit != "" {
		if !slices.Contains(sshSocketUnits, socketUnit) {
			return nil, fmt.Errorf("refused unexpected SSH socket unit %s", socketUnit)
		}
		commands = append(commands, recoveryCommand{Tool: sshSubsystem, Args: []string{sshRecoverySocket, socketUnit}})
	}
	commands = append(commands, recoveryCommand{Tool: sshSubsystem, Args: []string{sshRecoveryReload}})
	sum := sha256.New()
	seen := map[string]bool{}
	for _, f := range files {
		if !allowed[f.Path] || seen[f.Path] {
			return nil, fmt.Errorf("an SSH change may journal only sshd's own configuration files, not %s", f.Path)
		}
		seen[f.Path] = true
		sum.Write([]byte(f.Path))
		sum.Write([]byte{0})
		sum.Write(f.Candidate)
		sum.Write([]byte{0})
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	lock, err := lockChange(s.paths.Dir)
	if err != nil {
		return nil, err
	}
	defer unlockChange(lock)
	if err := finishPriorChange(ctx, s.paths.Dir); err != nil {
		return nil, err
	}
	if !s.independentRecovery || !has("systemctl") || !has("systemd-run") {
		return nil, &ConfirmationError{"Pending apply requires an independent host recovery watchdog; nothing was applied."}
	}
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	// Begun, not prepared: nothing is written until HoldSSHChange moves it
	// on, so a timer that fires first has nothing to put back.
	j := &changeJournal{Paths: s.paths, Commands: commands, ChangeStatus: ChangeStatus{
		ID: hex.EncodeToString(id[:]), Phase: sshBegun, Generation: hex.EncodeToString(sum.Sum(nil)),
		Watchdog: "unsupported", Runtime: "not_applied", Persistence: "not_written", Boot: "not_applicable",
		Subsystem: sshSubsystem,
	}}
	for _, f := range files {
		saved, err := saveNetworkFile(f.Path)
		if err != nil {
			return nil, fmt.Errorf("snapshotting %s: %w", f.Path, err)
		}
		j.Files = append(j.Files, recoverySnapshot{Path: f.Path, Data: saved.data, Mode: saved.perm, Exists: saved.exists})
	}
	if err := s.installRecoveryBinary(ctx); err != nil {
		return nil, err
	}
	j.Watchdog = "armed"
	j.OwnerUserID = owner
	j.ExpiresAt = time.Now().UTC().Add(confirmationWindow)
	if err := j.save(); err != nil {
		return nil, err
	}
	unit := "just-dashboard-network-recover-" + j.ID
	if _, err := run(ctx, "systemd-run", "--collect", "--unit="+unit, "--on-active=90s", "--timer-property=AccuracySec=1s", "--timer-property=RemainAfterElapse=no", "--property=Type=oneshot", "--", filepath.Join(s.paths.Dir, recoveryBinary), "--network-recover", s.paths.Dir, j.ID); err != nil {
		j.Phase, j.Watchdog = "recovered", "failed_to_arm"
		if saveErr := j.save(); saveErr != nil {
			return nil, errors.Join(err, saveErr)
		}
		return nil, fmt.Errorf("the independent recovery watchdog could not be armed; nothing was applied: %w", err)
	}
	return &SSHChange{ID: j.ID, ExpiresAt: j.ExpiresAt}, nil
}

// FinishSSHChange records how the apply ended. A successful apply waits for
// the owner's confirmation; a failed one, or one that crossed its deadline,
// is restored now rather than when the timer fires.
func (s *Service) FinishSSHChange(ctx context.Context, change *SSHChange, applyErr error) (*ChangeStatus, error) {
	if change == nil {
		return nil, errors.New("no SSH change was begun")
	}
	// The journal lock alone, not s.mu: a failed apply is put back here,
	// systemctl and all (up to a minute), and s.mu would stall every other
	// network change and the drift read meanwhile. The journal lock is what
	// every reader and writer of the journal takes.
	lock, err := lockChange(s.paths.Dir)
	if err != nil {
		return nil, err
	}
	defer unlockChange(lock)
	j, err := readChange(s.paths.Dir)
	if err != nil {
		return nil, err
	}
	if j.ID != change.ID || j.Subsystem != sshSubsystem {
		return nil, errors.New("the SSH change journal was replaced before the apply finished")
	}
	if changeTerminal(j.Phase) || j.Phase == "degraded" {
		// The timer or an explicit recovery already decided this change.
		if applyErr == nil {
			// Whatever the apply did, the change is not waiting for a
			// confirmation, so "applied until confirmed" would be untrue.
			applyErr = fmt.Errorf("the recovery watchdog settled this SSH change (%s) before its apply finished", j.Phase)
		}
		return &j.ChangeStatus, applyErr
	}
	if applyErr == nil {
		j.Runtime, j.Persistence = "applied", "written"
		if err := finishPendingConfirmation(j); err != nil {
			applyErr = err
		} else if err := j.save(); err != nil {
			applyErr = err
		} else {
			return &j.ChangeStatus, nil
		}
	}
	recoverCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 60*time.Second)
	defer cancel()
	if err := recoverChange(recoverCtx, j); err != nil {
		return &j.ChangeStatus, errors.Join(applyErr, err)
	}
	return &j.ChangeStatus, applyErr
}

// HoldSSHChange is the write of a begun change. Under the journal lock it
// moves the change from begun to prepared, and it keeps that lock until
// release, which the apply calls once its files are written. So the watchdog
// either settled the change before (nothing written: refused here with
// ErrSSHChangeSettled) or runs after the write and puts it back whole; it
// never restores the snapshot while the apply waits to write, over a save
// that another apply made meanwhile. A snapshot that is not what the files
// hold now is refused too (ErrSSHSnapshotChanged).
//
// It takes the journal lock alone, not s.mu. The journal lock is what the
// watchdog, boot recovery and every other reader or writer of the journal
// take, so it is all this needs; s.mu would make an SSH write wait behind an
// unrelated slow network change (a DNS or WireGuard edit holds it across its
// host commands) while the watchdog's 90 seconds run, and hold that change
// and the drift read up meanwhile. The release is safe to call more than
// once, and the apply defers it, so a panic in the write cannot keep the
// journal locked against the watchdog.
func (s *Service) HoldSSHChange(change *SSHChange) (func(), error) {
	if change == nil {
		return nil, errors.New("no SSH change was begun")
	}
	lock, err := lockChange(s.paths.Dir)
	if err != nil {
		return nil, err
	}
	j, err := readChange(s.paths.Dir)
	switch {
	case err != nil:
	case j.ID != change.ID || j.Subsystem != sshSubsystem:
		err = errors.New("the SSH change journal was replaced before the apply could write")
	case j.Phase != sshBegun:
		err = ErrSSHChangeSettled
	default:
		if path := snapshotBehind(j); path != "" {
			err = fmt.Errorf("%w (%s)", ErrSSHSnapshotChanged, path)
		} else {
			j.Phase = "prepared"
			err = j.save()
		}
	}
	if err != nil {
		unlockChange(lock)
		return nil, err
	}
	var once sync.Once
	return func() { once.Do(func() { unlockChange(lock) }) }, nil
}

// ErrSSHSnapshotChanged refuses the write of a change whose snapshot is not
// what its files hold now. The apply has just found them as its plan read
// them, under the lock every SSH write takes, so a snapshot that differs was
// taken in between, while another save's files were on disk: one that save
// then put back because sshd refused it or it did not take. Put back by this
// change's watchdog, it would bring that refused configuration back.
// Nothing was written.
var ErrSSHSnapshotChanged = errors.New("the SSH configuration changed while this change was being set up; review it again")

// snapshotBehind names the first file whose snapshot is not what it holds
// now, or "" when every one is.
func snapshotBehind(j *changeJournal) string {
	for _, f := range j.Files {
		now, err := saveNetworkFile(f.Path)
		if err != nil || now.exists != f.Exists || !bytes.Equal(now.data, f.Data) {
			return f.Path
		}
	}
	return ""
}

// ErrSSHChangeRestored refuses a step of an apply after its write when the
// watchdog or a recovery already put the change's files back: moving
// ssh.socket then would leave it listening where the restored files do not
// say, with no watchdog left to put it back.
var ErrSSHChangeRestored = errors.New("the recovery watchdog put the previous configuration back first, so the SSH socket was not moved")

// GuardSSHChange runs step under the journal lock while the change is still
// the written, unsettled one (prepared), and refuses it with
// ErrSSHChangeRestored once the watchdog or a recovery has decided the
// change. The apply moves ssh.socket this way: the move is the one step
// after the write that a restore does not undo when it runs before it, and
// the watchdog waits for the lock rather than restoring halfway through.
// Like HoldSSHChange it takes the journal lock alone.
func (s *Service) GuardSSHChange(change *SSHChange, step func() error) error {
	if change == nil {
		return errors.New("no SSH change was begun")
	}
	lock, err := lockChange(s.paths.Dir)
	if err != nil {
		return err
	}
	defer unlockChange(lock)
	j, err := readChange(s.paths.Dir)
	if err != nil {
		return err
	}
	if j.ID != change.ID || j.Subsystem != sshSubsystem {
		return errors.New("the SSH change journal was replaced before the apply finished")
	}
	if j.Phase != "prepared" {
		return ErrSSHChangeRestored
	}
	return step()
}

// SSHChangeOpenError refuses an immediate SSH save at its write while a
// pending SSH change is unsettled. Phase is that change's.
type SSHChangeOpenError struct{ Phase string }

func (e *SSHChangeOpenError) Error() string {
	return "a pending SSH change is " + e.Phase + "; nothing was written"
}

// HoldImmediateSSHWrite is the write of an immediate (unjournaled) SSH save.
// The save checked for a pending SSH change when it was asked for, but its
// job may wait for another apply's write first. A pending apply that failed
// after its write puts its own files back, which lets this save's plan pass
// as current, and then its FinishSSHChange restores the journal's snapshot
// over this save after the save said done; the watchdog and boot recovery
// would do the same. So under the journal lock this refuses while an SSH
// change is unsettled, and keeps the lock until release, so no restore lands
// halfway through the write. A journal of another subsystem never names
// sshd's files and does not hold the save. The release is safe to call more
// than once.
func (s *Service) HoldImmediateSSHWrite() (func(), error) {
	lock, err := lockChange(s.paths.Dir)
	if err != nil {
		return nil, err
	}
	j, err := readChange(s.paths.Dir)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		err = nil
	case err != nil:
	case j.Subsystem == sshSubsystem && !changeTerminal(j.Phase):
		err = &SSHChangeOpenError{Phase: j.Phase}
	}
	if err != nil {
		unlockChange(lock)
		return nil, err
	}
	var once sync.Once
	return func() { once.Do(func() { unlockChange(lock) }) }, nil
}

// AbandonSSHChange settles a begun change whose apply wrote nothing (another
// save got to the files first, so the plan was refused before its write, or
// the write itself failed before its rename). Its snapshot is not restored:
// taken before that other save wrote, putting it back would undo a save that
// said done. The watchdog then finds the change settled and does nothing.
func (s *Service) AbandonSSHChange(ctx context.Context, change *SSHChange) (*ChangeStatus, error) {
	if change == nil {
		return nil, errors.New("no SSH change was begun")
	}
	lock, err := lockChange(s.paths.Dir)
	if err != nil {
		return nil, err
	}
	defer unlockChange(lock)
	j, err := readChange(s.paths.Dir)
	if err != nil {
		return nil, err
	}
	if j.ID != change.ID || j.Subsystem != sshSubsystem {
		return nil, errors.New("the SSH change journal was replaced before the apply finished")
	}
	if j.Phase != sshBegun && j.Phase != "prepared" {
		// The timer or an explicit recovery already decided this change.
		return &j.ChangeStatus, nil
	}
	if err := settleUnwritten(j); err != nil {
		return nil, err
	}
	return &j.ChangeStatus, nil
}

// settleUnwritten ends a change that wrote nothing, putting nothing back.
func settleUnwritten(j *changeJournal) error {
	j.Phase, j.Runtime, j.Persistence = "recovered", "not_applied", "not_written"
	if j.Watchdog == "armed" {
		j.Watchdog = "recovered"
	}
	return j.save()
}

// recoverSSHJournal restores sshd's files and asks systemd to pick them up.
// At boot nothing waits on sshd's own jobs: the recovery unit is not ordered
// against it, and a blocking restart there could wait on itself.
func recoverSSHJournal(ctx context.Context, j *changeJournal, boot bool) error {
	allowed := sshJournalPaths(j.Paths)
	if len(j.BootDependencies) > 0 || j.SelectedDriftRepair {
		return errors.New("refused mixed SSH recovery ownership")
	}
	for _, f := range j.Files {
		if !allowed[f.Path] {
			return errors.New("an SSH recovery snapshot names an unexpected file")
		}
	}
	if len(j.Commands) == 0 {
		return errors.New("an SSH recovery journal has no reload")
	}
	for _, c := range j.Commands {
		if !validSSHRecoveryCommand(c) {
			return fmt.Errorf("refused unexpected SSH recovery command %s %s", c.Tool, strings.Join(c.Args, " "))
		}
	}
	if j.Phase == sshBegun {
		// Its apply never reached its write (HoldSSHChange moves it to
		// prepared first), so there is nothing of it to put back, and its
		// snapshot would undo whatever another save wrote since.
		return settleUnwritten(j)
	}
	j.Phase, j.RecoveryErrors = "recovering", nil
	if err := j.save(); err != nil {
		return err
	}
	for i := len(j.Files) - 1; i >= 0; i-- {
		f := j.Files[i]
		if err := (savedNetworkFile{data: f.Data, perm: f.Mode, exists: f.Exists}).restore(f.Path); err != nil {
			j.RecoveryErrors = append(j.RecoveryErrors, "restore "+f.Path+": "+err.Error())
		}
	}
	for _, c := range j.Commands {
		if err := runSSHRecovery(ctx, c, boot); err != nil {
			j.RecoveryErrors = append(j.RecoveryErrors, err.Error())
		}
	}
	j.Phase, j.Runtime, j.Persistence = "recovered", "restored", "restored"
	if j.Watchdog == "armed" {
		j.Watchdog = "recovered"
	}
	if len(j.RecoveryErrors) > 0 {
		j.Phase, j.Runtime, j.Persistence = "degraded", "unknown", "unknown"
	}
	if err := j.save(); err != nil {
		return err
	}
	if len(j.RecoveryErrors) > 0 {
		return fmt.Errorf("SSH recovery needs attention: %s", strings.Join(j.RecoveryErrors, "; "))
	}
	return nil
}

func runSSHRecovery(ctx context.Context, c recoveryCommand, boot bool) error {
	ctx, cancel := context.WithTimeout(ctx, sshRecoveryDeadline)
	defer cancel()
	systemctl := func(args ...string) error {
		if boot {
			args = append([]string{"--no-block"}, args...)
		}
		_, err := executeRecovery(ctx, nil, "systemctl", args...)
		return err
	}
	switch c.Args[0] {
	case sshRecoverySocket:
		if _, err := executeRecovery(ctx, nil, "systemctl", "daemon-reload"); err != nil {
			return fmt.Errorf("reload restored socket drop-in: %w", err)
		}
		if err := systemctl("restart", c.Args[1]); err != nil {
			return fmt.Errorf("restart %s: %w", c.Args[1], err)
		}
		return nil
	default:
		verb := "reload-or-restart"
		if boot {
			// A daemon that has not started yet reads the restored files when
			// it does; only a running one needs telling.
			verb = "try-reload-or-restart"
		}
		var failures []string
		for _, unit := range sshServiceUnits {
			err := systemctl(verb, unit)
			if err == nil {
				return nil
			}
			failures = append(failures, err.Error())
		}
		return fmt.Errorf("reload sshd: %s", strings.Join(failures, "; "))
	}
}

// SSHChangeUnsettledError refuses going back to an older version while an
// SSH change is unsettled. 0.9.21 and earlier refuse a journal naming
// sshd_config.d/00-just-dashboard.conf, or one in the begun phase, and then
// refuse every later network change until the journal is deleted by hand.
type SSHChangeUnsettledError struct{ Phase, ID string }

func (e *SSHChangeUnsettledError) Error() string {
	state := map[string]string{
		sshBegun:                "is being applied",
		"prepared":              "is being applied",
		"awaiting_confirmation": "is waiting to be kept",
		"recovering":            "is being put back",
		"degraded":              "could not be put back whole and needs Restore",
	}[e.Phase]
	if state == "" {
		state = "has not settled (" + e.Phase + ")"
	}
	return "An SSH change (" + e.ID + ") " + state + ", and the older version cannot settle it: it would refuse every network change after it. " +
		"Open the dashboard and keep the change, or put the previous settings back from the notice it shows about the change; once it is confirmed or recovered, go back again. Nothing was changed."
}

// WithSSHChangesSettled runs step under the journal lock once no SSH change
// in dir is unsettled, and refuses with SSHChangeUnsettledError while one is.
// The lock is the one every SSH write takes (HoldSSHChange,
// HoldImmediateSSHWrite), so no SSH change begins or writes while step runs.
// A directory that is not there holds no journal and is not created. A
// journal that cannot be read is refused too: whether it is settled is not
// known, and the older version would refuse it the same way. The lock is
// waited for only until ctx ends: a change holding it that long is one the
// person should see to first.
func WithSSHChangesSettled(ctx context.Context, dir string, step func() error) error {
	if _, err := os.Stat(dir); errors.Is(err, fs.ErrNotExist) {
		return step()
	}
	lock, err := tryLockChange(ctx, dir)
	if err != nil {
		return err
	}
	defer unlockChange(lock)
	j, err := readChange(dir)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return fmt.Errorf("the network change journal in %s could not be read (%w), so whether an SSH change is still open is not known. Nothing was changed", dir, err)
	case j.Subsystem == sshSubsystem && !changeTerminal(j.Phase):
		return &SSHChangeUnsettledError{Phase: j.Phase, ID: j.ID}
	}
	return step()
}

// tryLockChange is lockChange that gives up when ctx ends.
func tryLockChange(ctx context.Context, dir string) (*os.File, error) {
	f, err := os.OpenFile(filepath.Join(dir, ".change.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	for {
		err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			return f, nil
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			f.Close()
			return nil, err
		}
		select {
		case <-ctx.Done():
			f.Close()
			return nil, fmt.Errorf("a network change in %s held its lock the whole time this waited (%w), so whether an SSH change is open is not known. Let it finish in the dashboard, then go back again. Nothing was changed", dir, ctx.Err())
		case <-time.After(100 * time.Millisecond):
		}
	}
}
