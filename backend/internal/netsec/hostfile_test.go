package netsec

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A pipe with a writer waiting on it is never opened for reading: the
// writer's open would have returned, which is what opening a device's driver
// is too. A link is refused where links are not followed, a directory and a
// device always, and a file is read only up to its bound.
func TestEngineReadsOpenOnlyARegularFile(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "piped")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	opened := make(chan *os.File, 1)
	go func() {
		w, err := os.OpenFile(fifo, os.O_WRONLY, 0)
		if err == nil {
			opened <- w
		}
	}()
	time.Sleep(50 * time.Millisecond)
	if _, _, err := openRegularNoWait(fifo, true); !errors.Is(err, errNotRegular) {
		t.Fatalf("a pipe: %v", err)
	}
	prev := hostRoots
	hostRoots = []string{dir}
	t.Cleanup(func() { hostRoots = prev })
	if _, err := readEnvFile("/piped"); err == nil {
		t.Fatal("a pipe was read as an environment file")
	}
	select {
	case w := <-opened:
		w.Close()
		t.Fatal("the pipe was opened for reading: its writer's open returned")
	case <-time.After(200 * time.Millisecond):
	}
	// Let the writer go.
	if r, err := os.OpenFile(fifo, os.O_RDONLY|syscall.O_NONBLOCK, 0); err == nil {
		if w := <-opened; w != nil {
			w.Close()
		}
		r.Close()
	}

	file := filepath.Join(dir, "file")
	if err := os.WriteFile(file, []byte("A=1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(file, link); err != nil {
		t.Fatal(err)
	}
	if _, _, err := openRegularNoWait(link, false); err == nil {
		t.Fatal("a link was followed where links are not")
	}
	if b, err := readRegular(link, true, 64); err != nil || string(b) != "A=1\n" {
		t.Fatalf("a link followed: %q %v", b, err)
	}
	if _, _, err := openRegularNoWait(dir, true); !errors.Is(err, errNotRegular) {
		t.Fatalf("a directory: %v", err)
	}
	if _, err := os.Stat("/dev/null"); err == nil {
		if _, _, err := openRegularNoWait("/dev/null", true); !errors.Is(err, errNotRegular) {
			t.Fatalf("a device: %v", err)
		}
	}
	if _, err := readRegular(file, true, 3); err == nil || !strings.Contains(err.Error(), "larger") {
		t.Fatalf("a file past its bound: %v", err)
	}
	if _, _, err := openRegularNoWait(filepath.Join(dir, "missing"), true); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a missing file: %v", err)
	}
}

// A host link that leads nowhere on the host is not there, even where the
// same path is a file in this process's own filesystem: before, the read
// fell back to opening the path here, and followed the link into the
// dashboard's own files.
func TestSuricataEnvFileNeverThroughThisProcesssLinks(t *testing.T) {
	dir := t.TempDir()
	own := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(own, []byte("TOKEN=the dashboard's own\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "etc/default"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(own, filepath.Join(dir, "etc/default/suricata")); err != nil {
		t.Fatal(err)
	}
	prev := hostRoots
	hostRoots = []string{dir}
	t.Cleanup(func() { hostRoots = prev })
	if body, err := readEnvFile("/etc/default/suricata"); err == nil {
		t.Fatalf("read %q through a link that leads nowhere on the host", body)
	}
	if _, _, err := countRuleFile("/etc/default/suricata"); err == nil {
		t.Fatal("a rule file was counted through a link that leads nowhere on the host")
	}
}

// A regular file on a filesystem the kernel makes up as it is read is not
// opened: /proc/kmsg calls itself regular, a read takes the host's kernel
// messages from its syslog daemon and waits when there are none, and the
// host's root is mounted with its /proc under it. FUSE is refused too, its
// open waiting on its daemon. And where /proc/self/fd cannot be opened the
// file is not read at all: opening the path again by name would open what
// had been put there since, a device among them.
func TestEngineReadsRefuseKernelFilesAndNeverReopenByName(t *testing.T) {
	if _, _, err := openRegularNoWait("/proc/self/status", true); err == nil {
		t.Fatal("a file of /proc was opened")
	}
	dir := t.TempDir()
	plain := filepath.Join(dir, "plain")
	if err := os.WriteFile(plain, []byte("A=1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if f, _, err := openRegularNoWait(plain, false); err != nil {
		t.Fatalf("a plain file: %v", err)
	} else {
		f.Close()
	}
	prevMagic := statfsMagic
	statfsMagic = func(int) (int64, error) { return fuseSuperMagic, nil }
	_, _, err := openRegularNoWait(plain, false)
	statfsMagic = prevMagic
	if err == nil {
		t.Fatal("a file on FUSE was opened")
	}
	prevDir := selfFDDir
	selfFDDir = filepath.Join(dir, "no-proc") + "/"
	_, _, err = openRegularNoWait(plain, false)
	selfFDDir = prevDir
	if err == nil {
		t.Fatal("opened by name again where /proc/self/fd was not there")
	}
}

// The host's root is tried before this process's own: the container mounts
// the host's /etc at /etc, so a host link there to /usr/share/... resolved
// under the own root led into the container's /usr, and where the container
// had that path its file was read and not the host's.
func TestEngineReadsResolveOnTheHostBeforeThisProcess(t *testing.T) {
	own := t.TempDir()
	host := t.TempDir()
	link, target := own+"/etc/suricata.env", own+"/usr/share/suricata.env"
	for _, root := range []string{"", host} {
		if err := os.MkdirAll(root+filepath.Dir(link), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(root+filepath.Dir(target), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, root+link); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(target, []byte("WHOSE=the container's\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(host+target, []byte("WHOSE=the host's\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	prev := hostRoots
	hostRoots = []string{"", host}
	t.Cleanup(func() { hostRoots = prev })
	if body, err := readEnvFile(link); err != nil || body != "WHOSE=the host's\n" {
		t.Fatalf("read %q, %v", body, err)
	}
	if _, open, ok := hostResolved(link); !ok || open != host+target {
		t.Fatalf("resolved to %q", open)
	}
	// With no host root there, the own root is the host's.
	hostRoots = []string{"", filepath.Join(host, "absent")}
	if body, err := readEnvFile(link); err != nil || body != "WHOSE=the container's\n" {
		t.Fatalf("without a host root: %q, %v", body, err)
	}
}

// A level of a resolved path swapped for a link after it was resolved is not
// followed: Ubuntu's /var/log is the syslog account's group's, and on the
// RHEL family /etc/suricata and /var/lib/suricata are the suricata
// account's, so an account other than root can rename a directory and put a
// link in its place between the resolve and the open. Opened by name, the
// link was followed in this process's own filesystem.
func TestEngineReadsNeverFollowALevelSwappedAfterResolving(t *testing.T) {
	host := t.TempDir()
	elsewhere := t.TempDir()
	for _, d := range []string{host + "/var/lib/suricata/rules", elsewhere + "/rules"} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(host+"/var/lib/suricata/rules/suricata.rules", []byte("the host's\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(elsewhere+"/rules/suricata.rules", []byte("somewhere else\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	prev := hostRoots
	hostRoots = []string{host}
	t.Cleanup(func() { hostRoots = prev })
	onHost, open, err := resolveHostOpen("/var/lib/suricata/rules/suricata.rules")
	if err != nil {
		t.Fatal(err)
	}
	f, _, err := openHostResolved(onHost, open)
	if err != nil {
		t.Fatalf("as resolved: %v", err)
	}
	f.Close()
	// The rules directory is swapped for a link, as its owner can.
	if err := os.Rename(host+"/var/lib/suricata/rules", host+"/var/lib/suricata/old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere+"/rules", host+"/var/lib/suricata/rules"); err != nil {
		t.Fatal(err)
	}
	if f, _, err := openHostResolved(onHost, open); err == nil {
		b, _ := io.ReadAll(f)
		f.Close()
		t.Fatalf("read %q through a level swapped for a link", b)
	}
	if _, err := findRule(resolvedFile{onHost: onHost, open: open}, 1, []byte("1")); err == nil {
		t.Fatal("a rule file was read through a level swapped for a link")
	}
	// A level that leads to /dev, the device named by the last level: the
	// device is reached only with O_PATH, never opened, by either opener,
	// and also where /proc/self/fd is not there.
	if _, err := os.Stat("/dev/null"); err == nil {
		devs := filepath.Join(host, "devs")
		if err := os.Symlink("/dev", devs); err != nil {
			t.Fatal(err)
		}
		if _, _, err := openRegularNoWait(devs+"/null", false); !errors.Is(err, errNotRegular) {
			t.Fatalf("a device behind a level that is a link: %v", err)
		}
		if _, _, err := openHostResolved("/devs/null", devs+"/null"); err == nil {
			t.Fatal("a level that is a link was followed to a device")
		}
		prevDir := selfFDDir
		selfFDDir = filepath.Join(host, "no-proc") + "/"
		_, _, err := openRegularNoWait(devs+"/null", false)
		selfFDDir = prevDir
		if !errors.Is(err, errNotRegular) {
			t.Fatalf("a device without /proc/self/fd: %v", err)
		}
	}
	// A path that does not end where it says is not opened either.
	if _, _, err := openHostResolved("/var/lib/suricata/old/suricata.rules", open); err == nil {
		t.Fatal("opened a path whose host name does not match it")
	}
	// Resolved again, the link is followed as the host follows it, and on
	// the host it leads nowhere.
	if b, err := readHostFile("/var/lib/suricata/rules/suricata.rules", 64); err == nil {
		t.Fatalf("resolved again: read %q", b)
	}
}

// Where the host's root is there, this process's own is not tried: a host
// link that leads nowhere on the host was resolved under the own root next,
// in the container's filesystem, and the container's file was read.
func TestEngineReadsTryTheOwnRootOnlyWithoutTheHosts(t *testing.T) {
	own := t.TempDir()
	host := t.TempDir()
	link, target := own+"/etc/suricata.env", own+"/usr/share/suricata.env"
	for _, root := range []string{"", host} {
		if err := os.MkdirAll(root+filepath.Dir(link), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, root+link); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("WHOSE=the container's\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	prev := hostRoots
	hostRoots = []string{"", host}
	t.Cleanup(func() { hostRoots = prev })
	if body, err := readEnvFile(link); err == nil {
		t.Fatalf("read %q: a link that leads nowhere on the host led into the container", body)
	}
	if _, _, ok := hostResolved(link); ok {
		t.Fatal("resolved under the own root while the host's is there")
	}
}

// readRegular reads a regular file at a path of this process's (openRegularNoWait)
// of at most max bytes.
func readRegular(path string, follow bool, max int64) ([]byte, error) {
	f, _, err := openRegularNoWait(path, follow)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return readAtMost(f, path, max)
}
