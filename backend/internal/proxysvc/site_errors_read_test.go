package proxysvc

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A log is opened as confineLog resolved it: a link put in its place is
// refused rather than followed, wherever it points.
func TestTailReadRefusesALinkInPlaceOfTheLog(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "elsewhere.log")
	if err := os.WriteFile(target, []byte("secret\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "error.log")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	lines, _, _, _, err := tailRead(link, 1<<20)
	if err == nil || len(lines) > 0 {
		t.Fatalf("read a link: lines %q, err %v", lines, err)
	}
}

// A FIFO under the log root would hold the read open until something wrote
// to it; it is refused at once.
func TestTailReadRefusesAFifo(t *testing.T) {
	fifo := filepath.Join(t.TempDir(), "error.log")
	if err := syscall.Mkfifo(fifo, 0o644); err != nil {
		t.Skipf("no FIFO here: %v", err)
	}
	done := make(chan error, 1)
	go func() {
		_, _, _, _, err := tailRead(fifo, 1<<20)
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, errNotALogFile) {
			t.Fatalf("err = %v, want errNotALogFile", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the read of a FIFO did not return")
	}
}

// tailRead says how many bytes it read, at most the limit.
func TestTailReadCountsWhatItRead(t *testing.T) {
	path := filepath.Join(t.TempDir(), "error.log")
	if err := os.WriteFile(path, []byte(strings.Repeat("x\n", 100)), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, _, n, err := tailRead(path, 50); err != nil || n != 50 {
		t.Fatalf("n = %d, err = %v", n, err)
	}
	if _, start, _, n, err := tailRead(path, 1<<20); err != nil || n != 200 || !start {
		t.Fatalf("n = %d, start %v, err = %v", n, start, err)
	}
}

// Parsing and grouping are linear in what was read, however a line is made:
// a megabyte-long URI, a message of nothing but quotes and digits, the
// request context repeated, and many distinct long lines. A whole 8 MB tail
// of them is read and grouped in under a fifth of a second (a second under the
// race detector on a loaded runner), and no pattern is longer than its bound,
// so neither is the answer. The five seconds allowed are as other linear-time
// checks here allow: a quadratic pass over the megabyte line takes minutes.
func TestErrorLinesAreGroupedInLinearTimeAndBounded(t *testing.T) {
	h := newErrorLogHost(t)
	at := nginxAt(time.Minute)
	lines := []string{
		at + ` [error] 1234#1234: *1 open() "/srv/` + strings.Repeat("a", 1<<20) + `" failed (2: No such file or directory), client: 203.0.113.9, server: a.test, request: "GET / HTTP/1.1", host: "a.test"`,
		at + ` [error] 1234#1234: *2 ` + strings.Repeat(`"1"2`, 1<<18),
		at + ` [error] 1234#1234: *3 x` + strings.Repeat(`, client: , server: , upstream: "`, 1<<15),
		at + ` [error] 1234#1234: *4 ` + strings.Repeat(`"`, 1<<20),
	}
	for i := 0; i < 2000; i++ {
		lines = append(lines, at+` [warn] 1234#1234: *5 kind `+letters(i)+` `+strings.Repeat("b", 2000))
	}
	h.log(t, "error.log", lines...)

	started := time.Now()
	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	took := time.Since(started)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("grouped in %v", took)
	if took > 5*time.Second {
		t.Fatalf("grouping %d lines took %v", len(lines), took)
	}
	if report.Lines != len(lines) {
		t.Fatalf("counted %d of %d lines", report.Lines, len(lines))
	}
	for _, g := range report.Groups {
		if len(g.Pattern) > patternLength+len("…") || len(g.Sample) > 600+len("…") {
			t.Fatalf("a group of %d bytes of pattern and %d of sample", len(g.Pattern), len(g.Sample))
		}
	}
}
