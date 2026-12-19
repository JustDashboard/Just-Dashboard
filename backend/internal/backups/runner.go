package backups

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"filippo.io/age"

	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
)

// Runner executes backup jobs. Only one run per job may be in flight: a slow
// job whose schedule fires again would otherwise pile up transfers and fight
// itself over the staging directory.
type Runner struct {
	store        *Store
	stage        string
	log          *slog.Logger
	mu           sync.Mutex
	pauseRetries map[string]containerPause // last checkpoint of a failed resume, keyed by full ID
	capturing    map[int64]bool            // run IDs owning live pause reservations
	running      map[int64]string          // job to keeper, empty for an ordinary destination
	moving       map[string]bool
	// Retention must reserve deletion atomically against new readers. A
	// check-then-delete of a reference count still lets a restore race pruning.
	artifactMu      sync.RWMutex
	restoreMu       sync.Mutex
	pauseRecoveryMu sync.Mutex
	recovery        RecoveryChecker
	dashboard       func() DashboardCoverage
	sqliteSnapshot  SQLiteSnapshotter
	// liveSQLite names the SQLite files this process writes all the time,
	// snapshotted whenever a job archives them (WithLiveSQLite).
	liveSQLite func() []string
	// disposable are folders no archive needs (WithDisposable).
	disposable []string
	databases  DatabaseDumper
	pauser     ContainerPauser
	volumes    VolumeProvisioner
	// importMu keeps two imports of one archive from both adopting it.
	importMu sync.Mutex
	// keptRoot is where this server keeps its backup partners' folders
	// (WithKeptFolders).
	keptRoot string
	// made is when this runner was made: a read folder in staging older
	// than it is an earlier process's (removeStaleReads).
	made time.Time
}

func NewRunner(store *Store, stageDir string, log *slog.Logger) *Runner {
	return &Runner{
		store: store, stage: stageDir, log: log,
		pauseRetries: map[string]containerPause{}, capturing: map[int64]bool{},
		running: map[int64]string{}, moving: map[string]bool{}, made: time.Now(),
	}
}

// WithDisposable names folders the program rebuilds or throws away by itself —
// the dashboard's name index, its thumbnails and its unfinished uploads. A job
// whose sources contain one leaves it out, and is not asked to list it: the
// jobs people saved before these folders existed exclude nothing of the kind.
func (r *Runner) WithDisposable(dirs ...string) *Runner {
	for _, dir := range dirs {
		r.disposable = append(r.disposable, filepath.Clean(dir))
	}
	return r
}

// leftOut says why a run passes over a folder inside one of its sources, or
// nothing when it archives it. The Files page's Trash is passed over wherever
// it stands, one per filesystem: what somebody deleted, a password file among
// it, must not travel on to every destination for as long as the Trash keeps
// it. A job naming such a folder as a source still gets it.
func (r *Runner) leftOut(path string, info os.FileInfo) string {
	switch {
	case !info.IsDir():
		return ""
	case files.IsTrashFolderName(info.Name()):
		return "what the Files page deleted is not backed up"
	case slices.Contains(r.disposable, path):
		return "the dashboard makes it again by itself"
	}
	return ""
}

// beginRead marks a run's artifact as in use and returns the release.
func (r *Runner) beginRead() (func(), error) {
	if !r.artifactMu.TryRLock() {
		return nil, errors.New("backup retention is removing an artifact; retry the read")
	}
	var once sync.Once
	return func() { once.Do(r.artifactMu.RUnlock) }, nil
}

func (r *Runner) IsRunning(jobID int64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.running[jobID]
	return ok
}

var ErrAlreadyRunning = fmt.Errorf("a run for this job is already in progress")

// A fresh process cannot resume a partially captured archive. Mark it failed
// before scheduling new work, retaining the record for diagnosis.
func (r *Runner) RecoverInterruptedRuns(ctx context.Context) error {
	r.mu.Lock()
	if len(r.running) != 0 {
		r.mu.Unlock()
		return ErrAlreadyRunning
	}
	err := r.markInterrupted(ctx, 0, "")
	r.mu.Unlock()
	return errors.Join(err, r.recoverPauses(ctx))
}

// Only startup can interrupt every unfinished run. A worker fault must
// preserve concurrent jobs and an archive already completed before pruning.
func (r *Runner) markInterrupted(ctx context.Context, runID int64, log string) error {
	_, err := r.store.st.DB.ExecContext(ctx, `UPDATE backup_runs
		SET status='failed',ended_at=?,log=substr(log || ?, -16000)
		WHERE status='running' AND (?=0 OR id=?)`,
		time.Now().UTC().Unix(), log+"\nFAILED: backup was interrupted before completion\n", runID, runID)
	return err
}

// Execute performs one backup end to end: archive, transfer, prune. It returns
// once the run is recorded, so a manual trigger can report the outcome.
func (r *Runner) Execute(ctx context.Context, jobID int64, trigger string) (*Run, error) {
	return r.execute(ctx, jobID, trigger, "", "")
}

// ExecuteForHub records the link and command only on the run it starts.
func (r *Runner) ExecuteForHub(ctx context.Context, jobID int64, serverID, commandID string) (*Run, error) {
	return r.execute(ctx, jobID, "hub_link", serverID, commandID)
}

func (r *Runner) execute(ctx context.Context, jobID int64, trigger, serverID, commandID string) (*Run, error) {
	job, err := r.store.Get(ctx, jobID)
	if err != nil {
		return nil, err
	}
	if job.Imported {
		return nil, ErrImportedJob
	}
	if job.Peer != "" && !job.Encrypt {
		return nil, ErrPartnerEncryption
	}
	release, err := r.reserveJob(job, false)
	if err != nil {
		return nil, err
	}
	defer release()
	runID, err := r.store.StartRun(ctx, jobID, trigger)
	if err != nil {
		return nil, err
	}
	return r.finishBackup(ctx, job, runID, serverID, commandID, nil)
}

func (r *Runner) finishBackup(ctx context.Context, job *Job, runID int64, serverID, commandID string, move *moveRun) (*Run, error) {
	jobID := job.ID
	var logBuf bytes.Buffer

	// The supervisor keeps the server alive, so there may be no restart
	// to settle this row. Let it report the fault after the row is safe.
	defer func() {
		if fault := recover(); fault != nil {
			finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			defer cancel()
			if err := r.markInterrupted(finishCtx, runID, logBuf.String()); err != nil {
				r.log.Error("could not mark an interrupted backup", "run", runID, "err", err)
			}
			panic(fault)
		}
	}()

	artifact, size, manifest, err := r.capture(ctx, job, runID, &logBuf, move)
	status := StatusSuccess
	if err != nil {
		status = StatusFailed
		fmt.Fprintf(&logBuf, "\nFAILED: %v\n", err)
		r.log.Error("backup failed", "job", job.Name, "err", err)
	}
	// The run record is written even on failure — a backup that silently did
	// not happen is worse than one that visibly broke.
	finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	if finErr := r.store.finishRun(finishCtx, runID, status, artifact, size, logBuf.String(), manifest); finErr != nil {
		return nil, finErr
	}
	if status == StatusSuccess {
		if job.Recovery != nil && job.Recovery.Automatic {
			if _, verifyErr := r.VerifyRestoreBy(ctx, runID, RestoreAutomatic); errors.Is(verifyErr, ErrRestoreTestRunning) {
				// Not a failed check: none ran. The run's log says so, where
				// the run's page shows it, and the next run or Verify restore
				// tests it.
				r.skippedAutomaticTest(ctx, runID, skipAutomaticTestNote)
				r.log.Warn("the automatic restore test was skipped: another restore test was running", "job", job.Name, "run", runID)
			} else if errors.Is(verifyErr, ErrNoSpace) {
				// No verdict either: staging had no room for it.
				r.skippedAutomaticTest(ctx, runID, noRoomAutomaticTestNote)
				r.log.Warn("the automatic restore test could not run: staging is short of free space", "job", job.Name, "run", runID, "err", verifyErr)
			} else if errors.Is(verifyErr, ErrRuntimeUnreachable) {
				r.skippedAutomaticTest(ctx, runID, unreachableAutomaticTestNote)
				r.log.Warn("the automatic restore test could not run: Docker does not answer", "job", job.Name, "run", runID, "err", verifyErr)
			} else if verifyErr != nil {
				r.log.Warn("backup recovery check failed", "job", job.Name, "run", runID)
			}
		}
		notes, pruneErr := r.prune(ctx, job)
		if pruneErr != nil {
			r.log.Warn("retention prune failed", "job", job.Name, "err", pruneErr)
			notes = append(notes, pruneErr.Error())
		}
		// The run stays a success: its own archive is whole. What retention
		// could not remove is said where the job's page shows it.
		for _, note := range notes {
			r.appendRunLog(ctx, runID, "\n"+note+"\n")
		}
	}
	readCtx, readCancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer readCancel()
	// A successful archive is already visible to the Backups page. Publish
	// its receipt only after automatic verification and pruning have returned.
	// On interruption an unconfirmed archive cannot release Hub maintenance.
	if serverID != "" && commandID != "" {
		if _, err := r.store.st.DB.ExecContext(readCtx, `UPDATE backup_runs SET hub_server_id=?,hub_command_id=?
			WHERE id=? AND job_id=? AND trigger='hub_link' AND status IN ('success','failed')`, serverID, commandID, runID, jobID); err != nil {
			return nil, err
		}
	}
	return r.store.Run(readCtx, runID)
}

// skipAutomaticTestNote is what a run's log says when its automatic restore
// test did not run because another held the one place.
const skipAutomaticTestNote = "\nSKIPPED: the automatic restore test did not run, because another restore test (from the Backups page, Just Hub or a deployment) was running. Use Verify restore to test this run.\n"

// noRoomAutomaticTestNote is what it says when the test was refused, or
// stopped, because staging was short of free space (keepStagingRoom).
const noRoomAutomaticTestNote = "\nSKIPPED: the automatic restore test could not run to its end, because the dashboard's staging folder is short of free space. Free some, then use Verify restore to test this run.\n"

// unreachableAutomaticTestNote is what it says when Docker, which runs the
// recovery image, did not answer.
const unreachableAutomaticTestNote = "\nSKIPPED: the automatic restore test could not run to its end, because Docker does not answer. Once it does, use Verify restore to test this run.\n"

func (r *Runner) skippedAutomaticTest(ctx context.Context, runID int64, note string) {
	r.appendRunLog(ctx, runID, note)
}

// appendRunLog adds to a run's log once the run is recorded, for what
// happens after its archive is written.
func (r *Runner) appendRunLog(ctx context.Context, runID int64, note string) {
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	if _, err := r.store.st.DB.ExecContext(writeCtx, `UPDATE backup_runs SET log=substr(log || ?, -16000) WHERE id=?`, note, runID); err != nil {
		r.log.Warn("could not add to a run's log", "run", runID, "err", err)
	}
}

func (r *Runner) performWithManifest(ctx context.Context, job *Job, runID int64, logBuf *bytes.Buffer) (string, int64, *Manifest, error) {
	return r.capture(ctx, job, runID, logBuf, nil)
}

func (r *Runner) capture(ctx context.Context, job *Job, runID int64, logBuf *bytes.Buffer, move *moveRun) (string, int64, *Manifest, error) {
	if err := r.store.ValidatePaths(job); err != nil {
		return "", 0, nil, err
	}
	manifest := newManifest(job)
	// Without its origin the archive is whole and restores here; only the
	// manifest beside it, for another server to import it by, is left out.
	if origin, err := r.store.origin(ctx, job, runID, time.Now()); err == nil {
		manifest.Origin = origin
	} else {
		fmt.Fprintf(logBuf, "could not read this server's identity (%v); the archive is written without its manifest beside it\n", err)
	}
	r.annotateVolumes(ctx, manifest, logBuf)
	for _, source := range job.Sources {
		// A source that contains the staging directory would archive the
		// archive being written. The dashboard's own data directory is the
		// one source where that is legitimate — and it is excluded there.
		if relative, err := filepath.Rel(source, r.stage); err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) && !Excluded(r.stage, job.Excludes) {
			return "", 0, manifest, fmt.Errorf("backup staging %s must be outside every source directory, or excluded", r.stage)
		}
	}
	if err := os.MkdirAll(r.stage, 0o700); err != nil {
		return "", 0, nil, err
	}
	stage, err := os.MkdirTemp(r.stage, fmt.Sprintf("run-%d-", runID))
	if err != nil {
		return "", 0, nil, err
	}
	defer os.RemoveAll(stage)
	if move != nil {
		if err := move.beforeCapture(ctx, job, manifest); err != nil {
			return "", 0, manifest, err
		}
	}
	snapshots, snapshotEvidence, err := r.prepareSQLiteSnapshots(ctx, job, stage)
	if err != nil {
		return "", 0, manifest, err
	}
	manifest.SQLiteSnapshots = snapshotEvidence
	dumps, dumpEvidence, err := r.prepareDatabaseDumps(ctx, job, stage, logBuf)
	if err != nil {
		return "", 0, manifest, err
	}
	manifest.DatabaseDumps = dumpEvidence
	var seal *archiveSeal
	if job.Encrypt {
		identity, _, err := r.store.archiveIdentity(ctx, true)
		if err != nil {
			return "", 0, manifest, err
		}
		seal = newArchiveSeal(identity)
	}
	name := artifactName(job, runID, time.Now())
	if move != nil {
		name = move.Archive.filename()
	}
	local := filepath.Join(stage, name)

	// Dumps come first, while the engines can still answer; the pause covers
	// only the filesystem walk, which is the one step a writing container
	// can corrupt.
	var size int64
	var count int
	err = r.withPausedContainers(ctx, runID, job.PauseContainers, manifest, logBuf, func() error {
		fmt.Fprintf(logBuf, "archiving %d source(s) and %d database dump(s) into %s\n", len(job.Sources), len(dumps), name)
		var walkErr error
		size, count, walkErr = r.archiveWithSnapshots(ctx, job, local, logBuf, seal, snapshots, dumps...)
		return walkErr
	})
	if err != nil {
		return "", 0, manifest, err
	}
	// Over the bytes the destination holds, so every later read proves the
	// ciphertext before it decrypts any of it.
	manifest.ArtifactDigest, err = fileDigest(ctx, local)
	if err != nil {
		return "", 0, manifest, err
	}
	manifest.Encryption = seal.evidence()
	manifest.ArtifactBytes = size
	manifest.Complete = true
	fmt.Fprintf(logBuf, "archived %d file(s), %d bytes\n", count, size)
	if seal != nil {
		fmt.Fprintf(logBuf, "encrypted with this server's backup key before leaving the server\n")
	}

	if move != nil {
		if err := r.sendMove(ctx, job, move, manifest, seal, local); err != nil {
			return "", 0, manifest, err
		}
		return remoteKey(job, name), size, manifest, nil
	}

	switch job.TargetKind {
	case TargetLocal:
		dest := filepath.Join(job.Target.Path, name)
		if err := os.MkdirAll(job.Target.Path, 0o700); err != nil {
			return "", 0, manifest, err
		}
		if err := moveFile(local, dest); err != nil {
			return "", 0, manifest, err
		}
		fmt.Fprintf(logBuf, "stored at %s\n", dest)
		r.writeSidecar(manifest, name, seal, logBuf, func(sidecar []byte) error {
			return writeNewFile(dest+sidecarSuffix, sidecar)
		})
		return dest, size, manifest, nil

	case TargetS3, TargetB2, TargetSFTP, TargetRclone:
		// The staging copy is removed once uploaded; keeping it would double
		// the disk cost of every backup.
		defer os.Remove(local)
		secrets, err := r.store.Secrets(ctx, job.ID)
		if err != nil {
			return "", 0, manifest, err
		}
		key := remoteKey(job, name)
		pinnedBefore := job.Target.HostKey
		fmt.Fprintf(logBuf, "uploading to %s\n", remoteLabel(job, key))
		if err := uploadArtifact(ctx, job, secrets, r.store.Pinner(job.ID), key, local); err != nil {
			return "", 0, manifest, err
		}
		if pinnedBefore == "" && job.Target.HostKey != "" {
			// The archive remembers the key it was written under, so its
			// restore insists on the same server.
			manifest.Target.HostKey, manifest.Target.HostKeyFingerprint = job.Target.HostKey, job.Target.HostKeyFingerprint
			fmt.Fprintf(logBuf, "pinned the server's host key %s\n", job.Target.HostKeyFingerprint)
		}
		fmt.Fprintf(logBuf, "upload complete\n")
		r.writeSidecar(manifest, name, seal, logBuf, func(sidecar []byte) error {
			staged := local + sidecarSuffix
			if err := writeNewFile(staged, sidecar); err != nil {
				return err
			}
			defer os.Remove(staged)
			return uploadArtifact(ctx, job, secrets, r.store.Pinner(job.ID), key+sidecarSuffix, staged)
		})
		return key, size, manifest, nil

	default:
		return "", 0, manifest, fmt.Errorf("unknown target kind %q", job.TargetKind)
	}
}

// archiveWithSnapshots writes the archive to dest: through seal's encryption
// when it has one, so no plaintext copy of an encrypted archive is ever on disk.
func (r *Runner) archiveWithSnapshots(ctx context.Context, job *Job, dest string, logBuf *bytes.Buffer, seal *archiveSeal, snapshots map[string]string, extras ...archiveExtra) (int64, int, error) {
	f, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	if err != nil {
		return 0, 0, err
	}
	defer f.Close()

	var out io.Writer = f
	var sealed io.WriteCloser
	if seal != nil {
		if sealed, err = age.Encrypt(f, seal.recipient); err != nil {
			return 0, 0, err
		}
		out = io.MultiWriter(sealed, seal)
	}
	gz := gzip.NewWriter(out)
	tw := tar.NewWriter(gz)

	count := 0
	archivedSnapshots := map[string]bool{}
	// A destination inside a source would put every earlier archive into
	// the next one. A save refuses that now; a job saved before still runs,
	// and passes over its own destination.
	ownDestination, saidOwn := "", false
	if job.TargetKind == TargetLocal && strings.TrimSpace(job.Target.Path) != "" {
		ownDestination = filepath.Clean(job.Target.Path)
	}
	for index, source := range job.Sources {
		if ctx.Err() != nil {
			return 0, count, ctx.Err()
		}
		root := filepath.Clean(source)
		walkErr := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if err != nil {
				return fmt.Errorf("cannot archive %s: %w", path, err)
			}
			if sqliteSidecar(path, snapshots) {
				return nil
			}
			if ownDestination != "" && info.IsDir() && path == ownDestination {
				if !saidOwn {
					fmt.Fprintf(logBuf, "left out %s: it is where this backup writes its archives\n", path)
					saidOwn = true
				}
				return filepath.SkipDir
			}
			if Excluded(path, job.Excludes) {
				if info.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if path != root {
				// A listener recreates its socket. Skip only this entry so the
				// walk still reaches its siblings, even in a terminal folder.
				if info.Mode()&os.ModeSocket != 0 {
					fmt.Fprintf(logBuf, "left out %s: Unix socket\n", path)
					return nil
				}
				if why := r.leftOut(path, info); why != "" {
					fmt.Fprintf(logBuf, "left out %s: %s\n", path, why)
					return filepath.SkipDir
				}
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			link := ""
			if info.Mode()&os.ModeSymlink != 0 {
				link, err = os.Readlink(path)
				if err != nil {
					return fmt.Errorf("cannot archive %s: %w", path, err)
				}
			}
			hdr, err := tar.FileInfoHeader(info, link)
			if err != nil {
				return fmt.Errorf("cannot archive %s: %w", path, err)
			}
			hdr.Name = filepath.ToSlash(filepath.Join(fmt.Sprintf("source-%04d", index+1), rel))
			readPath := path
			if snapshot, ok := snapshots[path]; ok {
				if !info.Mode().IsRegular() {
					return errors.New("SQLite source changed type during backup")
				}
				readPath = snapshot
				info, err = os.Stat(snapshot)
				if err != nil {
					return err
				}
				hdr.Size = info.Size()
				archivedSnapshots[path] = true
			}
			if err := tw.WriteHeader(hdr); err != nil {
				return fmt.Errorf("cannot archive %s: %w", path, err)
			}
			if !info.Mode().IsRegular() {
				return nil
			}
			src, err := os.Open(readPath)
			if err != nil {
				return err
			}
			defer src.Close()
			if _, err := io.Copy(tw, src); err != nil {
				return fmt.Errorf("cannot archive %s: %w", path, err)
			}
			after, err := src.Stat()
			if err != nil {
				return err
			}
			if after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
				return fmt.Errorf("source changed while archiving %s; use an application-consistent snapshot", path)
			}
			count++
			return nil
		})
		if walkErr != nil {
			tw.Close()
			gz.Close()
			return 0, count, walkErr
		}
	}
	if len(archivedSnapshots) != len(snapshots) {
		tw.Close()
		gz.Close()
		return 0, count, errors.New("a configured SQLite snapshot was excluded from the archive")
	}
	for _, extra := range extras {
		if err := archiveStagedFile(tw, extra); err != nil {
			tw.Close()
			gz.Close()
			return 0, count, err
		}
		count++
	}
	if err := tw.Close(); err != nil {
		gz.Close()
		return 0, count, err
	}
	if err := gz.Close(); err != nil {
		return 0, count, err
	}
	// The last chunk is written only here, and without it the archive is
	// one age refuses as truncated.
	if sealed != nil {
		if err := sealed.Close(); err != nil {
			return 0, count, err
		}
	}
	st, err := f.Stat()
	if err != nil {
		return 0, count, err
	}
	return st.Size(), count, f.Close()
}

// archiveStagedFile adds one staged file (a database dump) under its own
// archive root. The header is built from the file itself, so a dump that
// changed after it was digested fails the run rather than being misrecorded.
func archiveStagedFile(tw *tar.Writer, extra archiveExtra) error {
	info, err := os.Lstat(extra.path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("staged file %s is not a regular file", extra.archivePath)
	}
	header, err := tar.FileInfoHeader(info, "")
	if err != nil {
		return err
	}
	header.Name = extra.archivePath
	header.Mode = 0o600
	if err := tw.WriteHeader(header); err != nil {
		return err
	}
	src, err := os.Open(extra.path)
	if err != nil {
		return err
	}
	defer src.Close()
	written, err := io.Copy(tw, src)
	if err != nil {
		return err
	}
	if written != info.Size() {
		return fmt.Errorf("staged file %s changed while archiving", extra.archivePath)
	}
	return nil
}

// Excluded matches a path against glob patterns, testing both the full path
// and the base name so "*.log" and "/var/cache/*" both behave as expected.
// A trailing slash is read as the folder it names: a save trims it now
// (normaliseExcludes), and jobs saved before that still carry it.
func Excluded(path string, patterns []string) bool {
	base := filepath.Base(path)
	for _, p := range patterns {
		if p != "/" {
			p = strings.TrimRight(p, "/")
		}
		if p == "" {
			continue
		}
		if ok, _ := filepath.Match(p, base); ok {
			return true
		}
		if ok, _ := filepath.Match(p, path); ok {
			return true
		}
		if strings.HasPrefix(path, strings.TrimSuffix(p, "/")+"/") {
			return true
		}
	}
	return false
}

// writeSidecar puts the finished manifest beside the archive. A failure is
// the log's to say and not the run's: the archive is whole and restores here,
// and only an import on another server needs what is beside it.
func (r *Runner) writeSidecar(manifest *Manifest, name string, seal *archiveSeal, logBuf *bytes.Buffer, put func([]byte) error) {
	if manifest.Origin == nil {
		return
	}
	sidecar, err := newSidecar(name, manifest, seal)
	if err == nil {
		err = put(sidecar)
	}
	if err != nil {
		fmt.Fprintf(logBuf, "could not write the manifest beside the archive (%v); another server cannot import this archive\n", err)
		r.log.Warn("backup manifest was not written beside its archive", "archive", name, "err", err)
		return
	}
	fmt.Fprintf(logBuf, "wrote the manifest beside the archive as %s%s\n", name, sidecarSuffix)
}

// writeNewFile creates a file that must not exist yet, private to the owner.
func writeNewFile(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	return f.Close()
}

// prune enforces retention, deleting the artifacts beyond the keep count or
// older than the keep age from both the destination and the run history.
//
// An imported job is never pruned, and neither is an imported run: those
// archives were written by another server, which may still be keeping them
// by its own rules, and this one has no business deleting them.
//
// notes are the older archives it could not remove and went on past, one
// line each, for the run's log.
func (r *Runner) prune(ctx context.Context, job *Job) (notes []string, err error) {
	if job.Imported {
		return nil, nil
	}
	if job.Retention <= 0 && job.RetentionDays <= 0 {
		return nil, nil
	}
	runs, err := r.store.SuccessfulRuns(ctx, job.ID)
	if err != nil {
		return nil, err
	}
	expired := pruneCandidates(runs, job.Retention, job.RetentionDays, time.Now())
	if len(expired) == 0 {
		return nil, nil
	}
	var secrets *TargetSecrets
	if job.TargetKind != TargetLocal {
		if secrets, err = r.store.Secrets(ctx, job.ID); err != nil {
			return nil, err
		}
	}
	for _, old := range expired {
		if old.Imported {
			continue
		}
		if !r.artifactMu.TryLock() {
			// It will be pruned by the next run. Deleting an artifact out
			// from under a restore in progress buys nothing and costs the
			// operator the restore.
			r.log.Info("skipping retention prune of a run being read", "run", old.ID)
			continue
		}
		pruneErr := func() error {
			defer r.artifactMu.Unlock()
			var active bool
			if err := r.store.st.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM backup_restore_tests WHERE run_id=? AND state IN ('running','cleanup_failed'))`, old.ID).Scan(&active); err != nil {
				return err
			}
			if active {
				return nil
			}
			archivedJob := archiveJob(job, old)
			switch archivedJob.TargetKind {
			case TargetLocal:
				path, err := r.store.paths.ResolveEntry(old.Artifact)
				if err != nil {
					return fmt.Errorf("could not remove the older backup %s: %w", old.Artifact, err)
				}
				if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
					return fmt.Errorf("could not remove the older backup %s: %w", old.Artifact, err)
				}
				if hasSidecar(old) {
					_ = os.Remove(path + sidecarSuffix)
				}
			default:
				if secrets == nil {
					if secrets, err = r.store.Secrets(ctx, job.ID); err != nil {
						return err
					}
				}
				target, pin := r.store.transferJob(job, old)
				if err := deleteArtifact(ctx, target, secrets, pin, old.Artifact); err != nil {
					r.log.Warn("could not delete remote artifact", "key", old.Artifact, "err", err)
					notes = append(notes, fmt.Sprintf("could not remove the older backup %s: %v", old.Artifact, err))
					return nil
				}
				if hasSidecar(old) {
					if err := deleteArtifact(ctx, target, secrets, pin, old.Artifact+sidecarSuffix); err != nil {
						r.log.Warn("could not delete the manifest beside a pruned archive", "key", old.Artifact, "err", err)
					}
				}
			}
			return r.store.DeleteRun(ctx, old.ID)
		}()
		if pruneErr != nil {
			return notes, pruneErr
		}
	}
	return notes, nil
}

// hasSidecar says whether a run's archive was written with its manifest beside
// it, which arrived with the manifest's origin.
func hasSidecar(run *Run) bool {
	return run.Manifest != nil && run.Manifest.Origin != nil
}

// pruneCandidates picks, from runs sorted newest first, the ones retention
// no longer keeps: everything past the count, and everything older than the
// age. The newest successful artifact survives both rules — a job whose
// schedule quietly stopped firing must not age its last good backup away.
func pruneCandidates(runs []*Run, keep, keepDays int, now time.Time) []*Run {
	var out []*Run
	cutoff := time.Time{}
	if keepDays > 0 {
		cutoff = now.Add(-time.Duration(keepDays) * 24 * time.Hour)
	}
	for i, run := range runs {
		if i == 0 {
			continue
		}
		if (keep > 0 && i >= keep) || (keepDays > 0 && run.StartedAt.Before(cutoff)) {
			out = append(out, run)
		}
	}
	return out
}

// Publishing must never replace an existing artifact. A hard link is atomic
// on one filesystem; exclusive creation preserves that guarantee across devices.
func moveFile(src, dst string) error {
	if err := os.Link(src, dst); err == nil {
		return os.Remove(src)
	} else if errors.Is(err, os.ErrExist) {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(dst)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(dst)
		return err
	}
	return os.Remove(src)
}

func artifactName(job *Job, runID int64, at time.Time) string {
	name := sanitise(job.Name)
	if len(name) > 80 {
		name = name[:80]
	}
	// IDs distinguish jobs with the same sanitized name; entropy also separates
	// restored database copies writing to a shared object-store prefix.
	out := fmt.Sprintf("%s-job%d-run%d-%s-%s.tar.gz", name, job.ID, runID,
		at.UTC().Format("20060102-150405"), rand.Text())
	if job.Encrypt {
		out += encryptedSuffix
	}
	return out
}

func sanitise(name string) string {
	var b strings.Builder
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
			b.WriteRune(r)
		default:
			b.WriteRune('-')
		}
	}
	out := b.String()
	if out == "" {
		return "backup"
	}
	return out
}
