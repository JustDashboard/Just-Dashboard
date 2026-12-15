package netsec

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// f2bR2Setup is fakeFail2banDir with the client stubbed by run, for the
// round-two tests of the drop-in's test copy.
func f2bR2Setup(t *testing.T, run func(context.Context, string, ...string) (string, error)) (string, string) {
	t.Helper()
	dir := fakeFail2banDir(t)
	stubF2bR2Run(t, run)
	return dir, filepath.Join(dir, "jail.d", jailOverrideFile)
}

func stubF2bR2Run(t *testing.T, fake func(context.Context, string, ...string) (string, error)) {
	t.Helper()
	prevRun, prevHas := run, hasTool
	t.Cleanup(func() { run, hasTool = prevRun, prevHas })
	hasTool = func(string) bool { return true }
	run = fake
}

// action.d holds API keys in files only root reads. The copy a test reads
// keeps each file's permissions, so it is no more readable than the source.
func TestTheTestCopyKeepsEachFilesPermissions(t *testing.T) {
	var modes map[string]os.FileMode
	dir, path := f2bR2Setup(t, func(_ context.Context, _ string, args ...string) (string, error) {
		if len(args) == 3 && args[0] == "-c" {
			modes = map[string]os.FileMode{}
			for _, rel := range []string{"action.d/cloudflare-token.local", "jail.conf", "jail.d/" + jailOverrideFile} {
				if st, err := os.Stat(filepath.Join(args[1], rel)); err == nil {
					modes[rel] = st.Mode().Perm()
				}
			}
		}
		return "OK", nil
	})
	if err := os.WriteFile(filepath.Join(dir, "action.d", "cloudflare-token.local"), []byte("[Init]\ncftoken = secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := New().updateOverride(t.Context(), path, func(string) string { return "[sshd]\nbantime = 600\n" }); err != nil {
		t.Fatal(err)
	}
	if modes["action.d/cloudflare-token.local"] != 0o600 || modes["jail.conf"] != 0o644 || modes["jail.d/"+jailOverrideFile] != 0o644 {
		t.Fatalf("modes in the copy = %v", modes)
	}
}

// A jail.d that is a link to a directory elsewhere, or a drop-in that is a
// link: kept as links in the copy, the candidate was written through them
// into the live configuration before fail2ban had tested it, and a refused
// one stayed there.
func TestARefusedCandidateNeverReachesTheLiveFilesThroughALink(t *testing.T) {
	for _, linked := range []string{"jail.d", "drop-in"} {
		t.Run(linked, func(t *testing.T) {
			var duringTest string
			dir, path := f2bR2Setup(t, nil)
			shared := t.TempDir()
			live := filepath.Join(shared, jailOverrideFile)
			if err := os.WriteFile(live, []byte("[sshd]\nbantime = 600\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			switch linked {
			case "jail.d":
				if err := os.Rename(filepath.Join(dir, "jail.d", "defaults-debian.conf"), filepath.Join(shared, "defaults-debian.conf")); err != nil {
					t.Fatal(err)
				}
				if err := os.Remove(filepath.Join(dir, "jail.d")); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(shared, filepath.Join(dir, "jail.d")); err != nil {
					t.Fatal(err)
				}
			case "drop-in":
				if err := os.Symlink(live, path); err != nil {
					t.Fatal(err)
				}
			}
			run = func(_ context.Context, _ string, args ...string) (string, error) {
				if len(args) == 3 && args[0] == "-c" {
					b, _ := os.ReadFile(live)
					duringTest = string(b)
					if _, err := os.Stat(filepath.Join(args[1], "jail.d", "defaults-debian.conf")); err != nil && linked == "jail.d" {
						t.Errorf("the linked directory was not copied: %v", err)
					}
					return "ERROR   Failed during configuration: File contains no section headers\n", errors.New("exit status 255")
				}
				return "OK", nil
			}
			_, err := New().updateOverride(t.Context(), path, func(string) string { return "broken\n" })
			if err == nil || !strings.Contains(err.Error(), "no section headers") {
				t.Fatalf("err = %v", err)
			}
			b, _ := os.ReadFile(live)
			if duringTest != "[sshd]\nbantime = 600\n" || string(b) != "[sshd]\nbantime = 600\n" {
				t.Fatalf("live during the test %q, after %q", duringTest, b)
			}
		})
	}
}

// The copy sits a level deeper than the files it copies, so a link's text
// kept as it is names another file there: the test read a configuration
// that was not the one in force. A link to a file elsewhere is copied as that
// file, with that file's mode; a link into the configuration names the same
// file in the copy (one to the drop-in reads the candidate); a dangling link
// is left out; and a configuration directory that is itself a link is copied.
func TestTheTestCopyReadsLinksAsFail2banDoes(t *testing.T) {
	var seen map[string]string
	var modes map[string]os.FileMode
	dir, _ := f2bR2Setup(t, func(_ context.Context, _ string, args ...string) (string, error) {
		if len(args) == 3 && args[0] == "-c" {
			seen, modes = map[string]string{}, map[string]os.FileMode{}
			for _, rel := range []string{"jail.local", "jail.d/zz-alias.local", "action.d/token.local", "jail.d/dangling.local", "jail.conf"} {
				b, err := os.ReadFile(filepath.Join(args[1], rel))
				if err != nil {
					seen[rel] = "(none)"
					continue
				}
				seen[rel] = string(b)
				st, _ := os.Stat(filepath.Join(args[1], rel))
				modes[rel] = st.Mode().Perm()
			}
		}
		return "OK", nil
	})
	outside := filepath.Join(filepath.Dir(dir), "shared")
	// What the copy would wrongly read through the relative text, one level
	// down: files of the same names inside the configuration directory.
	for _, d := range []string{outside, filepath.Join(dir, "shared")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for p, body := range map[string]string{
		filepath.Join(outside, "jail.local"):           "[sshd]\nmaxretry = 4\n",
		filepath.Join(dir, "shared/jail.local"):        "[sshd]\nmaxretry = 99\n",
		filepath.Join(outside, "token.local"):          "[Init]\ntoken = secret\n",
		filepath.Join(dir, "shared/token.local"):       "wrong\n",
		filepath.Join(dir, "jail.d", jailOverrideFile): "[sshd]\nbantime = 300\n",
	} {
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(filepath.Join(outside, "token.local"), 0o600); err != nil {
		t.Fatal(err)
	}
	for link, to := range map[string]string{
		"jail.local":            "../shared/jail.local",
		"action.d/token.local":  "../../shared/token.local",
		"jail.d/zz-alias.local": jailOverrideFile,
		"jail.d/dangling.local": "../../shared/missing.local",
	} {
		if err := os.Symlink(to, filepath.Join(dir, link)); err != nil {
			t.Fatal(err)
		}
	}
	// The configuration directory reached through a link of its own.
	linked := filepath.Join(filepath.Dir(dir), "fail2ban-link")
	if err := os.Symlink(dir, linked); err != nil {
		t.Fatal(err)
	}
	fail2banDirs = []string{linked}
	path := filepath.Join(linked, "jail.d", jailOverrideFile)
	if _, err := New().updateOverride(t.Context(), path, func(string) string { return "[sshd]\nbantime = 600\n" }); err != nil {
		t.Fatal(err)
	}
	for rel, body := range map[string]string{
		"jail.local":            "[sshd]\nmaxretry = 4\n",
		"action.d/token.local":  "[Init]\ntoken = secret\n",
		"jail.d/zz-alias.local": "[sshd]\nbantime = 600\n",
		"jail.d/dangling.local": "(none)",
		"jail.conf":             "[INCLUDES]\nbefore = paths-debian.conf\n[sshd]\nenabled = false\n",
	} {
		if seen[rel] != body {
			t.Errorf("%s in the copy = %q, want %q", rel, seen[rel], body)
		}
	}
	if modes["action.d/token.local"] != 0o600 {
		t.Errorf("a linked secret in the copy has mode %v", modes["action.d/token.local"])
	}
}

// A directory link that loops back up is followed a bounded number of
// levels, within the copy's file bound, and then refuses the change as
// untested; nothing is written live and no copy is left.
func TestALinkLoopInTheConfigurationIsBounded(t *testing.T) {
	tested := false
	dir, path := f2bR2Setup(t, func(_ context.Context, _ string, args ...string) (string, error) {
		if len(args) == 3 && args[0] == "-c" {
			tested = true
		}
		return "OK", nil
	})
	if err := os.Symlink("..", filepath.Join(dir, "jail.d", "up")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".", filepath.Join(dir, "here")); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err := New().updateOverride(t.Context(), path, func(string) string { return "[sshd]\nbantime = 600\n" })
	if err == nil || !strings.Contains(err.Error(), "could not be tested") || tested {
		t.Fatalf("err=%v tested=%v", err, tested)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Fatalf("took %v", d)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("the untested drop-in was written: %v", err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, scratchPrefix+"*")); len(left) != 0 {
		t.Fatalf("copies left: %v", left)
	}
}

// The size bound is read from the directory listing, before a byte of the
// file is: a log left in /etc/fail2ban is not read whole into memory first.
func TestAFileOverTheCopysBoundIsNotRead(t *testing.T) {
	dir, path := f2bR2Setup(t, func(context.Context, string, ...string) (string, error) { return "OK", nil })
	big := filepath.Join(dir, "huge.log")
	f, err := os.Create(big)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(scratchMaxBytes + 1); err != nil {
		t.Fatal(err)
	}
	f.Close()
	// Unreadable: a copy that opened it would fail on that, not on the bound.
	if err := os.Chmod(big, 0); err != nil {
		t.Fatal(err)
	}
	_, err = New().updateOverride(t.Context(), path, func(string) string { return "[sshd]\n" })
	if err == nil || !strings.Contains(err.Error(), "MiB") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("the drop-in was written: %v", err)
	}
}

// A test that names no line (killed at runOnHost's 30 seconds, or gone before
// it printed) says nothing of the candidate. Two of them used to read as "it
// was broken before" and the untested candidate was kept.
func TestTwoTestsThatNameNoLineAreNotTheSameFailure(t *testing.T) {
	_, path := f2bR2Setup(t, func(context.Context, string, ...string) (string, error) {
		return "", errors.New("fail2ban-client: ")
	})
	warn, err := New().updateOverride(t.Context(), path, func(string) string { return "[sshd]\nbantime = 600\n" })
	if err == nil {
		t.Fatalf("kept on two silent tests: warning %q", warn)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("the drop-in was written: %v", err)
	}
}

// A copy outlives its test only when the process died during it. The status
// reads after a restart clear the ones no test can still be using: one left
// by a crash just before a quick restart is cleared by a later read once it
// is older than any test, not left until somebody next tunes a jail; and a
// copy a write of this process is testing is never touched.
func TestTheFirstReadClearsCopiesADeadProcessLeft(t *testing.T) {
	dir, _ := f2bR2Setup(t, func(context.Context, string, ...string) (string, error) {
		return "", errors.New("fail2ban-client: not running")
	})
	old := filepath.Join(dir, scratchPrefix+"dead")
	fresh := filepath.Join(dir, scratchPrefix+"busy")
	for _, d := range []string{old, fresh} {
		if err := os.MkdirAll(filepath.Join(d, "action.d"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	age := func(p string, d time.Duration) {
		then := time.Now().Add(-d)
		if err := os.Chtimes(p, then, then); err != nil {
			t.Fatal(err)
		}
	}
	age(old, time.Hour)
	svc := New()
	_, _ = svc.Fail2banStatus(t.Context())
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Errorf("an hour-old copy is still there: %v", err)
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Errorf("a copy a test may be reading was removed: %v", err)
	}

	// The fresh one was left by a crash a moment before this process
	// started: a later read, once it is older than any test, clears it.
	age(fresh, 3*time.Minute)
	svc.forgetFail2ban("")
	_, _ = svc.Fail2banStatus(t.Context())
	if _, err := os.Stat(fresh); !os.IsNotExist(err) {
		t.Errorf("a leftover copy outlived the read after it aged: %v", err)
	}

	// While a write of this process holds the lock, the copy there is its
	// own, however old its directory looks.
	busy := filepath.Join(dir, scratchPrefix+"mine")
	if err := os.MkdirAll(busy, 0o700); err != nil {
		t.Fatal(err)
	}
	age(busy, time.Hour)
	svc2 := New()
	svc2.f2b.write.Lock()
	_, _ = svc2.Fail2banStatus(t.Context())
	svc2.f2b.write.Unlock()
	if _, err := os.Stat(busy); err != nil {
		t.Errorf("the copy a write was testing was removed: %v", err)
	}
	_, _ = svc2.Fail2banStatus(t.Context())
	if _, err := os.Stat(busy); !os.IsNotExist(err) {
		t.Errorf("once the write let go, the leftover stayed: %v", err)
	}
}
