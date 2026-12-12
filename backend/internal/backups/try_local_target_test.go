package backups

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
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

	// What the try made is swapped mid-try (the folder it made is moved
	// aside, so its inode stays in use) for a file, another folder, or a link
	// to a folder elsewhere that holds an empty folder of the same name.
	// None of them is what the try made, so none is taken away.
	elsewhere := filepath.Join(root, "elsewhere")
	if err := os.MkdirAll(filepath.Join(elsewhere, "child"), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, swap := range []struct {
		name string
		put  func(path string) error
		left func(path string) error
	}{
		{"a file", func(path string) error { return os.WriteFile(path, []byte("theirs"), 0o600) }, func(path string) error {
			if raw, err := os.ReadFile(path); err != nil || string(raw) != "theirs" {
				return errors.Join(err, errors.New("the file put there changed"))
			}
			return nil
		}},
		{"another folder", func(path string) error { return os.Mkdir(path, 0o700) }, func(path string) error {
			_, err := os.Stat(path)
			return err
		}},
		{"a link", func(path string) error { return os.Symlink(elsewhere, path) }, func(path string) error {
			if info, err := os.Lstat(path); err != nil || info.Mode()&os.ModeSymlink == 0 {
				return errors.Join(err, errors.New("the link went"))
			}
			_, err := os.Stat(filepath.Join(elsewhere, "child"))
			return err
		}},
	} {
		parent := filepath.Join(root, "swap-"+strings.ReplaceAll(swap.name, " ", "-"))
		deepest := filepath.Join(parent, "child", "leaf")
		tryLocalMkdir = func(name string, perm os.FileMode) error {
			if name == deepest {
				if err := os.Rename(parent, parent+".moved"); err != nil {
					return err
				}
				if err := swap.put(parent); err != nil {
					return err
				}
			}
			return os.Mkdir(name, perm)
		}
		_ = TryLocalTarget(ctx, deepest)
		tryLocalMkdir = os.Mkdir
		if err := swap.left(parent); err != nil {
			t.Fatalf("%s put where the try had made a folder was taken away: %v", swap.name, err)
		}
	}

	// A try that fails halfway takes away what it had made by then.
	halfway := filepath.Join(root, "halfway", "child", "leaf")
	tryLocalMkdir = func(name string, perm os.FileMode) error {
		if name == halfway {
			return os.ErrPermission
		}
		return os.Mkdir(name, perm)
	}
	if err := TryLocalTarget(ctx, halfway); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("a try that could not make its folder said %v", err)
	}
	tryLocalMkdir = os.Mkdir
	if _, err := os.Lstat(filepath.Join(root, "halfway")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the folders made before the failure were left: %v", err)
	}

	// The folder is taken away by someone else before the try writes in it:
	// the try says so, and makes nothing again that it would then leave.
	gone := filepath.Join(root, "gone", "child", "leaf")
	tryLocalMkdir = func(name string, perm os.FileMode) error {
		if err := os.Mkdir(name, perm); err != nil || name != gone {
			return err
		}
		return os.Remove(name)
	}
	if err := TryLocalTarget(ctx, gone); err == nil {
		t.Fatal("a folder taken away before the write was tried as fine")
	}
	tryLocalMkdir = os.Mkdir
	if _, err := os.Lstat(filepath.Join(root, "gone")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a folder was made again and left: %v", err)
	}

	if err := TryLocalTarget(ctx, "relative/path"); !errors.Is(err, errRelativePath) {
		t.Fatalf("a relative path was tried: %v", err)
	}
}
