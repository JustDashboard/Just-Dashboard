package term

import (
	"context"
	"errors"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// refusingShell stands in for a login su turns away: it says why, waits as su
// does, and is gone without anybody having typed.
func refusingShell(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "refuse")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAShellThatEndsUnusedSaysWhy(t *testing.T) {
	m := ownedHeldManager(t)
	working := m.shell
	m.shell = refusingShell(t, `printf '\033[31mYour account has expired\033[0m\r\nsu: Authentication failure\r\n'; sleep 0.3; exit 1`)
	sess, err := m.Create(context.Background(), CreateOptions{Owner: "tester"})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the shell to end", func() bool { return len(m.List()) == 0 })
	refused := m.Refused(Opener{})
	if refused == nil {
		t.Fatal("a shell that ended at once left no reason")
	}
	if refused.User != sess.User || refused.Shell != m.shell || refused.At.IsZero() {
		t.Fatalf("refusal = %+v", refused)
	}
	if refused.Output != "Your account has expired\nsu: Authentication failure" {
		t.Fatalf("output = %q", refused.Output)
	}

	m.shell = working
	next, err := m.Create(context.Background(), CreateOptions{Owner: "tester"})
	if err != nil {
		t.Fatal(err)
	}
	if m.Refused(Opener{}) != nil {
		t.Fatal("the reason outlived the next shell")
	}
	if err := m.Kill(context.Background(), next.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the closed shell to go", func() bool { return len(m.List()) == 0 })
	if refused := m.Refused(Opener{}); refused != nil {
		t.Fatalf("closing a shell reads as a refusal: %+v", refused)
	}
}

func TestAShellSomebodyLeftIsNotARefusal(t *testing.T) {
	m := ownedHeldManager(t)
	sess, err := m.Create(context.Background(), CreateOptions{Owner: "tester"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sess.Write([]byte("exit\n")); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the shell to end", func() bool { return len(m.List()) == 0 })
	if refused := m.Refused(Opener{}); refused != nil {
		t.Fatalf("an exit somebody typed reads as a refusal: %+v", refused)
	}

	old := &Session{loginStarted: time.Now().Add(-refusedWithin - time.Second), scrollback: newRingBuffer(16)}
	if old.refusal(time.Now()) != nil {
		t.Fatal("a shell that ran for longer than a login takes reads as a refusal")
	}
}

func TestSlowHolderStartupDoesNotHideAnImmediateRefusal(t *testing.T) {
	now := time.Now()
	sess := &Session{
		CreatedAt:    now.Add(-refusedWithin - time.Minute),
		loginStarted: now.Add(-time.Second),
		scrollback:   newRingBuffer(64),
	}
	if sess.refusal(now) == nil {
		t.Fatal("a slow holder launch consumed the login's refusal window")
	}
	if sess.refusal(now.Add(refusedWithin)) != nil {
		t.Fatal("a shell that ran past the refusal window left a notice")
	}
}

func TestLastWordsKeepsTheEnd(t *testing.T) {
	if got := lastWords([]byte("aé\bb")); got != "ab" {
		t.Errorf("backspace left a partial character: %q", got)
	}
	if got := lastWords([]byte("1\n2\n\n3\n4\r\n5\n6\n7\n")); got != "2\n3\n4\n5\n6\n7" {
		t.Fatalf("lines = %q", got)
	}
	if got := lastWords([]byte(strings.Repeat("é", refusalBytes))); len(got) > refusalBytes || strings.Trim(got, "é") != "" {
		t.Fatalf("a long line was cut into %q", got)
	}
}

func TestOlderLaunchFinishingLastCannotPublishARefusal(t *testing.T) {
	m := ownedHeldManager(t)
	launch, working := m.launch, m.shell
	m.shell = refusingShell(t, "echo refused; exit 1")
	var started atomic.Bool
	waiting, proceed := make(chan struct{}), make(chan struct{})
	release := sync.OnceFunc(func() { close(proceed) })
	defer release()
	m.launch = func(ctx context.Context, id, socket string) error {
		if !started.Swap(true) {
			close(waiting)
			<-proceed
		}
		return launch(ctx, id, socket)
	}
	opts := CreateOptions{Owner: "tester", Opener: Opener{SessionID: "one"}}
	first := make(chan error, 1)
	go func() {
		_, err := m.Create(t.Context(), opts)
		first <- err
	}()
	select {
	case err := <-first:
		t.Fatalf("first launch did not reach the holder: %v", err)
	case <-waiting:
	case <-time.After(10 * time.Second):
		t.Fatal("first launch never reached the holder")
	}
	m.shell = working
	next, err := m.Create(t.Context(), opts)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Kill(context.Background(), next.ID)
	release()
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the older launch to exit", func() bool { return len(m.List()) == 1 })
	if _, err := m.Get(next.ID); err != nil || m.Refused(opts.Opener) != nil {
		t.Fatalf("the older failure replaced the newer login: %v, %+v", err, m.Refused(opts.Opener))
	}
}

func TestImplicitRootCannotOverrideADenialShell(t *testing.T) {
	root, err := user.LookupId("0")
	if err != nil {
		t.Skip(err)
	}
	for _, path := range []string{"/missing/nologin", "/bin/false"} {
		withPasswd(t, root.Username+":x:0:0::/root:"+path+"\n")
		m := NewManager(true, "/bin/sh", "")
		if _, err := m.Account(); !errors.Is(err, ErrAccountCannotLogin) {
			t.Fatalf("a working override bypassed %s: %v", path, err)
		}
		if _, err := m.RunCommand(t.Context(), "true", time.Second); !errors.Is(err, ErrAccountCannotLogin) {
			t.Fatalf("assistant command bypassed %s: %v", path, err)
		}
	}
}

func TestMissingOverrideWithAnUnavailableDefault(t *testing.T) {
	m := NewManager(true, "/missing/zsh", "no-such-account-here")
	if _, err := m.Account(); err == nil {
		t.Fatal("test needs an unavailable default")
	}
	chosen := Account{Name: "deploy", UID: 1000, Shell: "/bin/sh"}
	if got := m.startupArgvFor(chosen, false, "", ""); !equal(got, chosen.loginArgv("", false)) {
		t.Errorf("missing override won over chosen account: %v", got)
	}
}

func TestRefusalsFollowTheLatestOpenByEachCredential(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := &Manager{sessions: make(map[string]*Session)}
		start := func(p Opener, id string) {
			m.mu.Lock()
			defer m.mu.Unlock()
			m.sessions[id] = &Session{ID: id}
			m.beginLogin(p, id)
		}
		a := Opener{UserID: 1, SessionID: "one"}
		b := Opener{UserID: 1, SessionID: "two"}
		start(a, "old")
		start(a, "new")
		start(b, "other")
		m.removeWindow("other", b, &Refusal{Output: "private"})
		m.removeWindow("old", a, &Refusal{Output: "too late"})
		if m.Refused(a) != nil || m.Refused(b) == nil || m.Refused(b).Output != "private" {
			t.Fatal("late exit replaced a newer login or leaked across sessions")
		}
		if err := m.Kill(t.Context(), "new"); err != nil {
			t.Fatal(err)
		}
		m.removeWindow("new", a, &Refusal{Output: "closed"})
		if m.Refused(a) != nil || len(m.logins) != 1 {
			t.Fatal("the read loop published a refusal after Kill")
		}
		time.Sleep(refusalLifetime / 2)
		start(b, "again")
		m.removeWindow("again", b, &Refusal{Output: "latest"})
		time.Sleep(refusalLifetime / 2)
		synctest.Wait()
		if got := m.Refused(b); got == nil || got.Output != "latest" {
			t.Fatal("older expiry removed a newer refusal")
		}
		time.Sleep(refusalLifetime / 2)
		synctest.Wait()
		if len(m.logins) != 0 {
			t.Fatal("a login was retained after expiry")
		}
	})
}

func TestMissingDenialShellIsNeverReplaced(t *testing.T) {
	for _, name := range []string{"false", "nologin", "sync"} {
		path := "/missing/" + name
		m := &Manager{shell: path, account: Account{Name: "deploy", Shell: path}}
		m.useInstalledShell()
		if m.shell != path || m.account.Shell != path || m.account.substituted {
			t.Errorf("%s became %q or %q", path, m.shell, m.account.Shell)
		}
	}
}

func TestSubstituteReachesSuWithoutPromptSetup(t *testing.T) {
	for _, shell := range []string{"/bin/sh", "/bin/bash"} {
		a := Account{Name: "deploy", UID: 1001, Shell: shell, substituted: true}
		if got := a.loginArgvAs(0, "", false); !equal(got, []string{"su", "-s", shell, "-l", "deploy"}) {
			t.Errorf("missing passwd shell would be used: %v", got)
		}
	}
}

func TestAnEmptyPasswdShellKeepsTheInstalledFallback(t *testing.T) {
	m := &Manager{shell: "/nonexistent/zsh", account: Account{Name: "root"}}
	m.useInstalledShell()
	want := shellOnHost(t.Context(), "/bin/bash", "/bin/sh")
	if want == "" || m.shell != "" || m.account.Shell != want || !m.account.substituted {
		t.Fatalf("missing override = %q, empty account shell = %+v, want %q", m.shell, m.account, want)
	}
}

// An uninstalled zsh leaves its path in JD_TERMINAL_SHELL and /etc/passwd.
func TestAMissingShellIsReplacedByOneTheHostHas(t *testing.T) {
	m := &Manager{shell: "/nonexistent/zsh", account: Account{Name: "deploy", Shell: "/nonexistent/fish"}}
	m.useInstalledShell()
	if m.shell != "" {
		t.Fatalf("pinned shell = %q, want the account's own", m.shell)
	}
	if !m.account.substituted || m.account.Shell != "/bin/bash" && m.account.Shell != "/bin/sh" {
		t.Fatalf("account shell = %q", m.account.Shell)
	}
	m = &Manager{shell: "/bin/sh", account: Account{Name: "deploy", Shell: "/bin/sh"}}
	m.useInstalledShell()
	if m.shell != "/bin/sh" || m.account.Shell != "/bin/sh" {
		t.Fatalf("an installed shell was replaced: %q, %q", m.shell, m.account.Shell)
	}
	m = &Manager{shell: "zsh", account: Account{Name: "deploy", Shell: "/bin/sh"}}
	m.useInstalledShell()
	if m.shell != "zsh" {
		t.Fatalf("a shell named without its path became %q", m.shell)
	}
	if got := shellOnHost(t.Context(), t.TempDir(), "/bin/sh"); got != "/bin/sh" {
		t.Errorf("searchable directory chosen as shell: %q", got)
	}
}
