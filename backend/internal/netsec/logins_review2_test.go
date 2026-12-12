package netsec

import (
	"bytes"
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
