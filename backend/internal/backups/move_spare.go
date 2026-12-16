package backups

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// MoveSpare binds the checker and app to the same authenticated manifest,
// ciphertext and image. Targets maps canonical archive roots to the paths
// inside the application. No source path from the manifest is mounted.
type MoveSpare struct {
	ArtifactDigest, ManifestDigest, Image string
	Targets                               map[string]string
	Command                               []string
}

type SpareChecker interface {
	CheckSpare(context.Context, RecoveryCheckRequest, MoveSpare, string) (time.Time, error)
}

// VerifyMoveSpare always makes a fresh restore test. Its durable ownership
// record and cleanup cover both the content checker and the application.
func (r *Runner) VerifyMoveSpare(ctx context.Context, runID int64, spare MoveSpare) (*RestoreVerification, time.Time, error) {
	if !r.SupportsMoveSpare() {
		return nil, time.Time{}, ErrRecoveryUnavailable
	}
	t, err := r.BeginRestoreTest(ctx, runID, RestoreHubLink)
	if err != nil {
		return nil, time.Time{}, err
	}
	defer t.Release()
	check := moveCheck{spare: spare}
	result, err := r.verifyRestore(ctx, runID, RestoreHubLink, nil, &check)
	if err != nil || result == nil || !result.CleanupComplete || result.State != "passed" || check.healthy.IsZero() {
		return result, time.Time{}, errors.Join(err, errors.New("the isolated application did not pass verification and cleanup"))
	}
	return result, check.healthy, nil
}

func (r *Runner) SupportsMoveSpare() bool {
	_, ok := r.recovery.(SpareChecker)
	return ok
}

type moveCheck struct {
	spare   MoveSpare
	healthy time.Time
}

func (s MoveSpare) matches(run *Run, file ArchiveFile) bool {
	m := run.Manifest
	if !run.Imported || run.LocalCopy == "" || file.Path != run.LocalCopy || m == nil || m.Origin == nil ||
		m.Origin.Recovery == nil || m.Origin.Recovery.Image != s.Image || m.Encryption == nil || !m.Complete ||
		m.Version != 1 || len(m.Excludes) != 0 || len(m.DatabaseDumps) != 0 || len(s.Targets) == 0 ||
		!validSHA256(s.ArtifactDigest) || m.ArtifactDigest != s.ArtifactDigest || recoveryDigest(m) != s.ManifestDigest ||
		len(m.Sources) != len(s.Targets) {
		return false
	}
	for i, src := range m.Sources {
		if src.Kind != SourceVolume || src.ArchivePath != fmt.Sprintf("source-%04d", i+1) || s.Targets[src.ArchivePath] == "" {
			return false
		}
	}
	return true
}

// Only a directory can receive archived root metadata. Never follow a
// substituted link or grant set-user-ID permissions from an archive.
func restoreMovedRoot(base string, h *tar.Header) error {
	if h.Uid < 0 || h.Gid < 0 || uint64(h.Uid) >= 1<<32-1 || uint64(h.Gid) >= 1<<32-1 ||
		h.FileInfo().Mode()&os.ModeSetuid != 0 {
		return errors.New("unsupported move volume root metadata")
	}
	f, err := os.OpenFile(base, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	if os.Geteuid() == 0 {
		if err := f.Chown(h.Uid, h.Gid); err != nil {
			return err
		}
	}
	return f.Chmod(h.FileInfo().Mode() & (os.ModePerm | os.ModeSetgid | os.ModeSticky))
}

func movedRootMatches(info os.FileInfo, h *tar.Header) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && info.Mode() == h.FileInfo().Mode() && int(stat.Uid) == h.Uid && int(stat.Gid) == h.Gid
}

// Compare every restored file with a second read of the pinned archive.
// No link, alias, implicit extra root, duplicate or skipped entry can stand
// in for a complete volume. A passing canary alone would miss a lost file.
func verifyMovedFiles(ctx context.Context, archive ArchiveFile, roots map[string]string, restored *RestoreResult) error {
	invalid := errors.New("the restored contents do not match the archive")
	if restored == nil || restored.Bytes <= 0 || len(restored.Skipped) != 0 || len(roots) == 0 {
		return invalid
	}
	tr, closeArchive, err := archive.entriesWhile(ctx)
	if err != nil {
		return err
	}
	defer closeArchive()
	seen, dirs, populated := map[string]bool{}, map[string]bool{}, map[string]bool{}
	var total int64
	buf := make([]byte, 128<<10)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		name := strings.TrimSuffix(h.Name, "/")
		root, rel, _ := strings.Cut(name, "/")
		base, ok := roots[root]
		if !ok || path.Clean(name) != name || seen[name] || len(seen) >= restored.Entries ||
			(h.Typeflag != tar.TypeReg && h.Typeflag != tar.TypeDir) {
			return invalid
		}
		seen[name] = true
		if rel == "" {
			dirs[root] = true
		} else {
			populated[root] = true
		}
		file := filepath.Join(base, rel)
		info, err := os.Lstat(file)
		if err != nil {
			return invalid
		}
		if h.Typeflag == tar.TypeDir {
			if !info.IsDir() || (rel == "" && !movedRootMatches(info, h)) {
				return invalid
			}
			continue
		}
		if rel == "" || !info.Mode().IsRegular() || info.Size() != h.Size || h.Size > restored.Bytes-total {
			return invalid
		}
		want, got := sha256.New(), sha256.New()
		if _, err := io.CopyBuffer(want, &recoveryContextReader{ctx: ctx, reader: tr}, buf); err != nil {
			return err
		}
		f, err := os.OpenInRoot(base, rel)
		if err != nil {
			return invalid
		}
		n, err := io.CopyBuffer(got, &recoveryContextReader{ctx: ctx, reader: io.LimitReader(f, h.Size+1)}, buf)
		if errors.Join(err, f.Close()) != nil || n != h.Size || !bytes.Equal(want.Sum(nil), got.Sum(nil)) {
			return invalid
		}
		total += n
	}
	if len(populated) != len(roots) || len(dirs) != len(roots) || len(seen) != restored.Entries || total != restored.Bytes {
		return invalid
	}
	return nil
}

// MatchesMove never accepts a filename or the unsealed sidecar as proof.
func (a CatalogueArchive) MatchesMove(job, run int64, digest, manifestDigest string) bool {
	m := a.manifest
	return a.Finished() && a.Openable && m != nil && m.Encryption != nil && m.Complete &&
		m.Origin != nil && m.Origin.JobID == job && m.Origin.RunID == run &&
		m.ArtifactDigest == digest && a.Digest == digest && m.ArtifactBytes == a.Bytes && recoveryDigest(m) == manifestDigest
}
