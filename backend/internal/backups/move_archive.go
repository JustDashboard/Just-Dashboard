package backups

import (
	"archive/tar"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"path"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"
)

// ProjectArchive is the public part of a signed backup. The volume bindings,
// key, sidecar and capture clock stay between the two backup partners.
type ProjectArchive struct {
	CommandID string `json:"commandId"`
	Sender    string `json:"sender"`
	Keeper    string `json:"keeper"`
	Project   string `json:"project"`
	JobID     int64  `json:"jobId"`
	RunID     int64  `json:"runId"`
	ArchiveID string `json:"archiveId"`
	SHA256    string `json:"sha256"`
}

const (
	moveAlphabet    = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
	moveMarker      = ".jd-recovery.json"
	moveMarkerLimit = 64 << 10
	// This acknowledgement lives in the root-owned top of the SFTP chroot.
	MoveAck = "/archive-received"
)

var (
	moveID         = regexp.MustCompile(`^[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
	moveProject    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	moveDigest     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	ErrMoveArchive = errors.New("the partner archive or its authenticated binding could not be verified")
)

func newArchiveID() string {
	var stamp [10]byte
	ms := time.Now().UnixMilli()
	for i := len(stamp) - 1; i >= 0; i-- {
		stamp[i] = moveAlphabet[ms&31]
		ms >>= 5
	}
	var random [10]byte
	rand.Read(random[:])
	return string(stamp[:]) + base32.NewEncoding(moveAlphabet).EncodeToString(random[:])
}

func (a ProjectArchive) validIDs() bool {
	return moveID.MatchString(a.CommandID) && moveID.MatchString(a.ArchiveID) &&
		partnerIDRule.MatchString(a.Sender) && partnerIDRule.MatchString(a.Keeper) && a.Sender != a.Keeper &&
		moveProject.MatchString(a.Project) && a.JobID > 0 && a.JobID <= 1<<53-1 && a.RunID > 0 && a.RunID <= 1<<53-1
}

func (a ProjectArchive) filename() string { return a.ArchiveID + ".tar.gz.age" }

type moveStatement struct {
	Archive        ProjectArchive    `json:"archive"`
	ManifestDigest string            `json:"manifestDigest"`
	SidecarDigest  string            `json:"sidecarDigest"`
	CapturedAt     time.Time         `json:"capturedAt"`
	Volumes        map[string]string `json:"volumes"`
}

type signedMove struct {
	Statement moveStatement `json:"statement"`
	Signature []byte        `json:"signature"`
}

func (m moveStatement) message() []byte {
	raw, _ := json.Marshal(m)
	return append([]byte("just-dashboard/partner-archive/v1\x00"), raw...)
}

func moveHash(raw []byte) string {
	digest := sha256.Sum256(raw)
	return "sha256:" + hex.EncodeToString(digest[:])
}

func validMoveVolumes(volumes map[string]string) bool {
	if len(volumes) == 0 {
		return false
	}
	seen := map[string]bool{}
	for name, target := range volumes {
		if !validVolumeName(name) || !path.IsAbs(target) || target == "/" || target != path.Clean(target) ||
			strings.ContainsRune(target, 0) || seen[target] {
			return false
		}
		seen[target] = true
	}
	return true
}

// JobBusy is the Run now preflight. The worker reserves the slot again
// under the same mutex because a scheduled run may have begun since.
func (r *Runner) JobBusy(job *Job) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, busy := r.running[job.ID]
	return busy || r.moving[job.Peer]
}

// An exact run is exclusive across every job for this keeper. Two ordinary
// jobs sharing a schedule retain their existing independent slots.
func (r *Runner) reserveJob(job *Job, exact bool) (func(), error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, busy := r.running[job.ID]; busy || r.moving[job.Peer] {
		return nil, ErrAlreadyRunning
	}
	if exact {
		for _, peer := range r.running {
			if peer == job.Peer {
				return nil, ErrAlreadyRunning
			}
		}
		r.moving[job.Peer] = true
	}
	r.running[job.ID] = job.Peer
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		delete(r.running, job.ID)
		if exact {
			delete(r.moving, job.Peer)
		}
	}, nil
}

type moveRun struct {
	moveStatement
	secrets *TargetSecrets
	check   func(context.Context) error
}

// PrepareMove reserves this command and exactly one run in one transaction,
// before the detached worker is acknowledged. Startup fails interrupted runs
// in the normal way. Their command and archive IDs remain spent.
func (r *Runner) PrepareMove(ctx context.Context, checked *Job, sender, commandID, project string, volumes map[string]string, check func(context.Context) error) (func(context.Context) error, error) {
	job, err := r.store.Get(ctx, checked.ID)
	if err != nil {
		return nil, err
	}
	if job.Revision != checked.Revision || job.Peer == "" || job.Imported || checkPartner(job) != nil ||
		checkPartnerPin(job) != nil || job.Target.Path != "/backups" || len(job.Excludes) != 0 ||
		!validMoveVolumes(volumes) || check == nil {
		return nil, ErrMoveArchive
	}
	release, err := r.reserveJob(job, true)
	if err != nil {
		return nil, err
	}
	started := false
	defer func() {
		if !started {
			release()
		}
	}()
	secrets, err := r.store.Secrets(ctx, job.ID)
	if err != nil {
		return nil, err
	}
	if _, err := moveSigner(secrets); err != nil {
		return nil, err
	}
	tx, err := r.store.st.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	a := ProjectArchive{CommandID: commandID, Sender: sender, Keeper: job.Peer, Project: project, JobID: job.ID, ArchiveID: newArchiveID()}
	if err := tx.QueryRowContext(ctx, `INSERT INTO backup_runs(job_id,started_at,status,trigger)
		SELECT id,?,'running','hub_link' FROM backup_jobs WHERE id=? AND revision=? AND peer=?
		AND NOT EXISTS (SELECT 1 FROM backup_runs r JOIN backup_jobs j ON j.id=r.job_id WHERE j.peer=? AND r.status='running')
		RETURNING id`, time.Now().Unix(), job.ID, job.Revision, job.Peer, job.Peer).Scan(&a.RunID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrAlreadyRunning
		}
		return nil, err
	}
	if !a.validIDs() {
		return nil, ErrMoveArchive
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO backup_move_archives(command_id,archive_id,sender,keeper,job_id,run_id,project) VALUES(?,?,?,?,?,?,?)`,
		a.CommandID, a.ArchiveID, a.Sender, a.Keeper, a.JobID, a.RunID, a.Project); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	started = true
	m := &moveRun{moveStatement: moveStatement{Archive: a, Volumes: maps.Clone(volumes)}, secrets: secrets, check: check}
	var taken atomic.Bool
	return func(ctx context.Context) error {
		if !taken.CompareAndSwap(false, true) {
			return ErrAlreadyRunning
		}
		defer release()
		run, err := r.finishBackup(ctx, job, a.RunID, sender, commandID, m)
		if err != nil {
			return err
		}
		if run.Status != StatusSuccess {
			return ErrMoveArchive
		}
		return nil
	}, nil
}

func moveSigner(secrets *TargetSecrets) (ssh.Signer, error) {
	if secrets == nil || secrets.Password != "" || secrets.Passphrase != "" {
		return nil, ErrMoveArchive
	}
	signer, err := ssh.ParsePrivateKey([]byte(secrets.PrivateKey))
	if err != nil || signer.PublicKey().Type() != ssh.KeyAlgoED25519 {
		return nil, ErrMoveArchive
	}
	return signer, nil
}

// A source's name alone cannot establish coverage. Require exactly one
// matching root for each volume and check the directory in the sealed tar.
func (r *Runner) verifyMoveRoots(ctx context.Context, manifest *Manifest, volumes map[string]string, local string) error {
	if manifest == nil || !manifest.Complete || manifest.Encryption == nil || len(manifest.Excludes) != 0 {
		return ErrMoveArchive
	}
	wanted := map[string]bool{}
	found := map[string]bool{}
	for _, source := range manifest.Sources {
		name, ok := source.SourceVolume()
		if !ok || volumes[name] == "" {
			continue
		}
		if found[name] {
			return ErrMoveArchive
		}
		found[name] = true
		wanted[source.ArchivePath] = false
	}
	if len(wanted) != len(volumes) {
		return ErrMoveArchive
	}
	archive, err := r.archiveFile(ctx, &Run{Manifest: manifest}, local)
	if err != nil {
		return err
	}
	reader, close, err := archive.entriesWhile(ctx)
	if err != nil {
		return err
	}
	defer close()
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		if seen, ok := wanted[header.Name]; ok {
			if seen || header.Typeflag != tar.TypeDir {
				return ErrMoveArchive
			}
			wanted[header.Name] = true
		}
	}
	for _, seen := range wanted {
		if !seen {
			return ErrMoveArchive
		}
	}
	return nil
}

// SentArchive is present only on the exact latest completed run. The normal
// hub receipt is written after verification and retention have returned.
func (s *Store) SentArchive(ctx context.Context, job *Job) *ProjectArchive {
	run := job.LastRun
	if job.Imported || job.Peer == "" || !job.Encrypt || job.TargetKind != TargetSFTP || run == nil ||
		run.Status != StatusSuccess || run.HubCommandID == "" || run.Manifest == nil || run.Manifest.Encryption == nil ||
		!run.Manifest.Complete || run.Manifest.ArtifactBytes != run.SizeBytes || run.Manifest.Target != job.Target {
		return nil
	}
	a := ProjectArchive{CommandID: run.HubCommandID, Sender: run.HubServerID, Keeper: job.Peer, JobID: job.ID, RunID: run.ID}
	err := s.st.DB.QueryRowContext(ctx, `SELECT archive_id,project,sha256 FROM backup_move_archives
		WHERE command_id=? AND sender=? AND keeper=? AND job_id=? AND run_id=? AND binding!=''`,
		a.CommandID, a.Sender, a.Keeper, a.JobID, a.RunID).Scan(&a.ArchiveID, &a.Project, &a.SHA256)
	if err != nil || !a.validIDs() || !moveDigest.MatchString(a.SHA256) || run.Manifest.ArtifactDigest != "sha256:"+a.SHA256 ||
		run.Artifact != remoteKey(job, a.filename()) {
		return nil
	}
	return &a
}
