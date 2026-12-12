package netsec

import (
	"bufio"
	"errors"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// AuthEvent is one thing sshd said about a connection that matters to the
// login record: an account let in, an attempt refused, or a session ended.
//
// sshd writes the same sentences everywhere — to the journal on every systemd
// host, and through syslog to /var/log/auth.log (Debian, Ubuntu) or
// /var/log/secure (the RHEL family) where rsyslog runs. They are the one
// source that exists on every supported distribution, and the one that knows
// how somebody got in: wtmp records that "deploy" logged in from an address,
// the journal records that it was with a key, and which key.
type AuthEvent struct {
	At time.Time
	// Kind is "accepted", "failed" or "closed" (an accepted session ending).
	Kind    string
	User    string
	Address string
	Port    int
	// Method is sshd's own word for how the account was tried or let in:
	// password, publickey, keyboard-interactive/pam. Empty for a connection
	// that named an account and left before trying anything.
	Method string
	// Key is the accepted key's type and fingerprint, "ED25519 SHA256:…".
	Key string
	// Invalid reports that the account does not exist on this host.
	Invalid bool
	PID     int
}

// sshdIdentifiers are the names sshd logs under. OpenSSH 9.8 moved the
// per-connection work into sshd-session (Debian 13, Ubuntu 26.04, Fedora 41,
// Tumbleweed, Arch) and 10.0 the pre-authentication part into sshd-auth; a
// reader that only knew "sshd" saw the listener start and nothing after.
var sshdIdentifiers = map[string]bool{"sshd": true, "sshd-session": true, "sshd-auth": true}

var (
	acceptedRe = regexp.MustCompile(`^Accepted (\S+) for (.+) from (\S+) port (\d+)(?: ssh2)?(?:: (.+))?$`)
	failedRe   = regexp.MustCompile(`^Failed (\S+) for (invalid user )?(.*) from (\S+) port (\d+)(?: ssh2)?`)
	invalidRe  = regexp.MustCompile(`^Invalid user (.*) from (\S+)(?: port (\d+))?$`)
	// An existing account sshd refuses outright (AllowUsers, DenyUsers,
	// PermitRootLogin no for a password): sshd treats it as invalid from here.
	notAllowedRe = regexp.MustCompile(`^User (\S+) from (\S+) not allowed because`)
	// The end of a connection that named an account and never got in.
	preauthEndRe = regexp.MustCompile(`^(?:Connection closed by|Disconnected from) (authenticating|invalid) user (.*) (\S+) port (\d+) \[preauth\]$`)
	// The end of a connection that named nobody: whatever it was waiting on is over.
	anonEndRe = regexp.MustCompile(`^(?:Connection closed by|Connection reset by|Received disconnect from|Disconnected from|Timeout before authentication for) (\S+) port \d+`)
	// The end of an accepted session.
	sessionClosedRe = regexp.MustCompile(`^pam_unix\(sshd:session\): session closed for user (\S+)`)
	userEndRe       = regexp.MustCompile(`^Disconnected from user (\S+) (\S+) port (\d+)$`)
)

// sshdConnState is what one sshd process has said so far. Each connection gets its
// own process, so its lines are told apart by PID.
type sshdConnState struct {
	pending  *AuthEvent // an account named, nothing tried yet
	failed   int
	accepted bool
	last     time.Time
}

// sshdFolder turns sshd's sentences into events, counting each refused attempt
// once.
//
// The same attempt is said up to four times: PAM's "authentication failure",
// sshd's "Failed password", and, when the client gives up, "Connection closed
// by authenticating user" — and for an account that does not exist, an
// "Invalid user" before all of them. btmp, by contrast, holds one record per
// refused password. So the rule is btmp's, extended to the probes btmp never
// sees: every "Failed <method>" is one attempt, and a connection that named an
// account and left without a single "Failed" (a bot offering a key for root,
// a scanner that sends a user name and hangs up) is one attempt as well. PAM's
// line is never counted: it is the same password sshd already reported.
type sshdFolder struct {
	conns map[int]*sshdConnState
	emit  func(AuthEvent)
}

func newSSHDFolder(emit func(AuthEvent)) *sshdFolder {
	return &sshdFolder{conns: map[int]*sshdConnState{}, emit: emit}
}

// staleConn is how long a PID's state is believed. sshd's LoginGraceTime is two
// minutes by default; past that the process is gone and the PID may be a new
// connection's.
const staleConn = 10 * time.Minute

func (f *sshdFolder) conn(pid int, at time.Time, fresh bool) *sshdConnState {
	c, ok := f.conns[pid]
	if !ok || fresh || at.Sub(c.last) > staleConn {
		if ok && c.pending != nil && c.failed == 0 && !c.accepted {
			f.emit(*c.pending)
		}
		c = &sshdConnState{}
		f.conns[pid] = c
	}
	c.last = at
	return c
}

// line reads one message sshd logged at a time from a process.
func (f *sshdFolder) line(at time.Time, pid int, msg string) {
	msg = strings.TrimSpace(msg)
	// The pre-authentication child prefixes its words with what it is.
	msg = strings.TrimPrefix(msg, "error: ")
	switch {
	case strings.HasPrefix(msg, "Accepted "):
		m := acceptedRe.FindStringSubmatch(msg)
		if m == nil {
			return
		}
		c := f.conn(pid, at, false)
		c.accepted, c.pending = true, nil
		port, _ := strconv.Atoi(m[4])
		f.emit(AuthEvent{At: at, Kind: "accepted", Method: m[1], User: m[2], Address: m[3], Port: port, Key: strings.TrimSpace(m[5]), PID: pid})
	case strings.HasPrefix(msg, "Failed "):
		m := failedRe.FindStringSubmatch(msg)
		if m == nil {
			return
		}
		c := f.conn(pid, at, false)
		c.failed++
		c.pending = nil
		port, _ := strconv.Atoi(m[5])
		f.emit(AuthEvent{At: at, Kind: "failed", Method: m[1], Invalid: m[2] != "", User: m[3], Address: m[4], Port: port, PID: pid})
	case strings.HasPrefix(msg, "Invalid user "):
		m := invalidRe.FindStringSubmatch(msg)
		if m == nil {
			return
		}
		// Always the first thing a connection to a missing account says.
		c := f.conn(pid, at, true)
		port, _ := strconv.Atoi(m[3])
		c.pending = &AuthEvent{At: at, Kind: "failed", Invalid: true, User: m[1], Address: m[2], Port: port, PID: pid}
	case strings.HasPrefix(msg, "User ") && strings.Contains(msg, " not allowed because"):
		m := notAllowedRe.FindStringSubmatch(msg)
		if m == nil {
			return
		}
		c := f.conn(pid, at, true)
		c.pending = &AuthEvent{At: at, Kind: "failed", User: m[1], Address: m[2], PID: pid}
	case strings.HasSuffix(msg, "[preauth]") && preauthEndRe.MatchString(msg):
		m := preauthEndRe.FindStringSubmatch(msg)
		c := f.conn(pid, at, false)
		if c.failed == 0 && !c.accepted {
			ev := c.pending
			if ev == nil {
				port, _ := strconv.Atoi(m[4])
				ev = &AuthEvent{At: at, Kind: "failed", Invalid: m[1] == "invalid", User: m[2], Address: m[3], Port: port, PID: pid}
			}
			f.emit(*ev)
		}
		delete(f.conns, pid)
	case sessionClosedRe.MatchString(msg):
		m := sessionClosedRe.FindStringSubmatch(msg)
		f.emit(AuthEvent{At: at, Kind: "closed", User: m[1], PID: pid})
		delete(f.conns, pid)
	case strings.HasPrefix(msg, "Disconnected from user "):
		m := userEndRe.FindStringSubmatch(msg)
		if m == nil {
			return
		}
		port, _ := strconv.Atoi(m[3])
		f.emit(AuthEvent{At: at, Kind: "closed", User: m[1], Address: m[2], Port: port, PID: pid})
	case anonEndRe.MatchString(msg):
		if c, ok := f.conns[pid]; ok {
			if c.pending != nil && c.failed == 0 && !c.accepted {
				f.emit(*c.pending)
			}
			delete(f.conns, pid)
		}
	}
}

// done flushes the connections still open when the record ran out: an account
// named and nothing tried yet is an attempt all the same.
func (f *sshdFolder) done() {
	for pid, c := range f.conns {
		if c.pending != nil && c.failed == 0 && !c.accepted {
			f.emit(*c.pending)
		}
		delete(f.conns, pid)
	}
}

// journalLineRe reads journalctl's short-unix output:
//
//	1796992316.248323 web-1 sshd-session[150]: Failed password for root from 203.0.113.9 port 46979 ssh2
var journalLineRe = regexp.MustCompile(`^(\d+)(?:\.(\d{1,9}))? \S+ ([^\s\[:]+)(?:\[(\d+)\])?: (.*)$`)

// readJournalSSHD folds journalctl -o short-unix output. It reports the first
// and last instants it saw and how many lines it read, so a caller can tell a
// record cut at its cap from one that ended.
func readJournalSSHD(r io.Reader, emit func(AuthEvent)) (lines int, first, last time.Time) {
	f := newSSHDFolder(emit)
	eachLogLine(r, func(text string) {
		m := journalLineRe.FindStringSubmatch(text)
		if m == nil || !sshdIdentifiers[m[3]] {
			return
		}
		sec, err := strconv.ParseInt(m[1], 10, 64)
		if err != nil {
			return
		}
		var nsec int64
		if m[2] != "" {
			frac := m[2] + strings.Repeat("0", 9-len(m[2]))
			nsec, _ = strconv.ParseInt(frac, 10, 64)
		}
		at := time.Unix(sec, nsec).UTC()
		pid, _ := strconv.Atoi(m[4])
		lines++
		if first.IsZero() {
			first = at
		}
		last = at
		f.line(at, pid, m[5])
	})
	f.done()
	return lines, first, last
}

// maxLogLine is the longest line the readers look at. sshd logs what a client
// sent as the account name, and a line longer than this is no sentence of
// sshd's that matters here.
const maxLogLine = 64 << 10

// eachLogLine hands every line of r to fn, skipping the ones longer than
// maxLogLine rather than stopping at them: bufio.Scanner gives up on the first
// line past its buffer, and one such line, which anybody who can open a
// connection can have sshd write, ended the read of the whole log there.
func eachLogLine(r io.Reader, fn func(string)) {
	br := bufio.NewReaderSize(r, maxLogLine)
	skipping := false
	for {
		line, err := br.ReadSlice('\n')
		switch {
		case errors.Is(err, bufio.ErrBufferFull):
			// The rest of this line is passed over as it arrives.
			skipping = true
			continue
		case skipping:
			skipping = false
		case len(line) > 0:
			fn(strings.TrimRight(string(line), "\r\n"))
		}
		if err != nil {
			return
		}
	}
}

var (
	// "2026-12-11T12:33:47.157255+00:00 web-1 sshd[62]: …" — rsyslog's
	// RFC 3339 form, the default on Debian 12 and Ubuntu 24.04 onwards.
	syslogRFC3339Re = regexp.MustCompile(`^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)) \S+ ([^\s\[:]+)(?:\[(\d+)\])?: (.*)$`)
	// "Dec 11 12:33:39 web-1 sshd[54]: …" — the traditional form, with no
	// year and no zone: Ubuntu 22.04, the RHEL family's /var/log/secure.
	syslogTraditionalRe = regexp.MustCompile(`^([A-Z][a-z]{2}) +(\d{1,2}) (\d\d:\d\d:\d\d) \S+ ([^\s\[:]+)(?:\[(\d+)\])?: (.*)$`)
)

// syslogClock dates a traditional syslog line, which carries neither year nor
// zone. The zone is the host's (loc). The year is the one that puts the line
// at or before ref — the newest moment the file can hold, its modification
// time — so a December line read in January lands last year rather than in a
// future December.
type syslogClock struct {
	loc *time.Location
	ref time.Time
}

func (c syslogClock) date(month, day, clock string) (time.Time, bool) {
	ref := c.ref.In(c.loc)
	// The newest year that holds the date and does not put it past ref, with
	// a day's grace for a clock that was set back. Feb 29 is the date that
	// needs more than one year back: read in 2027, it was written in 2024.
	for year := ref.Year(); year >= ref.Year()-4; year-- {
		at, err := time.ParseInLocation("2006 Jan 2 15:04:05", strconv.Itoa(year)+" "+month+" "+day+" "+clock, c.loc)
		if err != nil || at.After(ref.Add(24*time.Hour)) {
			continue
		}
		return at.UTC(), true
	}
	return time.Time{}, false
}

// readSyslogSSHD folds an auth log in either of rsyslog's forms. first is the
// time on the first line read, from any program, since that is where the read
// begins; last is sshd's last line.
func readSyslogSSHD(r io.Reader, clock syslogClock, f *sshdFolder) (lines int, first, last time.Time) {
	eachLogLine(r, func(text string) {
		// Every identifier sshd writes under names it: the other programs'
		// lines, which are most of an auth log, skip both expressions once
		// the first line has said when the read begins.
		sshd := strings.Contains(text, "sshd")
		if !sshd && !first.IsZero() {
			return
		}
		var at time.Time
		var ident, pidText, msg string
		if m := syslogRFC3339Re.FindStringSubmatch(text); m != nil {
			parsed, err := time.Parse(time.RFC3339Nano, normaliseOffset(m[1]))
			if err != nil {
				return
			}
			at, ident, pidText, msg = parsed.UTC(), m[2], m[3], m[4]
		} else if m := syslogTraditionalRe.FindStringSubmatch(text); m != nil {
			parsed, ok := clock.date(m[1], m[2], m[3])
			if !ok {
				return
			}
			at, ident, pidText, msg = parsed, m[4], m[5], m[6]
		} else {
			return
		}
		if first.IsZero() {
			first = at
		}
		if !sshd || !sshdIdentifiers[ident] {
			return
		}
		pid, _ := strconv.Atoi(pidText)
		lines++
		last = at
		f.line(at, pid, msg)
	})
	return lines, first, last
}

// normaliseOffset turns "+0000" into "+00:00", which is the only offset
// RFC 3339 parsing accepts. rsyslog writes the colon; a template may not.
func normaliseOffset(ts string) string {
	if n := len(ts); n > 5 && (ts[n-5] == '+' || ts[n-5] == '-') && ts[n-3] != ':' {
		return ts[:n-2] + ":" + ts[n-2:]
	}
	return ts
}
