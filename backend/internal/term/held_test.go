package term

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/ptyhold"
)

// heldManager is a manager whose holders are this test binary, started as a
// detached process of its own rather than as a systemd unit.
func heldManager(t *testing.T, dir string) *Manager {
	t.Helper()
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	m := NewManager(true, "/bin/sh", me.Username)
	if _, err := m.Account(); err != nil {
		t.Skipf("no account to open a session as: %v", err)
	}
	m.SetClipboardRootForTest(t.TempDir())
	m.SetHolderLauncherForTest(dir, testHolderLauncher)
	return m
}

func startTestHolder(socket string) (*exec.Cmd, error) {
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(), "JD_TEST_HOLDER="+socket)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return cmd, nil
}

func testHolderLauncher(_ context.Context, _ string, socket string) error {
	cmd, err := startTestHolder(socket)
	if err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}

// Shutdown deliberately leaves shells running for the next manager. Tests
// without a handoff own the holders they start and must reap each one before
// its socket directory and the shell's temporary home go away.
func ownedHeldManager(t *testing.T) *Manager {
	t.Helper()
	m := heldManager(t, t.TempDir())
	m.SetHolderLauncherForTest(m.holders, func(_ context.Context, id, socket string) error {
		cmd, err := startTestHolder(socket)
		if err != nil {
			return err
		}
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		t.Cleanup(func() {
			if err := m.Kill(context.Background(), id); err != nil && !errors.Is(err, ErrNotFound) {
				t.Errorf("closing test window: %v", err)
			}
			// A broken link must not strand the holder or its shell.
			cmd.Process.Signal(syscall.SIGTERM)
			select {
			case err := <-done:
				if err != nil {
					t.Errorf("terminal fixture holder exited: %v", err)
				}
			case <-time.After(10 * time.Second):
				cmd.Process.Kill()
				<-done
				t.Error("terminal fixture holder did not exit after hangup")
			}
		})
		return nil
	})
	return m
}

func TestDirectSessionRequiresAHolder(t *testing.T) {
	m := NewManager(true, "/bin/sh", "")
	_, err := m.Create(context.Background(), CreateOptions{})
	if !errors.Is(err, ErrPersistenceUnavailable) {
		t.Fatalf("Create without a holder = %v", err)
	}
	if len(m.List()) != 0 || m.pending != 0 {
		t.Fatal("refusing an unprotected session consumed a slot")
	}
}

func TestHolderSetupFailureExplainsWhyNewTerminalsAreUnavailable(t *testing.T) {
	m := NewManager(true, "/bin/sh", "")
	err := m.HoldSessions(filepath.Join(t.TempDir(), strings.Repeat("x", 120)))
	if err == nil {
		t.Fatal("holder setup accepted an unusable socket path")
	}
	if m.Holding() || !errors.Is(m.PersistenceError(), ErrPersistenceUnavailable) ||
		!errors.Is(m.PersistenceError(), err) {
		t.Fatalf("setup error was not retained: %v", m.PersistenceError())
	}
}

// A separate manager process is essential here: calling Shutdown alone cannot
// prove that a crash, or losing every descriptor in a container rebuild, is safe.
func runHeldManagerProcess(dir string) error {
	me, err := user.Current()
	if err != nil {
		return err
	}
	m := NewManager(true, "/bin/sh", me.Username)
	m.SetClipboardRootForTest(filepath.Join(dir, "clipboard"))
	if os.Getenv("JD_TERMINAL_SYSTEMD_LIVE") == "1" {
		if err := m.HoldSessions(dir); err != nil {
			return err
		}
	} else {
		m.SetHolderLauncherForTest(dir, testHolderLauncher)
	}
	first, err := m.Create(context.Background(), CreateOptions{Title: "agents", Owner: "tester"})
	if err != nil {
		return err
	}
	second, err := m.NewDirectWindow(context.Background(), first.WorkspaceID, "second", "", 24, 80)
	if err != nil {
		return err
	}
	sessions := []*Session{first, second}
	for _, sess := range sessions {
		marker := filepath.Join(dir, sess.ID+".finished")
		command := fmt.Sprintf("while [ ! -f %q ]; do sleep 0.05; done; echo done > %q; echo offline-$((6*7))\n",
			filepath.Join(dir, "continue"), marker)
		if _, err := sess.Write([]byte(command)); err != nil {
			return err
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(sessions); err != nil {
		return err
	}
	_, err = io.Copy(io.Discard, os.Stdin)
	m.Shutdown()
	return err
}

func TestHeldWindowsSurviveManagerProcessExit(t *testing.T) {
	live := os.Getenv("JD_TERMINAL_SYSTEMD_LIVE") == "1"
	if live && os.Geteuid() != 0 {
		t.Fatal("live systemd terminal tests must run as root")
	}
	for _, crash := range []bool{false, true} {
		name := "restart"
		if crash {
			name = "crash"
		}
		t.Run(name, func(t *testing.T) {
			dir, err := os.MkdirTemp("/tmp", "jd-held-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(dir) })
			cmd := exec.Command(os.Args[0])
			cmd.Env = append(os.Environ(), "JD_TEST_TERMINAL_MANAGER="+dir)
			cmd.Stderr = os.Stderr
			in, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			out, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				in.Close()
				if cmd.ProcessState == nil {
					cmd.Process.Kill()
					cmd.Wait()
				}
			})
			// Recovery and cleanup own every holder even if an assertion fails.
			holders := dir
			if live {
				holders = filepath.Join(dir, "terminal")
			}
			back := heldManager(t, holders)
			t.Cleanup(func() {
				back.adopt()
				for _, sess := range back.List() {
					back.Kill(context.Background(), sess.ID)
				}
			})
			var started []*Session
			if err := json.NewDecoder(out).Decode(&started); err != nil {
				t.Fatal(err)
			}
			if len(started) != 2 {
				t.Fatalf("started %d windows, want two", len(started))
			}
			if live {
				// Rebuilding replaces the installed executable while old holders pin
				// its inode. A trailing byte changes the build without changing ELF.
				binary := filepath.Join(holders, holderName)
				original, err := os.ReadFile(binary)
				if err != nil {
					t.Fatal(err)
				}
				rebuilt := filepath.Join(dir, "rebuilt-holder")
				if err := os.WriteFile(rebuilt, append(original, 0), 0o600); err != nil {
					t.Fatal(err)
				}
				if err := installHolder(rebuilt, binary); err != nil {
					t.Fatal(err)
				}
			}
			if crash {
				if err := cmd.Process.Kill(); err != nil {
					t.Fatal(err)
				}
			} else {
				in.Close()
			}
			if err := cmd.Wait(); err != nil && !crash {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, "continue"), nil, 0o600); err != nil {
				t.Fatal(err)
			}
			for _, previous := range started {
				deadline := time.Now().Add(10 * time.Second)
				for {
					if data, err := os.ReadFile(filepath.Join(dir, previous.ID+".finished")); err == nil && string(data) == "done\n" {
						break
					}
					if time.Now().After(deadline) {
						t.Fatal("work did not finish while the manager and all viewers were gone")
					}
					time.Sleep(10 * time.Millisecond)
				}
				if err := syscall.Kill(previous.PID, 0); err != nil {
					t.Fatalf("terminal ended with manager: %v", err)
				}
			}
			if live {
				if err := back.HoldSessions(dir); err != nil {
					t.Fatal(err)
				}
			} else {
				back.adopt()
			}
			for _, previous := range started {
				sess, err := back.Get(previous.ID)
				if err != nil {
					t.Fatal(err)
				}
				if sess.PID != previous.PID || sess.WorkspaceID != previous.WorkspaceID || sess.WindowName != previous.WindowName {
					t.Fatalf("window identity changed: %+v", sess)
				}
				// Advance maintenance past the old timeout while no browser is attached.
				sess.mu.Lock()
				sess.lastActive = time.Now().Add(-48 * time.Hour)
				sess.mu.Unlock()
				back.cleanupClipboardAt(time.Now().Add(72 * time.Hour))
				snapshot, id, output, err := sess.Subscribe()
				if err != nil {
					t.Fatal(err)
				}
				await(t, output, string(snapshot), "offline-42")
				if _, err := sess.Write([]byte("echo recovered-$((6*7+1))\n")); err != nil {
					t.Fatal(err)
				}
				await(t, output, "", "recovered-43")
				sess.Unsubscribe(id)
			}
		})
	}
}

func TestHolderSetupFailureStillAdoptsRunningWindows(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("holder setup requires root")
	}
	dir, err := os.MkdirTemp("/tmp", "jd-held-adopt-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	holders := filepath.Join(dir, "terminal")
	if err := os.Mkdir(holders, 0o700); err != nil {
		t.Fatal(err)
	}
	first := heldManager(t, holders)
	sess, err := first.Create(context.Background(), CreateOptions{Title: "agent"})
	if err != nil {
		t.Fatal(err)
	}
	first.Shutdown()
	back := heldManager(t, holders)
	t.Cleanup(func() { back.Kill(context.Background(), sess.ID) })
	// Make installing a new binary fail even when one is beside the test binary.
	if err := os.Mkdir(filepath.Join(holders, holderName), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := back.HoldSessions(dir); err == nil || back.Holding() {
		t.Fatal("new holder setup should have failed")
	}
	recovered, err := back.Get(sess.ID)
	if err != nil {
		t.Fatalf("setup failure hid existing work: %v", err)
	}
	if recovered.PID != sess.PID {
		t.Fatal("setup failure replaced the running shell")
	}
	if _, err := back.Create(context.Background(), CreateOptions{}); !errors.Is(err, ErrPersistenceUnavailable) {
		t.Fatalf("setup failure allowed an unprotected terminal: %v", err)
	}
	snapshot, id, output, err := recovered.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer recovered.Unsubscribe(id)
	if _, err := recovered.Write([]byte("echo survived-$((6*7))\n")); err != nil {
		t.Fatal(err)
	}
	await(t, output, string(snapshot), "survived-42")
}

// heldReplay is what the holder behind socket keeps for a dashboard coming
// back, read the way one reads it: by attaching and taking the replay.
func heldReplay(socket string) string {
	link, hello, f, err := ptyhold.Attach(socket)
	if err != nil {
		return ""
	}
	link.Close()
	f.Close()
	return string(hello.Past)
}

// waitFor polls until cond holds. The deadline is far past what a passing run
// needs, so a loaded machine makes the test slower rather than wrong.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// await reads a subscription until its output contains want.
func await(t *testing.T, out <-chan []byte, seen, want string) string {
	t.Helper()
	timeout := time.After(10 * time.Second)
	for !strings.Contains(seen, want) {
		select {
		case chunk, ok := <-out:
			if !ok {
				t.Fatalf("output ended waiting for %q; saw %q", want, seen)
			}
			seen += string(chunk)
		case <-timeout:
			t.Fatalf("timed out waiting for %q; saw %q", want, seen)
		}
	}
	return seen
}

// The reason held sessions exist: the dashboard going away — a restart, an
// upgrade — leaves the shell running, the next dashboard takes it back under
// the same name with what it printed meanwhile, and closing it still ends it.
func TestHeldSessionOutlivesTheManager(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	first := heldManager(t, dir)
	sess, err := first.Create(ctx, CreateOptions{Title: "agent", Owner: "tester", Rows: 24, Cols: 80})
	if err != nil {
		t.Fatal(err)
	}
	if sess.holder == nil {
		t.Fatal("the session was not held")
	}
	_, id, out, err := sess.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sess.Write([]byte("echo marker-$((6*7))\n")); err != nil {
		t.Fatal(err)
	}
	await(t, out, "", "marker-42")
	sess.Unsubscribe(id)
	// Printed while no dashboard is there to read it: the shell waits for the
	// gate, which opens only once the manager is gone.
	gate := filepath.Join(t.TempDir(), "gone")
	if _, err := sess.Write([]byte("until [ -e '" + gate + "' ]; do sleep 0.05; done; echo meanwhile-$((6*7+1))\n")); err != nil {
		t.Fatal(err)
	}
	first.Shutdown()
	if err := syscall.Kill(sess.PID, 0); err != nil {
		t.Fatalf("the shell ended with the manager: %v", err)
	}
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, sess.ID+".sock")
	waitFor(t, "the holder to keep what the shell printed meanwhile", func() bool {
		return strings.Contains(heldReplay(socket), "meanwhile-43")
	})

	second := heldManager(t, dir)
	second.adopt()
	back, err := second.Get(sess.ID)
	if err != nil {
		t.Fatalf("the new manager did not take the session back: %v", err)
	}
	if meta := back.Meta(); meta.Title != "agent" || !meta.Named {
		t.Fatalf("title came back as %+v", meta)
	}
	if back.WorkspaceID != sess.WorkspaceID || back.WindowName != sess.WindowName ||
		back.Owner != "tester" || back.PID != sess.PID {
		t.Fatalf("adopted %+v, want the session %+v", back, sess)
	}
	snapshot, _, out, err := back.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(snapshot), "marker-42") ||
		!strings.Contains(string(snapshot), "meanwhile-43") {
		t.Fatalf("history after adoption = %q", snapshot)
	}
	if _, err := back.Write([]byte("echo again-$((6*7+2))\n")); err != nil {
		t.Fatal(err)
	}
	await(t, out, "", "again-44")

	if err := second.KillWorkspace(ctx, sess.WorkspaceID); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for syscall.Kill(sess.PID, 0) == nil {
		if time.Now().After(deadline) {
			t.Fatalf("shell %d is still running after its session was closed", sess.PID)
		}
		time.Sleep(50 * time.Millisecond)
	}
	for {
		if _, err := os.Stat(dir + "/" + sess.ID + ".sock"); os.IsNotExist(err) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the holder outlived its session")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// A socket nobody answers on is what a holder killed outright leaves behind,
// and adoption clears it rather than tripping over it at every boot.
func TestAdoptClearsAbandonedSockets(t *testing.T) {
	dir := t.TempDir()
	m := heldManager(t, dir)
	stale := dir + "/0123456789abcdef.sock"
	fd, err := syscall.Socket(syscall.AF_UNIX, syscall.SOCK_SEQPACKET, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := syscall.Bind(fd, &syscall.SockaddrUnix{Name: stale}); err != nil {
		t.Fatal(err)
	}
	syscall.Close(fd)
	m.adopt()
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Fatalf("stale socket survived adoption: %v", err)
	}
	if len(m.List()) != 0 {
		t.Fatalf("adopted %d sessions from a dead socket", len(m.List()))
	}
}

// A session as a chosen account, and every window opened from it, is that account:
// the record the holder keeps says so, so a restart cannot lose it either.
func TestASessionAsAnotherAccountStaysThatAccount(t *testing.T) {
	me, err := user.Current()
	if err != nil {
		t.Skip(err)
	}
	// The default account is somebody else, so that AsUser is doing the work.
	m := ownedHeldManager(t)
	m.account.Name = "default-account"
	m.account.Home = "/nonexistent"
	withPasswd(t, me.Username+":x:"+me.Uid+":"+me.Gid+"::"+t.TempDir()+":/bin/sh\n")
	ctx := context.Background()
	sess, err := m.Create(ctx, CreateOptions{Owner: "tester", AsUser: me.Username})
	if err != nil {
		t.Fatal(err)
	}
	if sess.User != me.Username {
		t.Fatalf("user = %q", sess.User)
	}
	if got := sess.heldMeta().User; got != me.Username {
		t.Fatalf("the holder's record says %q", got)
	}
	window, err := m.NewDirectWindow(ctx, sess.WorkspaceID, "second", "", 24, 80)
	if err != nil {
		t.Fatal(err)
	}
	if window.User != me.Username {
		t.Fatalf("a new window opened as %q", window.User)
	}
	plain, err := m.Create(ctx, CreateOptions{Owner: "tester"})
	if err != nil {
		t.Fatal(err)
	}
	if plain.User != "default-account" {
		t.Fatalf("a plain session opened as %q", plain.User)
	}
	if _, err := m.Create(ctx, CreateOptions{Owner: "tester", AsUser: "no-such-account-here"}); !errors.Is(err, ErrNoSuchAccount) {
		t.Fatalf("unknown: %v", err)
	}
	if len(m.List()) != 3 || m.pending != 0 {
		t.Fatalf("a refusal consumed a slot: %d sessions, %d pending", len(m.List()), m.pending)
	}
}
