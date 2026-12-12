package netsec

import (
	"syscall"
	"testing"
	"time"
)

// A file that would make the read wait gives up at once. /proc/kmsg calls
// itself regular and, opened O_NONBLOCK, answers EAGAIN while the kernel is
// quiet; an *os.File waits that out on Go's poller rather than returning it.
// An account can link its authorized_keys to it, and a hostile root its
// os-release. Reading kmsg here would take the host's kernel messages, so an
// empty pipe, which answers the same, stands in for it.
func TestAReadThatWouldWaitGivesUpAtOnce(t *testing.T) {
	var p [2]int
	if err := syscall.Pipe2(p[:], syscall.O_NONBLOCK|syscall.O_CLOEXEC); err != nil {
		t.Skipf("no pipe here: %v", err)
	}
	defer syscall.Close(p[1])
	defer syscall.Close(p[0])
	done := make(chan error, 1)
	go func() {
		_, err := readWithoutWaiting(p[0], osReleaseCap)
		done <- err
	}()
	select {
	case err := <-done:
		if err != syscall.EAGAIN {
			t.Fatalf("got %v, want EAGAIN", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the read waited on a file with nothing to read")
	}
	// What is there is read, up to the cap and no further.
	if _, err := syscall.Write(p[1], []byte("ID=debian\nID=wrong\n")); err != nil {
		t.Fatal(err)
	}
	if b, err := readWithoutWaiting(p[0], int64(len("ID=debian\n"))); err != nil || string(b) != "ID=debian\n" {
		t.Fatalf("read %q, %v", b, err)
	}
}
