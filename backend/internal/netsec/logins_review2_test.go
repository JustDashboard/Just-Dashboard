package netsec

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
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

// One read of sshd's events is shared by the requests that ask while it runs.
// A request that leaves stops waiting at once, where before it queued behind
// the read under way and then read again itself, up to twice sshdReadMax; the
// read goes on for those still waiting, and stops once the last has left.
func TestLoginsSharedReadWaitsOnlyWhileItsRequestLasts(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	release := make(chan struct{})
	entered := make(chan struct{}, 4)
	var mu sync.Mutex
	reads, stopped := 0, 0
	runJournal = func(ctx context.Context, _ ...string) ([]byte, error) {
		mu.Lock()
		reads++
		mu.Unlock()
		entered <- struct{}{}
		select {
		case <-release:
			return nil, errors.New("no journal")
		case <-ctx.Done():
			mu.Lock()
			stopped++
			mu.Unlock()
			return nil, ctx.Err()
		}
	}
	since := time.Now().Add(-time.Hour)
	first, leaveFirst := context.WithCancel(context.Background())
	defer leaveFirst()
	firstDone := make(chan error, 1)
	go func() { _, err := sshdEvents(first, since); firstDone <- err }()
	<-entered
	// A second request that leaves is answered at once.
	second, leaveSecond := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer leaveSecond()
	began := time.Now()
	if _, err := sshdEvents(second, since); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("the request that left got %v", err)
	}
	if took := time.Since(began); took > time.Second {
		t.Fatalf("the request that left waited %v", took)
	}
	// A third waits; the first leaving does not stop the read it shares.
	thirdDone := make(chan error, 1)
	go func() { _, err := sshdEvents(context.Background(), since); thirdDone <- err }()
	time.Sleep(50 * time.Millisecond)
	leaveFirst()
	if err := <-firstDone; !errors.Is(err, context.Canceled) {
		t.Fatalf("the first request got %v", err)
	}
	close(release)
	var unavailable *RecordUnavailable
	if err := <-thirdDone; !errors.As(err, &unavailable) {
		t.Fatalf("the third request got %v, want the read's own answer", err)
	}
	mu.Lock()
	if reads != 1 || stopped != 0 {
		t.Fatalf("%d reads, %d stopped: want one read, run to its end", reads, stopped)
	}
	mu.Unlock()
	// A read whose every request has left is stopped.
	alone, leave := context.WithCancel(context.Background())
	done := make(chan error, 1)
	release = make(chan struct{})
	go func() { _, err := sshdEvents(alone, since); done <- err }()
	<-entered
	leave()
	<-done
	deadline := time.Now().Add(2 * time.Second)
	for {
		mu.Lock()
		n := stopped
		mu.Unlock()
		if n == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the read went on with nobody waiting for it")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// Requests join and leave shared reads at random, for two windows, some with
// a deadline shorter than a read and some without one. Each returns by its
// own deadline, and with the read's own answer when it waits it out; once
// all have returned no read is left running or waiting to be shared. Run
// with -count=200 when the shared read changes.
func TestLoginsSharedReadJoinAndLeaveUnderLoad(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	var mu sync.Mutex
	running, reads := 0, 0
	runJournal = func(ctx context.Context, _ ...string) ([]byte, error) {
		mu.Lock()
		running++
		reads++
		mu.Unlock()
		defer func() {
			mu.Lock()
			running--
			mu.Unlock()
		}()
		select {
		case <-time.After(3 * time.Millisecond):
			return nil, errors.New("no journal")
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	now := time.Now()
	windows := []time.Time{now.Add(-time.Hour), now.Add(-24 * time.Hour)}
	var wg sync.WaitGroup
	failures := make(chan string, 64)
	for i := 0; i < 48; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			time.Sleep(time.Duration(i%7) * time.Millisecond / 2)
			ctx, cancel := context.Background(), context.CancelFunc(func() {})
			limit := 2 * time.Second
			if i%3 != 0 {
				limit = time.Duration(i%5) * time.Millisecond
				ctx, cancel = context.WithTimeout(ctx, limit)
			}
			defer cancel()
			began := time.Now()
			_, err := sshdEvents(ctx, windows[i%2])
			if took := time.Since(began); took > limit+500*time.Millisecond {
				failures <- "a request waited " + took.String() + " past its deadline of " + limit.String()
			}
			var unavailable *RecordUnavailable
			switch {
			case errors.As(err, &unavailable):
			case ctx.Err() != nil && errors.Is(err, ctx.Err()):
			default:
				failures <- fmt.Sprintf("a request got %v", err)
			}
		}()
	}
	wg.Wait()
	close(failures)
	for f := range failures {
		t.Error(f)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		sshdCache.mu.Lock()
		left := sshdCache.read
		sshdCache.mu.Unlock()
		mu.Lock()
		n := running
		mu.Unlock()
		if left == nil && n == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("a read is still running (%d) or kept to be shared (%v) with nobody waiting", n, left != nil)
		}
		time.Sleep(time.Millisecond)
	}
	mu.Lock()
	defer mu.Unlock()
	if reads == 0 || reads > 48 {
		t.Fatalf("%d reads for 48 requests", reads)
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
	events, _, _, _, _, _ := foldAuthLog(context.Background(), parts, now.Add(-48*time.Hour), time.Time{})
	var users []string
	for _, ev := range events {
		users = append(users, ev.User)
	}
	if strings.Join(users, ",") != "older,newer" {
		t.Fatalf("read %v, want older then newer, each once", users)
	}
}

// logrotate between listing the files and opening them, here between
// opening auth.log and auth.log.1: the old auth.log is auth.log.1 by then, so
// it was opened under both names, and the old auth.log.1 is auth.log.2,
// which the list did not hold. Its lines were read twice and the older file
// not at all. The names are taken again once the files are open, and a
// rotation in between counts them again: every line is read once.
func TestLoginsAuthLogRotatedWhileCountedCountsAgain(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	stamp := func(at time.Time) string { return at.Format("2006-01-02T15:04:05.000000+00:00") }
	path := hostPathOf("/var/log/auth.log")
	loginsWriteAuthLog(t, path+".1", []string{stamp(now.Add(-5*time.Hour)) + " web-1 sshd[7]: Failed password for older from 203.0.113.9 port 2 ssh2"}, now.Add(-4*time.Hour))
	loginsWriteAuthLog(t, path, []string{stamp(now.Add(-time.Hour)) + " web-1 sshd[8]: Failed password for newer from 203.0.113.9 port 2 ssh2"}, now.Add(-time.Minute))
	rotated := 0
	prev := authLogOpening
	authLogOpening = func(name string) {
		if name != path+".1" || rotated > 0 {
			return
		}
		rotated++
		if err := os.Rename(path+".1", path+".2"); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(path, path+".1"); err != nil {
			t.Fatal(err)
		}
		loginsWriteAuthLog(t, path, []string{stamp(now) + " web-1 sshd[9]: Failed password for newest from 203.0.113.9 port 2 ssh2"}, now)
	}
	t.Cleanup(func() { authLogOpening = prev })
	events, _, oldest, capped, err := readAuthLog(context.Background(), "/var/log/auth.log", now.Add(-48*time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	var users []string
	for _, ev := range events {
		users = append(users, ev.User)
	}
	if rotated != 1 || capped || strings.Join(users, ",") != "older,newer,newest" {
		t.Fatalf("read %v (capped %v), want every line once", users, capped)
	}
	if !oldest.Before(now.Add(-4 * time.Hour)) {
		t.Fatalf("the record begins %v, want at the older file's line", oldest)
	}
	// A file opened under two names in one count is read once even where
	// the count is not taken again.
	files := []string{path, path, path + ".1"}
	parts, _, _, _ := planAuthLog(files, now.Add(-48*time.Hour), authLogMaxBytes)
	defer closeAuthLogParts(parts)
	if len(parts) != 2 {
		t.Fatalf("%d parts for two files", len(parts))
	}
}

// logrotate's copytruncate between counting and reading: auth.log is copied
// to auth.log.1 and emptied, and a new line starts it again. The held file
// ends short of the size it was counted at, so what was read lacks the
// lines that moved: the read is thrown away and the log read again as it
// now lies, and every line is read once. Kept, the record ran to now
// without the hours copytruncate moved.
func TestLoginsAuthLogCopytruncateWhileReadingReadsAgain(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	stamp := func(at time.Time) string { return at.Format("2006-01-02T15:04:05.000000+00:00") }
	path := hostPathOf("/var/log/auth.log")
	moved := stamp(now.Add(-time.Hour)) + " web-1 sshd[8]: Failed password for moved from 203.0.113.9 port 2 ssh2"
	loginsWriteAuthLog(t, path+".1", []string{stamp(now.Add(-5*time.Hour)) + " web-1 sshd[7]: Failed password for older from 203.0.113.9 port 2 ssh2"}, now.Add(-4*time.Hour))
	loginsWriteAuthLog(t, path, []string{moved, moved, moved}, now)
	rotated := false
	prev := authLogCounted
	authLogCounted = func() {
		if rotated {
			return
		}
		rotated = true
		if err := os.Rename(path+".1", path+".2"); err != nil {
			t.Fatal(err)
		}
		body, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path+".1", body, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Truncate(path, 0); err != nil {
			t.Fatal(err)
		}
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
		if err != nil {
			t.Fatal(err)
		}
		f.WriteString(stamp(now) + " web-1 sshd[9]: Failed password for newest from 203.0.113.9 port 2 ssh2\n")
		f.Close()
	}
	t.Cleanup(func() { authLogCounted = prev })
	events, _, _, capped, err := readAuthLog(context.Background(), "/var/log/auth.log", now.Add(-48*time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	var users []string
	for _, ev := range events {
		users = append(users, ev.User)
	}
	if !rotated || capped || strings.Join(users, ",") != "older,moved,moved,moved,newest" {
		t.Fatalf("read %v (capped %v), want every line once as the log now lies", users, capped)
	}
	// The fold itself says the file was cut short under it.
	loginsWriteAuthLog(t, path, []string{moved, moved}, now)
	files := []string{path}
	parts, _, _, _ := planAuthLog(files, now.Add(-48*time.Hour), authLogMaxBytes)
	defer closeAuthLogParts(parts)
	if err := os.Truncate(path, 10); err != nil {
		t.Fatal(err)
	}
	if _, _, _, late, torn, _ := foldAuthLog(context.Background(), parts, now.Add(-48*time.Hour), time.Time{}); late || !torn {
		t.Fatalf("late %v torn %v, want torn", late, torn)
	}
}

// btmp is opened as the auth log is, only as a regular file: /var/log is
// writable by the syslog daemon's group, and a pipe left at btmp held every
// read of the Logins page (its open waits for a writer), and a link was
// followed by root wherever it led, a device included. A file with two
// names in one listing, as a rotation leaves it, is counted once.
func TestLoginsBtmpOpensOnlyARegularFileOnce(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	now := time.Now().UTC()
	path := hostPathOf("/var/log/btmp")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(path, 0o600); err != nil {
		t.Fatal(err)
	}
	writer := make(chan *os.File, 1)
	go func() {
		if w, err := os.OpenFile(path, os.O_WRONLY, 0); err == nil {
			writer <- w
		}
	}()
	time.Sleep(50 * time.Millisecond)
	done := make(chan bool, 1)
	go func() {
		_, _, _, ok := readBtmp(now.Add(-time.Hour), func(utmpRecord) {})
		done <- ok
	}()
	select {
	case ok := <-done:
		if ok {
			t.Fatal("a pipe was read as btmp")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the read waited on a pipe at btmp")
	}
	select {
	case w := <-writer:
		w.Close()
		t.Fatal("the pipe was opened for reading")
	case <-time.After(100 * time.Millisecond):
	}
	if r, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0); err == nil {
		if w := <-writer; w != nil {
			w.Close()
		}
		r.Close()
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	var records bytes.Buffer
	records.Write(utmpBytes("root", "203.0.113.9", now.Add(-30*time.Minute)))
	records.Write(utmpBytes("admin", "203.0.113.9", now.Add(-10*time.Minute)))
	elsewhere := filepath.Join(t.TempDir(), "records")
	if err := os.WriteFile(elsewhere, records.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, path); err != nil {
		t.Fatal(err)
	}
	if _, _, _, ok := readBtmp(now.Add(-time.Hour), func(utmpRecord) {}); ok {
		t.Fatal("btmp was read through a link")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, records.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(path, path+".1"); err != nil {
		t.Fatal(err)
	}
	count := 0
	if _, _, _, ok := readBtmp(now.Add(-time.Hour), func(utmpRecord) { count++ }); !ok || count != 2 {
		t.Fatalf("ok %v, %d records counted of 2", ok, count)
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
	_, _, _, err := readBtmpWindow(loginsShortReader{file.Bytes()}, int64(file.Len()), now.Add(-24*time.Hour), func(utmpRecord) bool { count++; return true })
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

// A fault in the shared read answers every request waiting on it with an
// error, rather than leaving them on a read that died, and the next request
// starts a read of its own.
func TestLoginsSharedReadFaultAnswersItsWaiters(t *testing.T) {
	stubHost(t, func([]string) ([]byte, error) { return nil, errors.New("no journal") }, nil)
	entered := make(chan struct{}, 4)
	release := make(chan struct{})
	runJournal = func(context.Context, ...string) ([]byte, error) {
		entered <- struct{}{}
		<-release
		panic("a line the reader did not expect")
	}
	since := time.Now().Add(-time.Hour)
	answers := make(chan error, 2)
	for range 2 {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_, err := sshdEvents(ctx, since)
			answers <- err
		}()
	}
	<-entered
	time.Sleep(50 * time.Millisecond)
	close(release)
	for range 2 {
		err := <-answers
		if err == nil || errors.Is(err, context.DeadlineExceeded) || !strings.Contains(err.Error(), "fault in the dashboard") {
			t.Fatalf("a request waiting on the read that faulted got %v", err)
		}
	}
	faulted := false
	for _, task := range safego.Faulted() {
		faulted = faulted || task.Name == "sshd login read"
	}
	if !faulted {
		t.Fatal("the read's fault was not remembered")
	}
	runJournal = func(context.Context, ...string) ([]byte, error) { return nil, errors.New("no journal") }
	var unavailable *RecordUnavailable
	if _, err := sshdEvents(context.Background(), since); !errors.As(err, &unavailable) {
		t.Fatalf("the request after the fault got %v, want a read of its own", err)
	}
}
