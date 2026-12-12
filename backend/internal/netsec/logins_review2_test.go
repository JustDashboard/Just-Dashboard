package netsec

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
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
	readAuthLogPart(authLogPart{path: path, info: info, from: 100 << 10}, f, time.Now().Add(time.Minute))
	f.done()
	if len(got) != 1 || got[0].User != "root" {
		t.Fatalf("read %+v, want only root's attempt: the long line passed over, the late one not reached", got)
	}
}

// A read slower than the time bound allows is cut like one the bytes cut.
func TestLoginsAuthLogTimeBound(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	loginsWriteAuthLog(t, hostPathOf("/var/log/auth.log"),
		[]string{now.Format("2006-01-02T15:04:05.000000+00:00") + " web-1 sshd[8]: Failed password for root from 203.0.113.9 port 2 ssh2"}, now)
	old := authLogMaxTime
	authLogMaxTime = -time.Second
	t.Cleanup(func() { authLogMaxTime = old })
	f := newSSHDFolder(func(AuthEvent) {})
	exists, _, capped := readAuthLog("/var/log/auth.log", now.Add(-24*time.Hour), f)
	if !exists || !capped {
		t.Fatalf("exists %v capped %v: a read past its time is cut and says so", exists, capped)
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
