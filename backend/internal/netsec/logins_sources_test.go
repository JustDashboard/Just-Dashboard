package netsec

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// The fixtures under testdata/logins are what each distribution's own tools
// printed, captured in a throwaway container of its official image booting
// its own systemd, with openssh-server installed and the same script run in
// each: five refused passwords from 203.0.113.9 (root twice, then admin,
// ubuntu and oracle, which do not exist), a refused password for deploy and
// for a missing "test" from 198.51.100.4 and 2001:db8::9, a refused and then
// an accepted password for deploy from 198.51.100.4 (a guessed password), a
// key login held open, a root password login over IPv6 held open, and a
// scanner that hangs up before naming anybody. journal-sshd.txt is
// `journalctl -o short-unix`; journal-sshd-from-json.txt is the same lines
// rebuilt from `journalctl -o json` where the first capture took that form.
// Rocky and Fedora refused the accepted logins in the container (PAM account
// checks), so they have failures only.

func fixture(t *testing.T, distro, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "logins", distro, name))
	if err != nil {
		t.Fatalf("fixture %s/%s: %v", distro, name, err)
	}
	return data
}

func journalFixture(t *testing.T, distro string) []byte {
	t.Helper()
	for _, name := range []string{"journal-sshd.txt", "journal-sshd-from-json.txt"} {
		if data, err := os.ReadFile(filepath.Join("testdata", "logins", distro, name)); err == nil {
			return data
		}
	}
	t.Fatalf("no journal fixture for %s", distro)
	return nil
}

type folded struct {
	failed, accepted int
	invalid          map[string]bool
	methods          map[string]string
}

func foldJournal(t *testing.T, data []byte) folded {
	t.Helper()
	got := folded{invalid: map[string]bool{}, methods: map[string]string{}}
	readJournalSSHD(bytes.NewReader(data), func(ev AuthEvent) {
		switch ev.Kind {
		case "failed":
			got.failed++
			if ev.Invalid {
				got.invalid[ev.User] = true
			}
		case "accepted":
			got.accepted++
			got.methods[ev.User+"@"+ev.Address] = ev.Method
		}
	})
	return got
}

// Every distribution's sshd says the same sentences, under "sshd" up to
// OpenSSH 9.7 and "sshd-session" from 9.8. Each refused attempt is counted
// once: the PAM line, the "Failed password" and the "Connection closed by"
// that follow are one attempt, not three.
func TestJournalFoldsEveryDistribution(t *testing.T) {
	cases := []struct {
		distro           string
		failed, accepted int
	}{
		{"debian-12", 9, 3},
		{"debian-13", 9, 3},
		{"ubuntu-22.04", 8, 4},
		{"ubuntu-24.04", 8, 4},
		{"ubuntu-26.04", 8, 4},
		{"rocky-9", 10, 0},
		{"fedora", 10, 0},
		{"tumbleweed", 8, 4},
		{"arch", 8, 4},
	}
	for _, c := range cases {
		t.Run(c.distro, func(t *testing.T) {
			got := foldJournal(t, journalFixture(t, c.distro))
			if got.failed != c.failed || got.accepted != c.accepted {
				t.Fatalf("failed %d accepted %d, want %d and %d", got.failed, got.accepted, c.failed, c.accepted)
			}
			// Ubuntu's images have an "ubuntu" account, so it is left out.
			for _, name := range []string{"admin", "oracle", "test"} {
				if !got.invalid[name] {
					t.Errorf("%s does not exist and was not said to be invalid", name)
				}
			}
			if got.invalid["root"] || got.invalid["deploy"] {
				t.Error("an account that exists was called invalid")
			}
			if c.accepted > 0 {
				if got.methods["deploy@203.0.113.9"] != "publickey" {
					t.Errorf("the key login's method = %q", got.methods["deploy@203.0.113.9"])
				}
				if got.methods["deploy@198.51.100.4"] != "password" {
					t.Errorf("the guessed password's method = %q", got.methods["deploy@198.51.100.4"])
				}
			}
		})
	}
}

// Where rsyslog writes an auth log too, it and the journal must count the
// same attempts: the page may read either, and the number cannot depend on
// which. Debian 12 and Ubuntu 24.04 onwards write RFC 3339 timestamps,
// Ubuntu 22.04 the traditional form without a year or zone.
func TestAuthLogAgreesWithTheJournal(t *testing.T) {
	for _, distro := range []string{"debian-12", "ubuntu-22.04", "ubuntu-24.04", "ubuntu-26.04"} {
		t.Run(distro, func(t *testing.T) {
			want := foldJournal(t, journalFixture(t, distro))
			got := folded{invalid: map[string]bool{}, methods: map[string]string{}}
			f := newSSHDFolder(func(ev AuthEvent) {
				switch ev.Kind {
				case "failed":
					got.failed++
				case "accepted":
					got.accepted++
				}
				if ev.At.Year() != 2026 || ev.At.Month() != time.December {
					t.Errorf("event dated %v", ev.At)
				}
			})
			lines, _, _ := readSyslogSSHD(bytes.NewReader(fixture(t, distro, "auth-log.txt")), syslogClock{loc: time.UTC, ref: time.Date(2026, 12, 11, 23, 0, 0, 0, time.UTC)}, f)
			f.done()
			if lines == 0 {
				t.Fatal("read no sshd line")
			}
			if got.failed != want.failed || got.accepted != want.accepted {
				t.Fatalf("auth.log: failed %d accepted %d; journal: %d and %d", got.failed, got.accepted, want.failed, want.accepted)
			}
		})
	}
}

// btmp read directly agrees with what lastb printed from the same file — every
// record, the IPv6 address included — and shows why it is not the first
// choice: a connection to an account that does not exist is two records in
// btmp (sshd writes one for the user name and one for the password), and one
// attempt in the journal.
func TestBtmpReadsWhatLastbPrinted(t *testing.T) {
	for _, distro := range []string{"debian-12", "ubuntu-22.04", "rocky-9"} {
		t.Run(distro, func(t *testing.T) {
			data := fixture(t, distro, "btmp")
			var got []utmpRecord
			reached, _, _, err := readBtmpWindow(bytes.NewReader(data), int64(len(data)), time.Time{}, func(r utmpRecord) bool { got = append(got, r); return true })
			if err != nil || reached {
				t.Fatalf("err %v reached %v", err, reached)
			}
			want := parseLast(string(fixture(t, distro, "lastb-Fw.txt")), 1000)
			if len(got) != len(want) {
				t.Fatalf("btmp %d records, lastb printed %d", len(got), len(want))
			}
			for i := range want {
				if got[i].User != want[i].User || got[i].Address != want[i].From || !got[i].At.Equal(*want[i].LoginTime) {
					t.Errorf("record %d: btmp %+v, lastb %+v", i, got[i], want[i])
				}
			}
			journal := foldJournal(t, journalFixture(t, distro))
			if len(got) <= journal.failed {
				t.Errorf("btmp %d records against %d attempts: the double count this test documents is gone", len(got), journal.failed)
			}
		})
	}
}

// Every `last` there is: util-linux's (wtmp), wtmpdb's under the same name
// (Debian 13, Ubuntu 26.04, Tumbleweed), in ISO, -F and plain forms. The
// footer names the source; a runlevel change is not a row.
func TestLastReadsEveryDistribution(t *testing.T) {
	cases := []struct {
		distro, source string
		logins         int
	}{
		{"debian-12", SourceWtmp, 1},
		{"debian-13", SourceWtmpdb, 1},
		{"ubuntu-22.04", SourceWtmp, 2},
		{"ubuntu-24.04", SourceWtmp, 2},
		{"ubuntu-26.04", SourceWtmpdb, 4},
		{"rocky-9", SourceWtmp, 0},
		{"fedora", SourceWtmp, 0},
		{"tumbleweed", SourceWtmpdb, 2},
		{"arch", SourceWtmp, 2},
	}
	for _, c := range cases {
		t.Run(c.distro, func(t *testing.T) {
			for _, name := range []string{"last-iso.txt", "last-xFw.txt"} {
				h := parseLastHistory(string(fixture(t, c.distro, name)), 100)
				if h.Source != c.source {
					t.Errorf("%s: source %q, want %q", name, h.Source, c.source)
				}
				if h.Begins.IsZero() || h.Begins.Year() != 2026 {
					t.Errorf("%s: begins %v", name, h.Begins)
				}
				logins, boots := 0, 0
				for _, rec := range h.Records {
					switch rec.Kind {
					case "login":
						logins++
						if rec.LoginTime == nil || rec.LoginTime.Location() != time.UTC {
							t.Errorf("%s: login time %v", name, rec.LoginTime)
						}
					case "boot":
						boots++
					}
					if rec.User == "runlevel" {
						t.Errorf("%s: a runlevel change became a row", name)
					}
				}
				if logins != c.logins || boots != 1 {
					t.Errorf("%s: %d logins and %d boots, want %d and 1", name, logins, boots, c.logins)
				}
			}
		})
	}
}

// util-linux writes "+00:00" and leaves the dash out before "still logged
// in"; wtmpdb writes "+0000" and keeps it. Both read the same.
func TestLastISOFormsReadAlike(t *testing.T) {
	a := parseLast("deploy   pts/0        203.0.113.9      2026-12-11T12:34:19+00:00   still logged in\n", 5)
	b := parseLast("deploy   ssh          203.0.113.9      2026-12-11T12:34:19+0000  - still logged in           \n", 5)
	c := parseLast("deploy   ssh          198.51.100.4     2026-12-11T12:36:20+0000  - 2026-12-11T12:36:21+0000   (00:00)\n", 5)
	if len(a) != 1 || len(b) != 1 || len(c) != 1 {
		t.Fatalf("parsed %d %d %d", len(a), len(b), len(c))
	}
	if !a[0].Active || !b[0].Active || !a[0].LoginTime.Equal(*b[0].LoginTime) {
		t.Errorf("%+v / %+v", a[0], b[0])
	}
	if c[0].EndTime == nil || c[0].Duration != "00:00" {
		t.Errorf("closed: %+v", c[0])
	}
	gone := parseLast("deploy   pts/2        203.0.113.9      2026-12-11T12:34:19+00:00 - gone - no logout\n", 5)
	if len(gone) != 1 || gone[0].Ended != "gone" {
		t.Errorf("gone: %+v", gone)
	}
	// An offset other than UTC is honoured, not dropped.
	off := parseLast("deploy   pts/0        203.0.113.9      2026-12-11T14:34:19+02:00   still logged in\n", 5)
	if off[0].LoginTime.Hour() != 12 {
		t.Errorf("offset ignored: %v", off[0].LoginTime)
	}
}

// Who is signed in, on each distribution: logind's sessions joined to who's
// rows. Ubuntu 26.04's who prints nothing and Tumbleweed has none, so logind
// alone has to find both sessions there; where who works the two records are
// one list, not two.
func TestSessionsMergeLogindAndWho(t *testing.T) {
	cases := []struct {
		distro string
		want   int
	}{
		{"debian-12", 1},
		{"debian-13", 1},
		{"ubuntu-22.04", 2},
		{"ubuntu-24.04", 2},
		{"ubuntu-26.04", 2},
		{"arch", 2},
	}
	for _, c := range cases {
		t.Run(c.distro, func(t *testing.T) {
			who := []LoginSession{}
			if data, err := os.ReadFile(filepath.Join("testdata", "logins", c.distro, "who-u.txt")); err == nil {
				for _, line := range strings.Split(string(data), "\n") {
					if sess, ok := parseWhoLine(line); ok {
						who = append(who, sess)
					}
				}
			}
			logind := parseLogindSessions(string(fixture(t, c.distro, "loginctl-show.txt")))
			got := mergeSessions(logind, who)
			if len(got) != c.want {
				t.Fatalf("%d sessions, want %d: %+v", len(got), c.want, got)
			}
			for _, sess := range got {
				if sess.How != "ssh" || !sess.IsSSH {
					t.Errorf("%s from %s read as %q", sess.User, sess.From, sess.How)
				}
				if sess.PID == 0 || sess.LoginTime == nil {
					t.Errorf("%+v has no process or time", sess)
				}
				if sess.From != "203.0.113.9" && sess.From != "2001:db8::9" {
					t.Errorf("from %q", sess.From)
				}
			}
		})
	}
}

func TestSessionHowNamesEachKind(t *testing.T) {
	cases := []struct {
		sess    LoginSession
		service string
		want    string
	}{
		{LoginSession{TTY: "tty1"}, "login", "console"},
		{LoginSession{TTY: "pts/3", From: "tmux(4123).%0"}, "", "local"},
		{LoginSession{TTY: ":0", From: ":0"}, "", "local"},
		{LoginSession{TTY: "pts/0", From: "laptop.example.net"}, "", "ssh"},
		{LoginSession{TTY: "pts/0", From: "198.51.100.4"}, "", "ssh"},
		{LoginSession{TTY: "", From: ""}, "sshd", "ssh"},
		{LoginSession{TTY: "pts/4"}, "su-l", "local"},
	}
	for _, c := range cases {
		if got := sessionHow(c.sess, c.service, false); got != c.want {
			t.Errorf("%+v via %q = %q, want %q", c.sess, c.service, got, c.want)
		}
	}
}

func TestTTYNameFromTheDeviceNumber(t *testing.T) {
	cases := map[int]string{
		136<<8 | 0:  "pts/0",
		136<<8 | 12: "pts/12",
		137<<8 | 1:  "pts/257",
		4<<8 | 1:    "tty1",
		0:           "",
	}
	for dev, want := range cases {
		if got := ttyName(dev); got != want {
			t.Errorf("ttyName(%d) = %q, want %q", dev, got, want)
		}
	}
}

// A traditional syslog line has no year. It takes the year that puts it at or
// before the file's modification time, so a December line read in January is
// last year's and no line is ever dated in the future.
func TestSyslogClockNeverDatesTheFuture(t *testing.T) {
	clock := syslogClock{loc: time.UTC, ref: time.Date(2027, 1, 2, 9, 0, 0, 0, time.UTC)}
	at, ok := clock.date("Dec", "31", "23:59:59")
	if !ok || at.Year() != 2026 {
		t.Errorf("Dec 31 read on Jan 2 = %v", at)
	}
	at, _ = clock.date("Jan", "2", "08:00:00")
	if at.Year() != 2027 {
		t.Errorf("Jan 2 read on Jan 2 = %v", at)
	}
	// The host's zone, not this container's.
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Skip("no zone database")
	}
	at, _ = syslogClock{loc: berlin, ref: time.Date(2026, 12, 11, 23, 0, 0, 0, time.UTC)}.date("Dec", "11", "13:00:00")
	if at.Hour() != 12 || at.Location() != time.UTC {
		t.Errorf("13:00 in Berlin = %v, want 12:00 UTC", at)
	}
}

// The probes btmp never sees are attempts too, each counted once; PAM's line
// for a password sshd already reported is not counted at all.
func TestFolderCountsEachAttemptOnce(t *testing.T) {
	base := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	var got []AuthEvent
	f := newSSHDFolder(func(ev AuthEvent) { got = append(got, ev) })
	line := func(sec, pid int, msg string) { f.line(base.Add(time.Duration(sec)*time.Second), pid, msg) }
	// A bot offering a key for root and leaving: one attempt.
	line(0, 10, "Connection closed by authenticating user root 203.0.113.9 port 4001 [preauth]")
	// A missing account named, then the connection reset: one attempt.
	line(1, 11, "Invalid user support from 203.0.113.9 port 4002")
	line(2, 11, "Connection reset by invalid user support 203.0.113.9 port 4002 [preauth]")
	line(2, 11, "Received disconnect from 203.0.113.9 port 4002:11: Bye [preauth]")
	// Three passwords on one connection, with PAM's lines: three attempts.
	line(3, 12, "pam_unix(sshd:auth): authentication failure; logname= uid=0 euid=0 tty=ssh ruser= rhost=198.51.100.4  user=deploy")
	line(4, 12, "Failed password for deploy from 198.51.100.4 port 4003 ssh2")
	line(5, 12, "Failed password for deploy from 198.51.100.4 port 4003 ssh2")
	line(6, 12, "error: maximum authentication attempts exceeded for deploy from 198.51.100.4 port 4003 ssh2 [preauth]")
	line(6, 12, "Failed password for deploy from 198.51.100.4 port 4003 ssh2")
	line(7, 12, "Disconnecting authenticating user deploy 198.51.100.4 port 4003: Too many authentication failures [preauth]")
	// A scanner that never names anyone: no attempt.
	line(8, 13, "Connection closed by 192.0.2.7 port 4004 [preauth]")
	// A user name with spaces, as typed.
	line(9, 14, "Failed password for invalid user admin admin from 203.0.113.9 port 4005 ssh2")
	// A connection still open when the record ends, having named an account.
	line(10, 15, "Invalid user oracle from 2001:db8::9 port 4006")
	f.done()
	failed := 0
	for _, ev := range got {
		if ev.Kind == "failed" {
			failed++
		}
	}
	if failed != 7 {
		t.Fatalf("%d attempts, want 7: %+v", failed, got)
	}
	if got[len(got)-1].User != "oracle" || got[len(got)-1].Address != "2001:db8::9" {
		t.Errorf("the open connection's attempt: %+v", got[len(got)-1])
	}
	for _, ev := range got {
		if ev.User == "admin admin" && !ev.Invalid {
			t.Error("a name with a space lost its invalid flag")
		}
	}
}

// A PID that comes back long after its connection ended is a new connection.
func TestFolderForgetsAStalePID(t *testing.T) {
	base := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	var failed int
	f := newSSHDFolder(func(ev AuthEvent) {
		if ev.Kind == "failed" {
			failed++
		}
	})
	f.line(base, 50, "Failed password for root from 203.0.113.9 port 1 ssh2")
	// No end line; an hour later the same PID names an account and leaves.
	f.line(base.Add(time.Hour), 50, "Connection closed by authenticating user deploy 198.51.100.4 port 2 [preauth]")
	f.done()
	if failed != 2 {
		t.Fatalf("%d attempts, want 2", failed)
	}
}

// The fold is one pass and a sort. Measured against a tenth of the lines
// rather than a clock, so a loaded machine slows both alike: a linear fold
// takes about ten times as long, a quadratic one a hundred.
func TestFoldingIsLinear(t *testing.T) {
	fold := func(n int) time.Duration {
		var b strings.Builder
		start := time.Now().Add(-6 * 24 * time.Hour).Unix()
		for i := 0; i < n; i++ {
			fmt.Fprintf(&b, "%d.000001 web-1 sshd[%d]: Failed password for invalid user u%d from 203.0.%d.%d port %d ssh2\n",
				start+int64(i), 1000+i%30000, i%5000, (i/250)%250, i%250, 40000+i%20000)
		}
		began := time.Now()
		var attempts []Attempt
		readJournalSSHD(strings.NewReader(b.String()), func(ev AuthEvent) {
			attempts = append(attempts, Attempt{At: ev.At, User: ev.User, Address: ev.Address, Invalid: ev.Invalid})
		})
		sum := summariseAttempts(attempts, 7*24*time.Hour, time.Now(), 25)
		took := time.Since(began)
		if sum.Attempts != n {
			t.Fatalf("attempts %d, want %d", sum.Attempts, n)
		}
		return took
	}
	const n = 200000
	small := min(fold(n/10), fold(n/10))
	if large := fold(n); large > 35*small+time.Second {
		t.Fatalf("folding %d lines took %v, %d took %v", n, large, n/10, small)
	}
}

func TestSummariseAttemptsWindowAccountsAndBreaches(t *testing.T) {
	now := time.Date(2026, 9, 17, 12, 0, 0, 0, time.UTC)
	ago := func(h int) time.Time { return now.Add(-time.Duration(h) * time.Hour) }
	attempts := []Attempt{
		{At: ago(24 * 9), User: "root", Address: "192.0.2.77"},
		{At: ago(5), User: "ubuntu"},
		{At: ago(4), User: "deploy", Address: "198.51.100.4"},
		{At: ago(3), User: "root", Address: "203.0.113.9"},
		{At: ago(2), User: "admin", Address: "203.0.113.9", Invalid: true},
		{At: ago(1), User: "root", Address: "203.0.113.9"},
	}
	sum := summariseAttempts(attempts, 7*24*time.Hour, now, 10)
	if sum.Attempts != 5 || sum.Addresses != 2 {
		t.Fatalf("attempts %d addresses %d", sum.Attempts, sum.Addresses)
	}
	first := sum.Attackers[0]
	if first.Address != "203.0.113.9" || first.Attempts != 3 || first.Accounts != 2 || first.Users[0] != "root" {
		t.Errorf("first attacker %+v", first)
	}
	if !first.First.Equal(ago(3)) || !first.Last.Equal(ago(1)) {
		t.Errorf("first/last %v %v", first.First, first.Last)
	}
	if sum.Since == nil || !sum.Since.Equal(ago(5)) {
		t.Errorf("since %v", sum.Since)
	}
	if sum.Accounts[0].User != "root" || sum.Accounts[0].Attempts != 2 || sum.Accounts[0].Addresses != 1 {
		t.Errorf("accounts %+v", sum.Accounts)
	}
	for _, acc := range sum.Accounts {
		if acc.User == "admin" && !acc.Invalid {
			t.Error("admin lost its invalid flag")
		}
	}
	trimmed := summariseAttempts(attempts, 7*24*time.Hour, now, 1)
	if len(trimmed.Attackers) != 1 || trimmed.Addresses != 2 {
		t.Errorf("topN trims the list only: %+v", trimmed)
	}

	got := breaches(attempts, []AuthEvent{
		{At: ago(3).Add(30 * time.Minute), Kind: "accepted", User: "deploy", Address: "198.51.100.4", Method: "password"},
		{At: ago(1), Kind: "accepted", User: "deploy", Address: "192.0.2.10", Method: "publickey"},
	}, now.Add(-7*24*time.Hour))
	if len(got) != 1 || got[0].Address != "198.51.100.4" || got[0].Failures != 1 || got[0].Method != "password" {
		t.Errorf("breaches %+v", got)
	}
}

// countingReaderAt counts how much of a file a reader asked for.
type countingReaderAt struct {
	r    *bytes.Reader
	read int
}

func (c *countingReaderAt) ReadAt(p []byte, off int64) (int, error) {
	c.read += len(p)
	return c.r.ReadAt(p, off)
}

func utmpBytes(user, host string, at time.Time) []byte {
	b := make([]byte, utmpRecordSize)
	binary.LittleEndian.PutUint16(b[0:2], 6)
	copy(b[8:40], "ssh:notty")
	copy(b[44:76], user)
	copy(b[76:332], host)
	binary.LittleEndian.PutUint32(b[340:344], uint32(at.Unix()))
	return b
}

// btmp is read from its end back to the window's start and no further: the
// count is exact however large the file, and the read is the window's size.
func TestBtmpReadsOnlyTheWindow(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	var file bytes.Buffer
	const total = 20000
	for i := total; i > 0; i-- {
		file.Write(utmpBytes("root", "203.0.113.9", now.Add(-time.Duration(i)*time.Minute)))
	}
	r := &countingReaderAt{r: bytes.NewReader(file.Bytes())}
	count := 0
	reached, _, oldest, err := readBtmpWindow(r, int64(file.Len()), now.Add(-24*time.Hour), func(utmpRecord) bool { count++; return true })
	if err != nil || !reached {
		t.Fatalf("err %v reached %v", err, reached)
	}
	if count != 24*60-1 && count != 24*60 {
		t.Errorf("counted %d in a day of one a minute", count)
	}
	if oldest.After(now.Add(-24 * time.Hour)) {
		t.Errorf("oldest %v is inside the window", oldest)
	}
	if r.read > 2*btmpChunk*utmpRecordSize {
		t.Errorf("read %d bytes of %d for a day", r.read, file.Len())
	}
	if _, _, _, err := readBtmpWindow(bytes.NewReader([]byte("short")), 5, time.Time{}, func(utmpRecord) bool { return true }); !errors.Is(err, errUtmpShape) {
		t.Errorf("a file of the wrong shape: %v", err)
	}
}

// stubHost answers the journal and the host's tools from the test.
func stubHost(t *testing.T, journal func(args []string) ([]byte, error), tools func(name string, args []string) ([]byte, error)) {
	t.Helper()
	oldJournal, oldHost, oldPath := runJournal, hostCommand, hostPathOf
	dir := t.TempDir()
	hostPathOf = func(p string) string { return filepath.Join(dir, p) }
	// Fixtures are written oldest first, as sshd wrote them; a read asking
	// for newest first gets them the way journalctl would answer.
	runJournal = func(_ context.Context, args ...string) ([]byte, error) {
		out, err := journal(args)
		if hasArg(args, "-r") {
			out = newestFirst(out)
		}
		return out, err
	}
	hostCommand = func(_ context.Context, name string, args ...string) ([]byte, error) {
		if tools == nil {
			return nil, errors.New("no host tool in this test")
		}
		return tools(name, args)
	}
	resetLoginCaches()
	summaryCache.mu.Lock()
	summaryCache.summary = nil
	summaryCache.mu.Unlock()
	t.Cleanup(func() {
		resetLoginCaches()
		runJournal, hostCommand, hostPathOf = oldJournal, oldHost, oldPath
	})
}

func hasArg(args []string, want string) bool {
	for _, a := range args {
		if a == want {
			return true
		}
	}
	return false
}

func newestFirst(out []byte) []byte {
	text := strings.TrimRight(string(out), "\n")
	if text == "" {
		return out
	}
	lines := strings.Split(text, "\n")
	slices.Reverse(lines)
	return []byte(strings.Join(lines, "\n") + "\n")
}

func journalLines(events ...string) []byte { return []byte(strings.Join(events, "\n") + "\n") }

// The journal answers when it reaches back across the window; a journal that
// begins inside it (kept in memory and the host rebooted) gives way to a btmp
// that reaches further and is still being written; and nothing at all is a
// typed "unavailable" naming what was tried.
func TestFailedAttemptsChoosesTheSourceThatCoversTheWindow(t *testing.T) {
	now := time.Now()
	line := func(ago time.Duration, msg string) string {
		return fmt.Sprintf("%d.000000 web-1 sshd[%d]: %s", now.Add(-ago).Unix(), int(ago.Seconds())%30000+100, msg)
	}
	sshd := journalLines(
		line(2*time.Hour, "Failed password for root from 203.0.113.9 port 1 ssh2"),
		line(time.Hour, "Failed password for invalid user admin from 203.0.113.9 port 2 ssh2"),
	)
	t.Run("journal covers", func(t *testing.T) {
		stubHost(t, func(args []string) ([]byte, error) {
			if hasArg(args, "--until") {
				return journalLines(line(30*24*time.Hour, "boot")), nil
			}
			return sshd, nil
		}, nil)
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceJournal || len(r.attempts) != 2 || !r.begins.IsZero() {
			t.Fatalf("%+v %v", r, err)
		}
	})
	t.Run("journal begins inside the window and btmp reaches further", func(t *testing.T) {
		stubHost(t, func(args []string) ([]byte, error) {
			if hasArg(args, "--until") {
				return nil, nil
			}
			return sshd, nil
		}, nil)
		var file bytes.Buffer
		for i := 6 * 24; i > 0; i-- {
			file.Write(utmpBytes("root", "198.51.100.4", now.Add(-time.Duration(i)*time.Hour)))
		}
		path := hostPathOf("/var/log/btmp")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, file.Bytes(), 0o600); err != nil {
			t.Fatal(err)
		}
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceBtmp || len(r.attempts) != 6*24 {
			t.Fatalf("source %q attempts %d err %v", r.source, len(r.attempts), err)
		}
		if r.begins.IsZero() {
			t.Error("a btmp that starts inside the window must say where")
		}
	})
	t.Run("an empty btmp nobody writes does not win", func(t *testing.T) {
		stubHost(t, func(args []string) ([]byte, error) {
			if hasArg(args, "--until") {
				return nil, nil
			}
			return sshd, nil
		}, nil)
		path := hostPathOf("/var/log/btmp")
		os.MkdirAll(filepath.Dir(path), 0o755)
		os.WriteFile(path, nil, 0o600)
		old := now.Add(-60 * 24 * time.Hour)
		os.Chtimes(path, old, old)
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceJournal || r.begins.IsZero() {
			t.Fatalf("%+v %v", r, err)
		}
	})
	t.Run("nothing to read", func(t *testing.T) {
		stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("journalctl: not found") }, nil)
		_, err := failedAttempts(context.Background(), 7*24*time.Hour)
		var unavailable *RecordUnavailable
		if !errors.As(err, &unavailable) || len(unavailable.Tried) < 3 {
			t.Fatalf("err %v", err)
		}
	})
	t.Run("a read the timeout stopped keeps the newest lines", func(t *testing.T) {
		stubHost(t, func(args []string) ([]byte, error) { return nil, nil }, nil)
		// What journalctl had written, newest first, when the timeout came:
		// the newest attempt whole, the one before it cut partway through.
		runJournal = func(_ context.Context, args ...string) ([]byte, error) {
			if !hasArg(args, "-r") {
				return nil, nil
			}
			newest := line(time.Hour, "Failed password for invalid user admin from 203.0.113.9 port 2 ssh2")
			older := line(2*time.Hour, "Failed password for root from 203.0.113.9 port 1 ssh2")
			return []byte(newest + "\n" + older[:30]), errJournalSlow
		}
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceJournal || !r.capped {
			t.Fatalf("%+v %v", r, err)
		}
		if len(r.attempts) != 1 || r.attempts[0].User != "admin" {
			t.Fatalf("attempts %+v, want the newest whole line only", r.attempts)
		}
		if r.begins.IsZero() || r.begins.Before(now.Add(-90*time.Minute)) {
			t.Errorf("begins %v, want the oldest line read", r.begins)
		}
	})
	t.Run("a capped read is a floor", func(t *testing.T) {
		old := journalMaxLines
		journalMaxLines = 2
		t.Cleanup(func() { journalMaxLines = old })
		stubHost(t, func(args []string) ([]byte, error) { return sshd, nil }, nil)
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || !r.capped || r.begins.IsZero() {
			t.Fatalf("%+v %v", r, err)
		}
	})
}

// The login record joins sshd's accept to wtmp's row: the key login gets its
// method and fingerprint, the guessed password its method and the failure
// before it.
func TestLoginRecordJoinsTheMethod(t *testing.T) {
	stubHost(t, func(args []string) ([]byte, error) {
		if hasArg(args, "--until") {
			return journalLines("1700000000.000000 web-1 systemd[1]: started"), nil
		}
		return journalFixture(t, "ubuntu-26.04"), nil
	}, func(name string, args []string) ([]byte, error) {
		if name == "last" && hasArg(args, "iso") {
			return fixture(t, "ubuntu-26.04", "last-iso.txt"), nil
		}
		return nil, errors.New("unexpected " + name)
	})
	h, err := (&Service{}).LoginRecord(context.Background(), 50)
	if err != nil {
		t.Fatal(err)
	}
	if h.Source != SourceWtmpdb || h.MethodsFrom != SourceJournal {
		t.Errorf("source %q methods from %q", h.Source, h.MethodsFrom)
	}
	found := map[string]LoginRecord{}
	for _, rec := range h.Records {
		if rec.Kind == "login" {
			found[rec.User+"@"+rec.From+"@"+fmt.Sprint(rec.Active)] = rec
		}
	}
	if rec := found["root@2001:db8::9@true"]; rec.Method != "password" {
		t.Errorf("root's login: %+v", rec)
	}
	guessed := found["deploy@198.51.100.4@false"]
	if guessed.Method != "password" || guessed.FailedBefore != 2 {
		t.Errorf("the guessed password: %+v", guessed)
	}
}

// Where no `last` exists, the record is sshd's accepts from the journal,
// with each session's end and how it was let in.
func TestLoginRecordFallsBackToTheJournal(t *testing.T) {
	stubHost(t, func(args []string) ([]byte, error) {
		switch {
		case hasArg(args, "--list-boots"):
			return fixture(t, "tumbleweed", "journal-boots.json"), nil
		case hasArg(args, "--until"):
			return nil, nil
		}
		return journalFixture(t, "tumbleweed"), nil
	}, func(name string, args []string) ([]byte, error) {
		return nil, &os.PathError{Op: "exec", Path: name, Err: os.ErrNotExist}
	})
	h, err := (&Service{}).LoginRecord(context.Background(), 50)
	if err != nil {
		t.Fatal(err)
	}
	if h.Source != SourceJournal {
		t.Fatalf("source %q", h.Source)
	}
	logins := 0
	for _, rec := range h.Records {
		if rec.Kind == "login" {
			logins++
			if rec.Method == "" || rec.TTY != "ssh" {
				t.Errorf("%+v", rec)
			}
		}
	}
	if logins != 4 {
		t.Errorf("%d logins, want 4", logins)
	}
}

// Disconnect ends only a process the session list names, and says so when the
// session outlives the request.
func TestDisconnectGuardsTheProcess(t *testing.T) {
	sessions := []LoginSession{{User: "deploy", TTY: "pts/0", PID: 4242, ID: "c4", How: "ssh"}}
	oldList, oldHost, oldWait, oldRoot := listSessions, hostCommand, endWait, procRoot
	t.Cleanup(func() { listSessions, hostCommand, endWait, procRoot = oldList, oldHost, oldWait, oldRoot })
	endWait = time.Millisecond
	// The guard reads this process's ancestors; an empty /proc has none, so
	// the test never depends on whether 4242 is one of the real ones.
	procRoot = t.TempDir()
	listSessions = func(context.Context) ([]LoginSession, error) { return sessions, nil }
	var ran [][]string
	hostCommand = func(_ context.Context, name string, args ...string) ([]byte, error) {
		ran = append(ran, append([]string{name}, args...))
		return nil, nil
	}
	s := &Service{}
	for _, pid := range []int32{0, 1, -5, 999} {
		if _, err := s.Disconnect(context.Background(), pid); err == nil {
			t.Errorf("pid %d was not refused", pid)
		}
	}
	if len(ran) != 0 {
		t.Fatalf("a refused pid ran %v", ran)
	}
	// Still listed after the request: not ended, and not said to be.
	if _, err := s.Disconnect(context.Background(), 4242); !errors.Is(err, ErrSessionStillOpen) {
		t.Errorf("err %v", err)
	}
	if len(ran) != 1 || strings.Join(ran[0], " ") != "loginctl terminate-session c4" {
		t.Errorf("ran %v", ran)
	}
	// Gone afterwards: ended.
	calls := 0
	listSessions = func(context.Context) ([]LoginSession, error) {
		calls++
		if calls > 1 {
			return nil, nil
		}
		return sessions, nil
	}
	if got, err := s.Disconnect(context.Background(), 4242); err != nil || got.User != "deploy" {
		t.Errorf("%+v %v", got, err)
	}
}

func TestHistoryPackageByDistribution(t *testing.T) {
	cases := map[string]string{
		"debian-12":    "util-linux",
		"debian-13":    "wtmpdb",
		"ubuntu-22.04": "util-linux",
		"ubuntu-26.04": "wtmpdb",
		"rocky-9":      "util-linux",
		"fedora":       "util-linux",
		"tumbleweed":   "wtmpdb",
		"arch":         "util-linux",
	}
	for distro, want := range cases {
		release := parseOSRelease(string(fixture(t, distro, "os-release")))
		if got := historyPackage(release); got != want {
			t.Errorf("%s: %q, want %q", distro, got, want)
		}
	}
}

// writeHostFile puts a file at a host path under stubHost's directory.
func writeHostFile(t *testing.T, hostPath string, data []byte) {
	t.Helper()
	path := hostPathOf(hostPath)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

// hourlyBtmp is one refused attempt an hour for the last n hours, oldest first.
func hourlyBtmp(now time.Time, n int) []byte {
	var file bytes.Buffer
	for i := n; i > 0; i-- {
		file.Write(utmpBytes("root", "198.51.100.4", now.Add(-time.Duration(i)*time.Hour)))
	}
	return file.Bytes()
}

// A journal that begins inside the window and holds no sshd line at all (kept
// in memory, rebooted this morning, nobody has knocked yet) is not a week of
// silence: the count says where it begins, and a btmp that holds the week
// answers instead.
func TestAnEmptyJournalInsideTheWindowIsNotExact(t *testing.T) {
	now := time.Now()
	emptyJournal := func(args []string) ([]byte, error) { return nil, nil }
	t.Run("alone", func(t *testing.T) {
		stubHost(t, emptyJournal, nil)
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceJournal || len(r.attempts) != 0 {
			t.Fatalf("%+v %v", r, err)
		}
		if r.begins.IsZero() {
			t.Error("an empty journal that does not reach the window's start reported the window as covered")
		}
	})
	t.Run("btmp holds the week", func(t *testing.T) {
		stubHost(t, emptyJournal, nil)
		writeHostFile(t, "/var/log/btmp", hourlyBtmp(now, 6*24))
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceBtmp || len(r.attempts) != 6*24 {
			t.Fatalf("source %q attempts %d err %v", r.source, len(r.attempts), err)
		}
	})
}

// The "begins now" net in readSSHDEvents, for a source that does not reach
// back and gives nothing to say where it does begin. The journal dates its
// own empty read from its first boot, so the test above never reaches the
// net: an auth log that holds no line (rotated this morning, nothing logged
// since) does. Without the net its empty week read as covered and exact.
func TestAnEmptyAuthLogInsideTheWindowIsNotExact(t *testing.T) {
	noJournal := func(args []string) ([]byte, error) { return nil, errors.New("no journal on this host") }
	stubHost(t, noJournal, nil)
	writeHostFile(t, "/var/log/auth.log", nil)
	began := time.Now()
	r, err := failedAttempts(context.Background(), 7*24*time.Hour)
	if err != nil || r.source != SourceAuthLog || len(r.attempts) != 0 {
		t.Fatalf("%+v %v", r, err)
	}
	if r.begins.Before(began) {
		t.Errorf("an empty auth log began at %v, want the read", r.begins)
	}
}

// A read the bound stopped holds every line from its oldest to now, so a
// shorter window starting after that line is whole: its count is exact, not
// a floor. The overview's day, narrowed from the week's cached read, said
// "+" whenever the week's read had been cut, however recent the cut.
func TestANarrowerWindowInsideACappedReadIsExact(t *testing.T) {
	now := time.Now()
	week := &sshdScan{
		Source: SourceJournal, Since: now.Add(-7 * 24 * time.Hour), Oldest: now.Add(-3 * 24 * time.Hour), Capped: true,
		Events: []AuthEvent{{At: now.Add(-48 * time.Hour), Kind: "failed"}, {At: now.Add(-time.Hour), Kind: "failed"}},
	}
	day := week.narrowed(now.Add(-24 * time.Hour))
	if !day.Covered || day.Capped || len(day.Events) != 1 {
		t.Fatalf("day: covered %v capped %v events %d", day.Covered, day.Capped, len(day.Events))
	}
	// A window reaching past where the read began is still cut there.
	five := week.narrowed(now.Add(-5 * 24 * time.Hour))
	if five.Covered || !five.Capped {
		t.Fatalf("five days: covered %v capped %v", five.Covered, five.Capped)
	}
	// One starting at the oldest line itself may share its moment with
	// lines the bound left out.
	if edge := week.narrowed(week.Oldest); !edge.Capped {
		t.Fatal("a window starting at the cut was called whole")
	}
	if !week.Capped || week.Covered {
		t.Fatal("narrowing changed the cached read")
	}
}

// btmp is read up to a bound like the journal is, and a read the bound stopped
// is a floor with where it begins; a compressed rotation is not read as
// records, and a rotation that is not records ends the read without losing
// what came before it.
func TestBtmpReadIsBoundedAndSurvivesItsRotations(t *testing.T) {
	now := time.Now()
	noJournal := func([]string) ([]byte, error) { return nil, errors.New("journalctl: not found") }
	t.Run("capped", func(t *testing.T) {
		stubHost(t, noJournal, nil)
		old := btmpMaxRecords
		btmpMaxRecords = 10
		t.Cleanup(func() { btmpMaxRecords = old })
		writeHostFile(t, "/var/log/btmp", hourlyBtmp(now, 50))
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceBtmp || !r.capped || len(r.attempts) != 10 {
			t.Fatalf("source %q capped %v attempts %d err %v", r.source, r.capped, len(r.attempts), err)
		}
		if r.begins.IsZero() || r.begins.Before(now.Add(-11*time.Hour)) {
			t.Errorf("begins %v, want the oldest of the ten read", r.begins)
		}
	})
	t.Run("rotations", func(t *testing.T) {
		stubHost(t, noJournal, nil)
		writeHostFile(t, "/var/log/btmp", hourlyBtmp(now, 24))
		writeHostFile(t, "/var/log/btmp.2.gz", []byte("\x1f\x8b compressed, not records"))
		writeHostFile(t, "/var/log/btmp.1", []byte("short"))
		// btmp.1 is the newer rotation; the .gz would come after it if read.
		older := now.Add(-20 * 24 * time.Hour)
		os.Chtimes(hostPathOf("/var/log/btmp.2.gz"), older, older)
		os.Chtimes(hostPathOf("/var/log/btmp.1"), now.Add(-24*time.Hour), now.Add(-24*time.Hour))
		for _, path := range btmpFiles() {
			if strings.HasSuffix(path, ".gz") {
				t.Errorf("btmpFiles listed %s", path)
			}
		}
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceBtmp || len(r.attempts) != 24 {
			t.Fatalf("source %q attempts %d err %v", r.source, len(r.attempts), err)
		}
		if r.begins.IsZero() || r.begins.Before(now.Add(-25*time.Hour)) {
			t.Errorf("begins %v, want the oldest record of the file that was read", r.begins)
		}
	})
}

// fakeProc writes a /proc with a boot time and one process's stat, started
// ticks after boot.
func fakeProc(t *testing.T, btime int64, pid int, ticks int64) {
	t.Helper()
	dir := t.TempDir()
	old := procRoot
	procRoot = dir
	t.Cleanup(func() { procRoot = old })
	if err := os.WriteFile(filepath.Join(dir, "stat"), []byte(fmt.Sprintf("cpu  1 2 3\nbtime %d\nprocesses 9\n", btime)), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, fmt.Sprint(pid)), 0o755); err != nil {
		t.Fatal(err)
	}
	// Fields 3 to 21 are filler; field 22 is the start time.
	stat := fmt.Sprintf("%d (sshd: deploy (x)) S 1 %d %d 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 %d 100 200\n", pid, pid, pid, ticks)
	if err := os.WriteFile(filepath.Join(dir, fmt.Sprint(pid), "stat"), []byte(stat), 0o644); err != nil {
		t.Fatal(err)
	}
}

// A session only utmp knows is ended only while its process is as old as the
// login: a row left behind by a login that died, whose PID now belongs to
// something started since, is stale and refused without a signal.
func TestDisconnectRefusesAStaleUtmpRow(t *testing.T) {
	boot := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	login := boot.Add(48 * time.Hour)
	sessions := []LoginSession{{User: "deploy", TTY: "pts/3", PID: 4242, LoginTime: &login, How: "ssh"}}
	oldList, oldHost, oldWait := listSessions, hostCommand, endWait
	t.Cleanup(func() { listSessions, hostCommand, endWait = oldList, oldHost, oldWait })
	endWait = time.Millisecond
	var ran [][]string
	hostCommand = func(_ context.Context, name string, args ...string) ([]byte, error) {
		ran = append(ran, append([]string{name}, args...))
		return nil, nil
	}
	s := &Service{}

	// Started a day after the login: the PID was reused.
	fakeProc(t, boot.Unix(), 4242, int64(72*time.Hour/time.Second)*userHZ)
	listSessions = func(context.Context) ([]LoginSession, error) { return sessions, nil }
	if _, err := s.Disconnect(context.Background(), 4242); !errors.Is(err, ErrSessionNotFound) {
		t.Errorf("a stale row: err %v", err)
	}
	if len(ran) != 0 {
		t.Fatalf("a stale row ran %v", ran)
	}

	// Started thirty seconds into the recorded minute: the login's own.
	fakeProc(t, boot.Unix(), 4242, int64(48*time.Hour/time.Second+30)*userHZ)
	calls := 0
	listSessions = func(context.Context) ([]LoginSession, error) {
		calls++
		if calls > 1 {
			return nil, nil
		}
		return sessions, nil
	}
	if _, err := s.Disconnect(context.Background(), 4242); err != nil {
		t.Errorf("the login's own process: %v", err)
	}
	if len(ran) != 1 || strings.Join(ran[0], " ") != "kill -HUP 4242" {
		t.Errorf("ran %v", ran)
	}
}
