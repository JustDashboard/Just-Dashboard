package netsec

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The review-round tests of the apply path: each pins a way a save could
// change what nobody staged, or leave sshd listening nowhere.

// stubSSHSocketSystemctl records the socket's systemctl calls and fails the
// ones fail says to.
func stubSSHSocketSystemctl(t *testing.T, fail func(args []string) bool) *[]string {
	t.Helper()
	old := socketSystemctl
	t.Cleanup(func() { socketSystemctl = old })
	calls := []string{}
	socketSystemctl = func(_ context.Context, args ...string) ([]byte, error) {
		calls = append(calls, strings.Join(args, " "))
		if fail != nil && fail(args) {
			return []byte("Job failed: address already in use"), errors.New("exit 1")
		}
		return nil, nil
	}
	return &calls
}

// 0.9.2's drop-in sorted after cloud-init's, so a "PasswordAuthentication no"
// it held was never in force. Moving that line to the front as it stood would
// switch passwords off on the next unrelated save, past the lockout guard and
// out of the review: on a host where nobody holds a key, a lockout. A losing
// line moves as a comment; a winning one moves as it is.
func TestFoldingTheOldDropInSwitchesOnNothingThatWasLosing(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":                          ubuntuMain,
		"/etc/ssh/sshd_config.d/50-cloud-init.conf":     "PasswordAuthentication yes\n",
		"/etc/ssh/sshd_config.d/99-just-dashboard.conf": "PasswordAuthentication no\nPermitRootLogin no\nAllowUsers deploy\n",
		"/etc/passwd": "root:x:0:0:root:/root:/bin/bash\ndeploy:x:1000:1000::/home/deploy:/bin/bash\n",
	})
	stubSSHD(t, root, "")
	plan, err := New().PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Remove == "" {
		t.Fatal("the old drop-in was not folded")
	}
	for _, line := range []string{"\nPermitRootLogin no\n", "\nAllowUsers deploy\n", "X11Forwarding no\n"} {
		if !strings.Contains("\n"+plan.Content, line) {
			t.Errorf("content lacks %q:\n%s", line, plan.Content)
		}
	}
	if strings.Contains("\n"+plan.Content, "\nPasswordAuthentication no") ||
		!strings.Contains(plan.Content, "# PasswordAuthentication no  # not in force in 99-just-dashboard.conf: /etc/ssh/sshd_config.d/50-cloud-init.conf line 1 decides it") {
		t.Fatalf("a losing line was moved into force:\n%s", plan.Content)
	}
	tree, err := sshHost{root: root}.readTree("/etc/ssh/sshd_config", map[string]*string{plan.File: &plan.Content, plan.Remove: nil})
	if err != nil {
		t.Fatal(err)
	}
	if v, _ := tree.first("passwordauthentication"); v.Value != "yes" {
		t.Fatalf("passwords after the fold = %+v", v)
	}
}

// The net under the fold: any unconditional value the write would move that
// nobody staged refuses the change.
func TestAWriteThatMovesAnUnstagedValueIsRefused(t *testing.T) {
	before := &sshTree{Values: map[string][]sshValue{
		"passwordauthentication": {{Value: "yes", File: "/etc/ssh/sshd_config.d/50-cloud-init.conf", Line: 1}},
		"port":                   {{Value: "22"}},
	}}
	after := &sshTree{Values: map[string][]sshValue{
		"passwordauthentication": {{Value: "no", File: "/etc/ssh/sshd_config.d/00-just-dashboard.conf", Line: 1}},
		"x11forwarding":          {{Value: "no"}},
		"port":                   {{Value: "22"}},
	}}
	err := sideEffects(before, after, map[string]string{"x11forwarding": "no"})
	if !errors.Is(err, ErrSSHSideEffect) || !strings.Contains(err.Error(), "PasswordAuthentication") {
		t.Fatalf("err = %v", err)
	}
	if err := sideEffects(before, after, map[string]string{"x11forwarding": "no", "passwordauthentication": "no"}); err != nil {
		t.Fatalf("a staged change was called a side effect: %v", err)
	}
	// Lines that add up are compared as a set: moving one changes nothing.
	after.Values["passwordauthentication"] = before.Values["passwordauthentication"]
	after.Values["port"] = []sshValue{{Value: "22", File: "/etc/ssh/sshd_config.d/00-just-dashboard.conf"}}
	if err := sideEffects(before, after, map[string]string{"x11forwarding": "no"}); err != nil {
		t.Fatalf("a moved Port line: %v", err)
	}
}

// Two saves reviewed against the same files: the second would write its
// content over the first's and report both applied. It is refused, and the
// first save's file stays.
func TestASecondSaveReviewedBeforeTheFirstLandedIsRefused(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":              ubuntuMain,
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	svc := New()
	first, err := svc.PlanSSHSettings(t.Context(), map[string]string{"passwordauthentication": "no"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ApplySSHPlan(t.Context(), first, discardLines{}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ApplySSHPlan(t.Context(), second, discardLines{}); !errors.Is(err, ErrSSHChanged) {
		t.Fatalf("a stale plan was written: %v", err)
	}
	b, _ := os.ReadFile(filepath.Join(root, first.File))
	if !strings.Contains(string(b), "PasswordAuthentication no") || strings.Contains(string(b), "X11Forwarding") {
		t.Fatalf("written:\n%s", b)
	}
}

// Any account can make its authorized_keys a FIFO. Opened plainly it blocks
// until somebody writes to it, which hung the page's read and every apply's
// plan. sshd refuses a key file that is not a regular file, and so does this.
func TestAKeyFileThatIsAPipeHoldsNoKeyAndDoesNotHang(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/passwd":                       "mallory:x:1001:1001::/home/mallory:/bin/bash\ndeploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	fifo := filepath.Join(root, "/home/mallory/.ssh/authorized_keys")
	if err := os.MkdirAll(filepath.Dir(fifo), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(fifo, 0o644); err != nil {
		t.Skipf("no FIFOs here: %v", err)
	}
	h := sshHost{root: root}
	done := make(chan []KeyedAccount, 1)
	go func() {
		passwd, _ := os.Open(h.path("/etc/passwd"))
		defer passwd.Close()
		accounts, _ := keyedAccountsFrom(passwd, nil, h.path)
		done <- accounts
	}()
	select {
	case accounts := <-done:
		if len(accounts) != 1 || accounts[0].User != "deploy" {
			t.Fatalf("accounts = %+v", accounts)
		}
	case <-time.After(2 * time.Second):
		// Unblock the reader so the test binary can exit.
		if f, err := os.OpenFile(fifo, os.O_WRONLY|syscall.O_NONBLOCK, 0); err == nil {
			f.Close()
		}
		t.Fatal("reading a FIFO key file hung")
	}
}

// A socket-activated port move whose socket will not restart leaves nothing
// listening. Everything is put back and the socket restarted on it, and the
// apply fails saying so rather than reporting the file written.
func TestASocketThatWillNotMoveIsPutBack(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":              ubuntuMain,
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	dropIn := filepath.Join(root, "/etc/systemd/system/ssh.socket.d/10-just-dashboard.conf")
	if err := os.MkdirAll(filepath.Dir(dropIn), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dropIn, []byte("[Socket]\nListenStream=\nListenStream=0.0.0.0:2200\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	readSSHSocket = func(context.Context) SSHSocket {
		return SSHSocket{Unit: "ssh.socket", Ports: []string{"2200"}, Listen: []string{"0.0.0.0:2200"}, DropIn: dropIn}
	}
	restarts := 0
	calls := stubSSHSocketSystemctl(t, func(args []string) bool {
		if args[0] == "restart" {
			restarts++
			return restarts == 1
		}
		return false
	})
	reloaded := false
	reloadSSHD = func(context.Context) (bool, error) { reloaded = true; return true, nil }
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"port": "2222"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if !errors.Is(err, ErrSSHSocket) || !strings.Contains(err.Error(), "put back") || reloaded {
		t.Fatalf("err=%v reloaded=%v", err, reloaded)
	}
	if b, _ := os.ReadFile(dropIn); !strings.Contains(string(b), "0.0.0.0:2200") || strings.Contains(string(b), "2222") {
		t.Fatalf("socket drop-in after the put-back:\n%s", b)
	}
	if _, err := os.Stat(filepath.Join(root, plan.File)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the new sshd drop-in was left behind: %v", err)
	}
	if got := strings.Join(*calls, "; "); got != "daemon-reload; restart ssh.socket; daemon-reload; restart ssh.socket" {
		t.Fatalf("systemctl calls = %s", got)
	}
}

// Every sshd, socket and jail file is written the one way: the mode is set
// on the open temporary file before it is renamed. Set by name after the
// close, it followed a link swapped in at the temporary name and changed the
// mode of whatever the link named. Each writer is tried with a link swapped
// in, then without.
func TestSSHFilesSetTheirModeOnTheOpenFile(t *testing.T) {
	for _, w := range []struct {
		name  string
		write func(path string) error
		mode  os.FileMode
	}{
		{"replaceFile", func(p string) error { return replaceFile(p, "after\n", 0o644) }, 0o644},
		{"writeSSHFile", func(p string) error { return writeSSHFile(p, "after\n") }, 0o600},
		{"writePeersFile", func(p string) error { return writePeersFile(p, "after\n") }, 0o644},
		{"writeJailOverride", func(p string) error { return writeJailOverride(p, "after\n") }, 0o644},
	} {
		t.Run(w.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "00-just-dashboard.conf")
			victim := filepath.Join(t.TempDir(), "shadow")
			if err := os.WriteFile(victim, []byte("secret\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			prev := swapTempWritten
			t.Cleanup(func() { swapTempWritten = prev })
			swapTempWritten = func(tmp string) {
				if err := os.Remove(tmp); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(victim, tmp); err != nil {
					t.Fatal(err)
				}
			}
			_ = w.write(path)
			if st, err := os.Stat(victim); err != nil || st.Mode().Perm() != 0o600 {
				t.Fatalf("the file a link named is now %v, %v", st.Mode().Perm(), err)
			}
			swapTempWritten = prev
			if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			if err := w.write(path); err != nil {
				t.Fatal(err)
			}
			st, err := os.Lstat(path)
			if err != nil || !st.Mode().IsRegular() || st.Mode().Perm() != w.mode {
				t.Fatalf("written as %v, %v", st.Mode(), err)
			}
			if body, _ := os.ReadFile(path); string(body) != "after\n" {
				t.Fatalf("body %q", body)
			}
		})
	}
}

// A ListenAddress with its own port is listened on whatever Port says: a
// move would change nothing there and report it moved.
func TestAPortMoveIsRefusedWhereListenAddressNamesItsOwnPort(t *testing.T) {
	stubSSHD(t, writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain + "ListenAddress 192.0.2.10:2200\n",
	}), "")
	_, err := New().PlanSSHSettings(t.Context(), map[string]string{"port": "2222"})
	if !errors.Is(err, ErrSSHNotInForce) || !strings.Contains(err.Error(), "ListenAddress 192.0.2.10:2200") {
		t.Fatalf("err = %v", err)
	}
	for addr, want := range map[string]string{
		"192.0.2.10:2200": "2200", "[2001:db8::1]:2200": "2200", "2001:db8::1": "", "[2001:db8::1]": "", "192.0.2.10": "",
	} {
		if got := listenAddressPort(addr); got != want {
			t.Errorf("%s: %q, want %q", addr, got, want)
		}
	}
	// And sshd's own answer: each address it binds is printed with its port.
	dump := parseSSHDDump("port 2222\nlistenaddress 192.0.2.10:2200\nlistenaddress [::]:2222\n")
	if err := verifyDump(dump, map[string]string{"port": "2222"}); !errors.Is(err, ErrSSHNotInForce) || !strings.Contains(err.Error(), "keeps port 2200") {
		t.Fatalf("verify = %v", err)
	}
	dump = parseSSHDDump("port 2222\nlistenaddress 0.0.0.0:2222\nlistenaddress [::]:2222\n")
	if err := verifyDump(dump, map[string]string{"port": "2222"}); err != nil {
		t.Fatalf("a clean move: %v", err)
	}
}

// A Match block that sets the changed directive keeps its own value for whom
// it matches. The change is global and goes ahead; the plan names the block,
// so the apply and the review can say so.
func TestAMatchBlockSettingTheChangedDirectiveIsNamed(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":              ubuntuMain + "Match Address 198.51.100.0/24\n  PasswordAuthentication yes\n  ChallengeResponseAuthentication yes\n",
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	cfg := readSSHD(t.Context(), sshdHost, false)
	if len(cfg.MatchBlocks) != 1 || strings.Join(cfg.MatchBlocks[0].Keys, ",") != "passwordauthentication,kbdinteractiveauthentication" {
		t.Fatalf("match blocks = %+v", cfg.MatchBlocks)
	}
	plan, err := New().PlanSSHSettings(t.Context(), map[string]string{"passwordauthentication": "no", "x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Conditional) != 1 || !strings.Contains(plan.Conditional[0], "Match Address 198.51.100.0/24 (/etc/ssh/sshd_config line 4) sets PasswordAuthentication") {
		t.Fatalf("conditional = %q", plan.Conditional)
	}
	out := &statusLines{}
	if _, err := New().ApplySSHPlan(t.Context(), plan, out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(out.said, "\n"), "that block keeps its own value") {
		t.Fatalf("said %q", out.said)
	}
}

// Where accounts or groups come from a directory too, the lockout guard
// does not judge the allow and deny lists, and the apply says so before it
// writes rather than passing as if it had.
func TestAnApplyOnAHostWithDirectoryAccountsSaysItDidNotJudgeThem(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		"/etc/passwd":          "root:x:0:0:root:/root:/bin/bash\n",
		"/etc/group":           "root:x:0:\n",
		"/etc/nsswitch.conf":   "passwd: files sss\ngroup: files sss\n",
	})
	stubSSHD(t, root, "")
	// Only a directory account and a directory group are allowed.
	plan, err := New().PlanSSHSettings(t.Context(), map[string]string{"allowusers": "mira", "allowgroups": "admins"})
	if err != nil {
		t.Fatalf("refused on the local files alone: %v", err)
	}
	out := &statusLines{}
	if _, err := New().ApplySSHPlan(t.Context(), plan, out); err != nil {
		t.Fatal(err)
	}
	if said := strings.Join(out.said, "\n"); !strings.Contains(said, "from sss as well as its own files") {
		t.Fatalf("said %q", said)
	}

	// A change the guard has nothing to judge in says nothing of it.
	plan, err = New().PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	if plan.unjudged != "" {
		t.Fatalf("unjudged = %q", plan.unjudged)
	}
}

// KbdInteractiveAuthentication and ChallengeResponseAuthentication are one
// setting: a line under the other name is replaced, not left above the new
// one to go on deciding it.
func TestTheOtherNameOfKeyboardInteractiveIsReplaced(t *testing.T) {
	got := applyDirectives("ChallengeResponseAuthentication no\nX11Forwarding no\n", map[string]string{"kbdinteractiveauthentication": "yes"}, false)
	if got != "KbdInteractiveAuthentication yes\nX11Forwarding no\n" {
		t.Fatalf("got:\n%s", got)
	}
}

// sshd takes the first AuthorizedKeysFile line; read from the files, a second
// line named files sshd never opens.
func TestOnlyTheFirstAuthorizedKeysFileLineCounts(t *testing.T) {
	got := keyFilePatterns(map[string][]string{"authorizedkeysfile": {".ssh/authorized_keys", "/etc/ssh/keys/%u"}})
	if strings.Join(got, " ") != ".ssh/authorized_keys" {
		t.Fatalf("patterns = %v", got)
	}
}

// The old drop-in still being there is said, so the review can name the move.
func TestTheOldDropInIsReportedUntilItMoves(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":                          ubuntuMain,
		"/etc/ssh/sshd_config.d/99-just-dashboard.conf": "PermitRootLogin no\n",
	})
	stubSSHD(t, root, "")
	if cfg := readSSHD(t.Context(), sshdHost, false); cfg.LegacyFile != "/etc/ssh/sshd_config.d/99-just-dashboard.conf" {
		t.Fatalf("legacy = %q", cfg.LegacyFile)
	}
}

// Option prefixes are scanned once per line, quotes and all: a megabyte of
// unmatched quotes, escaped quotes and commas reads in well under a second.
func TestAdversarialKeyOptionsAreReadInLinearTime(t *testing.T) {
	line, _ := edKey(t, "k")
	var b strings.Builder
	b.WriteString(`command="` + strings.Repeat(`\",a,`, 150_000) + `" ` + line + "\n")
	for b.Len() < maxKeyFileBytes {
		b.WriteString(`from="` + strings.Repeat(`"x",`, 500) + "\n")
		b.WriteString(`no-pty,` + strings.Repeat(`,`, 2000) + " " + line + "\n")
	}
	start := time.Now()
	f := filepath.Join(t.TempDir(), "authorized_keys")
	if err := os.WriteFile(f, []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readAuthorizedKeys(f, "/x"); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("took %v", d)
	}
}
