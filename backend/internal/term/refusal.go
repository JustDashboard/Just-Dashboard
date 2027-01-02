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
	refusedWithin   = 15 * time.Second
	refusalLifetime = 5 * time.Minute
	// refusalLines and refusalBytes bound what is kept of its output.
	refusalLines = 6
	refusalBytes = 600
)

// refusal is why this window ended, or nil when it was closed or used.
func (s *Session) refusal(now time.Time) *Refusal {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.hungUp || !s.lastInput.IsZero() || s.loginStarted.IsZero() || now.Sub(s.loginStarted) > refusedWithin {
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
		text = text[len(text)-refusalBytes:]
	}
	// A backspace or the byte limit can remove part of a character.
	return strings.Clone(strings.ToValidUTF8(text, ""))
}

// Opener distinguishes the dashboard credential that opened a window from
// the host account it runs as and from the owner of the enclosing workspace.
type Opener struct {
	UserID, KeyID int64
	SessionID     string
}

type loginAttempt struct {
	id      string
	refusal *Refusal
}

// Refused reports only this credential's latest attempt. An older window
// finishing late cannot replace the result of a more recent login.
func (m *Manager) Refused(opener Opener) *Refusal {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.logins[opener].refusal
}

// Establish order before account lookup, directory checks or holder launch.
// An earlier launch can finish after a later window is already usable.
func (m *Manager) openWindow(opener Opener, open func(string) (*Session, error)) (*Session, error) {
	id := randomID()
	m.mu.Lock()
	m.beginLogin(opener, id)
	m.mu.Unlock()
	sess, err := open(id)
	if err != nil || sess.holder == nil {
		m.mu.Lock()
		m.finishLogin(opener, id, nil)
		m.mu.Unlock()
	}
	return sess, err
}

// Both updates happen under m.mu.
func (m *Manager) beginLogin(opener Opener, id string) {
	if m.logins == nil {
		m.logins = make(map[Opener]loginAttempt)
	}
	m.logins[opener] = loginAttempt{id: id}
}

func (m *Manager) finishLogin(opener Opener, id string, refusal *Refusal) {
	if m.logins[opener].id != id {
		return
	}
	if refusal == nil {
		delete(m.logins, opener)
		return
	}
	m.logins[opener] = loginAttempt{id: id, refusal: refusal}
	time.AfterFunc(refusalLifetime, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.logins[opener].id == id {
			delete(m.logins, opener)
		}
	})
}

// useInstalledShell keeps a shell that is not on the host from ending every
// window. An uninstalled zsh leaves both JD_TERMINAL_SHELL and /etc/passwd
// naming it, and su fails to start it; the account is still theirs, so the
// window opens in the shell the host does have.
func (m *Manager) useInstalledShell() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if m.account.Name != "" {
		m.account.useInstalledShell(ctx)
	}
	// A bare name is found on the account's PATH, which is not known here.
	// An explicit denial must never turn into an interactive login.
	if filepath.IsAbs(m.shell) && isLoginShell(m.shell) {
		if found := shellOnHost(ctx, m.shell, m.account.Shell, "/bin/bash", "/bin/sh"); found != "" && found != m.shell {
			m.shell = ""
		}
	}
}

func (a *Account) useInstalledShell(ctx context.Context) {
	if a.Shell != "" && !isLoginShell(a.Shell) {
		return
	}
	if found := shellOnHost(ctx, a.Shell, "/bin/bash", "/bin/sh"); found != "" && found != a.Shell {
		a.Shell = found
		a.substituted = true
	}
}

// shellOnHost is the first of these the host can run, or "" when it has none
// of them, which is also what a host that cannot be asked answers.
func shellOnHost(ctx context.Context, shells ...string) string {
	for _, shell := range shells {
		if shell != "" && hostexec.CommandOnHost(ctx, "test", "-f", shell).Run() == nil &&
			hostexec.CommandOnHost(ctx, "test", "-x", shell).Run() == nil {
			return shell
		}
	}
	return ""
}
