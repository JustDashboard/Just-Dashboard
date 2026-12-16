package backups

import (
	"archive/tar"
	"compress/gzip"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestMoveSpareReadsEveryRestoredFileBack(t *testing.T) {
	dir := t.TempDir()
	file, err := os.CreateTemp(t.TempDir(), "archive")
	if err != nil {
		t.Fatal(err)
	}
	gz := gzip.NewWriter(file)
	w := tar.NewWriter(gz)
	if err := w.WriteHeader(&tar.Header{Name: "source-0001", Typeflag: tar.TypeDir}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"canary", "other"} {
		if err := w.WriteHeader(&tar.Header{Name: "source-0001/" + name, Typeflag: tar.TypeReg, Size: 4}); err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte("data")); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte("data"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := errors.Join(w.Close(), gz.Close(), file.Close()); err != nil {
		t.Fatal(err)
	}
	result := &RestoreResult{Entries: 3, Bytes: 8}
	roots := map[string]string{"source-0001": dir}
	check := func() error { return verifyMovedFiles(t.Context(), ArchiveFile{Path: file.Name()}, roots, result) }
	if err := check(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "other"), []byte("edit"), 0600); err != nil {
		t.Fatal(err)
	}
	if check() == nil {
		t.Fatal("a good canary concealed different data")
	}
}
