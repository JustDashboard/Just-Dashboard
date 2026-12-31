package netsec

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// LoginSession is one interactive login currently on the machine.
//
// Two records are read and joined: logind's sessions, which every supported
// distribution keeps and which name each session's leader, scope and remote
// host; and `who`, which reads utmp where it is still written and knows each
// login's terminal and idle time. Neither is enough alone any more: Ubuntu
// 26.04's `who` prints nothing while people are signed in (utmp went with the
// change that replaced wtmp with wtmpdb), openSUSE Tumbleweed ships no `who`
// at all, and logind does not record an SSH session's terminal.
type LoginSession struct {
	User      string     `json:"user"`
	TTY       string     `json:"tty"`
	From      string     `json:"from"`
	LoginTime *time.Time `json:"loginTime,omitempty"`
	Idle      string     `json:"idle,omitempty"`
	// IdleSeconds is how long the terminal has had no input, when it can be
	// read.
	IdleSeconds int   `json:"idleSeconds,omitempty"`
	PID         int32 `json:"pid,omitempty"`
	// Command is the session process's title ("sshd: deploy@pts/0").
	Command string `json:"command,omitempty"`
	IsSSH   bool   `json:"isSsh"`
	// ID is logind's session id, by which the session is ended whole.
	ID string `json:"id,omitempty"`
	// How is "ssh", "console", "dashboard" (one of this dashboard's own
	// terminals) or "local" (a multiplexer's pane, a desktop, su).
	How string `json:"how"`
	// Running is the terminal's foreground command, as `w` shows it.
	Running string `json:"running,omitempty"`
	// You marks the session that comes from the address this request did.
	You bool `json:"you,omitempty"`
	// Terminal is the dashboard terminal's id, for a session that is one.
	Terminal string `json:"terminal,omitempty"`
}

// Sessions lists the interactive logins.
func (s *Service) Sessions(ctx context.Context) ([]LoginSession, error) {
	return listSessions(ctx)
}

// endWait is how long an ended session is given to leave the list.
var endWait = 500 * time.Millisecond

func readSessions(ctx context.Context) ([]LoginSession, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	who := parseWho(ctx)
	logind := readLogind(ctx)
	sessions := mergeSessions(logind, who)
	enrichFromProc(sessions, time.Now())
	sort.Slice(sessions, func(i, j int) bool {
		if sessions[i].User != sessions[j].User {
			return sessions[i].User < sessions[j].User
		}
		return sessions[i].TTY < sessions[j].TTY
	})
	return sessions, nil
}

// hostCommand runs a session tool in the host's namespaces with its clock in
// UTC and its words in English, so a time is read in the zone it was written
// in and the words are the ones parsed.
//
// A variable so the tests can answer with captured output: no test runs a
// real `who`, `last` or `loginctl` against the machine it runs on.
var hostCommand = func(ctx context.Context, name string, args ...string) ([]byte, error) {
	out, _, err := hostexec.Read{Name: name, Args: args,
		Env: []string{"LC_ALL=C", "TZ=UTC0", "SYSTEMD_PAGER=", "SYSTEMD_COLORS=0"}}.Run(ctx)
	return []byte(out), err
}

func parseWho(ctx context.Context) []LoginSession {
	out, err := hostCommand(ctx, "who", "-u")
	if err != nil {
		return nil
	}
	sessions := []LoginSession{}
	sc := bufio.NewScanner(strings.NewReader(string(out)))
	for sc.Scan() {
		if sess, ok := parseWhoLine(sc.Text()); ok {
			sessions = append(sessions, sess)
		}
	}
	return sessions
}

// logindSession is one block of `loginctl show-session`.
type logindSession struct {
	ID, Name, TTY, RemoteHost, Service, Class, Type, State, Scope string
	Remote                                                        bool
	Leader                                                        int
	Since                                                         *time.Time
}

// sessionProperties are the properties asked of logind for each session.
var sessionProperties = []string{"Id", "Name", "TTY", "Remote", "RemoteHost", "Service", "Class", "Type", "Leader", "State", "Timestamp", "Scope"}

// readLogind asks logind for its sessions: their ids, then every session's
// properties in one call. `list-sessions -o json` would be one call, but it
// is a recent addition and Debian 13 and Ubuntu 26.04 ignore it and print the
// table; `show-session` has printed key=value blocks for as long as logind
// has existed.
func readLogind(ctx context.Context) []logindSession {
	out, err := hostCommand(ctx, "loginctl", "list-sessions", "--no-legend", "--no-pager")
	if err != nil {
		return nil
	}
	ids := []string{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) > 0 && logindIDRe.MatchString(fields[0]) {
			ids = append(ids, fields[0])
		}
	}
	if len(ids) == 0 {
		return []logindSession{}
	}
	args := []string{"show-session", "--no-pager"}
	for _, p := range sessionProperties {
		args = append(args, "-p", p)
	}
	out, err = hostCommand(ctx, "loginctl", append(args, ids...)...)
	if err != nil && len(out) == 0 {
		return nil
	}
	return parseLogindSessions(string(out))
}

var logindIDRe = regexp.MustCompile(`^[A-Za-z0-9]+$`)

// parseLogindSessions reads show-session's blocks, which are separated by a
// blank line.
func parseLogindSessions(out string) []logindSession {
	sessions := []logindSession{}
	cur := logindSession{}
	flush := func() {
		if cur.ID != "" {
			sessions = append(sessions, cur)
		}
		cur = logindSession{}
	}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			flush()
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch key {
		case "Id":
			if cur.ID != "" {
				flush()
			}
			cur.ID = value
		case "Name":
			cur.Name = value
		case "TTY":
			cur.TTY = value
		case "Remote":
			cur.Remote = value == "yes"
		case "RemoteHost":
			cur.RemoteHost = value
		case "Service":
			cur.Service = value
		case "Class":
			cur.Class = value
		case "Type":
			cur.Type = value
		case "Leader":
			cur.Leader, _ = strconv.Atoi(value)
		case "State":
			cur.State = value
		case "Scope":
			cur.Scope = value
		case "Timestamp":
			if at, ok := parseLogindTime(value); ok {
				cur.Since = &at
			}
		}
	}
	flush()
	return sessions
}

// parseLogindTime reads "Fri 2026-12-11 12:36:21 UTC", the form systemd
// prints with TZ set to UTC.
func parseLogindTime(value string) (time.Time, bool) {
	fields := strings.Fields(value)
	if len(fields) < 3 {
		return time.Time{}, false
	}
	at, err := time.Parse("2006-01-02 15:04:05", fields[1]+" "+fields[2])
	if err != nil {
		return time.Time{}, false
	}
	return at.UTC(), true
}

// interactive reports whether a logind session is somebody signed in: the
// user's service manager, a greeter, a lock screen and background sessions
// (cron's, a timer's) are logind's bookkeeping, not logins, and a session
// that is closing has already logged out and only waits for its processes.
func (l logindSession) interactive() bool {
	if l.State == "closing" {
		return false
	}
	return l.Class == "user" || strings.HasPrefix(l.Class, "user-")
}

// mergeSessions joins logind's sessions to who's rows: by the leader, which is
// the PID `who -u` prints, and failing that by account and terminal. A who row
// that matches nothing stays (a multiplexer's pane, a host whose logind is not
// running); a logind session who did not list stays too.
func mergeSessions(logind []logindSession, who []LoginSession) []LoginSession {
	out := []LoginSession{}
	used := make([]bool, len(who))
	for _, l := range logind {
		if !l.interactive() {
			continue
		}
		sess := LoginSession{User: l.Name, TTY: l.TTY, From: l.RemoteHost, LoginTime: l.Since, PID: int32(l.Leader), ID: l.ID}
		for i, w := range who {
			if used[i] {
				continue
			}
			if (l.Leader > 0 && int(w.PID) == l.Leader) || (l.TTY != "" && w.User == l.Name && w.TTY == l.TTY) || sameLogin(l, w) {
				used[i] = true
				if sess.TTY == "" {
					sess.TTY = w.TTY
				}
				if sess.From == "" {
					sess.From = w.From
				}
				sess.Idle = w.Idle
				if sess.LoginTime == nil {
					sess.LoginTime = w.LoginTime
				}
				break
			}
		}
		sess.How = sessionHow(sess, l.Service, l.Remote)
		sess.IsSSH = sess.How == "ssh"
		out = append(out, sess)
	}
	for i, w := range who {
		if used[i] {
			continue
		}
		w.How = sessionHow(w, "", false)
		w.IsSSH = w.How == "ssh"
		out = append(out, w)
	}
	return out
}

// sameLogin matches a logind session that does not know its terminal (an SSH
// session's, on Ubuntu 22.04 and later) to who's row for it when the PIDs
// differ: who names the session's sshd child there, logind its parent. The
// account, the address and the minute have to agree; who's time is to the
// minute.
func sameLogin(l logindSession, w LoginSession) bool {
	if l.TTY != "" || w.User != l.Name || w.From == "" || w.From != l.RemoteHost || l.Since == nil || w.LoginTime == nil {
		return false
	}
	d := l.Since.Sub(*w.LoginTime)
	return d > -time.Minute && d < 2*time.Minute
}

// sessionHow names how a session came in.
func sessionHow(sess LoginSession, service string, remote bool) string {
	switch {
	case service == "sshd" || strings.HasPrefix(service, "sshd"):
		return "ssh"
	case remote && sess.From != "":
		return "ssh"
	case strings.HasPrefix(sess.TTY, "tty") && sess.From == "":
		return "console"
	case service == "login":
		return "console"
	case sess.From != "" && net.ParseIP(stripZone(sess.From)) != nil:
		return "ssh"
	case sess.From != "" && !strings.HasPrefix(sess.From, ":") && !strings.Contains(sess.From, "(") && strings.Contains(sess.From, "."):
		// A host name, which is what utmp holds for an SSH login when sshd
		// runs with UseDNS.
		return "ssh"
	default:
		return "local"
	}
}

func stripZone(addr string) string {
	if i := strings.IndexByte(addr, '%'); i >= 0 {
		return addr[:i]
	}
	return addr
}

var (
	// The two date shapes `who` prints. Which one appears is the locale's
	// choice: C gives `Aug 27`, and the C.UTF-8 that Ubuntu and Debian
	// default to gives `2026-08-27`. LC_ALL=C is set for determinism and both
	// are accepted anyway, because a locale is the kind of thing that is set
	// somewhere else on somebody's server.
	whoISODateRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	whoMonthRe   = regexp.MustCompile(`^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$`)
	whoDayRe     = regexp.MustCompile(`^\d{1,2}$`)
)

// whoDateAt reports whether a date starts at i, and how many fields it spans.
func whoDateAt(fields []string, i int) (int, bool) {
	if whoISODateRe.MatchString(fields[i]) {
		return 1, true
	}
	if whoMonthRe.MatchString(fields[i]) && i+1 < len(fields) && whoDayRe.MatchString(fields[i+1]) {
		return 2, true
	}
	return 0, false
}

// whoTime parses the timestamp out of the fields the date spans plus the one
// after it. `who` runs with TZ=UTC0, so the time is UTC. The C locale's form
// carries no year, so the current one is assumed and rolled back if that puts
// the login in the future — a session that began in December is otherwise
// reported as one that has not happened yet.
func whoTime(fields []string, start, span int, now time.Time) (time.Time, bool) {
	clock := fields[start+span]
	if span == 1 {
		ts, err := time.Parse("2006-01-02 15:04", fields[start]+" "+clock)
		return ts.UTC(), err == nil
	}
	ts, err := time.Parse("2006 Jan 2 15:04",
		fmt.Sprintf("%d %s %s %s", now.Year(), fields[start], fields[start+1], clock))
	if err != nil {
		return time.Time{}, false
	}
	if ts.After(now.Add(24 * time.Hour)) {
		ts = ts.AddDate(-1, 0, 0)
	}
	return ts.UTC(), true
}

// parseWhoLine reads one row of `who -u`, finding the columns by the date
// rather than by counting from the left.
//
// The nominal shape is `user line date time idle pid (comment)`, and counting
// works right up until the line column is two words — which is what OpenSSH 9
// writes on a current Ubuntu and Debian 13:
//
//	ubuntu   sshd pts/3   2026-08-27 02:07   .       2392157 (77.89.203.46)
//	ubuntu   pts/2        2026-08-26 21:33 03:03     2262305
//
// Read positionally, the first row's terminal is "sshd", its login time is
// unparseable, and its PID lands nowhere — so the one session an operator
// would ever want to end was the one with no process to end. The date is the
// only field with a shape of its own, so it is what the row is read around.
func parseWhoLine(line string) (LoginSession, bool) {
	fields := strings.Fields(line)
	if len(fields) < 4 {
		return LoginSession{}, false
	}
	date, span := -1, 0
	for i := 1; i < len(fields)-1; i++ {
		if n, ok := whoDateAt(fields, i); ok && i+n < len(fields) {
			date, span = i, n
			break
		}
	}
	if date < 2 {
		return LoginSession{}, false
	}
	// Everything between the user and the date is the line column. The last
	// word of it is the terminal; anything before it is what wrote the entry.
	sess := LoginSession{User: fields[0], TTY: fields[date-1]}
	if ts, ok := whoTime(fields, date, span, time.Now()); ok {
		sess.LoginTime = &ts
	}
	rest := fields[date+span+1:]
	if len(rest) > 0 {
		// "." is who's word for "active now", which is worth saying rather
		// than showing a full stop in a column headed Idle.
		if rest[0] == "." {
			sess.Idle = "active"
		} else if rest[0] != "old" {
			sess.Idle = rest[0]
		} else {
			sess.Idle = "old"
		}
	}
	for _, f := range rest {
		if pid, err := strconv.Atoi(f); err == nil && sess.PID == 0 {
			sess.PID = int32(pid)
		}
		if strings.HasPrefix(f, "(") && strings.HasSuffix(f, ")") {
			sess.From = strings.Trim(f, "()")
		}
	}
	return sess, true
}

// procRoot is where the host's processes are read. The dashboard shares the
// host's PID namespace, so its own /proc is the host's.
var procRoot = "/proc"

// procStat is the part of /proc/<pid>/stat this file reads.
type procStat struct {
	pid, ppid, tty, tpgid int
}

func readProcStat(pid int) (procStat, bool) {
	data, err := os.ReadFile(procRoot + "/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return procStat{}, false
	}
	// The command name is in parentheses and may hold spaces or parentheses
	// of its own; the fields after the last ")" are numbers.
	text := string(data)
	end := strings.LastIndexByte(text, ')')
	if end < 0 {
		return procStat{}, false
	}
	fields := strings.Fields(text[end+1:])
	if len(fields) < 6 {
		return procStat{}, false
	}
	ppid, _ := strconv.Atoi(fields[1])
	tty, _ := strconv.Atoi(fields[4])
	tpgid, _ := strconv.Atoi(fields[5])
	return procStat{pid: pid, ppid: ppid, tty: tty, tpgid: tpgid}, true
}

func procCmdline(pid int) string {
	data, err := os.ReadFile(procRoot + "/" + strconv.Itoa(pid) + "/cmdline")
	if err != nil || len(data) == 0 {
		return ""
	}
	cmd := strings.TrimSpace(strings.ReplaceAll(strings.TrimRight(string(data), "\x00"), "\x00", " "))
	if len(cmd) > 120 {
		cmd = cmd[:120]
	}
	return cmd
}

// ttyName names a controlling terminal from its device number: pts/N for the
// pseudo-terminals (majors 136 to 143), ttyN for the consoles (major 4).
func ttyName(dev int) string {
	major := (dev >> 8) & 0xfff
	minor := (dev & 0xff) | ((dev >> 12) & 0xfff00)
	switch {
	case major >= 136 && major <= 143:
		return "pts/" + strconv.Itoa((major-136)*256+minor)
	case major == 4 && minor < 64:
		return "tty" + strconv.Itoa(minor)
	}
	return ""
}

// enrichFromProc reads the process table once to give each session what `w`
// shows: its terminal where logind did not say (an SSH session's), the
// terminal's foreground command, and how long the terminal has been idle.
func enrichFromProc(sessions []LoginSession, now time.Time) {
	if len(sessions) == 0 {
		return
	}
	entries, err := os.ReadDir(procRoot)
	if err != nil {
		return
	}
	stats := map[int]procStat{}
	foreground := map[string]int{} // terminal → its foreground process group
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		st, ok := readProcStat(pid)
		if !ok {
			continue
		}
		stats[pid] = st
		if st.tty != 0 && st.tpgid > 0 {
			if name := ttyName(st.tty); name != "" {
				foreground[name] = st.tpgid
			}
		}
	}
	children := map[int][]int{}
	for pid, st := range stats {
		children[st.ppid] = append(children[st.ppid], pid)
	}
	for i := range sessions {
		sess := &sessions[i]
		if sess.PID > 0 {
			if _, ok := stats[int(sess.PID)]; !ok {
				// The leader is gone: there is no process left to signal,
				// whatever the record still says.
				sess.PID = 0
			} else if sess.Command == "" {
				sess.Command = procCmdline(int(sess.PID))
			}
		}
		if (sess.TTY == "" || sess.TTY == "ssh") && sess.PID > 0 {
			if tty := descendantTTY(int(sess.PID), stats, children); tty != "" {
				sess.TTY = tty
			}
		}
		if tpgid, ok := foreground[sess.TTY]; ok {
			sess.Running = procCmdline(tpgid)
		}
		if strings.HasPrefix(sess.TTY, "pts/") || strings.HasPrefix(sess.TTY, "tty") {
			if info, err := os.Stat(hostPathOf("/dev/" + sess.TTY)); err == nil {
				idle := now.Sub(accessTime(info))
				if idle >= time.Minute {
					sess.IdleSeconds = int(idle.Seconds())
				}
			}
		}
	}
}

// descendantTTY finds the terminal a session's processes hold: sshd's session
// process has none, and the shell under it has the session's pts. Breadth
// first, a few levels down.
func descendantTTY(root int, stats map[int]procStat, children map[int][]int) string {
	queue := []int{root}
	for depth := 0; depth < 4 && len(queue) > 0; depth++ {
		next := []int{}
		for _, pid := range queue {
			if st, ok := stats[pid]; ok && st.tty != 0 {
				if name := ttyName(st.tty); name != "" {
					return name
				}
			}
			next = append(next, children[pid]...)
		}
		queue = next
	}
	return ""
}

// listSessions is the list Disconnect checks a process against, a variable so
// the guard can be tested against a list of the test's own.
var listSessions = readSessions

// ErrSessionNotFound is the refusal for a process that is not an interactive
// login's.
var ErrSessionNotFound = errors.New("no interactive login is running as that process")

// ErrSessionStillOpen is a session that was asked to end and did not.
var ErrSessionStillOpen = errors.New("the session was asked to end and is still open")

// ErrSessionHoldsDashboard is a session the dashboard itself runs inside: one
// started from a shell, as a development run or an install without the
// container is. Ending it stops the dashboard, and with it the page that would
// say so; it is refused.
var ErrSessionHoldsDashboard = errors.New("the dashboard runs inside this session")

// selfPID is this process as the host numbers it (the dashboard shares the
// host's PID namespace). A variable so the guard can be tested.
var selfPID = os.Getpid

// holdsDashboard reports whether a session contains this process: its leader
// is one of the dashboard's ancestors, or logind put the dashboard in the
// session's scope.
func holdsDashboard(sess LoginSession) bool {
	self := selfPID()
	if sess.ID != "" {
		if data, err := os.ReadFile(procRoot + "/" + strconv.Itoa(self) + "/cgroup"); err == nil &&
			strings.Contains(string(data), "/session-"+sess.ID+".scope") {
			return true
		}
	}
	pid := self
	for depth := 0; pid > 1 && depth < 64; depth++ {
		if pid == int(sess.PID) {
			return true
		}
		st, ok := readProcStat(pid)
		if !ok {
			return false
		}
		pid = st.ppid
	}
	return false
}

// Disconnect ends one interactive login.
//
// The guard is the whole feature: the PID is looked up in the session list
// this package just built, and anything not on it is refused. Without that
// this route is a "kill any process on the host" primitive wearing a sensible
// name — the same reasoning that keeps client-supplied paths behind
// files.Resolve.
//
// A session logind knows is ended through logind, which stops everything in
// its scope: the shell, what it started, and a leader that has already gone.
// Otherwise the leader is sent SIGHUP rather than SIGKILL, because a hangup is
// what a dropped connection looks like to a shell: the session's children get
// the signal too and the login is recorded as ended rather than as a process
// that vanished. Either way the list is read again afterwards, and a session
// still on it is reported as such rather than as ended.
func (s *Service) Disconnect(ctx context.Context, pid int32) (LoginSession, error) {
	if pid <= 1 {
		return LoginSession{}, fmt.Errorf("invalid process id")
	}
	if int(pid) == selfPID() {
		return LoginSession{}, ErrSessionNotFound
	}
	sessions, err := listSessions(ctx)
	if err != nil {
		return LoginSession{}, err
	}
	target, ok := findSession(sessions, pid)
	if !ok {
		return LoginSession{}, fmt.Errorf("%w (%d)", ErrSessionNotFound, pid)
	}
	// A session logind does not know is a utmp row, and utmp outlives the
	// processes it names: a login killed without logging out leaves its row,
	// and once its PID is handed to something else the row points at that.
	// The process has to be at least as old as the login it is listed for.
	if target.ID == "" && !leaderOfLogin(target) {
		return LoginSession{}, fmt.Errorf("%w (%d): the process started after the login it is listed for, so the record is stale", ErrSessionNotFound, pid)
	}
	if holdsDashboard(target) {
		return target, ErrSessionHoldsDashboard
	}
	runCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	ended := false
	if target.ID != "" {
		_, err := hostCommand(runCtx, "loginctl", "terminate-session", target.ID)
		ended = err == nil
	}
	if !ended {
		if _, err := hostCommand(runCtx, "kill", "-HUP", strconv.Itoa(int(pid))); err != nil {
			return target, fmt.Errorf("could not end the session: %w", err)
		}
	}
	return target, waitSessionGone(ctx, func(after []LoginSession) bool {
		_, still := findSession(after, pid)
		return still
	})
}

// waitSessionGone reads the list again until still says the session has left
// it. A shell that traps HUP, or a scope logind is still stopping, can take a
// moment; past that it is still open, and saying "ended" would be a lie.
func waitSessionGone(ctx context.Context, still func([]LoginSession) bool) error {
	for wait := 0; wait < 6; wait++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(endWait):
		}
		after, err := listSessions(ctx)
		if err != nil {
			return nil
		}
		if !still(after) {
			return nil
		}
	}
	return ErrSessionStillOpen
}

// ErrInvalidSessionID is a logind session id that is not one: logind names
// sessions with letters and digits.
var ErrInvalidSessionID = errors.New("not a logind session id")

// DisconnectSessionID ends one interactive login by logind's id, for a
// session whose leader has gone (it lists with no process, so the PID route
// cannot name it) and whose scope still holds what it started. It takes the
// same guard as Disconnect: the id must be on the list this package builds,
// the dashboard's own session is refused, and the list is read again after.
// There is no signal to fall back on, since there is no leader to send it to.
func (s *Service) DisconnectSessionID(ctx context.Context, id string) (LoginSession, error) {
	if len(id) > 64 || !logindIDRe.MatchString(id) {
		return LoginSession{}, ErrInvalidSessionID
	}
	sessions, err := listSessions(ctx)
	if err != nil {
		return LoginSession{}, err
	}
	target, ok := findSessionID(sessions, id)
	if !ok {
		return LoginSession{}, fmt.Errorf("%w (session %s)", ErrSessionNotFound, id)
	}
	if holdsDashboard(target) {
		return target, ErrSessionHoldsDashboard
	}
	runCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if _, err := hostCommand(runCtx, "loginctl", "terminate-session", id); err != nil {
		return target, fmt.Errorf("could not end the session: %w", err)
	}
	return target, waitSessionGone(ctx, func(after []LoginSession) bool {
		_, still := findSessionID(after, id)
		return still
	})
}

func findSessionID(sessions []LoginSession, id string) (LoginSession, bool) {
	for _, sess := range sessions {
		if sess.ID == id {
			return sess, true
		}
	}
	return LoginSession{}, false
}

// loginStartGrace is how much later than the recorded login its process may
// have started: who's time is to the minute, cut rather than rounded, and the
// boot time the start is counted from is to the second.
const loginStartGrace = 2 * time.Minute

// userHZ is the unit of /proc/<pid>/stat's start time. The kernel reports it
// in USER_HZ whatever it was built with, and USER_HZ is 100 on x86-64 and
// arm64, the two architectures the dashboard ships for.
const userHZ = 100

// leaderOfLogin reports whether the session's process could be the one that
// logged in: it started no later than the login did. A start that cannot be
// read is not a yes — this check is what stands between a stale row and a
// signal to whatever has its PID now.
func leaderOfLogin(sess LoginSession) bool {
	if sess.LoginTime == nil {
		return false
	}
	start, ok := procStartTime(int(sess.PID))
	return ok && !start.After(sess.LoginTime.Add(loginStartGrace))
}

// procStartTime is when a process started: the boot time from /proc/stat plus
// the start, in clock ticks since boot, from /proc/<pid>/stat.
func procStartTime(pid int) (time.Time, bool) {
	data, err := os.ReadFile(procRoot + "/stat")
	if err != nil {
		return time.Time{}, false
	}
	var btime int64 = -1
	for _, line := range strings.Split(string(data), "\n") {
		if rest, ok := strings.CutPrefix(line, "btime "); ok {
			btime, err = strconv.ParseInt(strings.TrimSpace(rest), 10, 64)
			if err != nil {
				return time.Time{}, false
			}
		}
	}
	if btime < 0 {
		return time.Time{}, false
	}
	data, err = os.ReadFile(procRoot + "/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return time.Time{}, false
	}
	// As in readProcStat: the fields after the command's last ")" start at
	// field 3, so field 22, the start time, is the twentieth of them.
	text := string(data)
	end := strings.LastIndexByte(text, ')')
	if end < 0 {
		return time.Time{}, false
	}
	fields := strings.Fields(text[end+1:])
	if len(fields) < 20 {
		return time.Time{}, false
	}
	ticks, err := strconv.ParseInt(fields[19], 10, 64)
	if err != nil {
		return time.Time{}, false
	}
	return time.Unix(btime, 0).Add(time.Duration(ticks) * time.Second / userHZ), true
}

func findSession(sessions []LoginSession, pid int32) (LoginSession, bool) {
	for _, sess := range sessions {
		if sess.PID == pid {
			return sess, true
		}
	}
	return LoginSession{}, false
}

// MarkDashboardSessions marks the sessions that are this dashboard's own
// terminals — a session whose leader is a terminal's process or one of its
// descendants — and returns the terminals no session matched, so the caller
// can list them too. terminals maps a terminal's process to its id.
func MarkDashboardSessions(sessions []LoginSession, terminals map[int]string) map[int]string {
	left := map[int]string{}
	for pid, id := range terminals {
		left[pid] = id
	}
	for i := range sessions {
		pid := int(sessions[i].PID)
		for depth := 0; pid > 1 && depth < 8; depth++ {
			if id, ok := terminals[pid]; ok {
				sessions[i].How = "dashboard"
				sessions[i].IsSSH = false
				sessions[i].Terminal = id
				delete(left, pid)
				break
			}
			st, ok := readProcStat(pid)
			if !ok {
				break
			}
			pid = st.ppid
		}
	}
	return left
}
