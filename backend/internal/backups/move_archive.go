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
	"fmt"
	"io"
	"maps"
	"os"
	"path"
	"regexp"
	"strings"
	"sync/atomic"
	"syscall"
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
	TemplateDigest string            `json:"templateDigest"`
	ManifestDigest string            `json:"manifestDigest"`
	SidecarDigest  string            `json:"sidecarDigest"`
	CapturedAt     time.Time         `json:"capturedAt,omitzero"`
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

// MoveBusy checks sibling jobs at export. The worker still needs to
// reserve the keeper atomically when a backup is actually requested.
func (r *Runner) MoveBusy(keeper string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.moveBusyLocked(keeper)
}

func (r *Runner) moveBusyLocked(keeper string) bool {
	if r.moving[keeper] {
		return true
	}
	for _, peer := range r.running {
		if peer == keeper {
			return true
		}
	}
	return false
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
		if r.moveBusyLocked(job.Peer) {
			return nil, ErrAlreadyRunning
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
	planDigest string
	secrets    *TargetSecrets
	check      func(context.Context) error
}

// MoveTemplate is read from the production release. Only its digest and
// volume mapping travel in the signed statement between partners.
type MoveTemplate struct {
	Digest, Image string
	Volumes       map[string]string
}

// CheckMoveJob is used before a stop and again on the job read for the
// reservation. A path inferred from Docker's default layout is insufficient
// here. The spare requires one explicitly recorded volume per source.
func (r *Runner) CheckMoveJob(ctx context.Context, job *Job, template MoveTemplate) error {
	if job.Peer == "" || job.Imported || checkPartner(job) != nil || checkPartnerPin(job) != nil ||
		job.Target.Path != "/backups" || len(job.Excludes) != 0 || len(job.DatabaseDumps) != 0 ||
		job.Recovery == nil || job.Recovery.Image != template.Image || job.Recovery.Validate() != nil ||
		!validSHA256(template.Digest) || !validMoveVolumes(template.Volumes) ||
		len(job.Sources) != len(template.Volumes) || r.volumes == nil {
		return ErrMoveArchive
	}
	seen := map[string]bool{}
	for _, source := range job.Sources {
		v, ok, err := r.volumes.VolumeAt(ctx, source)
		if err != nil || !ok || template.Volumes[v.Name] == "" || seen[v.Name] {
			return ErrMoveArchive
		}
		// A named Docker volume can be filled from the image if empty.
		// Refuse before downtime and repeat on the archive and restored copy.
		dir, err := os.OpenFile(source, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return ErrMoveArchive
		}
		entries, readErr := dir.Readdirnames(1)
		if errors.Join(readErr, dir.Close()) != nil || len(entries) == 0 {
			return ErrMoveArchive
		}
		seen[v.Name] = true
	}
	return nil
}

// PrepareMove reserves this command and exactly one run in one transaction,
// before the detached worker is acknowledged. Startup fails interrupted runs
// in the normal way. Their command and archive IDs remain spent.
func (r *Runner) PrepareMove(ctx context.Context, checked *Job, sender, commandID, project string, template MoveTemplate, check func(context.Context) error) (func(context.Context) error, error) {
	job, err := r.store.Get(ctx, checked.ID)
	if err != nil {
		return nil, err
	}
	if job.Revision != checked.Revision || check == nil || r.CheckMoveJob(ctx, job, template) != nil {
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
	m := &moveRun{
		moveStatement: moveStatement{Archive: a, TemplateDigest: template.Digest, Volumes: maps.Clone(template.Volumes)},
		planDigest:    job.Recovery.Digest(), secrets: secrets, check: check,
	}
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

// Check what the runner actually recorded, both before taking the snapshot
// and before publishing it. Keep this in step with MoveSpare.matches.
func (m *moveRun) matchesManifest(manifest *Manifest) bool {
	if manifest == nil || manifest.Version != 1 || manifest.Origin == nil ||
		manifest.Origin.JobID != m.Archive.JobID || manifest.Origin.RunID != m.Archive.RunID ||
		manifest.Origin.Recovery == nil || manifest.Origin.Recovery.Digest() != m.planDigest ||
		len(manifest.Excludes) != 0 || len(manifest.DatabaseDumps) != 0 ||
		len(m.Volumes) == 0 || len(manifest.Sources) != len(m.Volumes) {
		return false
	}
	found := map[string]bool{}
	for i, src := range manifest.Sources {
		if src.Kind != SourceVolume || src.ArchivePath != fmt.Sprintf("source-%04d", i+1) ||
			m.Volumes[src.Volume] == "" || found[src.Volume] {
			return false
		}
		found[src.Volume] = true
	}
	return true
}

// A source's name alone cannot establish coverage. Require exactly one
// matching root for each volume and check the directory in the sealed tar.
func (r *Runner) verifyMoveRoots(ctx context.Context, manifest *Manifest, m *moveRun, local string) error {
	if !m.matchesManifest(manifest) || !manifest.Complete || manifest.Encryption == nil ||
		!validSHA256(manifest.ArtifactDigest) || manifest.ArtifactBytes <= 0 {
		return ErrMoveArchive
	}
	wanted := map[string]bool{}
	for _, source := range manifest.Sources {
		wanted[source.ArchivePath] = false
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
	populated := map[string]bool{}
	hasData := false
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		name := strings.TrimSuffix(header.Name, "/")
		root, _, nested := strings.Cut(name, "/")
		seen, ok := wanted[root]
		if !ok || path.Clean(name) != name || (header.Typeflag != tar.TypeDir && header.Typeflag != tar.TypeReg) {
			return ErrMoveArchive
		}
		if !nested {
			if seen || header.Typeflag != tar.TypeDir {
				return ErrMoveArchive
			}
			wanted[root] = true
		} else {
			populated[root] = true
		}
		hasData = hasData || (header.Typeflag == tar.TypeReg && header.Size > 0)
	}
	if !hasData || len(populated) != len(wanted) {
		return ErrMoveArchive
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
