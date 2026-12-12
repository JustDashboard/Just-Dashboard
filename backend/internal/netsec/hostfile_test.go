package netsec

import (
	"errors"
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
	if _, _, err := openRegularNoWait(fifo, true); !errors.Is(err, errHostNotRegular) {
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
	if _, _, err := openRegularNoWait(dir, true); !errors.Is(err, errHostNotRegular) {
		t.Fatalf("a directory: %v", err)
	}
	if _, err := os.Stat("/dev/null"); err == nil {
		if _, _, err := openRegularNoWait("/dev/null", true); !errors.Is(err, errHostNotRegular) {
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
