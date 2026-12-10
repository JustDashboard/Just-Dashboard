package api

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// deploymentBackupGate is an adapter, not a second backup implementation.
// Backups remains responsible for jobs, artifacts, retention, credentials and
// execution; Deployments receives only the small evidence record it may store
// safely in a run transcript.
type deploymentBackupGate struct {
	store           *backups.Store
	runner          *backups.Runner
	now             func() time.Time
	volumePath      func(context.Context, string) (string, error)
	databaseSources func(context.Context, int64) ([]string, error)
	// memo, when set, keeps what coverage resolves for one reading of many
	// apps against many jobs (the hub's apps key): each job's paths, each
	// volume, each linked database and each path are resolved once, however
	// many apps and jobs ask. Evaluate's gate has none, so a deployment's
	// gate reads everything as it is at that moment.
	memo *coverageMemo
}

// coverageMemo is a reading's answers, by what was asked.
type coverageMemo struct {
	mu        sync.Mutex
	validated map[int64]error
	volumes   map[string]memoPath
	databases map[int64]memoPaths
	resolved  map[string]memoPath
}

type memoPath struct {
	path string
	err  error
}

type memoPaths struct {
	paths []string
	err   error
}

// remembering is a copy of the gate that answers each question once for as
// long as it is used: one reading of the hub's apps key.
func (g *deploymentBackupGate) remembering() *deploymentBackupGate {
	c := *g
	c.memo = &coverageMemo{validated: map[int64]error{}, volumes: map[string]memoPath{},
		databases: map[int64]memoPaths{}, resolved: map[string]memoPath{}}
	return &c
}

func (g *deploymentBackupGate) validatePaths(job *backups.Job) error {
	if g.memo == nil {
		return g.store.ValidatePaths(job)
	}
	g.memo.mu.Lock()
	defer g.memo.mu.Unlock()
	if err, ok := g.memo.validated[job.ID]; ok {
		return err
	}
	err := g.store.ValidatePaths(job)
	g.memo.validated[job.ID] = err
	return err
}

func (g *deploymentBackupGate) volumeMount(ctx context.Context, name string) (string, error) {
	if g.memo == nil {
		return g.volumePath(ctx, name)
	}
	g.memo.mu.Lock()
	m, ok := g.memo.volumes[name]
	g.memo.mu.Unlock()
	if ok {
		return m.path, m.err
	}
	m.path, m.err = g.volumePath(ctx, name)
	g.memo.mu.Lock()
	g.memo.volumes[name] = m
	g.memo.mu.Unlock()
	return m.path, m.err
}

func (g *deploymentBackupGate) databasePaths(ctx context.Context, id int64) ([]string, error) {
	if g.memo == nil {
		return g.databaseSources(ctx, id)
	}
	g.memo.mu.Lock()
	m, ok := g.memo.databases[id]
	g.memo.mu.Unlock()
	if ok {
		return m.paths, m.err
	}
	m.paths, m.err = g.databaseSources(ctx, id)
	g.memo.mu.Lock()
	g.memo.databases[id] = m
	g.memo.mu.Unlock()
	return m.paths, m.err
}

func (g *deploymentBackupGate) resolveSource(source string) (string, error) {
	if g.memo == nil {
		return g.store.ResolveSource(source)
	}
	g.memo.mu.Lock()
	defer g.memo.mu.Unlock()
	if m, ok := g.memo.resolved[source]; ok {
		return m.path, m.err
	}
	path, err := g.store.ResolveSource(source)
	g.memo.resolved[source] = memoPath{path, err}
	return path, err
}

func (g *deploymentBackupGate) WithDatabaseSources(resolve func(context.Context, int64) ([]string, error)) *deploymentBackupGate {
	g.databaseSources = resolve
	return g
}

func newDeploymentBackupGate(store *backups.Store, runner *backups.Runner, docker *dockerx.Client) *deploymentBackupGate {
	gate := &deploymentBackupGate{store: store, runner: runner, now: time.Now}
	if docker != nil {
		gate.volumePath = func(ctx context.Context, name string) (string, error) {
			volume, err := docker.InspectVolume(ctx, name)
			if err != nil {
				return "", err
			}
			return gateVolumeFolder(volume.Driver, volume.Mountpoint, volume.Options)
		}
	}
	return gate
}

// errVolumeKeptElsewhere is a persistent volume whose files no folder on this
// server holds at every moment: a share, memory or another filesystem the
// local driver mounts only while a container uses it. Its mountpoint is an
// empty folder the rest of the time, so an archive of it proves nothing.
var errVolumeKeptElsewhere = errors.New("volume keeps its files where a backup on this server cannot read them; it requires a backup adapter where they are kept")

// errVolumeInMemory is a tmpfs or ramfs volume: memory, gone when the last
// container using it stops, so there is nothing a backup could keep. The gate
// passes over it as Compose's own tmpfs mounts are passed over, rather than
// refusing a deployment no job could ever cover.
var errVolumeInMemory = errors.New("volume is memory")

// gateVolumeFolder is the folder a backup must cover for a persistent volume
// to count as covered: where its files are at every moment (a plain volume's
// mountpoint, the folder a bind volume binds), as the coverage report reads
// it. A volume kept elsewhere blocks the gate rather than passing on an
// archive of its empty mountpoint; a volume that is memory has nothing to
// cover (errVolumeInMemory).
func gateVolumeFolder(driver, mountpoint string, options map[string]string) (string, error) {
	if driver != "local" || !filepath.IsAbs(mountpoint) {
		return "", errors.New("volume requires a backup adapter for its storage driver")
	}
	folder, elsewhere := dockerx.VolumeFolder(driver, mountpoint, options)
	if elsewhere == dockerx.KeptInMemory {
		return "", errVolumeInMemory
	}
	if folder == "" {
		return "", fmt.Errorf("%w (%s)", errVolumeKeptElsewhere, elsewhere)
	}
	return folder, nil
}

func (g *deploymentBackupGate) Evaluate(ctx context.Context, request deploy.BackupGateRequest) (deploy.BackupGateEvidence, error) {
	evidence := deploy.BackupGateEvidence{JobID: request.JobID, Status: "unavailable"}
	if g == nil || g.store == nil || g.runner == nil {
		return evidence, errors.New("Backups feature is unavailable")
	}
	job, err := g.store.Get(ctx, request.JobID)
	if err != nil {
		evidence.Detail = "backup job was not found"
		return evidence, err
	}
	persistent, nativeDumps, detail, err := g.coverage(ctx, job, request.PersistentSources, request.DatabaseConnections)
	evidence.DatabaseDumps = nativeDumps
	if err != nil {
		evidence.Detail = detail
		return evidence, err
	}
	if !request.RequiredBeforeDeploy && request.MaxAgeSeconds == 0 && !request.RequireRestoreTest {
		evidence.Status, evidence.Fresh = "not_required", true
		return evidence, nil
	}
	var run *backups.Run
	if request.RequiredBeforeDeploy {
		run, err = g.runner.Execute(ctx, request.JobID, "deployment")
	} else {
		run, err = g.store.LastRun(ctx, request.JobID)
	}
	if err != nil {
		evidence.Detail = "backup run could not be obtained"
		return evidence, err
	}
	evidence.RunID, evidence.Status = run.ID, string(run.Status)
	evidence.StartedAt, evidence.EndedAt = run.StartedAt, run.EndedAt
	if run.Status != backups.StatusSuccess || run.EndedAt == nil {
		evidence.Detail = "backup run did not succeed"
		return evidence, errors.New("backup run did not succeed")
	}
	for _, source := range persistent {
		if !run.Manifest.Covers(source) {
			evidence.Detail = "backup archive has no complete manifest covering every persistent source; run a new unfiltered backup"
			return evidence, errors.New(evidence.Detail)
		}
	}
	if err := g.runner.VerifyCoverage(ctx, run.ID, persistent); err != nil {
		evidence.Detail = "backup artifact integrity or persistent-source coverage could not be verified"
		return evidence, err
	}
	for _, id := range nativeDumps {
		if !run.Manifest.CoversDatabase(id) {
			evidence.Detail = "backup archive has no native dump of a linked database; run a new backup with the dump configured"
			return evidence, errors.New(evidence.Detail)
		}
	}
	if len(nativeDumps) > 0 {
		if err := g.runner.VerifyDatabaseCoverage(ctx, run.ID, nativeDumps); err != nil {
			evidence.Detail = "backup archive does not hold the recorded database dumps"
			return evidence, err
		}
	}
	if run.Manifest != nil {
		evidence.ManifestDigest = run.Manifest.ArtifactDigest
	}
	evidence.Fresh = request.MaxAgeSeconds == 0 ||
		g.now().UTC().Sub(run.EndedAt.UTC()) <= time.Duration(request.MaxAgeSeconds)*time.Second
	if !evidence.Fresh {
		evidence.Detail = "latest successful backup is older than the policy maximum"
	}
	verification, err := g.store.RestoreVerification(ctx, run.ID)
	if err != nil {
		return evidence, err
	}
	if request.RequireRestoreTest && job.Recovery != nil && !verification.Matches(run, job.Recovery) {
		verification, err = g.runner.VerifyRestoreBy(ctx, run.ID, backups.RestoreDeployment)
		if verification != nil {
			evidence.RestoreVerificationID = verification.ID
			evidence.RestoreApplicationImage = verification.ApplicationImage
			evidence.RestoreSchemaVersion = verification.SchemaVersion
		}
		if errors.Is(err, backups.ErrRestoreTestRunning) {
			evidence.Detail = "a restore test was already running on this server, so this one could not run"
			return evidence, fmt.Errorf("%w: %w", deploy.ErrRestoreTestBusy, err)
		}
		if errors.Is(err, backups.ErrNoSpace) {
			evidence.Detail = "the dashboard's staging folder is short of free space, so the restore test could not run"
			return evidence, fmt.Errorf("%w: %w", deploy.ErrRestoreTestNoSpace, err)
		}
		if errors.Is(err, backups.ErrRuntimeUnreachable) {
			evidence.Detail = "Docker does not answer, so the restore test could not run"
			return evidence, fmt.Errorf("%w: %w", deploy.ErrRestoreTestUnreachable, err)
		}
		if err != nil {
			evidence.Detail = "isolated application restore verification did not pass"
			return evidence, err
		}
	}
	evidence.RestoreTested = verification.Matches(run, job.Recovery)
	if verification != nil {
		evidence.RestoreVerificationID = verification.ID
		evidence.RestoreApplicationImage = verification.ApplicationImage
		evidence.RestoreSchemaVersion = verification.SchemaVersion
	}
	return evidence, nil
}

// coverage is whether job covers every persistent source and linked
// database: the part of Evaluate that reads no run. It answers the resolved
// paths and the databases the job dumps natively; detail is the evidence's
// sentence when it does not cover them.
func (g *deploymentBackupGate) coverage(ctx context.Context, job *backups.Job, persistentSources []string, databases []int64) (persistent []string, nativeDumps []int64, detail string, err error) {
	if err := g.validatePaths(job); err != nil {
		return nil, nil, "backup job paths are no longer accessible", err
	}
	sources := append([]string(nil), persistentSources...)
	for _, id := range databases {
		// A job that dumps this connection natively is the coverage a
		// database deserves: a transaction boundary the engine chose. Only a
		// job without that dump falls back to covering the engine's files.
		if slices.Contains(job.DatabaseDumps, id) {
			nativeDumps = append(nativeDumps, id)
			continue
		}
		if g.databaseSources == nil {
			detail := "linked database backup coverage is unavailable"
			return nil, nil, detail, errors.New(detail)
		}
		paths, err := g.databasePaths(ctx, id)
		if err != nil || len(paths) == 0 {
			detail := "linked database persistent data could not be resolved; add the connection to the backup job's database dumps"
			return nil, nil, detail, errors.New(detail)
		}
		sources = append(sources, paths...)
	}
	persistent = make([]string, 0, len(sources))
	for _, source := range sources {
		if !filepath.IsAbs(source) {
			if g.volumePath == nil || source == "" || strings.ContainsAny(source, "/\\:$\x00") {
				detail := "persistent volume identity could not be resolved"
				return nil, nativeDumps, detail, errors.New(detail)
			}
			source, err = g.volumeMount(ctx, source)
			if errors.Is(err, errVolumeInMemory) {
				continue
			}
			if errors.Is(err, errVolumeKeptElsewhere) {
				return nil, nativeDumps, "persistent volume's files are not in a folder this server can archive", err
			}
			if err != nil {
				return nil, nativeDumps, "persistent volume could not be inspected", err
			}
		}
		source, err = g.resolveSource(source)
		if err != nil {
			return nil, nativeDumps, "persistent path could not be resolved within the allowed roots", err
		}
		persistent = append(persistent, source)
		if !backupCoversPath(job.Sources, source) || len(job.Excludes) > 0 {
			return nil, nativeDumps, "backup job does not cover every persistent path",
				fmt.Errorf("backup job %d does not cover persistent path %s", job.ID, source)
		}
	}
	return persistent, nativeDumps, "", nil
}

func backupCoversPath(sources []string, wanted string) bool {
	wanted = filepath.Clean(wanted)
	for _, source := range sources {
		source = filepath.Clean(strings.TrimSpace(source))
		if source == wanted {
			return true
		}
		relative, err := filepath.Rel(source, wanted)
		if err == nil && relative != "." && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			return true
		}
	}
	return false
}
