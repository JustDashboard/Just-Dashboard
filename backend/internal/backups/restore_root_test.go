package backups

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"os"
	"path/filepath"
	"testing"
)

// craftedEntry is one entry of an archive written by hand, as someone other
// than this dashboard could write one.
type craftedEntry struct {
	name, link, body string
	kind             byte
}

func craftedArchive(t *testing.T, entries ...craftedEntry) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "crafted.tar.gz")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	gz := gzip.NewWriter(f)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		hdr := &tar.Header{Name: e.name, Typeflag: e.kind, Linkname: e.link, Mode: 0o644, Size: int64(len(e.body))}
		if e.kind == tar.TypeDir {
			hdr.Mode, hdr.Size = 0o755, 0
		}
		if e.kind == tar.TypeSymlink {
			hdr.Size = 0
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if e.kind == tar.TypeReg {
			if _, err := tw.Write([]byte(e.body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

// An archive whose root entry is a link to its own target, then a file under
// it: restored into a directory, nothing lands beside that directory.
func TestARootEntryThatIsALinkWritesNothingAboveTheTarget(t *testing.T) {
	archive := craftedArchive(t,
		craftedEntry{name: "source-0001", kind: tar.TypeSymlink, link: "."},
		craftedEntry{name: "source-0001/evil", kind: tar.TypeReg, body: "x"},
	)
	for _, tc := range []struct {
		name     string
		dirsOnly bool
	}{{"into a volume", true}, {"in place, as the Backups page restores", false}} {
		t.Run(tc.name, func(t *testing.T) {
			volume := t.TempDir()
			data := filepath.Join(volume, "_data")
			if err := os.Mkdir(data, 0o755); err != nil {
				t.Fatal(err)
			}
			plan := restorePlan{roots: map[string]string{"source-0001": data}, owners: true, dirsOnly: tc.dirsOnly}
			_, err := extractArchiveBounded(context.Background(), ArchiveFile{Path: archive}, "", 1, 0, plan)
			if tc.dirsOnly && err == nil {
				t.Fatal("a root that is not a directory was restored into a volume")
			}
			if _, err := os.Lstat(filepath.Join(volume, "evil")); !os.IsNotExist(err) {
				t.Fatalf("an entry was written beside the target: %v", err)
			}
			if info, err := os.Lstat(data); err != nil || !info.IsDir() {
				t.Fatalf("the target is no longer a directory: %v %v", info.Mode(), err)
			}
		})
	}
}
