package backups

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestBackupsTryLocalTargetTakesAwayOnlyWhatItMade(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()

	if err := TryLocalTarget(ctx, filepath.Join(root, "a", "b", "c")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "a")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the folders the try made were left: %v", err)
	}
	if _, err := os.Stat(root); err != nil {
		t.Fatalf("the folder that was there went: %v", err)
	}

	// Another try, or a run, makes x/y at the same moment: it is theirs, and
	// x holds it, so both stay.
	theirs := filepath.Join(root, "x", "y")
	tryLocalMkdir = func(name string, perm os.FileMode) error {
		if name == theirs {
			if err := os.Mkdir(name, 0o700); err != nil {
				return err
			}
		}
		return os.Mkdir(name, perm)
	}
	t.Cleanup(func() { tryLocalMkdir = os.Mkdir })
	if err := TryLocalTarget(ctx, filepath.Join(theirs, "z")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(theirs); err != nil {
		t.Fatalf("a folder made meanwhile by someone else was taken away: %v", err)
	}
	if _, err := os.Stat(filepath.Join(theirs, "z")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the folder the try made under it was left: %v", err)
	}
	tryLocalMkdir = os.Mkdir

	// Through a link: what is made under its target goes, the link stays.
	real := filepath.Join(root, "real")
	if err := os.Mkdir(real, 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "link")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	if err := TryLocalTarget(ctx, filepath.Join(link, "new")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(real, "new")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the folder made through the link was left: %v", err)
	}
	if info, err := os.Lstat(link); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the link went: %v", err)
	}

	// A file in the way is the answer, and nothing is made or taken.
	file := filepath.Join(root, "file")
	if err := os.WriteFile(file, []byte("kept"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := TryLocalTarget(ctx, filepath.Join(file, "sub")); err == nil {
		t.Fatal("a folder under a file was tried as fine")
	}
	if raw, err := os.ReadFile(file); err != nil || string(raw) != "kept" {
		t.Fatalf("the file in the way changed: %q %v", raw, err)
	}

	if err := TryLocalTarget(ctx, "relative/path"); !errors.Is(err, errRelativePath) {
		t.Fatalf("a relative path was tried: %v", err)
	}
}
