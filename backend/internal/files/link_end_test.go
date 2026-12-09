package files

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// A link's target is only its first step. The Storage tab holds the file
// manager inside a container's mount and refuses a link that leads out of
// it; read from the target alone, a link to a link that leads out passed as
// one that stays in, and the server followed it out.
func TestALinkSaysWhereItEndsAfterEveryLink(t *testing.T) {
	mount := t.TempDir()
	elsewhere := t.TempDir()
	if err := os.Mkdir(filepath.Join(mount, "releases"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(elsewhere, "secret"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	links := map[string]string{
		"out":     filepath.Join(elsewhere, "secret"),
		"hop":     "out",
		"current": "releases",
		"also":    "current",
		"gone":    "nowhere",
	}
	for name, target := range links {
		if err := os.Symlink(target, filepath.Join(mount, name)); err != nil {
			t.Fatal(err)
		}
	}
	listing, err := New([]string{mount, elsewhere}).List(mount, false)
	if err != nil {
		t.Fatal(err)
	}
	ends := map[string]Entry{}
	for _, entry := range listing.Entries {
		ends[entry.Name] = entry
	}
	want := map[string]string{
		"hop":  filepath.Join(elsewhere, "secret"),
		"also": filepath.Join(mount, "releases"),
	}
	for name, end := range want {
		if got := ends[name]; got.LinkTarget != links[name] || got.LinkEnd != end {
			t.Errorf("%s: target %q, end %q; want target %q, end %q", name, got.LinkTarget, got.LinkEnd, links[name], end)
		}
	}
	if gone := ends["gone"]; !gone.LinkBroken || gone.LinkEnd != "" {
		t.Errorf("a broken link has no end: %+v", gone)
	}
	if plain := ends["releases"]; plain.LinkEnd != "" {
		t.Errorf("a folder is no link and has no end: %+v", plain)
	}

	// Past the roots the end is not said: nothing here would open it there.
	inside, err := New([]string{mount}).Stat(filepath.Join(mount, "hop"))
	if err != nil {
		t.Fatal(err)
	}
	if inside.LinkEnd != "" {
		t.Errorf("an end outside the roots is left out, got %q", inside.LinkEnd)
	}
}

// The editor reads a whole file. A device never ends and a pipe nobody writes
// to never starts, so a container's bind of /dev/urandom, opened from its
// Storage tab, read until the dashboard ran out of memory.
func TestReadAndPreviewRefuseWhatIsNotAFile(t *testing.T) {
	root := t.TempDir()
	pipe := filepath.Join(root, "pipe")
	if err := syscall.Mkfifo(pipe, 0o600); err != nil {
		t.Fatal(err)
	}
	s := New([]string{root, "/dev"})
	if _, err := s.Read(pipe); !errors.Is(err, ErrNotRegular) {
		t.Errorf("Read(pipe) error = %v, want ErrNotRegular", err)
	}
	if _, err := s.Read("/dev/zero"); !errors.Is(err, ErrNotRegular) {
		t.Errorf("Read(/dev/zero) error = %v, want ErrNotRegular", err)
	}

	done := make(chan *Preview, 1)
	go func() {
		p, err := s.Preview(pipe)
		if err != nil {
			t.Errorf("Preview(pipe): %v", err)
		}
		done <- p
	}()
	select {
	case p := <-done:
		if p != nil && (p.Kind != KindBinary || p.Text != "") {
			t.Errorf("a pipe previews as binary with no head, got %+v", p)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Preview of a pipe waited for a writer")
	}

	// A download, a picture's bytes and a thumbnail open through Open.
	opened := make(chan error, 2)
	go func() {
		for _, path := range []string{pipe, "/dev/zero"} {
			f, _, err := s.Open(path)
			if f != nil {
				f.Close()
			}
			opened <- err
		}
	}()
	for range 2 {
		select {
		case err := <-opened:
			if !errors.Is(err, ErrNotRegular) {
				t.Errorf("Open error = %v, want ErrNotRegular", err)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("Open of a pipe waited for a writer")
		}
	}
	// A plain file and a folder still open.
	plain := filepath.Join(root, "plain.txt")
	if err := os.WriteFile(plain, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{plain, root} {
		f, _, err := s.Open(path)
		if err != nil {
			t.Errorf("Open(%s): %v", path, err)
			continue
		}
		f.Close()
	}
}
