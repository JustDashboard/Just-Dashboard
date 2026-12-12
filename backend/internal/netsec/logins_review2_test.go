package netsec

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The oldest file read partway starts at the line after the byte the budget
// reached, passing over the line it falls in however long, and stops at the
// size the budget was counted from: a log still being written does not
// stretch the bound.
func TestLoginsAuthLogPartStopsAtItsCountedSize(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	stamp := func(at time.Time) string { return at.Format("2006-01-02T15:04:05.000000+00:00") }
	path := hostPathOf("/var/log/auth.log")
	lines := []string{
		stamp(now.Add(-3*time.Hour)) + " web-1 sshd[7]: Invalid user " + strings.Repeat("x", 300<<10) + " from 203.0.113.9 port 1",
		stamp(now.Add(-2*time.Hour)) + " web-1 sshd[8]: Failed password for root from 203.0.113.9 port 2 ssh2",
	}
	loginsWriteAuthLog(t, path, lines, now)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	file.WriteString(stamp(now) + " web-1 sshd[9]: Failed password for late from 203.0.113.9 port 3 ssh2\n")
	file.Close()

	var got []AuthEvent
	f := newSSHDFolder(func(ev AuthEvent) { got = append(got, ev) })
	// The budget reaches into the long first line.
	readAuthLogPart(context.Background(), authLogPart{path: path, info: info, from: 100 << 10}, f, time.Now().Add(time.Minute))
	f.done()
	if len(got) != 1 || got[0].User != "root" {
		t.Fatalf("read %+v, want only root's attempt: the long line passed over, the late one not reached", got)
	}
}

// A read slower than the time bound allows is cut like one the bytes cut, and
// it keeps the newest lines, not the oldest: the files are read oldest first,
// and a read stopped partway had left out the last hours while the page said
// the record ran from its first line to now.
func TestLoginsAuthLogTimeBound(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	stamp := func(at time.Time) string { return at.Format("2006-01-02T15:04:05.000000+00:00") }
	var older []string
	for i := 0; i < 200; i++ {
		older = append(older, stamp(now.Add(-30*time.Hour+time.Duration(i)*time.Minute))+" web-1 sshd[7]: Failed password for old from 203.0.113.9 port 2 ssh2")
	}
	path := hostPathOf("/var/log/auth.log")
	loginsWriteAuthLog(t, path+".1", older, now.Add(-20*time.Hour))
	loginsWriteAuthLog(t, path, []string{
		stamp(now.Add(-time.Hour)) + " web-1 CRON[3]: pam_unix(cron:session): session opened for user root",
		stamp(now.Add(-time.Minute)) + " web-1 sshd[8]: Failed password for root from 203.0.113.9 port 2 ssh2",
	}, now)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	// The first read is stopped at once; the read again reaches back over
	// the current file and no further.
	share, floor := authLogFirstShare, authLogRetryFloor
	authLogFirstShare, authLogRetryFloor = -1, info.Size()
	t.Cleanup(func() { authLogFirstShare, authLogRetryFloor = share, floor })
	events, exists, oldest, capped, err := readAuthLog(context.Background(), "/var/log/auth.log", now.Add(-48*time.Hour), time.Time{})
	if err != nil || !exists || !capped {
		t.Fatalf("exists %v capped %v: a read past its time is cut and says so", exists, capped)
	}
	if len(events) != 1 || events[0].User != "root" {
		t.Fatalf("read %+v, want the newest attempt and none of the oldest file's", events)
	}
	// The read began at the current file's first line, another program's.
	if !oldest.Equal(now.Add(-time.Hour).Truncate(time.Microsecond)) {
		t.Errorf("begins %v, want the first line read, %v", oldest, now.Add(-time.Hour))
	}
}

// A compressed rotation holding more text than its allowance is read short
// of its end, so its newest lines are missing: the record begins at the file
// after it, not at its first line with a hole behind.
func TestLoginsAuthLogPackedPastItsAllowanceLeavesNoHole(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	stamp := func(at time.Time) string { return at.Format("2006-01-02T15:04:05.000000+00:00") }
	path := hostPathOf("/var/log/auth.log")
	var packed bytes.Buffer
	zw := gzip.NewWriter(&packed)
	for i := 0; i < 20000; i++ {
		zw.Write([]byte(stamp(now.Add(-40*time.Hour+time.Duration(i)*time.Second)) + " web-1 sshd[7]: Failed password for packed from 203.0.113.9 port 2 ssh2\n"))
	}
	zw.Close()
	loginsWriteAuthLog(t, path+".1", []string{stamp(now.Add(-20*time.Hour)) + " web-1 sshd[8]: Failed password for middle from 203.0.113.9 port 2 ssh2"}, now.Add(-20*time.Hour))
	loginsWriteAuthLog(t, path, []string{stamp(now.Add(-time.Minute)) + " web-1 sshd[9]: Failed password for root from 203.0.113.9 port 2 ssh2"}, now)
	if err := os.WriteFile(path+".2.gz", packed.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path+".2.gz", now.Add(-30*time.Hour), now.Add(-30*time.Hour)); err != nil {
		t.Fatal(err)
	}
	events, exists, oldest, capped, err := readAuthLog(context.Background(), "/var/log/auth.log", now.Add(-48*time.Hour), time.Time{})
	if err != nil || !exists || !capped {
		t.Fatalf("exists %v capped %v err %v", exists, capped, err)
	}
	for _, ev := range events {
		if ev.User == "packed" {
			t.Fatalf("an attempt from before the hole was kept: %+v", ev)
		}
	}
	if len(events) != 2 || !oldest.Equal(now.Add(-20*time.Hour).Truncate(time.Microsecond)) {
		t.Fatalf("events %+v begins %v, want middle and root from the file after the hole", events, oldest)
	}
}

// The whole read, the read again included, ends by its bound: a read again
// stopped too keeps nothing, and the record is said to begin now, not at a
// first line with the newest hours missing.
func TestLoginsAuthLogReadAgainStoppedKeepsNothing(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	stamp := func(at time.Time) string { return at.Format("2006-01-02T15:04:05.000000+00:00") }
	path := hostPathOf("/var/log/auth.log")
	loginsWriteAuthLog(t, path+".1", []string{stamp(now.Add(-30*time.Hour)) + " web-1 sshd[7]: Failed password for old from 203.0.113.9 port 2 ssh2"}, now.Add(-20*time.Hour))
	loginsWriteAuthLog(t, path, []string{stamp(now.Add(-time.Minute)) + " web-1 sshd[8]: Failed password for root from 203.0.113.9 port 2 ssh2"}, now)
	share := authLogFirstShare
	authLogFirstShare = -1
	t.Cleanup(func() { authLogFirstShare = share })
	began := time.Now()
	events, exists, oldest, capped, err := readAuthLog(context.Background(), "/var/log/auth.log", now.Add(-48*time.Hour), time.Now().Add(time.Nanosecond))
	if err != nil || !exists || !capped || len(events) != 0 {
		t.Fatalf("events %+v exists %v capped %v err %v: a read again past the bound keeps nothing and says it was cut", events, exists, capped, err)
	}
	if oldest.Before(began) {
		t.Fatalf("begins %v, want now: nothing was kept", oldest)
	}
}

// A read cut before it reached a whole line kept nothing: its record begins
// now. With no beginning it was taken for one that covers the window, and
// the page showed a quiet week.
func TestLoginsAuthLogCutBeforeAnyLineBeginsNow(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	loginsWriteAuthLog(t, hostPathOf("/var/log/auth.log"), []string{now.Format("2006-01-02T15:04:05.000000+00:00") + " web-1 sshd[8]: Failed password for root from 203.0.113.9 port 2 ssh2"}, now)
	old := authLogMaxBytes
	authLogMaxBytes = 10
	t.Cleanup(func() { authLogMaxBytes = old })
	began := time.Now()
	scan, err := scanAuthLogs(context.Background(), now.Add(-24*time.Hour), time.Time{})
	if err != nil || scan == nil || !scan.Capped || scan.Covered || scan.Oldest.Before(began) {
		t.Fatalf("scan %+v err %v, want cut, not covering, beginning now", scan, err)
	}
}

// A request that has gone stops the read, and nothing it half read is kept
// or handed to the next request.
func TestLoginsAuthLogStopsWithItsRequest(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	loginsWriteAuthLog(t, hostPathOf("/var/log/auth.log"), []string{now.Format("2006-01-02T15:04:05.000000+00:00") + " web-1 sshd[8]: Failed password for root from 203.0.113.9 port 2 ssh2"}, now)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if events, _, _, _, err := readAuthLog(ctx, "/var/log/auth.log", now.Add(-time.Hour), time.Time{}); !errors.Is(err, context.Canceled) || events != nil {
		t.Fatalf("events %+v err %v, want nothing and the request's own error", events, err)
	}
	if scan, err := scanAuthLogs(ctx, now.Add(-time.Hour), time.Time{}); !errors.Is(err, context.Canceled) || scan != nil {
		t.Fatalf("scan %+v err %v, want nothing and the request's own error", scan, err)
	}
}

// The files are opened when the budget is counted: a rotation between that
// and the read (auth.log renamed to auth.log.1, a new auth.log begun) reads
// what was counted, not the files that took their names.
func TestLoginsAuthLogReadsWhatItCounted(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	stamp := func(at time.Time) string { return at.Format("2006-01-02T15:04:05.000000+00:00") }
	path := hostPathOf("/var/log/auth.log")
	loginsWriteAuthLog(t, path+".1", []string{stamp(now.Add(-5*time.Hour)) + " web-1 sshd[7]: Failed password for older from 203.0.113.9 port 2 ssh2"}, now.Add(-4*time.Hour))
	loginsWriteAuthLog(t, path, []string{stamp(now.Add(-time.Hour)) + " web-1 sshd[8]: Failed password for newer from 203.0.113.9 port 2 ssh2"}, now)
	files := append([]string{path}, rotations(filepath.Dir(path), filepath.Base(path))...)
	parts, _, _, _ := planAuthLog(files, now.Add(-48*time.Hour), authLogMaxBytes)
	defer closeAuthLogParts(parts)
	// logrotate runs: .1 goes to .2, the current file to .1, a new one starts.
	if err := os.Rename(path+".1", path+".2"); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, path+".1"); err != nil {
		t.Fatal(err)
	}
	loginsWriteAuthLog(t, path, []string{stamp(now) + " web-1 CRON[3]: pam_unix(cron:session): session opened for user root"}, now)
	events, _, _, _, _ := foldAuthLog(context.Background(), parts, now.Add(-48*time.Hour), time.Time{})
	var users []string
	for _, ev := range events {
		users = append(users, ev.User)
	}
	if strings.Join(users, ",") != "older,newer" {
		t.Fatalf("read %v, want older then newer, each once", users)
	}
}

// loginsShortReader reads a btmp as one truncated after it was measured: the
// chunk at offset zero comes back empty.
type loginsShortReader struct{ data []byte }

func (r loginsShortReader) ReadAt(p []byte, off int64) (int, error) {
	if off == 0 {
		return 0, io.EOF
	}
	return bytes.NewReader(r.data).ReadAt(p, off)
}

// A short read decodes only what it read, never the records the buffer still
// holds from the chunk before, which were counted twice.
func TestLoginsBtmpShortReadCountsNothingTwice(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	var file bytes.Buffer
	total := btmpChunk + 10
	for i := total; i > 0; i-- {
		file.Write(utmpBytes("root", "203.0.113.9", now.Add(-time.Duration(i)*time.Second)))
	}
	count := 0
	_, _, err := readBtmpWindow(loginsShortReader{file.Bytes()}, int64(file.Len()), now.Add(-24*time.Hour), func(utmpRecord) { count++ })
	if err != nil || count != btmpChunk {
		t.Fatalf("err %v, counted %d, want the %d records read", err, count, btmpChunk)
	}
}

// A traditional line read by a host whose clock has just passed midnight on
// 1 January: December's lines are last year's, the new year's are this one's.
func TestLoginsSyslogClockNewYear(t *testing.T) {
	ref := time.Date(2027, 1, 1, 0, 0, 5, 0, time.UTC)
	clock := syslogClock{loc: time.UTC, ref: ref}
	if at, ok := clock.date("Dec", "31", "23:59:58"); !ok || at.Year() != 2026 {
		t.Errorf("Dec 31: %v %v, want 2026", at, ok)
	}
	if at, ok := clock.date("Jan", "1", "00:00:03"); !ok || at.Year() != 2027 {
		t.Errorf("Jan 1: %v %v, want 2027", at, ok)
	}
	if at, ok := (syslogClock{loc: time.UTC, ref: time.Date(2028, 3, 1, 0, 0, 0, 0, time.UTC)}).date("Feb", "29", "10:00:00"); !ok || at.Year() != 2028 {
		t.Errorf("Feb 29 read in a leap year's March: %v %v, want 2028", at, ok)
	}
}

// A session whose leader has gone is ended by logind's id with the PID
// route's guard: an id not on the list, or not an id at all, runs nothing;
// the dashboard's own session is refused by its scope; anybody else's is
// asked of logind and read back. A dashboard in a container sharing the
// host's PIDs (pid: host) sits in docker's scope under the shim and holds no
// session: nothing is refused for it.
func TestLoginsDisconnectSessionID(t *testing.T) {
	oldList, oldHost, oldWait, oldRoot, oldSelf := listSessions, hostCommand, endWait, procRoot, selfPID
	t.Cleanup(func() {
		listSessions, hostCommand, endWait, procRoot, selfPID = oldList, oldHost, oldWait, oldRoot, oldSelf
	})
	endWait = time.Millisecond
	selfPID = func() int { return 500 }
	procRoot = loginsProc(t, map[int]int{500: 1},
		map[int]string{500: "0::/user.slice/user-1000.slice/session-7.scope\n"})
	sessions := []LoginSession{
		{User: "deploy", TTY: "pts/1", ID: "7", How: "ssh"},
		{User: "ci", TTY: "pts/2", ID: "c8", How: "ssh"},
	}
	listSessions = func(context.Context) ([]LoginSession, error) { return sessions, nil }
	var ran []string
	hostCommand = func(_ context.Context, name string, args ...string) ([]byte, error) {
		ran = append(ran, name+" "+strings.Join(args, " "))
		return nil, nil
	}
	s := &Service{}
	for _, id := range []string{"", "c8;reboot", "../7", "-7", strings.Repeat("a", 65)} {
		if _, err := s.DisconnectSessionID(context.Background(), id); !errors.Is(err, ErrInvalidSessionID) {
			t.Errorf("%q: %v", id, err)
		}
	}
	if _, err := s.DisconnectSessionID(context.Background(), "c9"); !errors.Is(err, ErrSessionNotFound) {
		t.Errorf("unlisted: %v", err)
	}
	if _, err := s.DisconnectSessionID(context.Background(), "7"); !errors.Is(err, ErrSessionHoldsDashboard) {
		t.Errorf("own: %v", err)
	}
	if len(ran) != 0 {
		t.Fatalf("refused ids ran %q", ran)
	}
	if _, err := s.DisconnectSessionID(context.Background(), "c8"); !errors.Is(err, ErrSessionStillOpen) {
		t.Errorf("c8 still listed: %v", err)
	}
	if strings.Join(ran, "|") != "loginctl terminate-session c8" {
		t.Errorf("ran %q", ran)
	}
	sessions = sessions[:1]
	listSessions = func(context.Context) ([]LoginSession, error) {
		out := sessions
		sessions = nil
		return out, nil
	}
	if _, err := s.DisconnectSessionID(context.Background(), "7"); !errors.Is(err, ErrSessionHoldsDashboard) {
		t.Errorf("own, once more: %v", err)
	}

	// pid: host: the dashboard under the container's shim, in docker's scope.
	procRoot = loginsProc(t, map[int]int{500: 450, 450: 1, 400: 1},
		map[int]string{500: "0::/system.slice/docker-0123abcd.scope\n"})
	listed := []LoginSession{{User: "deploy", PID: 400, ID: "7"}, {User: "ci", ID: "17"}}
	for _, sess := range listed {
		if holdsDashboard(sess) {
			t.Errorf("%+v is refused for a dashboard in its container", sess)
		}
	}
}
