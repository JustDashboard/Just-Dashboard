package netsec

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A btmp whose last write was cut short keeps every whole record before the
// torn tail, rather than the whole record being refused as "not btmp".
func TestLoginsBtmpKeepsWholeRecordsBeforeATornTail(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	var file bytes.Buffer
	for i := 10; i > 0; i-- {
		file.Write(utmpBytes("root", "203.0.113.9", now.Add(-time.Duration(i)*time.Minute)))
	}
	file.Write(make([]byte, 100))
	count := 0
	_, _, err := readBtmpWindow(bytes.NewReader(file.Bytes()), int64(file.Len()), now.Add(-time.Hour), func(utmpRecord) { count++ })
	if err != nil || count != 10 {
		t.Fatalf("err %v, counted %d of 10 whole records", err, count)
	}
}

// An IPv6 peer whose last twelve bytes are zero has the same ut_addr_v6 as an
// IPv4 address; the host column says which it was.
func TestLoginsBtmpReadsAnIPv6PeerAsIPv6(t *testing.T) {
	at := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	b := utmpBytes("root", "2001:db8::", at)
	copy(b[348:364], net.ParseIP("2001:db8::").To16())
	rec, ok := decodeUtmp(b)
	if !ok || rec.Address != "2001:db8::" {
		t.Fatalf("address %q, want 2001:db8::", rec.Address)
	}
	// A host name (UseDNS) leaves the address bytes to speak.
	b = utmpBytes("root", "scanner.example.net", at)
	copy(b[348:352], net.ParseIP("198.51.100.4").To4())
	if rec, _ := decodeUtmp(b); rec.Address != "198.51.100.4" {
		t.Errorf("address %q, want the IPv4 bytes", rec.Address)
	}
}

func loginsWriteAuthLog(t *testing.T, path string, lines []string, mtime time.Time) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
}

// The byte bound is spent from the newest file back: a cut drops the oldest
// part of the window and keeps the newest, and the record is said to begin
// where the read did.
func TestLoginsAuthLogBoundKeepsTheNewest(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	stamp := func(at time.Time) string { return at.Format("2006-01-02T15:04:05.000000+00:00") }
	failed := func(at time.Time, user string) string {
		return stamp(at) + " web-1 sshd[" + fmt.Sprint(at.Unix()%30000+100) + "]: Failed password for " + user + " from 203.0.113.9 port 4000 ssh2"
	}
	var older []string
	for i := 0; i < 2000; i++ {
		older = append(older, failed(now.Add(-6*24*time.Hour+time.Duration(i)*time.Minute), "old"))
	}
	newest := []string{failed(now.Add(-2*time.Hour), "new"), failed(now.Add(-time.Hour), "new")}
	path := hostPathOf("/var/log/auth.log")
	loginsWriteAuthLog(t, path+".1", older, now.Add(-3*24*time.Hour))
	loginsWriteAuthLog(t, path, newest, now)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	old := authLogMaxBytes
	authLogMaxBytes = info.Size() + 1000
	t.Cleanup(func() { authLogMaxBytes = old })

	var events []AuthEvent
	f := newSSHDFolder(func(ev AuthEvent) { events = append(events, ev) })
	exists, oldest, capped := readAuthLog("/var/log/auth.log", now.Add(-7*24*time.Hour), f)
	f.done()
	if !exists || !capped {
		t.Fatalf("exists %v capped %v", exists, capped)
	}
	news := 0
	for _, ev := range events {
		if ev.User == "new" {
			news++
		}
	}
	if news != 2 {
		t.Errorf("%d of the newest two attempts read; the bound kept the oldest", news)
	}
	if len(events) > 20 {
		t.Errorf("%d events read past a bound of a few lines", len(events))
	}
	if oldest.IsZero() || oldest.Before(now.Add(-5*24*time.Hour)) {
		t.Errorf("begins %v, want the oldest line read, not the rotation's first", oldest)
	}
}

// A line longer than the readers look at is passed over; the lines after it
// are still read. bufio.Scanner stopped the whole read at it.
func TestLoginsOverlongLineDoesNotEndTheRead(t *testing.T) {
	at := time.Now().Add(-time.Hour).Unix()
	long := fmt.Sprintf("%d.000000 web-1 sshd[100]: Invalid user %s from 203.0.113.9 port 1", at, strings.Repeat("x", 2<<20))
	after := fmt.Sprintf("%d.000000 web-1 sshd[101]: Failed password for root from 203.0.113.9 port 2 ssh2", at+1)
	var got []AuthEvent
	readJournalSSHD(strings.NewReader(long+"\n"+after+"\n"), func(ev AuthEvent) { got = append(got, ev) })
	if len(got) != 1 || got[0].User != "root" {
		t.Errorf("journal: %+v", got)
	}

	stamp := time.Now().UTC().Format("2006-01-02T15:04:05+00:00")
	got = nil
	f := newSSHDFolder(func(ev AuthEvent) { got = append(got, ev) })
	readSyslogSSHD(strings.NewReader(stamp+" web-1 sshd[9]: "+strings.Repeat("y", 3<<20)+"\n"+stamp+" web-1 sshd[10]: Failed password for root from 203.0.113.9 port 2 ssh2"),
		syslogClock{loc: time.UTC, ref: time.Now()}, f)
	f.done()
	if len(got) != 1 {
		t.Errorf("auth log: %+v", got)
	}
}

// The readers are linear in what they are handed, long lines and many lines
// alike: measured against a tenth of the input rather than a clock, so a
// loaded machine slows both alike.
func TestLoginsReadersAreLinear(t *testing.T) {
	build := func(n int) (journal, last, who, logind, boots string) {
		var j, l, w, g, b strings.Builder
		start := time.Now().Add(-6 * 24 * time.Hour).Unix()
		for i := 0; i < n; i++ {
			if i%50 == 0 {
				// An attacker-sized name, longer than any line the readers keep.
				fmt.Fprintf(&j, "%d.000000 web-1 sshd[%d]: Invalid user %s from 203.0.113.9 port 1\n", start+int64(i), i, strings.Repeat("a(", 40<<10))
			}
			fmt.Fprintf(&j, "%d.000000 web-1 sshd[%d]: Failed password for invalid user u%d from 203.0.113.%d port 2 ssh2\n", start+int64(i), i, i, i%250)
			fmt.Fprintf(&l, "deploy   pts/%d        198.51.100.%d 2026-12-11T12:%02d:00+00:00 - 2026-12-11T13:00:00+00:00 (00:%02d)\n", i%9, i%250, i%60, i%60)
			fmt.Fprintf(&w, "deploy   sshd pts/%d   2026-12-11 12:%02d   .  %d (198.51.100.%d)\n", i%9, i%60, 1000+i, i%250)
			fmt.Fprintf(&g, "Id=%d\nName=deploy\nTTY=\nRemote=yes\nRemoteHost=198.51.100.%d\nService=sshd\nClass=user\nLeader=%d\nState=active\nTimestamp=Fri 2026-12-11 12:00:00 UTC\n\n", i, i%250, 1000+i)
			fmt.Fprintf(&b, `{"index":%d,"boot_id":"x","first_entry":%d,"last_entry":1}`, -i, (start+int64(i))*1000000)
		}
		return j.String(), l.String(), w.String(), g.String(), "[" + b.String() + "]"
	}
	run := func(n int) time.Duration {
		journal, last, who, logind, boots := build(n)
		began := time.Now()
		readJournalSSHD(strings.NewReader(journal), func(AuthEvent) {})
		parseLast(last, n+1)
		for _, line := range strings.Split(who, "\n") {
			parseWhoLine(line)
		}
		parseLogindSessions(logind)
		parseJournalBoots([]byte(boots), time.Time{})
		return time.Since(began)
	}
	const n = 20000
	small := min(run(n/10), run(n/10))
	if large := run(n); large > 35*small+time.Second {
		t.Fatalf("%d lines took %v, %d took %v", n, large, n/10, small)
	}
}

// Feb 29 read in a year without one is the last leap year's, not dropped.
func TestLoginsSyslogClockLeapDay(t *testing.T) {
	clock := syslogClock{loc: time.UTC, ref: time.Date(2027, 3, 1, 9, 0, 0, 0, time.UTC)}
	at, ok := clock.date("Feb", "29", "08:00:00")
	if !ok || at.Year() != 2024 {
		t.Errorf("Feb 29 read in March 2027 = %v %v", at, ok)
	}
}

// An answer cut at its limit reaches back only as far as its oldest row: an
// account whose last login is past the cut is not "new".
func TestLoginsFirstLoginNeedsTheRowsShown(t *testing.T) {
	now := time.Now().UTC()
	at := func(d time.Duration) *time.Time { v := now.Add(-d); return &v }
	h := &LoginHistory{
		Begins: now.Add(-90 * 24 * time.Hour),
		More:   true,
		Records: []LoginRecord{
			{Kind: "login", User: "deploy", LoginTime: at(time.Hour)},
			{Kind: "login", User: "ci", LoginTime: at(5 * 24 * time.Hour)},
		},
	}
	markFirstLogins(h)
	for _, rec := range h.Records {
		if rec.First {
			t.Errorf("%s marked first in rows reaching five days back", rec.User)
		}
	}
	// The whole record, reaching three months back: the account it has never
	// seen before is new.
	h.More = false
	markFirstLogins(h)
	if !h.Records[0].First || !h.Records[1].First {
		t.Errorf("whole record: %+v", h.Records)
	}
}

// A key cannot be guessed: failures and then a key login from one address
// are somebody's agent offering keys, not a breach. A password after them is.
func TestLoginsBreachIsAGuessablePassword(t *testing.T) {
	now := time.Now()
	attempts := []Attempt{
		{At: now.Add(-3 * time.Hour), Address: "192.0.2.10", User: "deploy", Method: "publickey"},
		{At: now.Add(-3 * time.Hour), Address: "198.51.100.4", User: "deploy", Method: "password"},
	}
	got := breaches(attempts, []AuthEvent{
		{At: now.Add(-2 * time.Hour), Kind: "accepted", User: "deploy", Address: "192.0.2.10", Method: "publickey"},
		{At: now.Add(-2 * time.Hour), Kind: "accepted", User: "deploy", Address: "198.51.100.4", Method: "keyboard-interactive/pam"},
	}, now.Add(-24*time.Hour))
	if len(got) != 1 || got[0].Address != "198.51.100.4" {
		t.Errorf("breaches %+v", got)
	}
}

// A journal that does not reach across the window and in which sshd said
// nothing begins at its first boot: btmp holding the week wins over it, and
// when the journal is used it says where it begins rather than calling a
// window it never held quiet.
func TestLoginsQuietShortJournal(t *testing.T) {
	now := time.Now()
	boots := []byte(fmt.Sprintf(`[{"index":0,"boot_id":"b","first_entry":%d,"last_entry":%d}]`,
		now.Add(-48*time.Hour).UnixMicro(), now.UnixMicro()))
	journal := func(args []string) ([]byte, error) {
		if hasArg(args, "--list-boots") {
			return boots, nil
		}
		return nil, nil
	}
	t.Run("btmp reaches further", func(t *testing.T) {
		stubHost(t, journal, nil)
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
	})
	t.Run("an empty btmp says nothing", func(t *testing.T) {
		stubHost(t, journal, nil)
		path := hostPathOf("/var/log/btmp")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		r, err := failedAttempts(context.Background(), 7*24*time.Hour)
		if err != nil || r.source != SourceJournal {
			t.Fatalf("%+v %v", r, err)
		}
		if r.begins.IsZero() || r.begins.Before(now.Add(-49*time.Hour)) {
			t.Errorf("begins %v, want the journal's first boot", r.begins)
		}
	})
}

// loginsProc writes a fake /proc of the given parent links and returns it.
func loginsProc(t *testing.T, parents map[int]int, cgroup map[int]string) string {
	t.Helper()
	root := t.TempDir()
	for pid, ppid := range parents {
		dir := filepath.Join(root, fmt.Sprint(pid))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		stat := fmt.Sprintf("%d (proc) S %d %d %d 0 -1 0", pid, ppid, pid, pid)
		if err := os.WriteFile(filepath.Join(dir, "stat"), []byte(stat), 0o600); err != nil {
			t.Fatal(err)
		}
		if cg, ok := cgroup[pid]; ok {
			if err := os.WriteFile(filepath.Join(dir, "cgroup"), []byte(cg), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	return root
}

// The session the dashboard itself runs inside is never ended: its leader is
// one of the dashboard's ancestors, or logind put the dashboard in its scope.
func TestLoginsDisconnectRefusesTheDashboardsOwnSession(t *testing.T) {
	oldList, oldHost, oldWait, oldRoot, oldSelf := listSessions, hostCommand, endWait, procRoot, selfPID
	t.Cleanup(func() {
		listSessions, hostCommand, endWait, procRoot, selfPID = oldList, oldHost, oldWait, oldRoot, oldSelf
	})
	endWait = time.Millisecond
	selfPID = func() int { return 500 }
	procRoot = loginsProc(t, map[int]int{500: 450, 450: 400, 400: 1, 900: 1},
		map[int]string{500: "0::/user.slice/user-1000.slice/session-7.scope\n"})
	sessions := []LoginSession{
		{User: "deploy", TTY: "pts/0", PID: 400, ID: "c4", How: "ssh"},
		{User: "deploy", TTY: "pts/1", PID: 900, ID: "7", How: "ssh"},
		{User: "ci", TTY: "pts/2", PID: 901, ID: "8", How: "ssh"},
	}
	listSessions = func(context.Context) ([]LoginSession, error) { return sessions, nil }
	var ran [][]string
	hostCommand = func(_ context.Context, name string, args ...string) ([]byte, error) {
		ran = append(ran, append([]string{name}, args...))
		return nil, nil
	}
	s := &Service{}
	for _, pid := range []int32{400, 900} {
		if _, err := s.Disconnect(context.Background(), pid); !errors.Is(err, ErrSessionHoldsDashboard) {
			t.Errorf("pid %d: err %v", pid, err)
		}
	}
	if len(ran) != 0 {
		t.Fatalf("a refused session ran %v", ran)
	}
	// Anybody else's is ended as before.
	if _, err := s.Disconnect(context.Background(), 901); !errors.Is(err, ErrSessionStillOpen) {
		t.Errorf("pid 901: err %v", err)
	}
	if len(ran) != 1 || strings.Join(ran[0], " ") != "loginctl terminate-session 8" {
		t.Errorf("ran %v", ran)
	}
}
