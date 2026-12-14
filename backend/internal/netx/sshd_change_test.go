package netx

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type sshHost struct {
	*Service
	rec        *recorder
	config     string
	dropIn     string
	socketFile string
	// change is the last one begun, whose write takes HoldSSHChange.
	change *SSHChange
}

// pendingSSHHost is a service whose SSH paths live in a temporary directory,
// with an armed watchdog and an sshd_config holding the operator's port.
func pendingSSHHost(t *testing.T) *sshHost {
	t.Helper()
	rec := record(t)
	svc := testService(t)
	svc.paths.SSH = filepath.Join(t.TempDir(), "ssh")
	svc.independentRecovery, svc.recoveryInstalled = true, true
	rec.on(filepath.Join(svc.paths.Dir, recoveryBinary)+" --network-recovery-check", "")
	rec.on("systemd-run", "armed")
	rec.on("systemctl", "")
	h := &sshHost{
		Service:    svc,
		rec:        rec,
		config:     filepath.Join(svc.paths.SSH, "sshd_config"),
		dropIn:     filepath.Join(svc.paths.SSH, "sshd_config.d", sshManagedDropIn),
		socketFile: filepath.Join(filepath.Dir(svc.paths.Unit), "ssh.socket.d", sshSocketDropIn),
	}
	if err := os.MkdirAll(filepath.Dir(h.dropIn), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(h.config, []byte("Include /etc/ssh/sshd_config.d/*.conf\nPort 22\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return h
}

func (h *sshHost) begin(t *testing.T, socket bool) *SSHChange {
	t.Helper()
	files := []SSHFile{{Path: h.dropIn, Candidate: []byte("Port 2222\n")}}
	unit := ""
	if socket {
		files = append(files, SSHFile{Path: h.socketFile, Candidate: []byte("[Socket]\nListenStream=\nListenStream=0.0.0.0:2222\n")})
		unit = "ssh.socket"
	}
	change, err := h.BeginSSHChange(WithPendingConfirmation(context.Background(), 7), files, unit)
	if err != nil {
		t.Fatal(err)
	}
	h.change = change
	return change
}

// write stands in for netsec's apply: the candidate files reach the disk
// after the journal and the watchdog exist, under the hold the apply takes.
func (h *sshHost) write(t *testing.T, socket bool) {
	t.Helper()
	release, err := h.HoldSSHChange(h.change)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if err := os.WriteFile(h.dropIn, []byte("Port 2222\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if socket {
		if err := os.MkdirAll(filepath.Dir(h.socketFile), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(h.socketFile, []byte("[Socket]\nListenStream=\nListenStream=0.0.0.0:2222\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSSHChangeWaitsForAFreshResponseAndKeepsAConfirmedConfiguration(t *testing.T) {
	h := pendingSSHHost(t)
	change := h.begin(t, false)
	if time.Until(change.ExpiresAt) > confirmationWindow || change.ID == "" {
		t.Fatalf("change=%+v", change)
	}
	if !h.rec.ran("systemd-run --collect --unit=just-dashboard-network-recover-" + change.ID) {
		t.Fatalf("watchdog not armed before the write: %v", h.rec.commands())
	}
	h.write(t, false)
	status, err := h.FinishSSHChange(context.Background(), change, nil)
	if err != nil || status.Phase != "awaiting_confirmation" || status.Subsystem != "sshd" || status.Boot != "not_applicable" || status.Runtime != "applied" {
		t.Fatalf("finish=%+v,%v", status, err)
	}
	view, err := h.ConfirmationStatus(context.Background(), 7)
	if err != nil || !view.Owned || view.Change.Subsystem != "sshd" {
		t.Fatalf("view=%+v,%v", view, err)
	}
	verified, err := h.VerifyReconnection(context.Background(), change.ID, 7, "session", "192.0.2.17")
	if err != nil {
		t.Fatal(err)
	}
	confirmed, err := h.ConfirmChange(context.Background(), change.ID, 7, "session", verified.Challenge, "192.0.2.17")
	if err != nil || confirmed.Phase != "confirmed" {
		t.Fatalf("confirm=%+v,%v", confirmed, err)
	}
	// The timer firing after confirmation is a no-op.
	if err := RecoverNetwork(context.Background(), h.paths.Dir, change.ID); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(h.dropIn)
	if string(got) != "Port 2222\n" {
		t.Fatalf("confirmed drop-in was undone: %q", got)
	}
}

func TestUnconfirmedSSHChangeIsRestoredByTheHostWithoutTheBackend(t *testing.T) {
	h := pendingSSHHost(t)
	change := h.begin(t, true)
	h.write(t, true)
	if _, err := h.FinishSSHChange(context.Background(), change, nil); err != nil {
		t.Fatal(err)
	}
	before := len(h.rec.commands())
	// What the timer runs: a fresh read of the journal by directory and ID,
	// with no Service, request or database.
	if err := RecoverNetwork(context.Background(), h.paths.Dir, change.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(h.dropIn); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a drop-in that did not exist before survived recovery: %v", err)
	}
	if _, err := os.Stat(h.socketFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the socket drop-in survived recovery: %v", err)
	}
	if got, _ := os.ReadFile(h.config); !strings.Contains(string(got), "Port 22\n") {
		t.Fatalf("sshd_config changed: %q", got)
	}
	ran := h.rec.commands()[before:]
	want := []string{"systemctl daemon-reload", "systemctl restart ssh.socket", "systemctl reload-or-restart ssh"}
	if strings.Join(ran, "\n") != strings.Join(want, "\n") {
		t.Fatalf("recovery ran %q, want %q", ran, want)
	}
	j, _ := readChange(h.paths.Dir)
	if j.Phase != "recovered" || j.Watchdog != "recovered" || j.Persistence != "restored" {
		t.Fatalf("journal=%+v", j.ChangeStatus)
	}
	verified, err := h.VerifyReconnection(context.Background(), change.ID, 7, "session", "192.0.2.17")
	if err == nil || verified != nil {
		t.Fatal("a recovered SSH change offered confirmation")
	}
}

// An apply on a host 0.9.2 configured moves the old drop-in's lines into the
// new one and removes it; an unconfirmed change puts the old file back and
// takes the new one away.
func TestUnconfirmedSSHChangeRestoresTheOldDropIn(t *testing.T) {
	h := pendingSSHHost(t)
	legacy := filepath.Join(filepath.Dir(h.dropIn), sshLegacyDropIn)
	if err := os.WriteFile(legacy, []byte("PermitRootLogin no\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	change, err := h.BeginSSHChange(WithPendingConfirmation(context.Background(), 7), []SSHFile{
		{Path: h.dropIn, Candidate: []byte("PermitRootLogin no\nPasswordAuthentication no\n")},
		{Path: legacy},
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(h.dropIn, []byte("PermitRootLogin no\nPasswordAuthentication no\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := h.FinishSSHChange(context.Background(), change, nil); err != nil {
		t.Fatal(err)
	}
	if err := RecoverNetwork(context.Background(), h.paths.Dir, change.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(legacy); err != nil || string(got) != "PermitRootLogin no\n" {
		t.Fatalf("old drop-in = %q, %v", got, err)
	}
	if _, err := os.Stat(h.dropIn); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the new drop-in survived recovery: %v", err)
	}
}

func TestBootRecoveryOfAnSSHChangeDoesNotWaitOnSSHJobs(t *testing.T) {
	h := pendingSSHHost(t)
	change := h.begin(t, true)
	h.write(t, true)
	if _, err := h.FinishSSHChange(context.Background(), change, nil); err != nil {
		t.Fatal(err)
	}
	before := len(h.rec.commands())
	if err := RecoverNetworkBoot(context.Background(), h.paths.Dir, "pending"); err != nil {
		t.Fatal(err)
	}
	ran := strings.Join(h.rec.commands()[before:], "\n")
	want := "systemctl daemon-reload\nsystemctl --no-block restart ssh.socket\nsystemctl --no-block try-reload-or-restart ssh"
	if ran != want {
		t.Fatalf("boot recovery ran %q", ran)
	}
}

func TestFailedSSHApplyIsRestoredImmediately(t *testing.T) {
	h := pendingSSHHost(t)
	if err := os.WriteFile(h.dropIn, []byte("PasswordAuthentication yes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	change := h.begin(t, false)
	h.write(t, false)
	status, err := h.FinishSSHChange(context.Background(), change, errors.New("sshd did not reload"))
	if err == nil || status == nil || status.Phase != "recovered" {
		t.Fatalf("failed apply=%+v,%v", status, err)
	}
	got, _ := os.ReadFile(h.dropIn)
	if string(got) != "PasswordAuthentication yes\n" {
		t.Fatalf("previous drop-in not restored: %q", got)
	}
	info, _ := os.Stat(h.dropIn)
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("restored mode=%v", info.Mode().Perm())
	}
}

// A pending apply refused before its write (another save got to the files
// between the snapshot and the write) wrote nothing: settling it must leave
// that other save in place, now and when the watchdog fires.
func TestAnAbandonedSSHChangeLeavesAnotherSaveInPlace(t *testing.T) {
	h := pendingSSHHost(t)
	if err := os.WriteFile(h.dropIn, []byte("PasswordAuthentication yes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	change := h.begin(t, false)
	// The other save, an immediate one that passed its check before this
	// change began, writes after the snapshot.
	if err := os.WriteFile(h.dropIn, []byte("MaxAuthTries 3\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	status, err := h.AbandonSSHChange(context.Background(), change)
	if err != nil || status.Phase != "recovered" || status.Runtime != "not_applied" || status.Watchdog != "recovered" {
		t.Fatalf("abandon=%+v,%v", status, err)
	}
	if err := RecoverNetwork(context.Background(), h.paths.Dir, change.ID); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(h.dropIn); string(got) != "MaxAuthTries 3\n" {
		t.Fatalf("the other save was undone: %q", got)
	}
	// Settled, it no longer holds the next change back.
	if err := finishPriorChange(context.Background(), h.paths.Dir); err != nil {
		t.Fatal(err)
	}
	// One the timer already decided is reported as it stands.
	h2 := pendingSSHHost(t)
	c2 := h2.begin(t, false)
	h2.write(t, false)
	if err := RecoverNetwork(context.Background(), h2.paths.Dir, c2.ID); err != nil {
		t.Fatal(err)
	}
	if status, err := h2.AbandonSSHChange(context.Background(), c2); err != nil || status.Phase != "recovered" || status.Runtime != "restored" {
		t.Fatalf("decided change=%+v,%v", status, err)
	}
}

// A snapshot taken while another save's files were on disk (the request
// read its plan, then that save wrote, then this change was begun, then that
// save was refused and put its own files back) is not what the files hold
// when this change writes. Its write is refused and the change is settled
// with nothing put back: kept, its watchdog would restore the configuration
// sshd had just refused.
func TestASnapshotOfAnotherSavesFilesRefusesTheWrite(t *testing.T) {
	h := pendingSSHHost(t)
	// The other save's file, which sshd will refuse.
	if err := os.WriteFile(h.dropIn, []byte("Port nonsense\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	change := h.begin(t, false)
	// That save puts back what was there: no drop-in.
	if err := os.Remove(h.dropIn); err != nil {
		t.Fatal(err)
	}
	if _, err := h.HoldSSHChange(change); !errors.Is(err, ErrSSHSnapshotChanged) || !strings.Contains(err.Error(), h.dropIn) {
		t.Fatalf("hold = %v", err)
	}
	if _, err := h.AbandonSSHChange(context.Background(), change); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(h.dropIn); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the refused save's file came back: %v", err)
	}
	if j, _ := readChange(h.paths.Dir); j.Phase != "recovered" || j.Runtime != "not_applied" {
		t.Fatalf("settled=%+v", j.ChangeStatus)
	}

	// A snapshot that matches is held as before.
	h2 := pendingSSHHost(t)
	h2.begin(t, false)
	h2.write(t, false)
}

// The watchdog can fire while a pending apply still waits to write (another
// apply holds the SSH write lock past the window). A begun change wrote
// nothing, so the timer settles it without putting its snapshot back over
// the save that other apply made, and the apply's hold is then refused, so
// it never writes with no watchdog behind it. Once held, the change is put
// back whole, and the timer waits for the write to finish.
func TestATimerBeforeTheWriteLeavesAnotherSaveInPlace(t *testing.T) {
	h := pendingSSHHost(t)
	change := h.begin(t, false)
	if j, _ := readChange(h.paths.Dir); j.Phase != sshBegun {
		t.Fatalf("a change with nothing written yet reads %q", j.Phase)
	}
	if err := os.WriteFile(h.dropIn, []byte("MaxAuthTries 3\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := RecoverNetwork(context.Background(), h.paths.Dir, change.ID); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(h.dropIn); string(got) != "MaxAuthTries 3\n" {
		t.Fatalf("the timer put the snapshot back over another save: %q", got)
	}
	j, _ := readChange(h.paths.Dir)
	if j.Phase != "recovered" || j.Runtime != "not_applied" || j.Watchdog != "recovered" {
		t.Fatalf("settled=%+v", j.ChangeStatus)
	}
	if _, err := h.HoldSSHChange(change); !errors.Is(err, ErrSSHChangeSettled) {
		t.Fatalf("hold after the timer = %v", err)
	}
	// Finishing a change the timer settled never reads as applied.
	if status, err := h.FinishSSHChange(context.Background(), change, nil); err == nil || status.Phase != "recovered" {
		t.Fatalf("finish after the timer=%+v,%v", status, err)
	}

	// Held: the timer waits for the write, then restores the snapshot.
	h2 := pendingSSHHost(t)
	c2 := h2.begin(t, false)
	release, err := h2.HoldSSHChange(c2)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- RecoverNetwork(context.Background(), h2.paths.Dir, c2.ID) }()
	select {
	case err := <-done:
		t.Fatalf("the timer ran during the write: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	if err := os.WriteFile(h2.dropIn, []byte("Port 2222\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	release()
	release() // a second release is harmless
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(h2.dropIn); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a held change was not put back: %v", err)
	}
	// A journal a 0.9.2 apply left prepared is put back as before.
	h3 := pendingSSHHost(t)
	c3 := h3.begin(t, false)
	j3, _ := readChange(h3.paths.Dir)
	j3.Phase = "prepared"
	if err := j3.save(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(h3.dropIn, []byte("Port 2222\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := RecoverNetwork(context.Background(), h3.paths.Dir, c3.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(h3.dropIn); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a prepared journal was not put back: %v", err)
	}
}

// The socket moves after the write, behind sshd -t and any label. A watchdog
// that fires in between puts the files and the socket back; a move after
// that would leave the socket on the new port with nothing to undo it. So
// the move runs under the journal lock while the change is still prepared:
// the timer waits for it, and a move after the timer is refused unrun.
func TestTheSocketMoveRunsOnlyBeforeTheWatchdogRestores(t *testing.T) {
	h := pendingSSHHost(t)
	change := h.begin(t, true)
	if err := h.GuardSSHChange(change, func() error { t.Fatal("a begun change moved its socket"); return nil }); !errors.Is(err, ErrSSHChangeRestored) {
		t.Fatalf("guard before the write = %v", err)
	}
	h.write(t, true)

	// Mid-move, the timer waits for the move to finish.
	moving, finish := make(chan struct{}), make(chan struct{})
	guarded := make(chan error, 1)
	go func() {
		guarded <- h.GuardSSHChange(change, func() error { close(moving); <-finish; return nil })
	}()
	<-moving
	timer := make(chan error, 1)
	go func() { timer <- RecoverNetwork(context.Background(), h.paths.Dir, change.ID) }()
	select {
	case err := <-timer:
		t.Fatalf("the timer restored during the socket move: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	close(finish)
	if err := <-guarded; err != nil {
		t.Fatal(err)
	}
	if err := <-timer; err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(h.socketFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the timer did not put the socket drop-in back: %v", err)
	}
	// After the timer, a move is refused and never runs.
	ran := false
	if err := h.GuardSSHChange(change, func() error { ran = true; return nil }); !errors.Is(err, ErrSSHChangeRestored) || ran {
		t.Fatalf("guard after the timer = %v, ran=%v", err, ran)
	}
}

// The SSH steps take the journal lock alone: an unrelated network change
// holding s.mu across its host commands must not hold an SSH write past its
// watchdog's window, and a failed apply's put-back (systemctl, up to a
// minute) must not hold s.mu against other changes and the drift read.
func TestSSHChangeStepsDoNotWaitOnTheServiceLock(t *testing.T) {
	h := pendingSSHHost(t)
	change := h.begin(t, false)
	h.mu.Lock()
	defer h.mu.Unlock()
	done := make(chan error, 1)
	go func() {
		release, err := h.HoldSSHChange(change)
		if err == nil {
			release()
			err = h.GuardSSHChange(change, func() error { return nil })
		}
		if err == nil {
			_, err = h.FinishSSHChange(context.Background(), change, errors.New("sshd -t refused it"))
		}
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "sshd -t refused it") {
			t.Fatalf("finish = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("an SSH step waited on the service lock")
	}
	h2 := pendingSSHHost(t)
	c2 := h2.begin(t, false)
	h2.mu.Lock()
	defer h2.mu.Unlock()
	go func() {
		_, err := h2.AbandonSSHChange(context.Background(), c2)
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("abandoning waited on the service lock")
	}
}

// A network change, or a second SSH save's begin, holds s.mu while it waits
// for the journal lock behind a guarded socket move or a failed apply's
// put-back (systemctl, up to a minute). The drift read, which the Drift page
// polls, takes s.mu too: it must answer within its bound, saying the network
// changed during inspection, rather than hang for that minute.
func TestTheDriftReadDoesNotWaitOutAnSSHSocketMove(t *testing.T) {
	h := pendingSSHHost(t)
	change := h.begin(t, true)
	h.write(t, true)
	old := driftServiceWait
	driftServiceWait = 200 * time.Millisecond
	t.Cleanup(func() { driftServiceWait = old })

	moving, finish := make(chan struct{}), make(chan struct{})
	guarded := make(chan error, 1)
	go func() {
		guarded <- h.GuardSSHChange(change, func() error { close(moving); <-finish; return nil })
	}()
	<-moving
	begun := make(chan error, 1)
	go func() {
		_, err := h.BeginSSHChange(WithPendingConfirmation(context.Background(), 8),
			[]SSHFile{{Path: h.dropIn, Candidate: []byte("Port 2200\n")}}, "")
		begun <- err
	}()
	// The second begin now holds s.mu and waits on the journal.
	for deadline := time.Now().Add(5 * time.Second); h.mu.TryLock(); {
		h.mu.Unlock()
		if time.Now().After(deadline) {
			close(finish)
			t.Fatal("the second begin never took s.mu")
		}
		time.Sleep(5 * time.Millisecond)
	}

	start := time.Now()
	report := h.Drift(context.Background())
	took := time.Since(start)
	close(finish)
	if took > 3*time.Second {
		t.Fatalf("the drift read waited %v behind the socket move", took)
	}
	if report.Consistent || report.Status != "unknown" || report.RepairPlan.Status != "blocked" {
		t.Fatalf("a read taken while a change held the network = consistent %v, status %s, plan %s",
			report.Consistent, report.Status, report.RepairPlan.Status)
	}
	if err := <-guarded; err != nil {
		t.Fatal(err)
	}
	var readOnly *ReadOnlyError
	if err := <-begun; !errors.As(err, &readOnly) {
		t.Fatalf("the second begin = %v, want the earlier change's refusal", err)
	}
	// With nothing holding s.mu, the read takes it as before.
	if !h.lockWithin(context.Background(), 0) {
		t.Fatal("s.mu is still held")
	}
	h.mu.Unlock()
}

// An immediate SSH save checks for a pending change when it is asked for,
// then its job may wait behind that change's write. If the pending apply
// fails after writing, it puts its own files back, the immediate plan passes
// as current and writes, and then the pending change's put-back restores
// its snapshot over that save. So the immediate write refuses while an SSH
// change is unsettled, and holds the journal while it writes.
func TestAnImmediateSSHWriteRefusesWhileAnSSHChangeIsOpen(t *testing.T) {
	h := pendingSSHHost(t)
	if release, err := h.HoldImmediateSSHWrite(); err != nil {
		t.Fatalf("no journal: %v", err)
	} else {
		release()
	}
	change := h.begin(t, false)
	var open *SSHChangeOpenError
	if _, err := h.HoldImmediateSSHWrite(); !errors.As(err, &open) || open.Phase != sshBegun {
		t.Fatalf("begun: %v", err)
	}
	h.write(t, false)
	if _, err := h.HoldImmediateSSHWrite(); !errors.As(err, &open) || open.Phase != "prepared" {
		t.Fatalf("written, before its finish: %v", err)
	}
	if _, err := h.FinishSSHChange(context.Background(), change, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := h.HoldImmediateSSHWrite(); !errors.As(err, &open) || open.Phase != "awaiting_confirmation" {
		t.Fatalf("awaiting confirmation: %v", err)
	}
	if err := RecoverNetwork(context.Background(), h.paths.Dir, change.ID); err != nil {
		t.Fatal(err)
	}

	// Settled, the write goes ahead and holds the journal until it is done.
	release, err := h.HoldImmediateSSHWrite()
	if err != nil {
		t.Fatalf("settled: %v", err)
	}
	locked := make(chan struct{})
	go func() {
		lock, err := lockChange(h.paths.Dir)
		if err == nil {
			unlockChange(lock)
		}
		close(locked)
	}()
	select {
	case <-locked:
		t.Fatal("the journal was free while the immediate write held it")
	case <-time.After(100 * time.Millisecond):
	}
	release()
	release()
	<-locked

	// A network journal of another subsystem never names sshd's files.
	j := &changeJournal{Paths: h.paths, ChangeStatus: ChangeStatus{ID: "routes", Generation: strings.Repeat("c", 64), Phase: "awaiting_confirmation"}}
	if err := j.save(); err != nil {
		t.Fatal(err)
	}
	if release, err := h.HoldImmediateSSHWrite(); err != nil {
		t.Fatalf("another subsystem's open change: %v", err)
	} else {
		release()
	}
}

func TestSSHChangeAcceptsOnlyAPendingOwnerAndAnArmedWatchdog(t *testing.T) {
	files := func(h *sshHost) []SSHFile { return []SSHFile{{Path: h.dropIn, Candidate: []byte("x")}} }
	t.Run("immediate", func(t *testing.T) {
		h := pendingSSHHost(t)
		if _, err := h.BeginSSHChange(context.Background(), files(h), ""); err == nil {
			t.Fatal("an apply with no pending owner enrolled")
		}
	})
	t.Run("no independent recovery", func(t *testing.T) {
		h := pendingSSHHost(t)
		h.independentRecovery = false
		if _, err := h.BeginSSHChange(WithPendingConfirmation(context.Background(), 7), files(h), ""); err == nil {
			t.Fatal("enrolled without a watchdog")
		}
	})
	t.Run("arming fails", func(t *testing.T) {
		h := pendingSSHHost(t)
		h.rec.replies = append([]reply{{prefix: "systemd-run", err: errors.New("no manager")}}, h.rec.replies...)
		if _, err := h.BeginSSHChange(WithPendingConfirmation(context.Background(), 7), files(h), ""); err == nil {
			t.Fatal("enrolled with an unarmed watchdog")
		}
		j, _ := readChange(h.paths.Dir)
		if j.Phase != "recovered" || j.Watchdog != "failed_to_arm" {
			t.Fatalf("unarmed journal=%+v", j.ChangeStatus)
		}
	})
	t.Run("another pending change", func(t *testing.T) {
		h := pendingSSHHost(t)
		h.begin(t, false)
		if _, err := h.BeginSSHChange(WithPendingConfirmation(context.Background(), 7), files(h), ""); err == nil {
			t.Fatal("a second change enrolled over an unresolved one")
		}
	})
}

func TestSSHJournalRefusesForeignFilesAndCommands(t *testing.T) {
	h := pendingSSHHost(t)
	ctx := WithPendingConfirmation(context.Background(), 7)
	for _, f := range []SSHFile{{Path: "/etc/passwd"}, {Path: filepath.Join(h.paths.SSH, "ssh_config")}, {Path: filepath.Join(filepath.Dir(h.paths.Unit), "evil.socket.d", sshSocketDropIn)}} {
		if _, err := h.BeginSSHChange(ctx, []SSHFile{f}, ""); err == nil {
			t.Fatalf("enrolled %s", f.Path)
		}
	}
	if _, err := h.BeginSSHChange(ctx, []SSHFile{{Path: h.dropIn}}, "getty.socket"); err == nil {
		t.Fatal("enrolled a foreign socket unit")
	}

	victim := filepath.Join(t.TempDir(), "victim")
	if err := os.WriteFile(victim, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, tamper := range map[string]func(*changeJournal){
		"file": func(j *changeJournal) {
			j.Files = append(j.Files, recoverySnapshot{Path: victim, Data: []byte("x"), Exists: true})
		},
		"command": func(j *changeJournal) {
			j.Commands = append(j.Commands, recoveryCommand{Tool: "sshd", Args: []string{"exec", "/bin/sh"}})
		},
		"tool": func(j *changeJournal) {
			j.Commands = []recoveryCommand{{Tool: "ip", Args: []string{"link", "del", "eth0"}}}
		},
		"owner": func(j *changeJournal) { j.Subsystem = "nginx" },
	} {
		t.Run(name, func(t *testing.T) {
			h := pendingSSHHost(t)
			change := h.begin(t, false)
			h.write(t, false)
			j, err := readChange(h.paths.Dir)
			if err != nil {
				t.Fatal(err)
			}
			tamper(j)
			if err := j.save(); err != nil {
				t.Fatal(err)
			}
			before := len(h.rec.commands())
			if err := RecoverNetwork(context.Background(), h.paths.Dir, change.ID); err == nil {
				t.Fatal("a tampered SSH journal was recovered")
			}
			if got, _ := os.ReadFile(victim); string(got) != "keep" {
				t.Fatal("recovery wrote outside sshd's files")
			}
			if got, _ := os.ReadFile(h.dropIn); string(got) != "Port 2222\n" {
				t.Fatal("recovery acted before validating the journal")
			}
			if len(h.rec.commands()) != before {
				t.Fatalf("recovery ran commands: %v", h.rec.commands()[before:])
			}
		})
	}
}

func TestSSHChangeStatusKeepsSnapshotsOutOfTheAPI(t *testing.T) {
	h := pendingSSHHost(t)
	change := h.begin(t, false)
	h.write(t, false)
	if _, err := h.FinishSSHChange(context.Background(), change, nil); err != nil {
		t.Fatal(err)
	}
	view, err := h.ConfirmationStatus(context.Background(), 7)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(view)
	if strings.Contains(string(body), "Include") || strings.Contains(string(body), "files") || strings.Contains(string(body), h.dropIn) {
		t.Fatalf("status leaked the private snapshot: %s", body)
	}
	info, err := os.Stat(filepath.Join(h.paths.Dir, recoveryFile))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("journal mode=%v,%v", info, err)
	}
}

// The backend applies, dies, and the standalone recovery entry point the timer
// runs restores sshd's files from the journal alone. Its systemctl is a fake
// on a PATH holding nothing else, so the host's own sshd is never touched.
func TestSSHRecoveryRunsInTheStandaloneHelperAfterTheBackendDies(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	calls := filepath.Join(dir, "systemctl.calls")
	script := "#!/bin/sh\necho \"$*\" >> " + calls + "\n"
	if err := os.WriteFile(filepath.Join(bin, "systemctl"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	invoke := func(mode string) *exec.Cmd {
		cmd := exec.Command(os.Args[0], "-test.run=^TestSSHRecoveryProcessFixture$")
		cmd.Env = append(os.Environ(), "JD_SSH_FIXTURE_DIR="+dir, "JD_SSH_FIXTURE_MODE="+mode)
		if mode == "recover" {
			cmd.Env = append(cmd.Env, "PATH="+bin)
		}
		return cmd
	}
	out, err := invoke("apply").CombinedOutput()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 84 {
		t.Fatalf("backend fixture did not die after the SSH apply: %v %s", err, out)
	}
	dropIn := filepath.Join(dir, "ssh", "sshd_config.d", sshManagedDropIn)
	if got, _ := os.ReadFile(dropIn); string(got) != "PasswordAuthentication no\n" {
		t.Fatalf("candidate not in place before recovery: %q", got)
	}
	if out, err := invoke("recover").CombinedOutput(); err != nil {
		t.Fatalf("standalone recovery: %v %s", err, out)
	}
	if got, _ := os.ReadFile(dropIn); string(got) != "PasswordAuthentication yes\n" {
		t.Fatalf("previous drop-in not restored: %q", got)
	}
	if got, _ := os.ReadFile(calls); string(got) != "reload-or-restart ssh\n" {
		t.Fatalf("standalone helper ran %q", got)
	}
	j, err := readChange(filepath.Join(dir, "network"))
	if err != nil || j.Phase != "recovered" || j.Subsystem != "sshd" {
		t.Fatalf("journal=%+v,%v", j, err)
	}
}

func TestSSHRecoveryProcessFixture(t *testing.T) {
	dir := os.Getenv("JD_SSH_FIXTURE_DIR")
	if dir == "" {
		return
	}
	paths := Paths{Dir: filepath.Join(dir, "network"), Unit: filepath.Join(dir, "systemd", UnitName), SSH: filepath.Join(dir, "ssh")}
	if os.Getenv("JD_SSH_FIXTURE_MODE") == "recover" {
		if err := RecoverNetworkStandalone(context.Background(), paths.Dir, "pending"); err != nil {
			t.Fatal(err)
		}
		return
	}
	dropIn := filepath.Join(paths.SSH, "sshd_config.d", sshManagedDropIn)
	if err := os.MkdirAll(filepath.Dir(dropIn), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dropIn, []byte("PasswordAuthentication yes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	has = func(name string) bool { return name == "systemctl" || name == "systemd-run" }
	run = func(context.Context, string, ...string) (string, error) { return "", nil }
	s := New(Options{Paths: paths, IndependentRecovery: true})
	s.recoveryInstalled = true
	change, err := s.BeginSSHChange(WithPendingConfirmation(context.Background(), 7), []SSHFile{{Path: dropIn, Candidate: []byte("PasswordAuthentication no\n")}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dropIn, []byte("PasswordAuthentication no\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.FinishSSHChange(context.Background(), change, nil); err != nil {
		t.Fatal(err)
	}
	os.Exit(84)
}

// Going back to an older version is refused while an SSH change is in any
// phase that has not settled, begun included: 0.9.21 refuses such a journal
// and then every network change after it. A settled one, or another
// subsystem's open change, lets it go on, and the step runs under the lock
// every SSH write takes.
func TestGoingBackWaitsForEverySSHChangeToSettle(t *testing.T) {
	h := pendingSSHHost(t)
	ran := 0
	step := func() error { ran++; return nil }
	absent := filepath.Join(t.TempDir(), "absent")
	if err := WithSSHChangesSettled(t.Context(), absent, step); err != nil || ran != 1 {
		t.Fatalf("no journal directory: ran=%d err=%v", ran, err)
	}
	if _, err := os.Stat(absent); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the journal directory was created")
	}
	if err := WithSSHChangesSettled(t.Context(), h.paths.Dir, step); err != nil || ran != 2 {
		t.Fatalf("no journal: ran=%d err=%v", ran, err)
	}

	change := h.begin(t, false)
	var open *SSHChangeUnsettledError
	if err := WithSSHChangesSettled(t.Context(), h.paths.Dir, step); !errors.As(err, &open) || open.Phase != sshBegun || ran != 2 {
		t.Fatalf("begun: ran=%d err=%v", ran, err)
	}
	if !strings.Contains(open.Error(), "Nothing was changed") || !strings.Contains(open.Error(), change.ID) {
		t.Fatalf("message = %q", open.Error())
	}
	h.write(t, false)
	if _, err := h.FinishSSHChange(context.Background(), change, nil); err != nil {
		t.Fatal(err)
	}
	if err := WithSSHChangesSettled(t.Context(), h.paths.Dir, step); !errors.As(err, &open) || open.Phase != "awaiting_confirmation" {
		t.Fatalf("awaiting confirmation: %v", err)
	}
	if err := RecoverNetwork(context.Background(), h.paths.Dir, change.ID); err != nil {
		t.Fatal(err)
	}

	held := make(chan struct{})
	if err := WithSSHChangesSettled(t.Context(), h.paths.Dir, func() error {
		go func() {
			lock, err := lockChange(h.paths.Dir)
			if err == nil {
				unlockChange(lock)
			}
			close(held)
		}()
		select {
		case <-held:
			return errors.New("the journal was free while the step ran")
		case <-time.After(100 * time.Millisecond):
		}
		return step()
	}); err != nil || ran != 3 {
		t.Fatalf("settled: ran=%d err=%v", ran, err)
	}
	<-held

	j := &changeJournal{Paths: h.paths, ChangeStatus: ChangeStatus{ID: "routes", Generation: strings.Repeat("c", 64), Phase: "awaiting_confirmation"}}
	if err := j.save(); err != nil {
		t.Fatal(err)
	}
	if err := WithSSHChangesSettled(t.Context(), h.paths.Dir, step); err != nil || ran != 4 {
		t.Fatalf("another subsystem's open change: ran=%d err=%v", ran, err)
	}

	// A journal that cannot be read is not taken for a settled one.
	if err := os.WriteFile(filepath.Join(h.paths.Dir, recoveryFile), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WithSSHChangesSettled(t.Context(), h.paths.Dir, step); err == nil || ran != 4 {
		t.Fatalf("unreadable journal: ran=%d err=%v", ran, err)
	}
}

// A change that holds the journal lock is waited for only as long as the
// caller's context lasts, and then refused rather than hung on.
func TestGoingBackGivesUpOnALockHeldTooLong(t *testing.T) {
	dir := t.TempDir()
	lock, err := lockChange(dir)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 300*time.Millisecond)
	defer cancel()
	ran := false
	err = WithSSHChangesSettled(ctx, dir, func() error { ran = true; return nil })
	if err == nil || ran || !strings.Contains(err.Error(), "Nothing was changed") {
		t.Fatalf("ran=%v err=%v", ran, err)
	}
	unlockChange(lock)
	if err := WithSSHChangesSettled(t.Context(), dir, func() error { ran = true; return nil }); err != nil || !ran {
		t.Fatalf("free lock: ran=%v err=%v", ran, err)
	}
}
