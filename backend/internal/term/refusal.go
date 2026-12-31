package term

import (
	"context"
	"path/filepath"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/logsx"
)

// Refusal is a window whose shell ended before anybody used it.
//
// Opening one succeeds as far as the PTY goes: the holder starts su, and it is
// su that then refuses — an expired account, a shell that is not installed, a
// profile that exits. The window is gone by the next listing, so without this
// the page said nothing at all and its button looked dead.
type Refusal struct {
	User  string `json:"user"`
	Shell string `json:"shell"`
	// Output is the last of what the login wrote, which is where su, PAM and a
	// shell say why.
	Output string    `json:"output,omitempty"`
	At     time.Time `json:"at,omitzero"`
}

const (
	// refusedWithin tells a login that failed from a shell somebody left. su
	// holds a refusal back for a second, or for login.defs' FAIL_DELAY.
	refusedWithin = 15 * time.Second
	// refusalLines and refusalBytes bound what is kept of its output.
	refusalLines = 6
	refusalBytes = 600
)

// refusal is why this window ended, or nil when it was closed or used.
func (s *Session) refusal(now time.Time) *Refusal {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.hungUp || !s.lastInput.IsZero() || now.Sub(s.CreatedAt) > refusedWithin {
		return nil
	}
	return &Refusal{User: s.User, Shell: s.Shell, Output: lastWords(s.scrollback.Bytes()), At: now.UTC()}
}

// lastWords is the end of a terminal's output as plain text.
func lastWords(raw []byte) string {
	var lines []string
	for line := range strings.Lines(strings.ToValidUTF8(string(raw), "")) {
		if line = strings.TrimSpace(logsx.StripANSI(strings.TrimRight(line, "\r\n"))); line != "" {
			lines = append(lines, line)
		}
	}
	text := strings.Join(lines[max(0, len(lines)-refusalLines):], "\n")
	if len(text) > refusalBytes {
		text = strings.ToValidUTF8(text[len(text)-refusalBytes:], "")
	}
	return text
}

// ended takes a window whose PTY is gone off the list. The refusal is recorded
// in the same step, so no listing shows the window missing and not the reason.
func (m *Manager) ended(sess *Session) {
	if refusal := sess.refusal(time.Now()); refusal != nil {
		m.mu.Lock()
		m.refused = refusal
		m.mu.Unlock()
	}
	m.remove(sess.ID)
}

// Refused is the last window that ended unused, until another is opened.
func (m *Manager) Refused() *Refusal {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.refused
}

// SetRefusedForTest lets API tests check who is told about a refusal.
func (m *Manager) SetRefusedForTest(refusal *Refusal) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.refused = refusal
}

// useInstalledShell keeps a shell that is not on the host from ending every
// window. An uninstalled zsh leaves both JD_TERMINAL_SHELL and /etc/passwd
// naming it, and su fails to start it; the account is still theirs, so the
// window opens in the shell the host does have.
func (m *Manager) useInstalledShell() {
	if m.account.Name == "" {
		return
	}
	// A bare name is found on the account's PATH, which is not known here.
	if filepath.IsAbs(m.shell) {
		if found := shellOnHost(m.shell, "/bin/sh"); found != "" && found != m.shell {
			m.shell = ""
		}
	}
	if found := shellOnHost(m.account.Shell, "/bin/bash", "/bin/sh"); found != "" {
		m.account.Shell = found
	}
}

// shellOnHost is the first of these the host can run, or "" when it has none
// of them, which is also what a host that cannot be asked answers.
func shellOnHost(shells ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, shell := range shells {
		if shell != "" && hostexec.CommandOnHost(ctx, "test", "-x", shell).Run() == nil {
			return shell
		}
	}
	return ""
}
