package backups

import (
	"context"
	"encoding/json"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// CoverageEvidence describes one retained archive. A restore test speaks only
// for this run, even if an older run of the same job passed the same check.
type CoverageEvidence struct {
	RunID             int64      `json:"runId,omitempty"`
	LastBackupAt      *time.Time `json:"lastBackupAt,omitempty"`
	RemoteUnconfirmed bool       `json:"remoteUnconfirmed,omitempty"`
	RemoteTarget      bool       `json:"remoteTarget,omitempty"`
	RestoreVerified   bool       `json:"restoreVerified,omitempty"`
	RestoreFailed     bool       `json:"restoreFailed,omitempty"`
}

// CoverageRequest asks for the newest evidence of one resource in one job.
// A native dump and a file copy are different promises. Adding a dump to a
// job that already took the file must not backdate the first dump.
type CoverageRequest struct {
	Job          *Job
	Paths        []string
	ConnectionID int64
	SourceDigest string
	Dashboard    *DashboardCoverage
	Evidence     *CoverageEvidence
}

// DashboardCoverage is specific to the dashboard inventory. Its own staging
// area has to be excluded, so a generic unfiltered directory cannot prove it.
// The required files and safe exclusions come from the server, never the job.
type DashboardCoverage struct {
	Directory string
	Snapshots []string
	Excludes  []string
}

func (d *DashboardCoverage) allows(excludes []string) bool {
	if len(d.Excludes) == 0 || len(excludes) != len(d.Excludes) {
		return false
	}
	for _, path := range d.Excludes {
		if !filepath.IsAbs(path) || strings.ContainsAny(path, "*?[\\") || !slices.Contains(excludes, path) {
			return false
		}
	}
	return true
}

func (d *DashboardCoverage) MatchesJob(job *Job) bool {
	// The request history is also snapshotted automatically by the runner.
	// The main store must be explicitly requested as a consistent snapshot.
	return len(d.Snapshots) > 0 && slices.Contains(job.SQLitePaths, d.Snapshots[0]) && d.allows(job.Excludes)
}

func (d *DashboardCoverage) covered(m *Manifest, paths []string) bool {
	if len(paths) != 1 || paths[0] != d.Directory || m.Version != 1 || !m.Complete || !d.allows(m.Excludes) {
		return false
	}
	var sources []string
	for _, source := range m.Sources {
		if source.ArchivePath != "" && filepath.IsAbs(source.Path) {
			sources = append(sources, source.Path)
		}
	}
	if !Covers(sources, m.Excludes, paths[0]) {
		return false
	}
	for _, path := range d.Snapshots {
		if !Covers(sources, m.Excludes, path) || !slices.ContainsFunc(m.SQLiteSnapshots, func(s SQLiteSnapshot) bool {
			return s.Path == path && s.Method == "sqlite_vacuum_into" && validSHA256(s.Digest)
		}) {
			return false
		}
	}
	return true
}

func (q CoverageRequest) covered(m *Manifest) bool {
	if q.Dashboard != nil {
		return q.Dashboard.MatchesJob(q.Job) && q.Dashboard.covered(m, q.Paths)
	}
	if q.ConnectionID != 0 {
		if !m.CoversDatabase(q.ConnectionID) {
			return false
		}
		for _, dump := range m.DatabaseDumps {
			if dump.ConnectionID == q.ConnectionID && q.SourceDigest != "" && dump.SourceDigest == q.SourceDigest &&
				dump.ArchivePath != "" && validSHA256(dump.Digest) {
				return true
			}
		}
		return false
	}
	for _, path := range q.Paths {
		if !m.Covers(path) {
			return false
		}
	}
	return len(q.Paths) > 0
}

// ReadCoverage walks retained successes newest first within each job. Resolve
// all its resources together, discarding each manifest as we go. A job can
// keep unlimited history, and a newer run after an edit may omit a resource.
// This is a report from stored evidence. Only a restore or the deployment
// gate fetches an archive and checks its bytes.
func (s *Store) ReadCoverage(ctx context.Context, requests []CoverageRequest) error {
	pending := make(map[int64][]CoverageRequest)
	for _, q := range requests {
		*q.Evidence = CoverageEvidence{}
		if !q.Job.Imported {
			pending[q.Job.ID] = append(pending[q.Job.ID], q)
		}
	}
	if len(pending) == 0 {
		return nil
	}
	rows, err := s.st.Reader().QueryContext(ctx, `
		SELECT r.job_id, r.id, r.started_at, r.manifest_json,
		       COALESCE((SELECT record_json FROM backup_restore_tests WHERE run_id = r.id ORDER BY id DESC LIMIT 1), '')
		FROM backup_runs r
		WHERE r.job_id IN (SELECT value FROM json_each(?))
		  AND r.status = ? AND r.artifact != '' AND r.imported = 0 AND r.started_at > 0
		ORDER BY r.job_id, r.started_at DESC, r.id DESC`, encodeJSON(slices.Collect(maps.Keys(pending))), StatusSuccess)
	if err != nil {
		return err
	}
	defer rows.Close()
	for len(pending) > 0 && rows.Next() {
		var run Run
		var started int64
		var manifest, check []byte
		if err := rows.Scan(&run.JobID, &run.ID, &started, &manifest, &check); err != nil {
			return err
		}
		wanted := pending[run.JobID]
		if len(wanted) == 0 || json.Unmarshal(manifest, &run.Manifest) != nil || run.Manifest == nil ||
			!validSHA256(run.Manifest.ArtifactDigest) {
			continue
		}
		if origin := run.Manifest.Origin; origin != nil && (origin.JobID != run.JobID || origin.RunID != run.ID) {
			continue
		}
		var test RestoreVerification
		plan := wanted[0].Job.Recovery
		at := time.Unix(started, 0).UTC()
		evidence := CoverageEvidence{RunID: run.ID, LastBackupAt: &at}
		if plan != nil && len(check) > 0 && json.Unmarshal(check, &test) == nil && !test.CouldNotRun() {
			evidence.RestoreVerified = test.Matches(&run, plan)
			// A failed check has no passing canary. Still bind the failure to
			// this run and plan, and never call an interrupted test a verdict.
			evidence.RestoreFailed = (test.State == "failed" || test.State == "cleanup_failed") && test.RunID == run.ID &&
				test.ArtifactDigest == run.Manifest.ArtifactDigest && test.ManifestDigest == recoveryDigest(run.Manifest) &&
				test.PlanDigest == plan.Digest() && test.SchemaVersion == plan.SchemaVersion
		}
		remaining := wanted[:0]
		for _, q := range wanted {
			if !q.covered(run.Manifest) {
				remaining = append(remaining, q)
				continue
			}
			*q.Evidence = evidence
			// A job may have changed destinations since this archive was written.
			q.Evidence.remoteDestination(q.Job, run.Manifest)
		}
		if len(remaining) == 0 {
			delete(pending, run.JobID)
		} else {
			pending[run.JobID] = remaining
		}
	}
	return rows.Err()
}

// A matching folder on an rclone backend cannot identify the sealed account
// or endpoint. A replaced or forgotten SFTP key needs fresh evidence too.
func (e *CoverageEvidence) remoteDestination(job *Job, m *Manifest) {
	if !m.TargetKind.Remote() || m.TargetKind != job.TargetKind || !sameDestination(m.TargetKind, m.Target, job.Target) {
		return
	}
	switch m.TargetKind {
	case TargetRclone:
		e.RemoteUnconfirmed = true
	case TargetSFTP:
		e.RemoteTarget = m.Target.HostKey != "" && m.Target.HostKey == job.Target.HostKey &&
			m.Target.HostKeyFingerprint == job.Target.HostKeyFingerprint
		e.RemoteUnconfirmed = !e.RemoteTarget
	default:
		// Import matching folds endpoint case and normalizes ../ prefixes.
		// Object keys and custom endpoint paths can distinguish both.
		e.RemoteTarget = m.Target.Bucket != "" && m.Target.Region == job.Target.Region &&
			m.Target.Endpoint == job.Target.Endpoint && m.Target.Prefix == job.Target.Prefix
	}
}
