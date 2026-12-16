package backups

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"
	"time"
)

// Use a fresh exclusive upload's handle, before any snapshot is taken, to
// read the pinned keeper's clock. A source clock, a later receipt time and a
// timestamp supplied in an existing file would all give the wrong age.
func (m *moveRun) beforeCapture(ctx context.Context, job *Job, manifest *Manifest) error {
	if err := m.check(ctx); err != nil {
		return err
	}
	if manifest.Origin == nil || manifest.Origin.JobID != m.Archive.JobID || manifest.Origin.RunID != m.Archive.RunID {
		return ErrMoveArchive
	}
	session, err := dialSFTP(ctx, job, m.secrets, nil)
	if err != nil {
		return err
	}
	defer session.Close()
	name := remoteKey(job, ".jd-clock-"+rand.Text())
	start := time.Now()
	file, err := session.OpenFile(name, os.O_CREATE|os.O_WRONLY|os.O_EXCL)
	if err != nil {
		return err
	}
	defer session.Remove(name)
	info, err := file.Stat()
	closeErr := file.Close()
	if err != nil || closeErr != nil || !info.Mode().IsRegular() || info.Size() != 0 || info.ModTime().Unix() <= 0 || time.Since(start) > 5*time.Second {
		return ErrMoveArchive
	}
	m.CapturedAt = info.ModTime().UTC()
	return nil
}

// Publish each file atomically. Only the signed statement has a mutable
// name. The keeper acknowledges after its own digest check and fsync.
func putMove(session *sftpSession, name string, reader io.Reader, size int64, replace bool) error {
	tmp := name + "." + rand.Text() + ".partial"
	file, err := session.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_EXCL)
	if err != nil {
		return err
	}
	defer session.Remove(tmp)
	n, err := file.ReadFrom(reader)
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	info, err := session.Lstat(tmp)
	if err != nil || !info.Mode().IsRegular() || n != size || info.Size() != size {
		return ErrMoveArchive
	}
	if replace {
		return session.PosixRename(tmp, name)
	}
	return session.Rename(tmp, name)
}

func (r *Runner) sendMove(ctx context.Context, job *Job, m *moveRun, manifest *Manifest, seal *archiveSeal, local string) error {
	if seal == nil || m.CapturedAt.IsZero() {
		return ErrMoveArchive
	}
	if err := r.verifyMoveRoots(ctx, manifest, m.Volumes, local); err != nil {
		return err
	}
	if err := m.check(ctx); err != nil {
		return err
	}
	a := &m.Archive
	a.SHA256 = strings.TrimPrefix(manifest.ArtifactDigest, "sha256:")
	sidecar, err := newSidecar(a.filename(), manifest, seal)
	if err != nil || len(sidecar) > maxSidecarBytes || !moveDigest.MatchString(a.SHA256) {
		return ErrMoveArchive
	}
	m.ManifestDigest = recoveryDigest(manifest)
	m.SidecarDigest = moveHash(sidecar)
	signer, err := moveSigner(m.secrets)
	if err != nil {
		return err
	}
	signature, err := signer.Sign(rand.Reader, m.message())
	if err != nil {
		return err
	}
	marker, err := json.Marshal(signedMove{Statement: m.moveStatement, Signature: signature.Blob})
	if err != nil || len(marker) > moveMarkerLimit {
		return ErrMoveArchive
	}
	session, err := dialSFTP(ctx, job, m.secrets, nil)
	if err != nil {
		return err
	}
	defer session.Close()
	archive, err := os.Open(local)
	if err != nil {
		return err
	}
	defer archive.Close()
	key := remoteKey(job, a.filename())
	if err := putMove(session, key, archive, manifest.ArtifactBytes, false); err != nil {
		return err
	}
	if err := putMove(session, key+sidecarSuffix, bytes.NewReader(sidecar), int64(len(sidecar)), false); err != nil {
		return err
	}
	if err := putMove(session, remoteKey(job, moveMarker), bytes.NewReader(marker), int64(len(marker)), true); err != nil {
		return err
	}
	hash := moveHash(marker)
	if err := awaitMoveAck(ctx, session, hash); err != nil {
		return err
	}
	if err := m.check(ctx); err != nil {
		return err
	}
	res, err := r.store.st.DB.ExecContext(ctx, `UPDATE backup_move_archives SET sha256=?,binding=?
		WHERE command_id=? AND archive_id=? AND sender=? AND keeper=? AND run_id=? AND job_id=? AND project=? AND binding=''`,
		a.SHA256, hash, a.CommandID, a.ArchiveID, a.Sender, a.Keeper, a.RunID, a.JobID, a.Project)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return ErrMoveArchive
	}
	return nil
}

// An old ack, including one left by an interrupted transfer, cannot
// acknowledge a new archive. Only the keeper can write the chroot's top.
func awaitMoveAck(ctx context.Context, session *sftpSession, want string) error {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		file, err := session.Open(MoveAck)
		switch {
		case err == nil:
			raw, readErr := readLimited(file, 128)
			file.Close()
			if readErr != nil {
				return readErr
			}
			if string(raw) == want {
				return nil
			}
		case !errors.Is(err, os.ErrNotExist):
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}
