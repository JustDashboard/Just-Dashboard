package backups

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

// RecoveryPlan runs an application-owned checker against a disposable copy.
// The command receives the restored source namespaces at /restore; it never
// receives deployment credentials or access to the original source paths.
type RecoveryPlan struct {
	Image                string   `json:"image"`
	Command              []string `json:"command"`
	SchemaVersion        string   `json:"schemaVersion"`
	ExpectedOutputDigest string   `json:"expectedOutputDigest"`
	TimeoutSeconds       int      `json:"timeoutSeconds"`
	MaxBytes             int64    `json:"maxBytes"`
	Automatic            bool     `json:"automatic"`
}

func validSHA256(value string) bool {
	if len(value) != 71 || !strings.HasPrefix(value, "sha256:") {
		return false
	}
	_, err := hex.DecodeString(strings.TrimPrefix(value, "sha256:"))
	return err == nil && value == strings.ToLower(value)
}

func (p *RecoveryPlan) Validate() error {
	if p == nil {
		return nil
	}
	imageDigest := p.Image
	if _, digest, ok := strings.Cut(p.Image, "@"); ok {
		imageDigest = digest
	}
	if !validSHA256(imageDigest) || strings.ContainsAny(p.Image, " \t\r\n\x00") {
		return errors.New("the recovery check needs its image named by digest (sha256:…, or name@sha256:…), so the same image runs every time")
	}
	if len(p.Command) == 0 || len(p.Command) > 64 || strings.TrimSpace(p.Command[0]) == "" {
		return errors.New("the recovery check needs a command to run, with at most 63 arguments")
	}
	for _, arg := range p.Command {
		if len(arg) > 4096 || strings.ContainsRune(arg, 0) {
			return errors.New("an argument of the recovery check is longer than 4096 characters or holds a null character")
		}
	}
	if strings.TrimSpace(p.SchemaVersion) == "" || len(p.SchemaVersion) > 128 || strings.ContainsAny(p.SchemaVersion, "\x00\r\n") {
		return errors.New("the recovery check needs the version of the data it checks, on one line of at most 128 characters")
	}
	if !validSHA256(p.ExpectedOutputDigest) {
		return errors.New("the recovery check needs the output it prints when the data is good")
	}
	if p.ExpectedOutputDigest == "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" {
		return errors.New("the output the recovery check prints when the data is good cannot be empty")
	}
	if p.TimeoutSeconds == 0 {
		p.TimeoutSeconds = 60
	}
	if p.TimeoutSeconds < 1 || p.TimeoutSeconds > 300 {
		return errors.New("the recovery check's time limit must be between 1 and 300 seconds")
	}
	if p.MaxBytes == 0 {
		p.MaxBytes = 16 << 30
	}
	if p.MaxBytes < 1 || p.MaxBytes > 1<<40 {
		return errors.New("the recovery check's unpacking limit must be between 1 byte and 1 TiB")
	}
	return nil
}

func recoveryDigest(value any) string {
	encoded, _ := json.Marshal(value)
	digest := sha256.Sum256(encoded)
	return "sha256:" + hex.EncodeToString(digest[:])
}

func (p *RecoveryPlan) Digest() string { return recoveryDigest(p) }

type RestoreVerification struct {
	ID               int64      `json:"id"`
	RunID            int64      `json:"runId"`
	State            string     `json:"state"`
	StartedAt        time.Time  `json:"startedAt"`
	EndedAt          *time.Time `json:"endedAt,omitempty"`
	ArtifactDigest   string     `json:"artifactDigest"`
	ManifestDigest   string     `json:"manifestDigest"`
	PlanDigest       string     `json:"planDigest"`
	ApplicationImage string     `json:"applicationImage,omitempty"`
	SchemaVersion    string     `json:"schemaVersion"`
	OutputDigest     string     `json:"outputDigest,omitempty"`
	Entries          int        `json:"entries"`
	Bytes            int64      `json:"bytes"`
	CleanupComplete  bool       `json:"cleanupComplete"`
	Detail           string     `json:"detail,omitempty"`
	// Trigger is who started it (Restore*); empty on a record from before it
	// was kept.
	Trigger string `json:"trigger,omitempty"`
	// Interrupted: the dashboard stopped while it ran, and it was ended as
	// failed at the next start (RecoverRestoreChecks).
	Interrupted bool `json:"interrupted,omitempty"`
	// NoSpace: it stopped while unpacking because staging's free space fell
	// to the room a restore test leaves (keepStagingRoom). Failed, with no
	// verdict on the backup.
	NoSpace bool `json:"noSpace,omitempty"`
	// Unreachable: Docker stopped answering while it ran, so the recovery
	// image's check never gave an answer. Failed, with no verdict on the
	// backup, like NoSpace.
	Unreachable bool `json:"unreachable,omitempty"`
}

// CouldNotRun is a test that ended without a verdict on the backup: staging
// ran out of room, Docker stopped answering, or a restart cut it short.
func (v *RestoreVerification) CouldNotRun() bool {
	return v.NoSpace || v.Unreachable || v.Interrupted
}

// ErrRuntimeUnreachable is a restore test refused, or stopped, because the
// Docker daemon the recovery image runs on does not answer. It says nothing
// of the backup.
var ErrRuntimeUnreachable = errors.New("Docker does not answer")

// unreachableDetail is the sentence of a test Docker stopped answering during.
const unreachableDetail = "the restore test stopped: Docker stopped answering"

// cleanupOwedDetail is the sentence of a test whose check passed but whose
// clean-up did not finish, and cleanupDoneDetail its sentence once a later
// start or test has finished it.
const (
	cleanupOwedDetail = "temporary restore resources need cleanup; verification is not accepted"
	cleanupDoneDetail = "temporary restore resources were removed only later; verification is not accepted"
)

// ErrNoSpace is a restore test refused, or stopped, for want of free space in
// the dashboard's staging folder, which is on the disk its database is on.
var ErrNoSpace = errors.New("there is not enough free space in the dashboard's staging folder for this restore test")

// statStaging is the free and total bytes of the filesystem holding dir.
// Tests replace it.
var statStaging = func(dir string) (free, total int64, err error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, 0, err
	}
	return fsBytes(st.Bavail, int64(st.Bsize)), fsBytes(st.Blocks, int64(st.Bsize)), nil
}

// fsBytes is blocks of size bytes, held at the largest int64: a filesystem
// that reports a vast count (some FUSE ones say 2^64 - 1) would otherwise
// wrap to a negative free space and refuse every test.
func fsBytes(blocks uint64, size int64) int64 {
	if size <= 0 {
		return 0
	}
	if blocks > uint64(math.MaxInt64/size) {
		return math.MaxInt64
	}
	return int64(blocks) * size
}

// keepStagingRoom refuses with ErrNoSpace when writing need more bytes in dir
// would leave less free than a restore test always leaves: 1 GiB or 5% of the
// filesystem, whichever is larger. what says which step needs it.
func keepStagingRoom(dir string, need int64, what string) error {
	free, total, err := statStaging(dir)
	if err != nil {
		return err
	}
	margin := max(int64(1<<30), total/20)
	if free-need < margin {
		return fmt.Errorf("%w: %s needs about %s, and %s must stay free, but %s is free", ErrNoSpace,
			what, humanBytes(need), humanBytes(margin), humanBytes(free))
	}
	return nil
}

// humanBytes is n in the largest binary unit that keeps it at least 1.
func humanBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit && exp < 4; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGTP"[exp])
}

// restoreTestSize is what a restore test of run expects the archive to take:
// its recorded size, or the job's size limit when none was recorded.
func (r *Runner) restoreTestSize(ctx context.Context, run *Run) int64 {
	if run.SizeBytes > 0 {
		return run.SizeBytes
	}
	if run.Manifest != nil && run.Manifest.ArtifactBytes > 0 {
		return run.Manifest.ArtifactBytes
	}
	if job, err := r.store.Get(ctx, run.JobID); err == nil && job.Recovery != nil {
		return job.Recovery.MaxBytes
	}
	return 0
}

type RecoveryCheckRequest struct {
	VerificationID int64
	OwnerKey       string
	Directory      string
	Plan           RecoveryPlan
	Move           bool
}

type RecoveryCheckResult struct {
	ImageDigest  string
	OutputDigest string
}

// RecoveryChecker belongs to the runtime owner. Backups owns extraction,
// evidence, retention and recovery of interrupted verification attempts.
type RecoveryChecker interface {
	CheckRecovery(context.Context, RecoveryCheckRequest) (RecoveryCheckResult, error)
	CleanupRecovery(context.Context, int64, string) error
}

// RecoveryRuntime is a RecoveryChecker that can say whether the runtime its
// check needs answers now. Without it a test is tried and judged by its end.
type RecoveryRuntime interface {
	RecoveryReachable(context.Context) error
}

// recoveryUnreachable is ErrRuntimeUnreachable when the checker's runtime does
// not answer now, and nil when it does or the checker cannot say.
func (r *Runner) recoveryUnreachable(ctx context.Context) error {
	runtime, ok := r.recovery.(RecoveryRuntime)
	if !ok {
		return nil
	}
	probeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	if err := runtime.RecoveryReachable(probeCtx); err != nil {
		return fmt.Errorf("%w: %w", ErrRuntimeUnreachable, err)
	}
	return nil
}

func (r *Runner) WithRecoveryChecker(checker RecoveryChecker) *Runner {
	r.recovery = checker
	return r
}

// WithDashboardCoverage supplies the server's own policy. Resolve it at
// check time because request history may start after the runner is built.
func (r *Runner) WithDashboardCoverage(policy func() DashboardCoverage) *Runner {
	r.dashboard = policy
	return r
}

// Only a locally created, dashboard-only backup can use the required
// exclusions. Deployments, imports and moves still need unfiltered sources.
func (r *Runner) dashboardRestore(job *Job, run *Run, trigger string) bool {
	if r.dashboard == nil || job.Imported || run.Imported ||
		(trigger != "" && trigger != RestoreManual && trigger != RestoreAutomatic) {
		return false
	}
	d := r.dashboard()
	m := run.Manifest
	return len(job.Sources) == 1 && job.Sources[0] == d.Directory && len(job.DatabaseDumps) == 0 &&
		len(m.Sources) == 1 && m.Sources[0].Path == d.Directory && m.Sources[0].ArchivePath == "source-0001" &&
		len(m.DatabaseDumps) == 0 && validSHA256(m.ArtifactDigest) &&
		d.MatchesJob(job) && d.covered(m, job.Sources)
}

func (v *RestoreVerification) Matches(run *Run, plan *RecoveryPlan) bool {
	return v != nil && run != nil && run.Manifest != nil && plan != nil &&
		v.State == "passed" && v.CleanupComplete && v.RunID == run.ID &&
		v.ArtifactDigest == run.Manifest.ArtifactDigest && v.ManifestDigest == recoveryDigest(run.Manifest) &&
		v.PlanDigest == plan.Digest() && v.SchemaVersion == plan.SchemaVersion &&
		validSHA256(v.ApplicationImage) && v.OutputDigest == plan.ExpectedOutputDigest
}

func (s *Store) RestoreVerification(ctx context.Context, runID int64) (*RestoreVerification, error) {
	var raw string
	err := s.st.DB.QueryRowContext(ctx, `SELECT record_json FROM backup_restore_tests WHERE run_id=? ORDER BY id DESC LIMIT 1`, runID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var v RestoreVerification
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		return nil, err
	}
	return &v, nil
}

func (s *Store) saveRestoreVerification(ctx context.Context, record *RestoreVerification) error {
	_, err := s.st.DB.ExecContext(ctx, `UPDATE backup_restore_tests SET state=?,record_json=? WHERE id=?`, record.State, encodeJSON(record), record.ID)
	return err
}

var ErrRecoveryUnavailable = errors.New("isolated restore verification is unavailable")

// ErrRestoreTestRunning is a restore test refused because another holds the
// one place, whoever started it. It is ErrAlreadyRunning to errors.Is, as the
// callers that knew only that still test, but says which thing runs: "a run
// for this job is already in progress" read as a backup run.
var ErrRestoreTestRunning error = restoreTestRunning{}

type restoreTestRunning struct{}

func (restoreTestRunning) Error() string {
	return "a restore test is already running on this server; try again once it has ended"
}

func (restoreTestRunning) Is(target error) bool { return target == ErrAlreadyRunning }

// Who started a restore test, kept with its record so the Backups page can say
// it as a run's trigger is said.
const (
	RestoreManual     = "manual"
	RestoreAutomatic  = "automatic"
	RestoreDeployment = "deployment"
	RestoreHubLink    = "hub_link"
)

// VerifyRestore runs a restore test of runID now and returns once it ended.
func (r *Runner) VerifyRestore(ctx context.Context, runID int64) (*RestoreVerification, error) {
	return r.VerifyRestoreBy(ctx, runID, "")
}

// VerifyRestoreBy is VerifyRestore with who started it recorded (Restore*).
func (r *Runner) VerifyRestoreBy(ctx context.Context, runID int64, trigger string) (*RestoreVerification, error) {
	test, err := r.BeginRestoreTest(ctx, runID, trigger)
	if err != nil {
		return nil, err
	}
	return test.Run(ctx, nil)
}

// RestoreTest is a restore test admitted to run: it holds the one-at-a-time
// lock from BeginRestoreTest until Run ends or Release, so a caller that must
// answer before the work (the hub link's backup.verify, which then runs it for
// up to two hours) learns of a test already running, whoever started it,
// before it says the work began.
type RestoreTest struct {
	r       *Runner
	runID   int64
	trigger string
	// After is the highest restore test id when this one was admitted: its
	// record, once written, is the first of its run above it
	// (Store.RestoreTestAfter).
	After int64
	once  sync.Once
}

// BeginRestoreTest admits a restore test of runID, or says why it cannot run
// now: ErrRecoveryUnavailable, or ErrRestoreTestRunning while another test runs.
// Nothing is tested and no record is written until Run.
func (r *Runner) BeginRestoreTest(ctx context.Context, runID int64, trigger string) (*RestoreTest, error) {
	if r.recovery == nil {
		return nil, ErrRecoveryUnavailable
	}
	if !r.restoreMu.TryLock() {
		return nil, ErrRestoreTestRunning
	}
	t := &RestoreTest{r: r, runID: runID, trigger: trigger}
	if err := r.store.st.DB.QueryRowContext(ctx, `SELECT COALESCE(MAX(id),0) FROM backup_restore_tests`).Scan(&t.After); err != nil {
		t.Release()
		return nil, err
	}
	return t, nil
}

// Release lets another test run when this one is not going to.
func (t *RestoreTest) Release() { t.once.Do(t.r.restoreMu.Unlock) }

// Run tests the restore and records it, as the Backups page shows it. phase,
// when set, hears "restoring" as the archive is copied and unpacked and
// "checking" as the application check starts. The record comes back with an
// error when the test ran and did not pass; nil with an error when it could
// not start.
func (t *RestoreTest) Run(ctx context.Context, phase func(string)) (*RestoreVerification, error) {
	defer t.Release()
	return t.r.verifyRestore(ctx, t.runID, t.trigger, phase, nil)
}

// RestoreTestAfter is the first restore test of runID started by trigger whose
// id is above after, as it stands now; nil when there is none.
func (s *Store) RestoreTestAfter(ctx context.Context, runID, after int64, trigger string) (*RestoreVerification, error) {
	rows, err := s.st.DB.QueryContext(ctx, `SELECT id,state,record_json FROM backup_restore_tests WHERE run_id=? AND id>? ORDER BY id`, runID, after)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var state, raw string
		if err := rows.Scan(&id, &state, &raw); err != nil {
			return nil, err
		}
		var v RestoreVerification
		if err := json.Unmarshal([]byte(raw), &v); err != nil {
			return nil, err
		}
		if v.Trigger == trigger {
			// The column is what the other readers trust.
			v.ID, v.State = id, state
			return &v, nil
		}
	}
	return nil, rows.Err()
}

// Version only the persisted move owner. Older releases use the stored key
// verbatim to filter Docker and reject dots in workspace owners. They can
// neither remove a move container nor discard the pending-create markers
// after an empty listing. Aware cleanup uses the original nonce for both.
const moveOwnerPrefix = "move.v1:"

func (r *Runner) verifyRestore(ctx context.Context, runID int64, trigger string, phase func(string), move *moveCheck) (record *RestoreVerification, returnedErr error) {
	say := func(word string) {
		if phase != nil {
			phase(word)
		}
	}
	// A test with no Docker to run its check on would fail its clean-up as
	// well and read as a backup that failed (#683); it is refused before
	// anything is fetched or recorded, as one short of room is.
	if err := r.recoveryUnreachable(ctx); err != nil {
		return nil, err
	}
	var pending int
	if err := r.store.st.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM backup_restore_tests WHERE state IN ('running','cleanup_failed')`).Scan(&pending); err != nil {
		return nil, err
	}
	if pending != 0 {
		if err := r.recoverRestoreChecks(ctx); err != nil {
			return nil, errors.New("an interrupted restore check needs cleanup before another can start")
		}
	}
	// Staging is on the disk that holds the dashboard's database, so a test
	// that would leave it nearly full is refused before it writes: before an
	// archive is fetched from a remote destination, and before it is copied
	// and unpacked (the archive's size twice, as a floor for what it unpacks
	// to). The extraction keeps the same room file by file.
	run, file, release, err := r.localArtifactWith(ctx, runID, func(run *Run) error {
		return keepStagingRoom(r.stage, r.restoreTestSize(ctx, run), "fetching the archive")
	})
	if err != nil {
		return nil, err
	}
	defer release()
	job, err := r.store.Get(ctx, run.JobID)
	if err != nil {
		return nil, err
	}
	if move != nil {
		if !move.spare.matches(run, file) {
			return nil, errors.New("the adopted archive no longer matches the authenticated recovery manifest")
		}
		// An imported job can group several runs with different plans.
		// Only the immutable plan bound to this run may be executed.
		plan := *run.Manifest.Origin.Recovery
		job.Recovery = &plan
	}
	if job.Recovery == nil {
		return nil, errors.New("configure an application recovery check on this backup job first")
	}
	if err := job.Recovery.Validate(); err != nil {
		return nil, err
	}
	if run.Manifest == nil || !run.Manifest.Complete ||
		(len(run.Manifest.Excludes) != 0 && (move != nil || !r.dashboardRestore(job, run, trigger))) {
		return nil, errors.New("restore verification needs a complete, unfiltered archive manifest")
	}
	if err := os.MkdirAll(r.stage, 0o700); err != nil {
		return nil, err
	}
	size := r.restoreTestSize(ctx, run)
	if info, err := os.Stat(file.Path); err == nil {
		size = info.Size()
	}
	if err := keepStagingRoom(r.stage, 2*size, "copying and unpacking the archive"); err != nil {
		return nil, err
	}
	ownerKey := rand.Text()
	storedOwner := ownerKey
	if move != nil {
		storedOwner = moveOwnerPrefix + ownerKey
	}
	workspace := filepath.Join(r.stage, "restore-check-"+ownerKey)
	record = &RestoreVerification{RunID: runID, State: "running", StartedAt: time.Now().UTC(), Trigger: trigger,
		ArtifactDigest: run.Manifest.ArtifactDigest, ManifestDigest: recoveryDigest(run.Manifest),
		PlanDigest: job.Recovery.Digest(), SchemaVersion: job.Recovery.SchemaVersion}
	result, err := r.store.st.DB.ExecContext(ctx, `INSERT INTO backup_restore_tests(run_id,state,owner_key,workspace,record_json) VALUES(?,'running',?,?,?)`, runID, storedOwner, workspace, encodeJSON(record))
	if err != nil {
		return nil, err
	}
	record.ID, err = result.LastInsertId()
	if err != nil {
		return nil, err
	}
	verified := false
	defer func() {
		// A panic also runs this cleanup, with no return error assigned.
		// Only a completed image and canary check can pass.
		if !verified && returnedErr == nil {
			returnedErr = errors.New("the restore check was interrupted")
		}
		finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		cleanupErr := r.recovery.CleanupRecovery(finishCtx, record.ID, ownerKey)
		if cleanupErr == nil {
			cleanupErr = removeRecoveryWorkspace(r.stage, workspace, ownerKey)
		}
		record.CleanupComplete = cleanupErr == nil
		// A check that passed and a clean-up that then failed because Docker
		// went away says nothing of the backup either: asked again, a daemon
		// that does not answer makes it a test that could not run.
		if cleanupErr != nil && returnedErr == nil && !record.Unreachable {
			if unreachable := r.recoveryUnreachable(ctx); unreachable != nil {
				record.Unreachable, record.Detail = true, unreachableDetail
				returnedErr = unreachable
			}
		}
		if cleanupErr != nil && record.Unreachable {
			// The sentence stays the one the hub is given; CleanupComplete
			// false says what the test made is still to be removed, which
			// the next test or start does.
			record.State = "cleanup_failed"
			returnedErr = errors.Join(returnedErr, errors.New(record.Detail))
		} else if cleanupErr != nil {
			// A check that failed keeps its own sentence (CleanupComplete
			// false says the clean-up is still owed); one that passed says
			// why it is not accepted.
			record.State = "cleanup_failed"
			if returnedErr == nil || record.Detail == "" {
				record.Detail = cleanupOwedDetail
			}
			returnedErr = errors.Join(returnedErr, errors.New(record.Detail))
		} else if returnedErr != nil {
			record.State = "failed"
			if record.Detail == "" {
				record.Detail = "restore or application canary check failed"
			}
		} else {
			record.State, record.Detail = "passed", "the application verified the restored canary and temporary resources were removed"
		}
		ended := time.Now().UTC()
		record.EndedAt = &ended
		persistCtx, persistCancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer persistCancel()
		returnedErr = errors.Join(returnedErr, r.store.saveRestoreVerification(persistCtx, record))
	}()
	if err := r.store.saveRestoreVerification(ctx, record); err != nil {
		return record, err
	}
	if err := os.Mkdir(workspace, 0o700); err != nil {
		return record, err
	}
	say("restoring")
	// Copy and re-hash into private staging. A replaced local artifact cannot
	// change the bytes tested after its initial integrity check. An encrypted
	// archive is copied as it is stored and decrypted only while it is
	// extracted, so the workspace holds no second plaintext copy of it.
	archive := file
	archive.Path = filepath.Join(workspace, "archive")
	if err := copyRecoveryArtifact(ctx, file.Path, archive.Path, record.ArtifactDigest, job.Recovery.MaxBytes); err != nil {
		record.Detail = "the backup artifact changed or could not be read"
		return record, err
	}
	directory := filepath.Join(workspace, "data")
	if err := os.Mkdir(directory, 0o755); err != nil {
		return record, err
	}
	plan := restorePlan{
		keepFree: func(next int64) error { return keepStagingRoom(directory, next, "unpacking the next file") },
	}
	if move != nil {
		plan.moveRoots, plan.dirsOnly = true, true
		plan.roots = make(map[string]string, len(move.spare.Targets))
		for root := range move.spare.Targets {
			plan.roots[root] = filepath.Join(directory, root)
		}
	}
	restored, err := extractArchiveBounded(ctx, archive, directory, runID, job.Recovery.MaxBytes, plan)
	if errors.Is(err, ErrNoSpace) {
		record.NoSpace = true
		record.Detail = "the restore test stopped: free space in the dashboard's staging folder ran low while unpacking"
		return record, err
	}
	if err != nil {
		record.Detail = "the archive could not be restored within the configured limits"
		return record, err
	}
	record.Entries, record.Bytes = restored.Entries, restored.Bytes
	if len(restored.Skipped) != 0 {
		record.Detail = "the archive contains entries that could not be restored safely"
		return record, errors.New(record.Detail)
	}
	if move != nil {
		if err := verifyMovedFiles(ctx, archive, plan.roots, restored); err != nil {
			return record, err
		}
	}
	say("checking")
	checkCtx, cancel := context.WithTimeout(ctx, time.Duration(job.Recovery.TimeoutSeconds)*time.Second)
	defer cancel()
	request := RecoveryCheckRequest{VerificationID: record.ID, OwnerKey: ownerKey, Directory: directory, Plan: *job.Recovery, Move: move != nil}
	checked, err := r.recovery.CheckRecovery(checkCtx, request)
	record.ApplicationImage, record.OutputDigest = checked.ImageDigest, checked.OutputDigest
	if err != nil {
		// The check failing because Docker went away is not the backup
		// failing: asked again, a daemon that does not answer makes it a
		// test that could not run.
		if unreachable := r.recoveryUnreachable(ctx); unreachable != nil {
			record.Unreachable, record.Detail = true, unreachableDetail
			return record, errors.Join(unreachable, err)
		}
		record.Detail = "the isolated application check did not complete successfully"
		return record, err
	}
	if !validSHA256(checked.ImageDigest) || checked.OutputDigest != job.Recovery.ExpectedOutputDigest {
		record.Detail = "the restored application did not return the expected canary"
		return record, errors.New(record.Detail)
	}
	if move != nil {
		move.healthy, err = r.recovery.(SpareChecker).CheckSpare(checkCtx, request, move.spare, checked.ImageDigest)
		if err != nil || move.healthy.IsZero() || checkCtx.Err() != nil {
			record.Detail = "the isolated application did not pass its health check"
			return record, errors.New(record.Detail)
		}
	}
	verified = true
	return record, nil
}

func removeRecoveryWorkspace(stage, workspace, ownerKey string) error {
	if ownerKey == "" || strings.ContainsAny(ownerKey, "/\\.\x00") || workspace != filepath.Join(stage, "restore-check-"+ownerKey) {
		return errors.New("restore workspace ownership does not match")
	}
	return os.RemoveAll(workspace)
}

func copyRecoveryArtifact(ctx context.Context, source, destination, digest string, maxBytes int64) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	limit := maxBytes + (64 << 20)
	var available syscall.Statfs_t
	if err := syscall.Statfs(filepath.Dir(destination), &available); err != nil {
		return err
	}
	if info.Size() > limit || uint64(info.Size())+(256<<20) > available.Bavail*uint64(available.Bsize) {
		return errors.New("insufficient space or configured limit for the private archive copy")
	}
	out, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	count, copyErr := io.Copy(out, io.LimitReader(&recoveryContextReader{ctx: ctx, reader: in}, limit+1))
	if err := errors.Join(copyErr, out.Close()); err != nil {
		return err
	}
	if count > limit {
		return errors.New("backup archive copy exceeds its configured limit")
	}
	got, err := fileDigest(ctx, destination)
	if err != nil {
		return err
	}
	if got != digest {
		return errors.New("backup artifact digest changed")
	}
	return nil
}

type recoveryContextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r *recoveryContextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

// Recovery does not resume an interrupted check and call it successful. It
// removes only resources with the persisted ownership proof, then records failure.
func (r *Runner) RecoverRestoreChecks(ctx context.Context) error {
	stale := r.removeStaleReads()
	if !r.restoreMu.TryLock() {
		return errors.Join(stale, ErrAlreadyRunning)
	}
	defer r.restoreMu.Unlock()
	return errors.Join(stale, r.recoverRestoreChecks(ctx))
}

// removeStaleReads removes the folders an earlier process left in staging for
// the archives it fetched from a remote destination (localArtifact's read-*).
// A restart in the middle of a restore or a restore test skips their deferred
// removal, and each holds a whole archive, plaintext when the job is not
// encrypted; a hub's scheduled restore tests (backup.verify) make that a
// restart can land on one unattended. Only folders older than this runner are
// taken, so a read this process began is never one of them.
func (r *Runner) removeStaleReads() error {
	entries, err := os.ReadDir(r.stage)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var errs []error
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "read-") {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.ModTime().Before(r.made) {
			continue
		}
		if err := os.RemoveAll(filepath.Join(r.stage, entry.Name())); err != nil {
			errs = append(errs, fmt.Errorf("a fetched archive an earlier start left could not be removed: %w", err))
		}
	}
	return errors.Join(errs...)
}

func (r *Runner) recoverRestoreChecks(ctx context.Context) error {
	rows, err := r.store.st.DB.QueryContext(ctx, `SELECT id,state,owner_key,workspace,record_json FROM backup_restore_tests WHERE state IN ('running','cleanup_failed')`)
	if err != nil {
		return err
	}
	type pendingCheck struct {
		id                         int64
		state, key, workspace, raw string
	}
	var pending []pendingCheck
	for rows.Next() {
		var item pendingCheck
		if err := rows.Scan(&item.id, &item.state, &item.key, &item.workspace, &item.raw); err != nil {
			rows.Close()
			return err
		}
		pending = append(pending, item)
	}
	readErr := rows.Err()
	rows.Close()
	if readErr != nil {
		return readErr
	}
	if len(pending) > 0 && r.recovery == nil {
		return ErrRecoveryUnavailable
	}
	var errs []error
	for _, item := range pending {
		var record RestoreVerification
		if err := json.Unmarshal([]byte(item.raw), &record); err != nil {
			errs = append(errs, err)
			continue
		}
		record.ID = item.id
		ownerKey := strings.TrimPrefix(item.key, moveOwnerPrefix)
		cleanupErr := r.recovery.CleanupRecovery(ctx, item.id, ownerKey)
		if cleanupErr == nil {
			cleanupErr = removeRecoveryWorkspace(r.stage, item.workspace, ownerKey)
		}
		record.CleanupComplete = cleanupErr == nil
		if item.state == "running" {
			// Cut short by a restart: it never ended, so it has no verdict.
			ended := time.Now().UTC()
			record.EndedAt = &ended
			record.State, record.Detail, record.Interrupted = "failed", "restore verification was interrupted; run it again", true
		} else {
			// It ended, and only its clean-up was left: its verdict, its
			// sentence and when it ended stay as they were, so a backup that
			// failed its test is not read later as one that could not run.
			// Only a sentence that was about the clean-up itself changes once
			// the clean-up is done.
			record.State = "failed"
			switch {
			case cleanupErr != nil:
			case record.Interrupted:
				record.Detail = "restore verification was interrupted; run it again"
			case record.Detail == cleanupOwedDetail:
				record.Detail = cleanupDoneDetail
			}
			if record.EndedAt == nil {
				ended := time.Now().UTC()
				record.EndedAt = &ended
			}
		}
		if cleanupErr != nil {
			if item.state == "running" {
				record.Detail = "temporary restore resources need cleanup"
			}
			record.State = "cleanup_failed"
			errs = append(errs, fmt.Errorf("restore verification %d needs cleanup", item.id))
		}
		persistCtx, persistCancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		errs = append(errs, r.store.saveRestoreVerification(persistCtx, &record))
		persistCancel()
	}
	return errors.Join(errs...)
}
