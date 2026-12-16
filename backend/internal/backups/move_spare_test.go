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
	info, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	hdr, err := tar.FileInfoHeader(info, "")
	if err != nil {
		t.Fatal(err)
	}
	hdr.Name = "source-0001"
	if err := w.WriteHeader(hdr); err != nil {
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

func TestMoveSparePreservesVolumeRootAccess(t *testing.T) {
	uid, gid := os.Geteuid(), os.Getegid()
	if uid == 0 {
		uid, gid = 65534, 65534
	}
	file, err := os.CreateTemp(t.TempDir(), "archive")
	if err != nil {
		t.Fatal(err)
	}
	gz := gzip.NewWriter(file)
	tw := tar.NewWriter(gz)
	dir := tar.Header{Name: "source-0001/", Typeflag: tar.TypeDir, Mode: 0o2770, Uid: uid, Gid: gid}
	if err := tw.WriteHeader(&dir); err != nil {
		t.Fatal(err)
	}
	if err := tw.WriteHeader(&tar.Header{Name: "source-0001/state", Typeflag: tar.TypeReg, Mode: 0o600, Uid: uid, Gid: gid, Size: 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write([]byte("x")); err != nil {
		t.Fatal(err)
	}
	if err := errors.Join(tw.Close(), gz.Close(), file.Close()); err != nil {
		t.Fatal(err)
	}
	archive := ArchiveFile{Path: file.Name()}
	for _, mode := range []string{"staged", "permanent", "ordinary"} {
		t.Run(mode, func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "volume")
			if mode != "staged" {
				if err := os.Mkdir(root, 0o700); err != nil {
					t.Fatal(err)
				}
			}
			plan := restorePlan{roots: map[string]string{"source-0001": root}, dirsOnly: true, owners: true, moveRoots: mode != "ordinary"}
			result, err := extractArchiveBounded(t.Context(), archive, "", 1, 1<<20, plan)
			if err != nil {
				t.Fatal(err)
			}
			info, err := os.Stat(root)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "ordinary" {
				if info.Mode().Perm() != 0o700 || info.Mode()&os.ModeSetgid != 0 || !movedRootMatches(info, &tar.Header{
					Typeflag: tar.TypeDir, Mode: 0o700, Uid: os.Geteuid(), Gid: os.Getegid(),
				}) {
					t.Fatal("ordinary restore modified a selected destination")
				}
				return
			}
			verify := func() error { return verifyMovedFiles(t.Context(), archive, plan.roots, result) }
			if err := verify(); err != nil {
				t.Fatal(err)
			}
			if info.Mode().Perm() != 0o770 || info.Mode()&os.ModeSetgid == 0 {
				t.Fatalf("volume root lost group write or inheritance: %v", info.Mode())
			}
			if os.Geteuid() != 0 {
				if err := os.WriteFile(filepath.Join(root, "new"), []byte("data"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			for _, changed := range []tar.Header{
				{Typeflag: tar.TypeDir, Mode: dir.Mode, Uid: uid + 1, Gid: gid},
				{Typeflag: tar.TypeDir, Mode: dir.Mode, Uid: uid, Gid: gid + 1},
			} {
				if movedRootMatches(info, &changed) {
					t.Fatal("different ownership passed the metadata check")
				}
			}
			if err := os.Chmod(root, 0o755); err != nil {
				t.Fatal(err)
			}
			if verify() == nil {
				t.Fatal("changed root permissions passed verification")
			}
		})
	}
}

func TestMoveRootMetadataRefusesLinksAndInvalidOwners(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "target")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	h := tar.Header{Typeflag: tar.TypeDir, Mode: 0o777, Uid: os.Geteuid(), Gid: os.Getegid()}
	if err := restoreMovedRoot(link, &h); err == nil {
		t.Fatal("applied volume metadata to a symlink")
	}
	h.Uid = -1
	if err := restoreMovedRoot(target, &h); err == nil {
		t.Fatal("accepted an owner that would be silently ignored")
	}
	if info, err := os.Stat(target); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("unowned target modified: %v, %v", info, err)
	}
}
