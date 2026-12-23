package api

import (
	"errors"
	"math"
	"net"
	"net/http"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/linuxusers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
)

// The login record: who got in, who is trying, who is on now. The routes are
// mounted beside the rest of the security surface (handlers_netsec.go and
// handlers_security.go); the handlers are here.

// loginUnavailable is the answer when no source on the host can be read: 503
// with the sources tried, in words, rather than a raw daemon error.
func loginUnavailable(err error, what string) error {
	var unavailable *netsec.RecordUnavailable
	if errors.As(err, &unavailable) {
		return httpx.Err(http.StatusServiceUnavailable, "login_history_unavailable",
			"The "+what+" cannot be read on this server: "+unavailable.Error()+".")
	}
	return httpx.Err(http.StatusServiceUnavailable, "login_history_unavailable",
		"The "+what+" could not be read on this server.")
}

// handleLoginHistory answers "who got in while I was not watching", as a list
// of records. Kept for the callers that read it this way; the page reads
// /logins/history, which says where the record came from.
func (s *Server) handleLoginHistory(w http.ResponseWriter, r *http.Request) error {
	limit, err := loginLimit(r)
	if err != nil {
		return err
	}
	records, err := s.modules.netsec.LoginHistory(r.Context(), limit)
	if err != nil {
		return loginUnavailable(err, "login record")
	}
	httpx.JSON(w, http.StatusOK, records)
	return nil
}

// handleLoginRecord is the login record with its source, where it begins,
// whether there is more, and how each login authenticated. ?limit= pages it
// (up to netsec.MaxHistory): `last` lists newest first, and an older page is a
// longer read rather than a cut at a time, which would lose the end of every
// session that spans it.
func (s *Server) handleLoginRecord(w http.ResponseWriter, r *http.Request) error {
	limit, err := httpx.QueryInt(r, "limit", 200, 0, math.MaxInt)
	if err != nil {
		return err
	}
	if limit < 1 || limit > netsec.MaxHistory {
		limit = 200
	}
	history, err := s.modules.netsec.LoginRecord(r.Context(), limit)
	if err != nil {
		return loginUnavailable(err, "login record")
	}
	httpx.JSON(w, http.StatusOK, history)
	return nil
}

func (s *Server) handleFailedLogins(w http.ResponseWriter, r *http.Request) error {
	limit, err := loginLimit(r)
	if err != nil {
		return err
	}
	records, err := s.modules.netsec.FailedLogins(r.Context(), limit)
	if err != nil {
		return loginUnavailable(err, "failed-login record")
	}
	httpx.JSON(w, http.StatusOK, records)
	return nil
}

const failedLoginWindow = 7 * 24 * time.Hour

// handleFailedLoginSummary answers "who is trying", which the failed-login
// listing cannot: five hundred lines of the same address are one attacker,
// and the address that appears on every page of the listing is the one worth
// a firewall rule. Behind system.admin for the reason the listing is — a name
// typed at a login prompt is sometimes a password.
//
// ?hours= picks the window (up to 90 days). Each tried name is marked when it
// is a real account on this host: a wordlist of root, admin and oracle is
// noise, the name of somebody's account in it is not.
func (s *Server) handleFailedLoginSummary(w http.ResponseWriter, r *http.Request) error {
	params := httpx.Query(r)
	hoursParam := params.Int("hours", 0, 0, math.MaxInt)
	top := params.Int("top", 25, 0, math.MaxInt)
	if err := params.Err(); err != nil {
		return err
	}
	window := failedLoginWindow
	if hours := hoursParam; hours > 0 && hours <= 24*90 {
		window = time.Duration(hours) * time.Hour
	}
	if top < 1 || top > 100 {
		top = 25
	}
	summary, err := s.modules.netsec.FailedLoginSummary(r.Context(), window, top)
	if err != nil {
		return loginUnavailable(err, "failed-login record")
	}
	// The summary is cached and shared; the marks go on a copy.
	out := *summary
	if s.modules.linuxUsers != nil {
		out.Accounts = markTriedAccounts(summary.Accounts, s.modules.linuxUsers.Lookup)
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

// markTriedAccounts copies the names tried and marks each that is an account
// on this host, and of those the ones whose shell refuses a login: "real
// account" is worth a second look only where a right guess opens a shell.
func markTriedAccounts(accounts []netsec.TriedAccount, lookup func(string) (*linuxusers.User, error)) []netsec.TriedAccount {
	out := make([]netsec.TriedAccount, len(accounts))
	copy(out, accounts)
	for i := range out {
		if u, err := lookup(out[i].User); err == nil && u != nil {
			out[i].Exists = true
			out[i].NoLogin = !linuxusers.IsLoginShell(u.Shell)
		}
	}
	return out
}

// endLoginSession ends one interactive login by its process and answers the
// way every route that does it must, with disconnectRefusal's mapping: a
// session asked to end that is still open is audited as such and said to be
// open, and an ended one is audited under action with target (the session's
// account when empty).
func (s *Server) endLoginSession(r *http.Request, pid int, action, target string) (netsec.LoginSession, error) {
	session, err := s.modules.netsec.Disconnect(r.Context(), int32(pid))
	if target == "" {
		target = session.User
	}
	detail := map[string]any{"pid": pid, "tty": session.TTY, "from": session.From}
	if errors.Is(err, netsec.ErrSessionStillOpen) {
		// Asked, and it did not go: the audit says so, and the page does not
		// say it ended.
		detail["result"] = "still_open"
		httpx.SetAudit(r, action, target, detail)
	}
	if err != nil {
		return session, disconnectRefusal(err)
	}
	httpx.SetAudit(r, action, target, detail)
	return session, nil
}

// handleSSHSessions lists who is signed in, with this dashboard's own
// terminals named as such (they are sessions on the host too, and a reader
// should not take one for an intruder) and the session from the reader's own
// address marked, so it is never ended by mistake.
func (s *Server) handleSSHSessions(w http.ResponseWriter, r *http.Request) error {
	sessions, err := s.modules.netsec.Sessions(r.Context())
	if err != nil {
		return httpx.Internal(err)
	}
	if s.modules.term != nil {
		terminals := map[int]string{}
		byPID := map[int]struct {
			user string
			at   time.Time
		}{}
		for _, t := range s.modules.term.List() {
			if t.PID > 0 {
				terminals[t.PID] = t.ID
				byPID[t.PID] = struct {
					user string
					at   time.Time
				}{t.User, t.CreatedAt}
			}
		}
		for pid, id := range netsec.MarkDashboardSessions(sessions, terminals) {
			// A terminal the host's records did not list (su that opens no
			// logind session, a multiplexer's pane) is still somebody on the
			// machine through this dashboard.
			t := byPID[pid]
			at := t.at
			sessions = append(sessions, netsec.LoginSession{User: t.user, How: "dashboard", Terminal: id, LoginTime: &at})
		}
	}
	if client := net.ParseIP(httpx.ClientIP(r)); client != nil && !client.IsLoopback() {
		for i := range sessions {
			if from := net.ParseIP(sessions[i].From); from != nil && from.Equal(client) {
				sessions[i].You = true
			}
		}
	}
	httpx.JSON(w, http.StatusOK, sessions)
	return nil
}
