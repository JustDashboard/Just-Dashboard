package files

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image"
	"image/png"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// returnsSoon runs fn and fails the test when it has not returned within a
// few seconds: a pipe nobody writes to holds its open for good, and a device
// read as a file never ends.
func returnsSoon(t *testing.T, what string, fn func()) bool {
	t.Helper()
	done := make(chan struct{})
	go func() {
		defer close(done)
		fn()
	}()
	select {
	case <-done:
		return true
	case <-time.After(5 * time.Second):
		t.Errorf("%s did not return: it waited on a pipe or read a device without end", what)
		return false
	}
}

func mkfifo(t *testing.T, path string) {
	t.Helper()
	if err := syscall.Mkfifo(path, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { releasePipe(path) })
}

// releasePipe opens path from both ends without waiting, which lets go of an
// open a failed test left waiting on it.
func releasePipe(path string) {
	if f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0); err == nil {
		f.Close()
	}
	if f, err := os.OpenFile(path, os.O_WRONLY|syscall.O_NONBLOCK, 0); err == nil {
		f.Close()
	}
}

// Read and Open are not the only routes that read what a client names. A pipe
// nobody writes to and a device answer every one of them at once.
func TestNoRouteWaitsOnAPipeOrReadsADevice(t *testing.T) {
	root, other := t.TempDir(), t.TempDir()
	pipe := filepath.Join(root, "pipe")
	tarPipe, zipPipe := filepath.Join(root, "backup.tar"), filepath.Join(root, "backup.zip")
	for _, path := range []string{pipe, tarPipe, zipPipe} {
		mkfifo(t, path)
	}
	s := New([]string{root, other, "/dev"})
	ctx := context.Background()

	var err error
	for _, path := range []string{pipe, "/dev/zero"} {
		if returnsSoon(t, "Checksum of "+path, func() { _, err = s.Checksum(ctx, path, "sha256") }) && !errors.Is(err, ErrNotRegular) {
			t.Errorf("Checksum(%s) error = %v, want ErrNotRegular", path, err)
		}
	}
	// Extraction holds a lock every other extraction waits on.
	for _, archive := range []string{tarPipe, zipPipe} {
		if returnsSoon(t, "Extract of "+archive, func() { _, err = s.Extract(ctx, archive, filepath.Join(root, "out")) }) && !errors.Is(err, ErrNotRegular) {
			t.Errorf("Extract(%s) error = %v, want ErrNotRegular", archive, err)
		}
	}

	// A folder's routes, given a pipe, answer at once: os.ReadDir opens with
	// O_DIRECTORY, so they never wait for a writer.
	if returnsSoon(t, "Fingerprint of a pipe", func() { _, err = s.Fingerprint(pipe, false) }) && err == nil {
		t.Error("Fingerprint of a pipe succeeded")
	}
	if returnsSoon(t, "List of a pipe", func() { _, err = s.List(pipe, false) }) && !errors.Is(err, ErrNotDir) {
		t.Errorf("List(pipe) error = %v, want ErrNotDir", err)
	}
	if returnsSoon(t, "ContextPaths of a pipe", func() { _, err = s.ContextPaths(pipe, false, nil, 10) }) && !errors.Is(err, ErrNotDir) {
		t.Errorf("ContextPaths(pipe) error = %v, want ErrNotDir", err)
	}
	returnsSoon(t, "Find under a pipe", func() { _, err = s.Find(ctx, FindOptions{Root: pipe, Query: "x"}) })
	returnsSoon(t, "Complete inside a pipe", func() { s.Complete(pipe+"/", 10) })

	// A copy, and a move between roots that copies, refuse a pipe outright.
	if returnsSoon(t, "Copy of a pipe", func() { err = s.Copy(pipe, filepath.Join(other, "pipe"), false) }) && err == nil {
		t.Error("Copy of a pipe succeeded")
	}
	if returnsSoon(t, "Move of a pipe between roots", func() { err = s.Move(pipe, filepath.Join(other, "moved"), false) }) && err == nil {
		t.Error("Move of a pipe between roots copied it")
	}

	// A save over a pipe replaces it no more than an upload does.
	if returnsSoon(t, "Write over a pipe", func() { err = s.Write(pipe, "x") }) && !errors.Is(err, ErrNotRegular) {
		t.Errorf("Write(pipe) error = %v, want ErrNotRegular", err)
	}
	if returnsSoon(t, "Upload over a pipe", func() { _, err = s.Upload(pipe, strings.NewReader("x"), true) }) && err == nil {
		t.Error("Upload over a pipe succeeded")
	}
	if info, statErr := os.Lstat(pipe); statErr != nil || info.Mode()&os.ModeNamedPipe == 0 {
		t.Errorf("the pipe was replaced: %v %v", info, statErr)
	}
}

// An archive of a folder holds a pipe or a device as the entry it is and
// reads nothing of it, and leaves out a socket, which tar cannot hold at all:
// one in the folder took the whole download down with it.
func TestArchiveOfAFolderWithSpecialFiles(t *testing.T) {
	root := t.TempDir()
	tree := filepath.Join(root, "tree")
	writeFile(t, filepath.Join(tree, "notes.txt"), "hello", 0o644)
	mkfifo(t, filepath.Join(tree, "pipe"))
	if err := os.Symlink("/dev/zero", filepath.Join(tree, "zero")); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("unix", filepath.Join(tree, "sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	s := New([]string{root})
	base, members, err := s.ResolveArchive(root, []string{tree})
	if err != nil {
		t.Fatal(err)
	}
	for _, format := range []ArchiveFormat{FormatTarGz, FormatZip} {
		var buf bytes.Buffer
		if !returnsSoon(t, "Compress as "+string(format), func() { err = s.Compress(&buf, base, members, format) }) {
			continue
		}
		if err != nil {
			t.Errorf("Compress as %s: %v", format, err)
			continue
		}
		got := archived(t, format, buf.Bytes())
		if got["tree/notes.txt"] != "hello" {
			t.Errorf("%s: notes.txt = %q, want hello (entries %v)", format, got["tree/notes.txt"], got)
		}
		if _, ok := got["tree/sock"]; ok {
			t.Errorf("%s: a socket was archived", format)
		}
		if body := got["tree/pipe"] + got["tree/zero"]; body != "" {
			t.Errorf("%s: a pipe or a link to a device was read: %q", format, body)
		}
	}
}

func archived(t *testing.T, format ArchiveFormat, b []byte) map[string]string {
	t.Helper()
	out := map[string]string{}
	if format == FormatZip {
		zr, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range zr.File {
			rc, err := f.Open()
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(rc)
			rc.Close()
			if err != nil {
				t.Fatal(err)
			}
			out[f.Name] = string(body)
		}
		return out
	}
	gz, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return out
		}
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(tr)
		if err != nil {
			t.Fatal(err)
		}
		out[hdr.Name] = string(body)
	}
}

// swapping exchanges a and b, atomically and over and over, until the
// returned stop is called (the test's cleanup calls it too).
func swapping(t *testing.T, a, b string) (stop func()) {
	t.Helper()
	done, stopped := make(chan struct{}), make(chan struct{})
	var failed error
	go func() {
		defer close(stopped)
		for {
			select {
			case <-done:
				return
			default:
			}
			if err := unix.Renameat2(unix.AT_FDCWD, a, unix.AT_FDCWD, b, unix.RENAME_EXCHANGE); err != nil {
				failed = err
				return
			}
		}
	}()
	var once sync.Once
	stop = func() {
		once.Do(func() {
			close(done)
			<-stopped
			if errors.Is(failed, unix.EINVAL) || errors.Is(failed, unix.ENOSYS) {
				t.Skip("this filesystem cannot exchange two names")
			}
			if failed != nil {
				t.Errorf("exchange %s and %s: %v", a, b, failed)
			}
		})
	}
	t.Cleanup(stop)
	return stop
}

// Every route that reads a file looks at it before it opens it. A pipe put in
// its place between the two is refused through what was opened, never
// waited on.
func TestNoRouteIsRacedOntoAPipe(t *testing.T) {
	root := t.TempDir()
	s := New([]string{root})
	ctx := context.Background()
	for _, name := range []string{"notes.txt", "notes.tar", "notes.zip"} {
		path := filepath.Join(root, name)
		pipe := filepath.Join(root, "swap-"+name)
		writeFile(t, path, "hello", 0o644)
		mkfifo(t, pipe)
		t.Cleanup(func() { releasePipe(path) })
		ops := []struct {
			name string
			fn   func()
		}{
			{"Read", func() { _, _ = s.Read(path) }},
			{"Checksum", func() { _, _ = s.Checksum(ctx, path, "sha256") }},
			{"Preview", func() { _, _ = s.Preview(path) }},
			{"Copy", func() { _ = s.Copy(path, filepath.Join(root, "copy-"+name), true) }},
			{"Compress as zip", func() { _ = s.Compress(io.Discard, root, []string{path}, FormatZip) }},
			{"Compress as tar.gz", func() { _ = s.Compress(io.Discard, root, []string{path}, FormatTarGz) }},
			{"Extract", func() { _, _ = s.Extract(ctx, path, filepath.Join(root, "out")) }},
		}
		for _, op := range ops {
			stop := swapping(t, path, pipe)
			returnsSoon(t, op.name+" of "+name+" with a pipe swapped in and out", func() {
				for until := time.Now().Add(300 * time.Millisecond); time.Now().Before(until); {
					op.fn()
				}
			})
			stop()
		}
	}
}

// An upload in pieces opens its staging file again for every piece and to
// cancel. A pipe put in its place, by anyone who can write the folder, was
// waited on with the upload's lock held, which held its listing too.
func TestAStagingFileSwappedForAPipeIsNotWaitedOn(t *testing.T) {
	root := t.TempDir()
	u := newTestUploads(t, root)
	session, err := u.Begin("alice", BeginUpload{Dir: root, Name: "big.bin", Size: 10, Key: "k"})
	if err != nil {
		t.Fatal(err)
	}
	found := stages(t, root)
	if len(found) != 1 {
		t.Fatalf("staging files %v", found)
	}
	if err := os.Remove(found[0]); err != nil {
		t.Fatal(err)
	}
	mkfifo(t, found[0])
	if returnsSoon(t, "a piece written to a pipe", func() {
		_, err = u.Put("alice", session.ID, 0, strings.NewReader("0123456789"))
	}) && err == nil {
		t.Error("a piece was written into a pipe")
	}
	returnsSoon(t, "the list of uploads", func() { u.List("alice") })
	if returnsSoon(t, "a cancel", func() { err = u.Cancel("alice", session.ID) }) && err != nil {
		t.Errorf("Cancel: %v", err)
	}
	if info, statErr := os.Lstat(found[0]); statErr != nil || info.Mode()&os.ModeNamedPipe == 0 {
		t.Errorf("a cancel removed a pipe it did not make: %v %v", info, statErr)
	}
}

// What the refusals leave alone: a file, a link to one and a link to that
// open and read as before, through a real connection with a range too (the
// response is sent from the descriptor opened without waiting); a folder and
// a link to one are folders; a broken link or a loop is no file.
func TestFilesFoldersAndLinksReadAsBefore(t *testing.T) {
	root := t.TempDir()
	// Past what net/http buffers before it hands the rest to the kernel.
	content := bytes.Repeat([]byte("0123456789abcdef"), 8192)
	if err := os.WriteFile(filepath.Join(root, "plain.txt"), content, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	links := map[string]string{
		"to-file": "plain.txt", "to-link": "to-file", "to-dir": "sub",
		"dangling": "nowhere", "to-dangling": "dangling", "loop-a": "loop-b", "loop-b": "loop-a",
	}
	for name, target := range links {
		if err := os.Symlink(target, filepath.Join(root, name)); err != nil {
			t.Fatal(err)
		}
	}
	s := New([]string{root})
	ctx := context.Background()
	sum := sha256.Sum256(content)

	for _, name := range []string{"plain.txt", "to-file", "to-link"} {
		path := filepath.Join(root, name)
		f, st, err := s.Open(path)
		if err != nil {
			t.Errorf("Open(%s): %v", name, err)
			continue
		}
		body, err := io.ReadAll(f)
		f.Close()
		if err != nil || !bytes.Equal(body, content) || st.Size() != int64(len(content)) || !st.Mode().IsRegular() {
			t.Errorf("Open(%s) read %d bytes of %d, %v", name, len(body), st.Size(), err)
		}
		if fc, err := s.Read(path); err != nil || fc.Content != string(content) || fc.Size != int64(len(content)) || fc.Binary {
			t.Errorf("Read(%s) = %v", name, err)
		}
		if got, err := s.Checksum(ctx, path, "sha256"); err != nil || got.Sum != hex.EncodeToString(sum[:]) || got.Size != int64(len(content)) {
			t.Errorf("Checksum(%s) = %+v, %v", name, got, err)
		}
		if p, err := s.Preview(path); err != nil || p.Kind != KindText || p.Text == "" || !bytes.HasPrefix(content, []byte(p.Text)) || !p.Editable {
			t.Errorf("Preview(%s) = %+v, %v", name, p, err)
		}
	}
	for _, name := range []string{"sub", "to-dir"} {
		path := filepath.Join(root, name)
		f, st, err := s.Open(path)
		if err != nil || !st.IsDir() {
			t.Errorf("Open(%s) = %v, %v", name, st, err)
		} else {
			f.Close()
		}
		if _, err := s.Read(path); !errors.Is(err, ErrIsDir) {
			t.Errorf("Read(%s) error = %v, want ErrIsDir", name, err)
		}
		if _, err := s.Checksum(ctx, path, "sha256"); !errors.Is(err, ErrIsDir) {
			t.Errorf("Checksum(%s) error = %v, want ErrIsDir", name, err)
		}
		if _, err := s.List(path, false); err != nil {
			t.Errorf("List(%s): %v", name, err)
		}
		if _, err := s.Fingerprint(path, false); err != nil {
			t.Errorf("Fingerprint(%s): %v", name, err)
		}
		if p, err := s.Preview(path); err != nil || p.Kind != KindDir {
			t.Errorf("Preview(%s) = %+v, %v", name, p, err)
		}
	}
	if p, err := s.Preview(root); err != nil || p.ChildCount != len(links)+2 || p.DirCount != 1 {
		t.Errorf("Preview(root) = %+v, %v", p, err)
	}
	for _, name := range []string{"dangling", "to-dangling", "loop-a"} {
		path := filepath.Join(root, name)
		if f, _, err := s.Open(path); err == nil {
			f.Close()
			t.Errorf("Open(%s) opened", name)
		}
		if _, err := s.Read(path); err == nil {
			t.Errorf("Read(%s) read", name)
		}
		if e, err := s.Stat(path); err != nil || !e.LinkBroken || e.LinkEnd != "" {
			t.Errorf("Stat(%s) = %+v, %v", name, e, err)
		}
	}
	if _, _, err := s.Open(filepath.Join(root, "dangling")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("Open(dangling) error = %v, want not found", err)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f, st, err := s.Open(r.URL.Query().Get("path"))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		defer f.Close()
		http.ServeContent(w, r, st.Name(), st.ModTime(), f)
	}))
	defer server.Close()
	for _, name := range []string{"plain.txt", "to-link"} {
		address := server.URL + "?path=" + url.QueryEscape(filepath.Join(root, name))
		for _, want := range []struct {
			span   string
			status int
			body   []byte
		}{
			{"", http.StatusOK, content},
			{"bytes=100000-100015", http.StatusPartialContent, content[100000:100016]},
		} {
			req, err := http.NewRequest(http.MethodGet, address, nil)
			if err != nil {
				t.Fatal(err)
			}
			if want.span != "" {
				req.Header.Set("Range", want.span)
			}
			resp, err := server.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(resp.Body)
			resp.Body.Close()
			if err != nil || resp.StatusCode != want.status || !bytes.Equal(body, want.body) {
				t.Errorf("GET %s %q: %d, %d bytes, %v", name, want.span, resp.StatusCode, len(body), err)
			}
		}
	}
}

// A preview reads a link's end where Read would, through the roots: it read
// the head of whatever a link in a root pointed at, and counted the names in
// a folder outside.
func TestAPreviewReadsNothingPastTheRoots(t *testing.T) {
	root, outside := t.TempDir(), t.TempDir()
	writeFile(t, filepath.Join(outside, "secret.txt"), "the secret\n", 0o600)
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(root, "peek.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "peek")); err != nil {
		t.Fatal(err)
	}
	s := New([]string{root})
	p, err := s.Preview(filepath.Join(root, "peek.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(p.Text, "secret") || p.Kind == KindText || !p.IsSymlink {
		t.Errorf("a link out of the roots previewed what it points at: %+v", p)
	}
	d, err := s.Preview(filepath.Join(root, "peek"))
	if err != nil {
		t.Fatal(err)
	}
	if d.ChildCount != 0 || d.FileCount != 0 || d.Kind != KindDir {
		t.Errorf("a link to a folder out of the roots counted its names: %+v", d)
	}
	if _, err := s.Read(filepath.Join(root, "peek.txt")); !errors.Is(err, ErrOutsideRoot) {
		t.Errorf("Read through the link error = %v, want ErrOutsideRoot", err)
	}
}

// What the refusals must leave alone, route by route, for ordinary files: a
// file past the editor's limit, one in a subfolder, a picture, and links to
// them inside the roots are checked, archived, unpacked again (through a link
// to the archive), previewed at the link's end, copied and saved exactly as
// before. The folder's archive is read back byte for byte.
func TestOrdinaryFilesGoThroughEveryRouteAsBefore(t *testing.T) {
	root := t.TempDir()
	s := New([]string{root})
	ctx := context.Background()
	tree := filepath.Join(root, "tree")
	if err := os.MkdirAll(filepath.Join(tree, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Past the 8 MiB Read reads, and past what one read of the descriptor returns.
	big := bytes.Repeat([]byte("0123456789abcdef"), maxEditBytes/16+4096)
	bigPath := filepath.Join(tree, "big.bin")
	if err := os.WriteFile(bigPath, big, 0o644); err != nil {
		t.Fatal(err)
	}
	notes := filepath.Join(tree, "sub", "notes.txt")
	writeFile(t, notes, "hello\n", 0o640)
	notesLink := filepath.Join(tree, "notes-link")
	if err := os.Symlink("sub/notes.txt", notesLink); err != nil {
		t.Fatal(err)
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, "pic.png"), picture.String(), 0o644)
	if err := os.Symlink("pic.png", filepath.Join(root, "pic-link.png")); err != nil {
		t.Fatal(err)
	}

	// Read refuses a file past its limit, as before; Checksum reads it whole.
	if _, err := s.Read(bigPath); !errors.Is(err, ErrTooLarge) {
		t.Errorf("Read(big.bin) error = %v, want ErrTooLarge", err)
	}
	sum := sha256.Sum256(big)
	if got, err := s.Checksum(ctx, bigPath, "sha256"); err != nil || got.Sum != hex.EncodeToString(sum[:]) || got.Size != int64(len(big)) {
		t.Errorf("Checksum(big.bin) = %+v, %v", got, err)
	}
	if p, err := s.Preview(filepath.Join(root, "pic-link.png")); err != nil || p.Kind != KindImage || p.Width != 3 || p.Height != 2 || !p.IsSymlink {
		t.Errorf("Preview(pic-link.png) = %+v, %v", p, err)
	}

	base, members, err := s.ResolveArchive(root, []string{tree})
	if err != nil {
		t.Fatal(err)
	}
	for _, format := range []ArchiveFormat{FormatTarGz, FormatZip} {
		var buf bytes.Buffer
		if err := s.Compress(&buf, base, members, format); err != nil {
			t.Fatalf("Compress as %s: %v", format, err)
		}
		got := archived(t, format, buf.Bytes())
		if got["tree/big.bin"] != string(big) || got["tree/sub/notes.txt"] != "hello\n" {
			t.Errorf("%s: big.bin has %d bytes of %d, notes.txt = %q", format, len(got["tree/big.bin"]), len(big), got["tree/sub/notes.txt"])
		}
		name := "tree.tar.gz"
		if format == FormatZip {
			name = "tree.zip"
		}
		writeFile(t, filepath.Join(root, name), buf.String(), 0o644)
		via := filepath.Join(root, "via-"+name)
		if err := os.Symlink(name, via); err != nil {
			t.Fatal(err)
		}
		// The preview of a link to it lists what is inside the archive it leads to.
		if p, err := s.Preview(via); err != nil || p.Kind != KindArchive || p.EntryCount == 0 || p.ArchiveError != "" {
			t.Errorf("Preview(%s) = %+v, %v", filepath.Base(via), p, err)
		}
		out := filepath.Join(root, "out-"+string(format))
		if _, err := s.Extract(ctx, via, out); err != nil {
			t.Fatalf("Extract(%s): %v", filepath.Base(via), err)
		}
		if b, err := os.ReadFile(filepath.Join(out, "tree", "big.bin")); err != nil || !bytes.Equal(b, big) {
			t.Errorf("%s unpacked big.bin with %d bytes of %d, %v", format, len(b), len(big), err)
		}
		if b, err := os.ReadFile(filepath.Join(out, "tree", "sub", "notes.txt")); err != nil || string(b) != "hello\n" {
			t.Errorf("%s unpacked notes.txt = %q, %v", format, b, err)
		}
	}

	// A copy of the large file is the same bytes.
	copied := filepath.Join(root, "copied.bin")
	if err := s.Copy(bigPath, copied, false); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(copied); err != nil || !bytes.Equal(b, big) {
		t.Errorf("Copy wrote %d bytes of %d, %v", len(b), len(big), err)
	}
	// A save through a link inside the roots writes the file it leads to,
	// keeping its mode, and leaves the link a link.
	if err := s.Write(notesLink, "changed\n"); err != nil {
		t.Fatalf("Write through a link: %v", err)
	}
	if b, err := os.ReadFile(notes); err != nil || string(b) != "changed\n" {
		t.Errorf("notes.txt = %q, %v", b, err)
	}
	if info, err := os.Lstat(notesLink); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Errorf("the link was replaced: %v %v", info, err)
	}
	if info, err := os.Stat(notes); err != nil || info.Mode().Perm() != 0o640 {
		t.Errorf("notes.txt mode = %v, %v, want 0640", info, err)
	}
}
