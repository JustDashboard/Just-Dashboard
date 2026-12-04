package backups

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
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

// endingContext ends once its Err has been asked a number of times: a time
// limit that runs out while one entry is being passed over.
type endingContext struct {
	context.Context
	left *int
}

func (c endingContext) Err() error {
	if *c.left <= 0 {
		return context.Canceled
	}
	*c.left--
	return nil
}

// Passing over an entry a restore does not want reads all of it. A restore's
// time limit holds inside that one entry too: the archive is read only while
// the context lasts, not only between entries.
func TestARestoreStopsWithItsContextInsideAnEntryItPassesOver(t *testing.T) {
	archive := craftedArchive(t,
		craftedEntry{name: "source-0001/", kind: tar.TypeDir},
		craftedEntry{name: "source-0001/kept", kind: tar.TypeReg, body: "kept"},
		// 64 MiB that the plan does not restore, a few kilobytes once
		// compressed: many reads of the file for one entry.
		craftedEntry{name: "source-0002/passed-over", kind: tar.TypeReg, body: strings.Repeat("\x00", 64<<20)},
	)
	target := filepath.Join(t.TempDir(), "volume")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	left := 8
	_, err := extractArchiveBounded(endingContext{context.Background(), &left}, ArchiveFile{Path: archive}, target, 1, 1<<30,
		restorePlan{roots: map[string]string{"source-0001": target}, dirsOnly: true})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("the restore went on past its context inside an entry it passes over: %v", err)
	}
}
