package api

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/linuxusers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
)

// A name tried that is an account here is marked; of those, one whose shell
// refuses a login is marked as such, since a right guess opens nothing. The
// cached summary the marks are taken from is left as it was.
func TestLoginsMarkTriedAccounts(t *testing.T) {
	shells := map[string]string{"deploy": "/bin/bash", "www-data": "/usr/sbin/nologin", "sync": "/bin/false", "legacy": ""}
	lookup := func(name string) (*linuxusers.User, error) {
		shell, ok := shells[name]
		if !ok {
			return nil, errors.New("no such account")
		}
		return &linuxusers.User{Username: name, Shell: shell}, nil
	}
	cached := []netsec.TriedAccount{{User: "deploy"}, {User: "www-data"}, {User: "sync"}, {User: "legacy"}, {User: "admin"}}
	got := markTriedAccounts(cached, lookup)
	want := map[string][2]bool{ // exists, noLogin
		"deploy": {true, false}, "www-data": {true, true}, "sync": {true, true}, "legacy": {true, false}, "admin": {false, false},
	}
	for _, acc := range got {
		if w := want[acc.User]; acc.Exists != w[0] || acc.NoLogin != w[1] {
			t.Errorf("%s: exists %v noLogin %v, want %v", acc.User, acc.Exists, acc.NoLogin, w)
		}
	}
	for _, acc := range cached {
		if acc.Exists || acc.NoLogin {
			t.Errorf("the cached summary was marked: %+v", acc)
		}
	}
}

// A session not ended answers the same from the Logins page and an account's
// page: gone already is 404, the dashboard's own and one still open are 409,
// each with its own code; neither is reported as ended.
func TestLoginsDisconnectRefusal(t *testing.T) {
	cases := []struct {
		err    error
		status int
		code   string
	}{
		{fmt.Errorf("%w (4242)", netsec.ErrSessionNotFound), http.StatusNotFound, "session_not_found"},
		{netsec.ErrSessionHoldsDashboard, http.StatusConflict, "session_holds_dashboard"},
		{netsec.ErrSessionStillOpen, http.StatusConflict, "session_still_open"},
	}
	for _, c := range cases {
		var api *httpx.APIError
		if !errors.As(disconnectRefusal(c.err), &api) || api.Status != c.status || api.Code != c.code {
			t.Errorf("%v: %+v, want %d %s", c.err, api, c.status, c.code)
		}
	}
}

// loginsBareHost answers every login and session read from an empty host
// for the rest of the test: no last, who, loginctl or journalctl of this
// machine's, and no file of its /var/log.
func loginsBareHost(t *testing.T) {
	t.Helper()
	t.Cleanup(netsec.UseHostReadsForTest(t.TempDir(), func(string, []string) ([]byte, error) {
		return nil, errors.New("no host tool in this test")
	}))
}

// bareHostForTest makes this machine's tools unreachable for the rest of the
// test: PATH is a folder of its own, so no tool is found by name here or
// through nsenter, and netsec sees a bare host (no sshd, firewall, engine,
// sessions or record). fakes are tools that are there and do nothing, for a
// route that only needs one to be found. A test that posts a destructive
// route, or reads one that runs a host tool, takes it: without it, a firewall
// reset, a certificate revoke or an apt-get upgrade ran on whatever machine
// ran the tests, as far as its privileges reached.
func bareHostForTest(t *testing.T, fakes ...string) {
	t.Helper()
	bin := t.TempDir()
	for _, name := range fakes {
		if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin)
	t.Cleanup(netsec.UseBareHostForTest(t.TempDir()))
}

// loginsLogind stands in for logind with one session whose leader has gone
// (Leader=0, so it lists with no process), and records what was run.
type loginsLogind struct {
	mu    sync.Mutex
	ended bool
	stay  bool
	ran   []string
	// user is whose session it is; deploy when empty.
	user string
}

func (l *loginsLogind) tools(name string, args []string) ([]byte, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	call := strings.TrimSpace(name + " " + strings.Join(args, " "))
	l.ran = append(l.ran, call)
	user := l.user
	if user == "" {
		user = "deploy"
	}
	switch {
	case name == "loginctl" && len(args) > 0 && args[0] == "list-sessions":
		if l.ended {
			return nil, nil
		}
		return []byte("c7 1000 " + user + " - pts/3\n"), nil
	case name == "loginctl" && len(args) > 0 && args[0] == "show-session":
		return []byte("Id=c7\nName=" + user + "\nTTY=pts/3\nRemote=yes\nRemoteHost=203.0.113.9\nService=sshd\nClass=user\nType=tty\nLeader=0\nState=active\nTimestamp=Fri 2026-12-11 12:36:21 UTC\nScope=session-c7.scope\n"), nil
	case call == "loginctl terminate-session c7":
		l.ended = !l.stay
		return nil, nil
	}
	return nil, errors.New("no host tool in this test")
}

// A session whose leader has gone lists with no process and is ended by
// logind's id: the id is checked against the list, logind is asked, the list
// is read again, and the end is audited; one that stays is 409 and audited as
// such, one gone already is 404, and an id that is not one runs nothing.
func TestLoginsEndALeaderlessSessionByID(t *testing.T) {
	c, s := newClient(t)
	host := &loginsLogind{}
	t.Cleanup(netsec.UseHostReadsForTest(t.TempDir(), host.tools))

	w := c.do(http.MethodPost, "/api/v1/ssh-sessions/logind/c7/disconnect", "{}", nil)
	if w.Code != http.StatusNoContent {
		t.Fatalf("end: %d %s", w.Code, w.Body.String())
	}
	if !slices.Contains(host.ran, "loginctl terminate-session c7") || slices.ContainsFunc(host.ran, func(c string) bool { return strings.HasPrefix(c, "kill") }) {
		t.Fatalf("ran %q", host.ran)
	}
	var target, detail string
	if err := s.Store.DB.QueryRow(`SELECT target, detail FROM audit_log WHERE action='ssh.session.disconnect' ORDER BY id DESC LIMIT 1`).Scan(&target, &detail); err != nil {
		t.Fatalf("no audit entry: %v", err)
	}
	if target != "deploy" || !strings.Contains(detail, `"session":"c7"`) || strings.Contains(detail, "still_open") {
		t.Fatalf("audit %q %q", target, detail)
	}

	// Gone already: 404, and logind is not asked.
	host.ran = nil
	if w := c.do(http.MethodPost, "/api/v1/ssh-sessions/logind/c7/disconnect", "{}", nil); w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "session_not_found") {
		t.Fatalf("gone: %d %s", w.Code, w.Body.String())
	}
	if slices.Contains(host.ran, "loginctl terminate-session c7") {
		t.Fatalf("a session not listed was ended: %q", host.ran)
	}

	// Asked and still there: 409, audited as still open.
	host.ended, host.stay = false, true
	if w := c.do(http.MethodPost, "/api/v1/ssh-sessions/logind/c7/disconnect", "{}", nil); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "session_still_open") {
		t.Fatalf("still open: %d %s", w.Code, w.Body.String())
	}
	if err := s.Store.DB.QueryRow(`SELECT detail FROM audit_log WHERE action='ssh.session.disconnect' ORDER BY id DESC LIMIT 1`).Scan(&detail); err != nil || !strings.Contains(detail, `"result":"still_open"`) {
		t.Fatalf("still open audit %q %v", detail, err)
	}

	// Not an id: refused before anything runs.
	host.ran = nil
	for _, id := range []string{"c7;id", "..", strings.Repeat("a", 65), "c%207"} {
		if w := c.do(http.MethodPost, "/api/v1/ssh-sessions/logind/"+id+"/disconnect", "{}", nil); w.Code != http.StatusBadRequest && w.Code != http.StatusNotFound {
			t.Errorf("%q: %d %s", id, w.Code, w.Body.String())
		}
	}
	if len(host.ran) != 0 {
		t.Fatalf("a bad id ran %q", host.ran)
	}

	// A reader without the capability is refused by the route.
	viewer := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "viewer", auth.RoleReadOnly)}
	if w := viewer.do(http.MethodPost, "/api/v1/ssh-sessions/logind/c7/disconnect", "{}", nil); w.Code != http.StatusForbidden {
		t.Fatalf("read-only: %d", w.Code)
	}
}

// loginsLeader stands in for logind with one session whose leader is alive
// (a process under the stand-in's /proc), and records what was run.
type loginsLeader struct {
	mu    sync.Mutex
	ended bool
	ran   []string
	// user is whose session it is; deploy when empty.
	user string
}

func (l *loginsLeader) install(t *testing.T) {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "proc", "4200"), 0o755); err != nil {
		t.Fatal(err)
	}
	stat := "4200 (sshd) S 1 4200 4200 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0\n"
	if err := os.WriteFile(filepath.Join(root, "proc", "4200", "stat"), []byte(stat), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(netsec.UseHostReadsForTest(root, l.tools))
}

func (l *loginsLeader) tools(name string, args []string) ([]byte, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	call := strings.TrimSpace(name + " " + strings.Join(args, " "))
	l.ran = append(l.ran, call)
	user := l.user
	if user == "" {
		user = "deploy"
	}
	switch {
	case name == "loginctl" && len(args) > 0 && args[0] == "list-sessions":
		if l.ended {
			return nil, nil
		}
		return []byte("c8 1001 " + user + " - pts/4\n"), nil
	case name == "loginctl" && len(args) > 0 && args[0] == "show-session":
		return []byte("Id=c8\nName=" + user + "\nTTY=pts/4\nRemote=yes\nRemoteHost=203.0.113.9\nService=sshd\nClass=user\nType=tty\nLeader=4200\nState=active\nScope=session-c8.scope\n"), nil
	case call == "loginctl terminate-session c8":
		l.ended = true
		return nil, nil
	}
	return nil, errors.New("no host tool in this test")
}

func (l *loginsLeader) count(call string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for _, c := range l.ran {
		if c == call {
			n++
		}
	}
	return n
}

// auditDetails is every audit detail recorded under action, oldest first.
func auditDetails(t *testing.T, s *Server, action string) []string {
	t.Helper()
	rows, err := s.Store.DB.Query(`SELECT detail FROM audit_log WHERE action=? ORDER BY id`, action)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			t.Fatal(err)
		}
		out = append(out, d)
	}
	return out
}

// The Logins page's PID route ends a session once and audits it once, with
// its terminal and address. A number past 32 bits is no PID: read as an int
// and narrowed later, 2^32+4200 wrapped round onto process 4200 and ended it
// while the audit named the number asked for.
func TestLoginsEndASessionByItsProcessOnce(t *testing.T) {
	c, s := newClient(t)
	host := &loginsLeader{}
	host.install(t)

	for _, pid := range []string{"4294971496", "-4200", "abc"} {
		if w := c.do(http.MethodPost, "/api/v1/ssh-sessions/"+pid+"/disconnect", "{}", nil); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "invalid process id") {
			t.Fatalf("pid %s: %d %s", pid, w.Code, w.Body.String())
		}
	}
	if n := host.count("loginctl terminate-session c8"); n != 0 {
		t.Fatalf("a PID that is not one ended a session (%d)", n)
	}
	w := c.do(http.MethodPost, "/api/v1/ssh-sessions/4200/disconnect", "{}", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("end: %d %s", w.Code, w.Body.String())
	}
	if n := host.count("loginctl terminate-session c8"); n != 1 {
		t.Fatalf("ended %d times: %q", n, host.ran)
	}
	details := auditDetails(t, s, "ssh.session.disconnect")
	if len(details) != 1 || !strings.Contains(details[0], `"pid":4200`) || !strings.Contains(details[0], `"tty":"pts/4"`) ||
		!strings.Contains(details[0], `"from":"203.0.113.9"`) || strings.Contains(details[0], "still_open") {
		t.Fatalf("audit %q", details)
	}
}
