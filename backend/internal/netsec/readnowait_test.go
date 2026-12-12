package netsec

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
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

// readerOpenWatch reports whether the file at p has been opened since the
// last call, by inotify, which sees every real open and none by O_PATH. It
// skips the test where inotify is missing or reports no open at all.
func readerOpenWatch(t *testing.T, p string) func() bool {
	t.Helper()
	in, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		t.Skipf("no inotify here: %v", err)
	}
	t.Cleanup(func() { unix.Close(in) })
	if _, err := unix.InotifyAddWatch(in, p, unix.IN_OPEN); err != nil {
		t.Fatal(err)
	}
	opened := func() bool {
		buf := make([]byte, 4096)
		n, _ := unix.Read(in, buf)
		return n > 0
	}
	// The watch does see a real open, so its silence later means something.
	if fd, err := unix.Open(p, unix.O_RDONLY|unix.O_NONBLOCK|unix.O_CLOEXEC, 0); err == nil {
		unix.Close(fd)
	}
	if !opened() {
		t.Skip("inotify reports no open here")
	}
	return opened
}

// The dashboard reads key files as root, where sshd reads them as the
// account. A key file linked to a device must never be opened: opening
// /dev/watchdog arms the hardware watchdog, which reboots the machine when it
// is closed unwritten. A FIFO stands in for the device, watched with inotify;
// a link to a regular file is still followed and read, as sshd follows it.
func TestAKeyFileLinkedToADeviceIsNeverOpened(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "device")
	if err := syscall.Mkfifo(fifo, 0o644); err != nil {
		t.Skipf("no FIFOs here: %v", err)
	}
	opened := readerOpenWatch(t, fifo)
	link := filepath.Join(dir, "authorized_keys")
	if err := os.Symlink(fifo, link); err != nil {
		t.Fatal(err)
	}
	keys, err := readAuthorizedKeys(link, "/home/mallory/.ssh/authorized_keys")
	if err != nil || len(keys) != 0 {
		t.Fatalf("keys=%v err=%v", keys, err)
	}
	if opened() {
		t.Fatal("the device behind the link was opened")
	}
	// os-release's reader, which follows no link, refuses the FIFO unopened too.
	if _, err := readRegularWithoutWaiting(fifo, syscall.O_NOFOLLOW, osReleaseCap); err != errNotRegular {
		t.Fatalf("os-release's read of a FIFO: %v, want errNotRegular", err)
	}
	if opened() {
		t.Fatal("os-release's reader opened the FIFO")
	}

	line, _ := edKey(t, "deploy")
	real := filepath.Join(dir, "real_keys")
	if err := os.WriteFile(real, []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, filepath.Join(dir, "linked")); err != nil {
		t.Fatal(err)
	}
	if keys, err := readAuthorizedKeys(filepath.Join(dir, "linked"), "/x"); err != nil || len(keys) != 1 {
		t.Fatalf("a link to a regular key file: keys=%v err=%v", keys, err)
	}
	if keys, err := readAuthorizedKeys(filepath.Join(dir, "missing"), "/x"); err != nil || keys != nil {
		t.Fatalf("a missing key file: keys=%v err=%v", keys, err)
	}
	// With O_NOFOLLOW, a link is judged as the link, which is not regular.
	if _, err := readRegularWithoutWaiting(filepath.Join(dir, "linked"), syscall.O_NOFOLLOW, osReleaseCap); err != errNotRegular {
		t.Fatalf("a link read with O_NOFOLLOW: %v, want errNotRegular", err)
	}
}

// A file on FUSE is refused before it is opened: its open and every read
// wait on the FUSE daemon, and O_NONBLOCK does not change that for a regular
// file. This machine cannot mount FUSE in a test, so the filesystem's type is
// swapped for FUSE's on an ordinary file, which inotify then shows unopened.
func TestAFileOnFUSEIsRefusedBeforeItIsOpened(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "authorized_keys")
	line, _ := edKey(t, "deploy")
	if err := os.WriteFile(file, []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	opened := readerOpenWatch(t, file)
	old := statfsMagic
	t.Cleanup(func() { statfsMagic = old })
	statfsMagic = func(int) (int64, error) { return fuseSuperMagic, nil }
	if keys, err := readAuthorizedKeys(file, "/x"); err != nil || len(keys) != 0 {
		t.Fatalf("a key file on FUSE: keys=%v err=%v; want none and no error", keys, err)
	}
	if opened() {
		t.Fatal("the file on FUSE was opened")
	}
	statfsMagic = old
	if keys, err := readAuthorizedKeys(file, "/x"); err != nil || len(keys) != 1 {
		t.Fatalf("the same file on an ordinary filesystem: keys=%v err=%v", keys, err)
	}
	if !opened() {
		t.Fatal("an ordinary key file was read without an open the watch saw")
	}
	for _, magic := range []int64{0x9fa0, 0x6e736673, 0x67596969, fuseSuperMagic} {
		if !refusedFS(magic) {
			t.Fatalf("filesystem %#x is read", magic)
		}
	}
	for _, magic := range []int64{0xef53, 0x01021994, 0x9123683e, 0x58465342, 0x794c7630} {
		if refusedFS(magic) {
			t.Fatalf("ordinary filesystem %#x is refused", magic)
		}
	}
}

// The key files' reader and the engines' opener judge a file by the same
// checks (openJudged), so the two cannot drift apart: each refuses a FIFO, a
// directory, a file of /proc, a file on FUSE, and a file /proc/self/fd cannot
// reopen, and each reads a plain file.
func TestTheKeyReaderAndTheEngineOpenerJudgeAlike(t *testing.T) {
	dir := t.TempDir()
	plain := filepath.Join(dir, "plain")
	if err := os.WriteFile(plain, []byte("ok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	fifo := filepath.Join(dir, "fifo")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skipf("no FIFOs here: %v", err)
	}
	keyReader := func(p string) error { _, err := readRegularWithoutWaiting(p, 0, osReleaseCap); return err }
	engineOpener := func(p string) error {
		f, _, err := openRegularNoWait(p, true)
		if err == nil {
			f.Close()
		}
		return err
	}
	for name, read := range map[string]func(string) error{"key reader": keyReader, "engine opener": engineOpener} {
		for _, p := range []string{fifo, dir, "/proc/self/status"} {
			if err := read(p); !errors.Is(err, errNotRegular) {
				t.Errorf("%s read %s: %v, want errNotRegular", name, p, err)
			}
		}
		if err := read(plain); err != nil {
			t.Errorf("%s refused a plain file: %v", name, err)
		}
		prevMagic := statfsMagic
		statfsMagic = func(int) (int64, error) { return fuseSuperMagic, nil }
		err := read(plain)
		statfsMagic = prevMagic
		if !errors.Is(err, errNotRegular) {
			t.Errorf("%s read a file on FUSE: %v", name, err)
		}
		prevDir := selfFDDir
		selfFDDir = filepath.Join(dir, "no-proc") + "/"
		err = read(plain)
		selfFDDir = prevDir
		if err == nil {
			t.Errorf("%s read a file without /proc/self/fd, so by name", name)
		}
	}
}

// openerFinishesInTestTime fails the test when read has not returned within
// five seconds, as an open of a pipe with no writer never does, and then
// opens fifo for writing so the stuck open returns.
func openerFinishesInTestTime(t *testing.T, fifo string, read func()) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		read()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Errorf("the read of %s did not return: a pipe was opened", fifo)
		if fd, err := syscall.Open(fifo, syscall.O_WRONLY|syscall.O_NONBLOCK, 0); err == nil {
			syscall.Close(fd)
		}
		<-done
	}
}
