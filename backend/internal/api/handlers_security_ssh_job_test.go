package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netx"
)

// sshJobLines is the job's output, for the words it ends on. The embedded
// Emitter is nil: a job that tried to run a command would panic the test.
type sshJobLines struct {
	jobs.Emitter
	said []string
}

func (l *sshJobLines) Status(format string, args ...any) {
	l.said = append(l.said, fmt.Sprintf(format, args...))
}
func (l *sshJobLines) Line(_, text string) { l.said = append(l.said, text) }

var _ jobs.Emitter = (*sshJobLines)(nil)

// sshJobJournal is a begun SSH change as BeginSSHChange leaves it, written by
// hand: beginning one for real arms a systemd timer.
func sshJobJournal(t *testing.T, s *Server) (*netx.SSHChange, func() map[string]any, string) {
	t.Helper()
	original := s.modules.network
	t.Cleanup(func() { s.modules.network = original })
	dir := t.TempDir()
	paths := netx.Paths{Dir: filepath.Join(dir, "network"), Sysctl: filepath.Join(dir, "sysctl"),
		Unit: filepath.Join(dir, "unit"), SSH: filepath.Join(dir, "ssh")}
	if err := os.MkdirAll(paths.Dir, 0o700); err != nil {
		t.Fatal(err)
	}
	s.modules.network = netx.New(netx.Options{Paths: paths})
	expires := time.Now().Add(time.Minute)
	j := map[string]any{"id": "ssh-job", "phase": "begun", "subsystem": "sshd", "generation": strings.Repeat("a", 64),
		"updatedAt": time.Now(), "watchdog": "armed", "runtime": "not_applied", "persistence": "not_written",
		"boot": "not_applicable", "ownerUserId": int64(7), "expiresAt": expires, "paths": paths, "files": []any{},
		"commands": []any{map[string]any{"tool": "sshd", "args": []string{"reload"}}}}
	b, _ := json.Marshal(j)
	file := filepath.Join(paths.Dir, "change.json")
	if err := os.WriteFile(file, b, 0o600); err != nil {
		t.Fatal(err)
	}
	read := func() map[string]any {
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]any{}
		if err := json.Unmarshal(b, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	return &netx.SSHChange{ID: "ssh-job", ExpiresAt: expires}, read, paths.Dir
}

// standInApply replaces the apply the job runs for one test.
func standInApply(t *testing.T, apply func(hold func() (func(), error), guard func(func() error) error) (*netsec.SSHApplyResult, error)) {
	t.Helper()
	old := applyPendingSSHPlan
	t.Cleanup(func() { applyPendingSSHPlan = old })
	applyPendingSSHPlan = func(_ *Server, _ context.Context, _ *netsec.SSHApplyPlan, _ jobs.Emitter,
		hold func() (func(), error), guard func(func() error) error) (*netsec.SSHApplyResult, error) {
		return apply(hold, guard)
	}
}

// The pending SSH job against a real journal: the hold it gives the apply,
// the abandon when nothing was written, the guard on the socket move, and the
// words it ends on in each case. Nothing here reaches systemctl: no branch
// taken puts files back through the journal.
func TestThePendingSSHJobHoldsAbandonsAndGuards(t *testing.T) {
	_, s := newClient(t)

	t.Run("the timer settled it before the write", func(t *testing.T) {
		change, read, dir := sshJobJournal(t, s)
		// The watchdog fires while the apply waits on another's write.
		if err := netx.RecoverNetwork(context.Background(), dir, change.ID); err != nil {
			t.Fatal(err)
		}
		standInApply(t, func(hold func() (func(), error), _ func(func() error) error) (*netsec.SSHApplyResult, error) {
			release, err := hold()
			if err == nil {
				release()
				t.Fatal("a settled change was held for its write")
			}
			return &netsec.SSHApplyResult{}, err
		})
		err := s.pendingSSHJob(change, &netsec.SSHApplyPlan{})(context.Background(), &sshJobLines{})
		if !errors.Is(err, netx.ErrSSHChangeSettled) || !strings.HasSuffix(err.Error(), "; nothing was written") {
			t.Fatalf("job = %v", err)
		}
		if j := read(); j["phase"] != "recovered" || j["runtime"] != "not_applied" {
			t.Fatalf("journal = %v", j)
		}
	})

	t.Run("refused as stale, it is abandoned without a restore", func(t *testing.T) {
		change, read, _ := sshJobJournal(t, s)
		standInApply(t, func(func() (func(), error), func(func() error) error) (*netsec.SSHApplyResult, error) {
			return &netsec.SSHApplyResult{}, netsec.ErrSSHChanged
		})
		err := s.pendingSSHJob(change, &netsec.SSHApplyPlan{})(context.Background(), &sshJobLines{})
		if !errors.Is(err, netsec.ErrSSHChanged) || !strings.HasSuffix(err.Error(), "; nothing was written") {
			t.Fatalf("job = %v", err)
		}
		if j := read(); j["phase"] != "recovered" || j["persistence"] != "not_written" || j["watchdog"] != "recovered" {
			t.Fatalf("journal = %v", j)
		}
	})

	t.Run("the timer put it back before the socket moved", func(t *testing.T) {
		change, read, dir := sshJobJournal(t, s)
		standInApply(t, func(hold func() (func(), error), guard func(func() error) error) (*netsec.SSHApplyResult, error) {
			release, err := hold()
			if err != nil {
				t.Fatal(err)
			}
			if j := read(); j["phase"] != "prepared" {
				t.Fatalf("held, the journal reads %v", j["phase"])
			}
			release()
			// What the watchdog leaves once it has put the files back.
			j := read()
			j["phase"], j["runtime"], j["persistence"], j["watchdog"] = "recovered", "restored", "restored", "recovered"
			b, _ := json.Marshal(j)
			if err := os.WriteFile(filepath.Join(dir, "change.json"), b, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := guard(func() error { t.Fatal("the socket moved after the restore"); return nil }); err != nil {
				return &netsec.SSHApplyResult{Written: true}, err
			}
			return &netsec.SSHApplyResult{Written: true}, nil
		})
		err := s.pendingSSHJob(change, &netsec.SSHApplyPlan{})(context.Background(), &sshJobLines{})
		if err == nil || err.Error() != "the previous SSH configuration was restored: "+netx.ErrSSHChangeRestored.Error() {
			t.Fatalf("job = %v", err)
		}
	})

	t.Run("written and moved, it waits for the confirmation", func(t *testing.T) {
		change, read, _ := sshJobJournal(t, s)
		moved := false
		standInApply(t, func(hold func() (func(), error), guard func(func() error) error) (*netsec.SSHApplyResult, error) {
			release, err := hold()
			if err != nil {
				t.Fatal(err)
			}
			release()
			if err := guard(func() error { moved = true; return nil }); err != nil {
				t.Fatal(err)
			}
			return &netsec.SSHApplyResult{Written: true, Valid: true, Reloaded: true}, nil
		})
		lines := &sshJobLines{}
		if err := s.pendingSSHJob(change, &netsec.SSHApplyPlan{})(context.Background(), lines); err != nil || !moved {
			t.Fatalf("job = %v, moved = %v", err, moved)
		}
		if j := read(); j["phase"] != "awaiting_confirmation" || j["runtime"] != "applied" {
			t.Fatalf("journal = %v", j)
		}
		if last := lines.said[len(lines.said)-1]; !strings.HasPrefix(last, "Applied until confirmed.") {
			t.Fatalf("job said %q", last)
		}
	})
}

// An immediate SSH job may wait behind a pending apply's write. If that
// apply failed after writing and put its own files back, the immediate plan
// passes as current; written then, it would be undone by the pending
// change's put-back after it said done. So its write refuses while an SSH
// change is unsettled, saying nothing was written, and goes ahead once the
// change is settled.
func TestTheImmediateSSHJobRefusesWhileAPendingChangeIsOpen(t *testing.T) {
	_, s := newClient(t)
	change, _, dir := sshJobJournal(t, s)
	wrote := false
	standInImmediate := func(t *testing.T) {
		t.Helper()
		old := applyImmediateSSHPlan
		t.Cleanup(func() { applyImmediateSSHPlan = old })
		applyImmediateSSHPlan = func(_ *Server, _ context.Context, _ *netsec.SSHApplyPlan, _ jobs.Emitter,
			hold func() (func(), error)) (*netsec.SSHApplyResult, error) {
			if hold == nil {
				t.Fatal("the immediate write was given no hold")
			}
			release, err := hold()
			if err != nil {
				return &netsec.SSHApplyResult{}, err
			}
			defer release()
			wrote = true
			return &netsec.SSHApplyResult{Written: true, Valid: true, Reloaded: true}, nil
		}
	}
	standInImmediate(t)

	err := s.immediateSSHJob(&netsec.SSHApplyPlan{})(context.Background(), &sshJobLines{})
	if err == nil || wrote || !strings.Contains(err.Error(), "being applied or put back") ||
		!strings.HasSuffix(err.Error(), "Nothing was written") {
		t.Fatalf("with a begun SSH change: err %v, wrote %v", err, wrote)
	}

	// The watchdog settles the begun change (nothing to put back), and the
	// save goes ahead.
	if err := netx.RecoverNetwork(context.Background(), dir, change.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.immediateSSHJob(&netsec.SSHApplyPlan{})(context.Background(), &sshJobLines{}); err != nil || !wrote {
		t.Fatalf("once settled: err %v, wrote %v", err, wrote)
	}
}

// The immediate SSH job's words follow its error's causes in order: a held
// write first, then a put-back that failed, which nothing after may call
// restored, then the rejection and the value not in force, which may.
func TestTheImmediateSSHJobNeverSaysRestoredOverAFailedPutBack(t *testing.T) {
	_, s := newClient(t)
	original := s.modules.network
	t.Cleanup(func() { s.modules.network = original })
	s.modules.network = nil
	old := applyImmediateSSHPlan
	t.Cleanup(func() { applyImmediateSSHPlan = old })
	restoreFailed := fmt.Errorf("%w: putting /etc/ssh/sshd_config.d/00-just-dashboard.conf back: read-only file system", netsec.ErrSSHRestore)
	for _, tc := range []struct {
		name     string
		err      error
		restored bool
	}{
		{"rejected, put back", netsec.ErrSSHInvalid, true},
		{"rejected, put-back failed", fmt.Errorf("%w; %w", netsec.ErrSSHInvalid, restoreFailed), false},
		{"not in force, put back", fmt.Errorf("%w: port", netsec.ErrSSHNotInForce), true},
		{"not in force, put-back failed", fmt.Errorf("%w; %w", fmt.Errorf("%w: port", netsec.ErrSSHNotInForce), restoreFailed), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			applyImmediateSSHPlan = func(*Server, context.Context, *netsec.SSHApplyPlan, jobs.Emitter, func() (func(), error)) (*netsec.SSHApplyResult, error) {
				return &netsec.SSHApplyResult{Written: true}, tc.err
			}
			err := s.immediateSSHJob(&netsec.SSHApplyPlan{})(context.Background(), &sshJobLines{})
			if err == nil || strings.Contains(err.Error(), "restored") != tc.restored {
				t.Fatalf("job = %v", err)
			}
			if !tc.restored && !errors.Is(err, netsec.ErrSSHRestore) {
				t.Fatalf("the failed put-back was not passed on: %v", err)
			}
		})
	}
	// A held write is said as held whatever else the error carries.
	applyImmediateSSHPlan = func(*Server, context.Context, *netsec.SSHApplyPlan, jobs.Emitter, func() (func(), error)) (*netsec.SSHApplyResult, error) {
		return &netsec.SSHApplyResult{}, errors.Join(&netx.SSHChangeOpenError{Phase: "awaiting_confirmation"}, restoreFailed)
	}
	if err := s.immediateSSHJob(&netsec.SSHApplyPlan{})(context.Background(), &sshJobLines{}); err == nil || !strings.HasSuffix(err.Error(), "Nothing was written") {
		t.Fatalf("held: %v", err)
	}
}

// A pending job whose apply could not put its files back, and whose journal
// then did, says both in that order; a journal that could not either says
// recovery needs attention.
func TestThePendingSSHJobSaysWhichPutBackFailed(t *testing.T) {
	restoreFailed := fmt.Errorf("%w; %w", netsec.ErrSSHInvalid, fmt.Errorf("%w: read-only file system", netsec.ErrSSHRestore))
	err := pendingSSHFinishError(&netx.ChangeStatus{Phase: "recovered"}, restoreFailed)
	if !strings.HasPrefix(err.Error(), "the apply could not put the previous SSH configuration back itself, and the recovery journal then restored it") {
		t.Errorf("own put-back failed, journal's done: %v", err)
	}
	if err := pendingSSHFinishError(&netx.ChangeStatus{Phase: "recovered"}, netsec.ErrSSHInvalid); !strings.HasPrefix(err.Error(), "the previous SSH configuration was restored: ") {
		t.Errorf("put back: %v", err)
	}
	if err := pendingSSHFinishError(&netx.ChangeStatus{Phase: "degraded"}, restoreFailed); !strings.HasPrefix(err.Error(), "SSH recovery needs attention: ") {
		t.Errorf("degraded: %v", err)
	}
	if err := pendingSSHFinishError(nil, restoreFailed); !strings.HasPrefix(err.Error(), "SSH recovery needs attention: ") {
		t.Errorf("no status: %v", err)
	}
}
