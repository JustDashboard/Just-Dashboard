package term

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
	m := heldManager(t, t.TempDir())
	t.Cleanup(m.Shutdown)
	working := m.shell
	m.shell = refusingShell(t, `printf '\033[31mYour account has expired\033[0m\r\nsu: Authentication failure\r\n'; sleep 0.3; exit 1`)
	sess, err := m.Create(context.Background(), CreateOptions{Owner: "tester"})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the shell to end", func() bool { return len(m.List()) == 0 })
	refused := m.Refused()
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
	if m.Refused() != nil {
		t.Fatal("the reason outlived the next shell")
	}
	if err := m.Kill(context.Background(), next.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the closed shell to go", func() bool { return len(m.List()) == 0 })
	if refused := m.Refused(); refused != nil {
		t.Fatalf("closing a shell reads as a refusal: %+v", refused)
	}
}

func TestAShellSomebodyLeftIsNotARefusal(t *testing.T) {
	m := heldManager(t, t.TempDir())
	t.Cleanup(m.Shutdown)
	sess, err := m.Create(context.Background(), CreateOptions{Owner: "tester"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sess.Write([]byte("exit\n")); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the shell to end", func() bool { return len(m.List()) == 0 })
	if refused := m.Refused(); refused != nil {
		t.Fatalf("an exit somebody typed reads as a refusal: %+v", refused)
	}

	old := &Session{CreatedAt: time.Now().Add(-refusedWithin - time.Second), scrollback: newRingBuffer(16)}
	if old.refusal(time.Now()) != nil {
		t.Fatal("a shell that ran for longer than a login takes reads as a refusal")
	}
}

func TestLastWordsKeepsTheEnd(t *testing.T) {
	if got := lastWords([]byte("1\n2\n\n3\n4\r\n5\n6\n7\n")); got != "2\n3\n4\n5\n6\n7" {
		t.Fatalf("lines = %q", got)
	}
	if got := lastWords([]byte(strings.Repeat("é", refusalBytes))); len(got) > refusalBytes || strings.Trim(got, "é") != "" {
		t.Fatalf("a long line was cut into %q", got)
	}
}

// An uninstalled zsh leaves its path in JD_TERMINAL_SHELL and /etc/passwd.
func TestAMissingShellIsReplacedByOneTheHostHas(t *testing.T) {
	m := &Manager{shell: "/nonexistent/zsh", account: Account{Name: "deploy", Shell: "/nonexistent/fish"}}
	m.useInstalledShell()
	if m.shell != "" {
		t.Fatalf("pinned shell = %q, want the account's own", m.shell)
	}
	if m.account.Shell != "/bin/bash" && m.account.Shell != "/bin/sh" {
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
}
