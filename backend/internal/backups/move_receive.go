package backups

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"golang.org/x/crypto/ssh"
)

// KeptMove is produced only after the ciphertext and sealed sidecar are
// synced, verified and recorded. Stamps may invalidate a heartbeat entry,
// never authorize a restore. A restore always calls ReceiveMove again.
type KeptMove struct {
	moveStatement
	Key     string
	Binding string
	files   map[string]os.FileInfo
}

func (m *KeptMove) Current() bool {
	if m == nil || len(m.files) != 3 {
		return false
	}
	for name, before := range m.files {
		after, err := os.Lstat(name)
		if err != nil || !os.SameFile(before, after) || !after.Mode().IsRegular() || before.Size() != after.Size() ||
			!before.ModTime().Equal(after.ModTime()) {
			return false
		}
		a, ok := before.Sys().(*syscall.Stat_t)
		b, good := after.Sys().(*syscall.Stat_t)
		if !ok || !good || b.Nlink != 1 || a.Ctim != b.Ctim {
			return false
		}
	}
	return true
}

func (m *KeptMove) metadata(d *localDestination, name string, limit int64) ([]byte, error) {
	f, info, err := d.open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if info.Size() <= 0 || info.Size() > limit {
		return nil, ErrMoveArchive
	}
	raw, err := readLimited(f, limit)
	if err != nil || int64(len(raw)) != info.Size() {
		return nil, ErrMoveArchive
	}
	if err := f.Sync(); err != nil {
		return nil, err
	}
	m.files[name] = info
	return raw, nil
}

// ReceiveMove uses the actual public key and folder of a current pairing.
// It never lists the directory or selects a filename supplied by the peer.
// The digest of the signed sidecar authenticates the sealed manifest even
// before the subsequent key handover makes it readable.
func (s *Store) ReceiveMove(ctx context.Context, folder, sender, keeper string, pairedAt time.Time, key ssh.PublicKey, wanted *ProjectArchive) (*KeptMove, error) {
	if key == nil || key.Type() != ssh.KeyAlgoED25519 || pairedAt.IsZero() {
		return nil, ErrMoveArchive
	}
	dir, err := s.paths.Resolve(folder)
	if err != nil || dir != filepath.Clean(folder) {
		return nil, ErrMoveArchive
	}
	d := &localDestination{store: s, dir: dir, foreign: true}
	m := &KeptMove{files: map[string]os.FileInfo{}}
	raw, err := m.metadata(d, filepath.Join(dir, moveMarker), moveMarkerLimit)
	if err != nil {
		return nil, err
	}
	var envelope signedMove
	if json.Unmarshal(raw, &envelope) != nil {
		return nil, ErrMoveArchive
	}
	// The byte-for-byte canonical form also rejects unknown or duplicate keys.
	canonical, err := json.Marshal(envelope)
	if err != nil || !bytes.Equal(raw, canonical) {
		return nil, ErrMoveArchive
	}
	m.moveStatement = envelope.Statement
	m.Binding = moveHash(raw)
	a := m.Archive
	if !a.validIDs() || !moveDigest.MatchString(a.SHA256) || a.Sender != sender || a.Keeper != keeper ||
		(wanted != nil && a != *wanted) || !validMoveVolumes(m.Volumes) || !validSHA256(m.ManifestDigest) || !validSHA256(m.TemplateDigest) ||
		m.CapturedAt.Before(pairedAt.UTC().Truncate(time.Second)) || m.CapturedAt.After(time.Now()) ||
		key.Verify(m.message(), &ssh.Signature{Format: ssh.KeyAlgoED25519, Blob: envelope.Signature}) != nil {
		return nil, ErrMoveArchive
	}
	m.Key = filepath.Join(dir, a.filename())
	sideRaw, err := m.metadata(d, m.Key+sidecarSuffix, maxSidecarBytes)
	if err != nil || m.SidecarDigest != moveHash(sideRaw) {
		return nil, ErrMoveArchive
	}
	side, err := parseSidecar(sideRaw, a.filename())
	if err != nil || side.Encryption == nil || side.SealedManifest == "" || side.Origin.JobID != a.JobID ||
		side.Origin.RunID != a.RunID || side.ArtifactDigest != "sha256:"+a.SHA256 || side.ArtifactBytes <= 0 {
		return nil, ErrMoveArchive
	}
	f, info, err := d.open(m.Key)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if info.Size() != side.ArtifactBytes {
		return nil, ErrMoveArchive
	}
	m.files[m.Key] = info
	hash := sha256.New()
	const header = "age-encryption.org/v1\n"
	first := make([]byte, len(header))
	reader := io.TeeReader(whileReader{ctx: ctx, r: io.LimitReader(f, info.Size())}, hash)
	if _, err := io.ReadFull(reader, first); err != nil || string(first) != header {
		return nil, ErrMoveArchive
	}
	if _, err := io.Copy(io.Discard, reader); err != nil {
		return nil, err
	}
	if hex.EncodeToString(hash.Sum(nil)) != a.SHA256 {
		return nil, ErrMoveArchive
	}
	if err := f.Sync(); err != nil {
		return nil, err
	}
	folderFD, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	defer folderFD.Close()
	if err := folderFD.Sync(); err != nil {
		return nil, err
	}
	if !m.Current() {
		return nil, ErrMoveArchive
	}
	if err := s.recordReceived(ctx, m, wanted == nil); err != nil {
		return nil, err
	}
	if !m.Current() {
		return nil, ErrMoveArchive
	}
	return m, nil
}

// A replaced pointer cannot bring a superseded receipt back, and the same
// archive, command or run can never be rebound. Only collection may create a
// receipt. A restore that cannot find the durable row fails closed.
func (s *Store) recordReceived(ctx context.Context, m *KeptMove, collect bool) error {
	tx, err := s.st.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	a := m.Archive
	var latest int64
	var binding string
	err = tx.QueryRowContext(ctx, `SELECT run_id,binding FROM backup_move_archives WHERE sender=? AND keeper=? ORDER BY run_id DESC LIMIT 1`, a.Sender, a.Keeper).Scan(&latest, &binding)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if latest == a.RunID && binding == m.Binding {
		return nil
	}
	if !collect || latest >= a.RunID {
		return ErrMoveArchive
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO backup_move_archives(command_id,archive_id,sender,keeper,job_id,run_id,project,sha256,binding)
		VALUES(?,?,?,?,?,?,?,?,?)`, a.CommandID, a.ArchiveID, a.Sender, a.Keeper, a.JobID, a.RunID, a.Project, a.SHA256, m.Binding)
	if err != nil {
		return err
	}
	return tx.Commit()
}

// HasMoveMarker is a cheap trigger for an asynchronous read. No facts are
// derived from its presence.
func HasMoveMarker(folder string) bool {
	info, err := os.Lstat(filepath.Join(folder, moveMarker))
	return err == nil && info.Mode().IsRegular() && info.Size() > 0 && info.Size() <= moveMarkerLimit
}
