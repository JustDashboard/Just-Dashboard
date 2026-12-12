package netsec

import (
	"os"
	"path/filepath"
	"strings"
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

// A file the kernel makes up as it is read is never read, though it calls
// itself regular: /proc/kmsg with messages waiting answers at once, and the
// read takes them from rsyslog. /proc/self/status, which takes nothing, stands
// in for it. A key file linked to one holds no key, as a FIFO does, while a
// key file linked to an ordinary file still reads whole, past one chunk.
func TestAKernelMadeFileIsNeverRead(t *testing.T) {
	if _, err := os.Stat("/proc/self/status"); err != nil {
		t.Skipf("no /proc here: %v", err)
	}
	if _, err := readRegularWithoutWaiting("/proc/self/status", 0, osReleaseCap); err != errNotRegular {
		t.Fatalf("read /proc/self/status: %v, want errNotRegular", err)
	}
	if _, err := os.Stat("/sys/class/net/lo/uevent"); err == nil {
		if _, err := readRegularWithoutWaiting("/sys/class/net/lo/uevent", 0, osReleaseCap); err != errNotRegular {
			t.Fatalf("read a sysfs file: %v, want errNotRegular", err)
		}
	}

	key, _ := edKey(t, "deploy")
	home := t.TempDir()
	// Past the reader's 4096-byte chunk, so a whole file takes several reads.
	body := strings.Repeat("# padding line for a long file\n", 300) + key + "\n"
	if err := os.WriteFile(filepath.Join(home, "keys"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	links := map[string]string{
		"relative":  "keys",
		"absolute":  filepath.Join(home, "keys"),
		"kmsg-like": "/proc/self/status",
	}
	for name, target := range links {
		if err := os.Symlink(target, filepath.Join(home, name)); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"relative", "absolute"} {
		got, err := readAuthorizedKeys(filepath.Join(home, name), name)
		if err != nil || len(got) != 1 {
			t.Fatalf("%s link: %d keys, %v; want the one key", name, len(got), err)
		}
	}
	if got, err := readAuthorizedKeys(filepath.Join(home, "kmsg-like"), "kmsg-like"); err != nil || len(got) != 0 {
		t.Fatalf("a key file linked into /proc: %d keys, %v; want none and no error", len(got), err)
	}
}
