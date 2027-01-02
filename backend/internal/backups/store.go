package backups

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"golang.org/x/crypto/ssh"
)

var ErrNotFound = errors.New("backup job not found")
var ErrConflict = errors.New("this backup job changed since it was opened; review the current job before saving")

// ErrImportedJob is a run, a schedule or an edit asked of an imported job.
var ErrImportedJob = errors.New("this job was imported from a destination: it records archives another server wrote, so it cannot be run, scheduled or edited here; deleting it drops the records and leaves the archives where they are")

type Store struct {
	st     *store.Store
	sealer *auth.Sealer
	paths  *files.Service
	// describeDatabase is the Databases owner's answer for a saved connection
	// id; nil means a job's dump list is bounded but not checked for existence.
	describeDatabase func(context.Context, int64) (DatabaseDescription, error)
	// staging and hostRoot are for the checks only a save makes
	// (save_checks.go); empty skips them.
	staging  string
	hostRoot string
}

func NewStore(st *store.Store, sealer *auth.Sealer, pathServices ...*files.Service) *Store {
	paths := files.New([]string{"/"})
	if len(pathServices) > 0 && pathServices[0] != nil {
		paths = pathServices[0]
	}
	return &Store{st: st, sealer: sealer, paths: paths}
}

// ValidatePaths runs both when saving and when executing a job. Metadata stays
// readable after roots change so an administrator can repair or delete the job.
func (s *Store) ValidatePaths(j *Job) error {
	if j.Imported {
		// Its sources are paths on the server it came from; only where its
		// archives are read from is this server's to check.
		if err := ValidateTarget(j.TargetKind, &j.Target); err != nil {
			return err
		}
		if j.TargetKind == TargetLocal {
			resolved, err := s.paths.Resolve(j.Target.Path)
			if err != nil {
				return err
			}
			j.Target.Path = resolved
		}
		return nil
	}
	if err := j.Validate(); err != nil {
		return err
	}
	for i, path := range j.Sources {
		if strings.TrimSpace(path) == "" {
			return fmt.Errorf("backup source path is required")
		}
		resolved, err := s.paths.Resolve(path)
		if err != nil {
			return err
		}
		j.Sources[i] = resolved
	}
	if j.TargetKind == TargetLocal {
		resolved, err := s.paths.Resolve(j.Target.Path)
		if err != nil {
			return err
		}
		j.Target.Path = resolved
	}
	if err := s.validateSQLitePaths(j); err != nil {
		return err
	}
	return s.validateDatabaseDumps(context.Background(), j)
}

const jobCols = `id, name, sources, excludes, target_kind, target_cfg, secrets_enc, schedule, retention, enabled, created_at, recovery_json, sqlite_paths, database_dumps, retention_days, pause_containers, revision, encrypt, imported, origin_json, peer, source_job_id, peer_name`

func (s *Store) scanJob(row interface{ Scan(...any) error }) (*Job, error) {
	var (
		j                              Job
		sources, excludes, targetKind  string
		targetCfg, secrets, schedule   string
		enabled, encrypt, imported     int
		created                        int64
		recovery, sqlitePaths          string
		databaseDumps, pauseContainers string
		origin                         string
	)
	if err := row.Scan(&j.ID, &j.Name, &sources, &excludes, &targetKind,
		&targetCfg, &secrets, &schedule, &j.Retention, &enabled, &created, &recovery, &sqlitePaths, &databaseDumps, &j.RetentionDays, &pauseContainers, &j.Revision, &encrypt, &imported, &origin, &j.Peer, &j.SourceJobID, &j.PeerName); err != nil {
		return nil, err
	}
	j.Imported = imported == 1
	if j.Imported && origin != "" {
		if err := json.Unmarshal([]byte(origin), &j.Origin); err != nil {
			return nil, errors.New("an imported backup job's origin is malformed")
		}
	}
	j.Sources = decodeStrings(sources)
	j.Excludes = decodeStrings(excludes)
	j.TargetKind = TargetKind(targetKind)
	j.Schedule = schedule
	j.Enabled = enabled == 1
	j.Encrypt = encrypt == 1
	j.CreatedAt = time.Unix(created, 0).UTC()
	j.HasCredentials = secrets != ""
	json.Unmarshal([]byte(targetCfg), &j.Target)
	if err := json.Unmarshal([]byte(recovery), &j.Recovery); err != nil {
		return nil, errors.New("backup recovery configuration is malformed")
	}
	j.SQLitePaths = decodeStrings(sqlitePaths)
	j.DatabaseDumps = decodeInt64s(databaseDumps)
	j.PauseContainers = decodeStrings(pauseContainers)
	return &j, nil
}

func decodeInt64s(raw string) []int64 {
	out := []int64{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []int64{}
	}
	return out
}

// List reads the definitions and their history in two queries against one
// snapshot. A run that finishes in between belongs to the next reading.
func (s *Store) List(ctx context.Context) ([]*Job, error) {
	tx, err := s.st.Reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `SELECT `+jobCols+` FROM backup_jobs ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Job{}
	for rows.Next() {
		j, err := s.scanJob(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) > 0 {
		if err := attachReadings(ctx, tx, out...); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Keep the grouping narrow. Only the newest run of each job needs its log,
// manifest and restore evidence. Among runs in the same second LastRun takes
// the greatest id, even when the newest attempt kept no artifact.
func attachReadings(ctx context.Context, db interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, jobs ...*Job) error {
	byID := make(map[int64]*Job, len(jobs))
	for _, job := range jobs {
		byID[job.ID] = job
	}
	where := ""
	args := []any{string(StatusSuccess)}
	if len(jobs) == 1 {
		where = " WHERE job_id = ?"
		args = append(args, jobs[0].ID)
	}
	rows, err := db.QueryContext(ctx, `WITH history AS (
		SELECT job_id, started_at, size_bytes, status = ? AND artifact != '' AS kept
		FROM backup_runs`+where+`
	), readings AS (
		SELECT job_id AS owner, MAX(started_at) AS latest,
			COUNT(*) FILTER (WHERE kept) AS retained,
			COALESCE(SUM(size_bytes) FILTER (WHERE kept), 0) AS bytes,
			MAX(started_at) FILTER (WHERE kept) AS last_good
		FROM history GROUP BY job_id
	)
	SELECT `+runCols+`, retained, bytes, last_good FROM readings
	JOIN backup_runs ON backup_runs.id = (
		SELECT MAX(id) FROM backup_runs WHERE job_id = owner AND started_at = latest
	)`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var stored StoredSummary
		var lastGood sql.NullInt64
		run, err := scanRun(rows, &stored.Runs, &stored.Bytes, &lastGood)
		if err != nil {
			return err
		}
		j := byID[run.JobID]
		if j == nil {
			continue
		}
		j.LastRun, j.Stored = run, stored
		if lastGood.Valid && lastGood.Int64 > 0 {
			at := time.Unix(lastGood.Int64, 0).UTC()
			j.LastSuccessAt = &at
		}
	}
	return rows.Err()
}

func (s *Store) Get(ctx context.Context, id int64) (*Job, error) {
	row := s.st.DB.QueryRowContext(ctx, `SELECT `+jobCols+` FROM backup_jobs WHERE id = ?`, id)
	j, err := s.scanJob(row)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return j, attachReadings(ctx, s.st.DB, j)
}

// publishJob builds the answer before committing. A canceled request or a
// failed history read can still roll the change back here. After Commit the
// caller can always report the save and tell the scheduler to reload.
func (s *Store) publishJob(ctx context.Context, id int64, statement string, args ...any) (*Job, error) {
	tx, err := s.st.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	j, err := s.scanJob(tx.QueryRowContext(ctx, statement+" RETURNING "+jobCols, args...))
	if errors.Is(err, sql.ErrNoRows) {
		var imported bool
		err := tx.QueryRowContext(ctx, `SELECT imported FROM backup_jobs WHERE id = ?`, id).Scan(&imported)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			return nil, ErrNotFound
		case err != nil:
			return nil, err
		case imported:
			return nil, ErrImportedJob
		default:
			return nil, ErrConflict
		}
	}
	if err != nil {
		return nil, err
	}
	if err := attachReadings(ctx, tx, j); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return j, nil
}

// SetEnabled pauses or resumes a job's schedule without touching anything
// else about it, so a pause survives the edit form and never rewrites keys.
func (s *Store) SetEnabled(ctx context.Context, id int64, enabled bool) (*Job, error) {
	return s.publishJob(ctx, id, `UPDATE backup_jobs SET enabled = ?, revision = revision + 1
		WHERE id = ? AND imported = 0`, enabled, id)
}

// Secrets opens the sealed credentials for one job. Callers use them and
// discard them; they are never cached or logged.
func (s *Store) Secrets(ctx context.Context, id int64) (*TargetSecrets, error) {
	var sealed string
	err := s.st.DB.QueryRowContext(ctx, `SELECT secrets_enc FROM backup_jobs WHERE id = ?`, id).Scan(&sealed)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if sealed == "" {
		return &TargetSecrets{}, nil
	}
	plain, err := s.sealer.Open(sealed)
	if err != nil {
		return nil, err
	}
	var secrets TargetSecrets
	if err := json.Unmarshal([]byte(plain), &secrets); err != nil {
		return nil, err
	}
	return &secrets, nil
}

func (s *Store) Create(ctx context.Context, j *Job, secrets *TargetSecrets) (*Job, error) {
	// A partner job is the copy of a job saved here already, made when Just
	// Hub pairs the two servers: it takes the job as it is, and a pairing
	// must not fail on a check that job was saved before.
	check := s.validateForSave
	if j.Peer != "" {
		check = func(_ context.Context, j *Job) error { return s.ValidatePaths(j) }
	}
	if err := check(ctx, j); err != nil {
		return nil, err
	}
	if err := checkPartner(j); err != nil {
		return nil, err
	}
	if err := prepareRemoteTarget(j, secrets, nil); err != nil {
		return nil, err
	}
	if err := checkPartnerPin(j); err != nil {
		return nil, err
	}
	if err := s.ensureArchiveKey(ctx, j); err != nil {
		return nil, err
	}
	sealed := ""
	if !secrets.Empty() {
		v, err := s.sealer.Seal(encodeJSON(secrets))
		if err != nil {
			return nil, err
		}
		sealed = v
	}
	enabled := 0
	if j.Enabled {
		enabled = 1
	}
	return s.publishJob(ctx, 0,
		`INSERT INTO backup_jobs(name, sources, excludes, target_kind, target_cfg, secrets_enc, schedule, retention, enabled, created_at, recovery_json, sqlite_paths, database_dumps, retention_days, pause_containers, encrypt, peer, source_job_id, peer_name)
		 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		j.Name, encodeJSON(j.Sources), encodeJSON(j.Excludes), string(j.TargetKind),
		encodeJSON(j.Target), sealed, j.Schedule, j.Retention, enabled, time.Now().Unix(), encodeJSON(j.Recovery), encodeJSON(j.SQLitePaths), encodeJSON(j.DatabaseDumps), j.RetentionDays, encodeJSON(j.PauseContainers), j.Encrypt, j.Peer, j.SourceJobID, j.PeerName)
}

// Update publishes the definition and credentials in one statement. A positive
// Revision is a precondition; zero preserves compatibility with older callers.
// Credentials are replaced only when supplied, so a schedule edit keeps keys.
func (s *Store) Update(ctx context.Context, id int64, j *Job, secrets *TargetSecrets) (*Job, error) {
	return s.updateJob(ctx, id, j, secrets, nil)
}

// Only the hub's retarget supplies a new keeper name. It must commit with the
// destination, so a failure to rename cannot leave a changed job unreported.
func (s *Store) updateJob(ctx context.Context, id int64, j *Job, secrets *TargetSecrets, peerName *string) (*Job, error) {
	current, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if current.Imported {
		return nil, ErrImportedJob
	}
	// A partner job stays one: an edit cannot point it off the tailnet's
	// SFTP or stop it encrypting (partner.go).
	j.Peer, j.SourceJobID, j.PeerName = current.Peer, current.SourceJobID, current.PeerName
	if err := s.validateForSave(ctx, j); err != nil {
		return nil, err
	}
	if err := checkPartner(j); err != nil {
		return nil, err
	}
	if err := prepareRemoteTarget(j, secrets, current); err != nil {
		return nil, err
	}
	if err := checkPartnerPin(j); err != nil {
		return nil, err
	}
	if err := s.ensureArchiveKey(ctx, j); err != nil {
		return nil, err
	}
	enabled := 0
	if j.Enabled {
		enabled = 1
	}
	sealed := ""
	// Keys saved for one kind of destination are never carried to another:
	// an edit that changes the kind without new keys drops them. The kinds
	// that cannot work without keys were refused above.
	replaceSecrets := !secrets.Empty() || current.TargetKind != j.TargetKind
	if !secrets.Empty() {
		var err error
		sealed, err = s.sealer.Seal(encodeJSON(secrets))
		if err != nil {
			return nil, err
		}
	}
	return s.publishJob(ctx, id,
		`UPDATE backup_jobs SET name = ?, sources = ?, excludes = ?, target_kind = ?, target_cfg = ?,
		 schedule = ?, retention = ?, enabled = ?, recovery_json = ?, sqlite_paths = ?, database_dumps = ?, retention_days = ?, pause_containers = ?, encrypt = ?,
		 secrets_enc = CASE WHEN ? THEN ? ELSE secrets_enc END, peer_name = COALESCE(?, peer_name), revision = revision + 1
		 WHERE id = ? AND imported = 0 AND (? = 0 OR revision = ?)`,
		j.Name, encodeJSON(j.Sources), encodeJSON(j.Excludes), string(j.TargetKind),
		encodeJSON(j.Target), j.Schedule, j.Retention, enabled, encodeJSON(j.Recovery), encodeJSON(j.SQLitePaths), encodeJSON(j.DatabaseDumps), j.RetentionDays, encodeJSON(j.PauseContainers), j.Encrypt, replaceSecrets, sealed, peerName, id, j.Revision, j.Revision)
}

// AddDatabaseDump changes only the dump list. Retry a concurrent publication
// against its new revision instead of replaying stale retention or destination.
func (s *Store) AddDatabaseDump(ctx context.Context, id, connectionID int64) (*Job, error) {
	for attempt := 0; attempt < 5; attempt++ {
		job, err := s.Get(ctx, id)
		if err != nil {
			return nil, err
		}
		if job.Imported {
			return nil, ErrImportedJob
		}
		// General job reads tolerate historical malformed lists. A narrow add
		// must not turn an unreadable stored list into a successful replacement.
		var raw string
		if err := s.st.DB.QueryRowContext(ctx, `SELECT database_dumps FROM backup_jobs WHERE id = ? AND revision = ?`, id, job.Revision).Scan(&raw); err == sql.ErrNoRows {
			continue
		} else if err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &job.DatabaseDumps); err != nil {
			return nil, errors.New("the stored database dump list is malformed; repair the job before adding a dump")
		}
		found := false
		for _, existing := range job.DatabaseDumps {
			found = found || existing == connectionID
		}
		if !found {
			job.DatabaseDumps = append(job.DatabaseDumps, connectionID)
		}
		// Adding a dump is a save of it, held to what a save asks of one.
		var added func(int64, DatabaseDescription) error
		if !found {
			added = func(id int64, description DatabaseDescription) error {
				if id != connectionID {
					return nil
				}
				return refuseDumpWithoutDatabase(description)
			}
		}
		if err := s.checkDatabaseDumps(ctx, job, added); err != nil {
			return nil, err
		}
		if found {
			return job, nil
		}
		saved, err := s.publishJob(ctx, id, `UPDATE backup_jobs SET database_dumps = ?, revision = revision + 1
			WHERE id = ? AND revision = ? AND imported = 0`, encodeJSON(job.DatabaseDumps), id, job.Revision)
		if !errors.Is(err, ErrConflict) {
			return saved, err
		}
	}
	return nil, ErrConflict
}

// DropDatabaseDump takes a forgotten connection off every job of this server
// that dumps it and keeps something else to back up, each such job's revision
// moved on so an open form sees the change. A job that dumped only that
// connection keeps it, and fails each run saying so, rather than becoming a
// job of nothing: what it was for is the operator's to decide. It answers
// the names of the jobs changed and of those left as they were.
func (s *Store) DropDatabaseDump(ctx context.Context, connectionID int64) (changed, kept []string, err error) {
	tx, err := s.st.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	changed, kept, err = DropDatabaseDumpIn(ctx, tx, connectionID)
	if err != nil {
		return nil, nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	return changed, kept, nil
}

// DropDatabaseDumpIn is DropDatabaseDump inside a transaction the caller
// holds, so the connection's own removal and the jobs' change commit as one:
// a forget that fails leaves both, and two forgets of one connection take it
// off each job once.
func DropDatabaseDumpIn(ctx context.Context, tx *sql.Tx, connectionID int64) (changed, kept []string, err error) {
	rows, err := tx.QueryContext(ctx, `SELECT id, name, sources, database_dumps FROM backup_jobs WHERE imported = 0 AND database_dumps != '' AND database_dumps != '[]'`)
	if err != nil {
		return nil, nil, err
	}
	type update struct {
		id    int64
		dumps []int64
	}
	var updates []update
	for rows.Next() {
		var (
			id                   int64
			name, sources, dumps string
		)
		if err := rows.Scan(&id, &name, &sources, &dumps); err != nil {
			rows.Close()
			return nil, nil, err
		}
		list := decodeInt64s(dumps)
		remaining := make([]int64, 0, len(list))
		for _, dump := range list {
			if dump != connectionID {
				remaining = append(remaining, dump)
			}
		}
		if len(remaining) == len(list) {
			continue
		}
		if len(remaining) == 0 && len(decodeStrings(sources)) == 0 {
			kept = append(kept, name)
			continue
		}
		changed = append(changed, name)
		updates = append(updates, update{id: id, dumps: remaining})
	}
	if err := rows.Close(); err != nil {
		return nil, nil, err
	}
	for _, u := range updates {
		if _, err := tx.ExecContext(ctx, `UPDATE backup_jobs SET database_dumps = ?, revision = revision + 1 WHERE id = ?`, encodeJSON(u.dumps), u.id); err != nil {
			return nil, nil, err
		}
	}
	return changed, kept, nil
}

func (s *Store) Delete(ctx context.Context, id int64) error {
	result, err := s.st.DB.ExecContext(ctx, `DELETE FROM backup_jobs WHERE id=?
 AND NOT EXISTS (SELECT 1 FROM backup_runs WHERE job_id=? AND status='running')
 AND NOT EXISTS (SELECT 1 FROM backup_restore_tests t JOIN backup_runs r ON r.id=t.run_id WHERE r.job_id=? AND t.state IN ('running','cleanup_failed'))`, id, id, id)
	if err == nil {
		if affected, _ := result.RowsAffected(); affected == 0 {
			var exists bool
			if err := s.st.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM backup_jobs WHERE id=?)`, id).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return ErrAlreadyRunning
			}
		}
	}
	return err
}

// Cron needs neither destination settings nor run history. An unreadable
// old manifest must never keep the server from loading its schedules.
func (s *Store) schedules(ctx context.Context) (map[int64]schedule, error) {
	rows, err := s.st.Reader().QueryContext(ctx, `SELECT id, revision, schedule FROM backup_jobs
		WHERE enabled = 1 AND imported = 0 AND schedule != ''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	jobs := make(map[int64]schedule)
	for rows.Next() {
		var job schedule
		if err := rows.Scan(&job.jobID, &job.revision, &job.expr); err != nil {
			return nil, err
		}
		jobs[job.jobID] = job
	}
	return jobs, rows.Err()
}

const dueJob = `id = ? AND revision = ? AND enabled = 1 AND imported = 0 AND schedule = ?`

func (s *Store) scheduledJob(ctx context.Context, due schedule) (*Job, error) {
	return s.scanJob(s.st.DB.QueryRowContext(ctx, `SELECT `+jobCols+` FROM backup_jobs WHERE `+dueJob,
		due.jobID, due.revision, due.expr))
}

func (s *Store) startScheduledRun(ctx context.Context, due schedule) (int64, error) {
	// A cancelled autocommit can report failure after the insert lands.
	// Know the run ID before committing so every admitted run is finished.
	tx, err := s.st.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `INSERT INTO backup_runs(job_id, started_at, status, trigger)
		SELECT id, ?, 'running', 'schedule' FROM backup_jobs WHERE `+dueJob,
		time.Now().Unix(), due.jobID, due.revision, due.expr)
	if err != nil {
		return 0, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return 0, err
	} else if n == 0 {
		return 0, sql.ErrNoRows
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func (s *Store) StartRun(ctx context.Context, jobID int64, trigger string) (int64, error) {
	res, err := s.st.DB.ExecContext(ctx,
		`INSERT INTO backup_runs(job_id, started_at, status, trigger) VALUES(?,?,?,?)`,
		jobID, time.Now().Unix(), string(StatusRunning), trigger)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (s *Store) FinishRun(ctx context.Context, runID int64, status RunStatus, artifact string, size int64, log string) error {
	return s.finishRun(ctx, runID, status, artifact, size, log, nil)
}

func (s *Store) finishRun(ctx context.Context, runID int64, status RunStatus, artifact string, size int64, log string, manifest *Manifest) error {
	_, err := s.st.DB.ExecContext(ctx,
		`UPDATE backup_runs SET ended_at = ?, status = ?, artifact = ?, size_bytes = ?, log = ?, manifest_json = ? WHERE id = ?`,
		time.Now().Unix(), string(status), artifact, size, truncate(log, 16000), encodeJSON(manifest), runID)
	return err
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[len(s)-n:]
}

const runCols = `id, job_id, started_at, ended_at, status, artifact, size_bytes, log, trigger, manifest_json,
 COALESCE((SELECT record_json FROM backup_restore_tests WHERE run_id=backup_runs.id ORDER BY id DESC LIMIT 1),'null'),
 imported, local_copy, hub_command_id, hub_server_id`

// runColsNoLog is runCols with nothing where the log is.
var runColsNoLog = strings.Replace(runCols, " log, ", " '', ", 1)

func scanRun(row interface{ Scan(...any) error }, extra ...any) (*Run, error) {
	var (
		r             Run
		status        string
		started, ends int64
		manifest      string
		verification  string
		imported      int
	)
	fields := []any{&r.ID, &r.JobID, &started, &ends, &status, &r.Artifact, &r.SizeBytes, &r.Log, &r.Trigger, &manifest, &verification, &imported, &r.LocalCopy, &r.HubCommandID, &r.HubServerID}
	if err := row.Scan(append(fields, extra...)...); err != nil {
		return nil, err
	}
	r.Imported = imported == 1
	if err := json.Unmarshal([]byte(manifest), &r.Manifest); err != nil {
		return nil, fmt.Errorf("backup manifest is malformed: %w", err)
	}
	if r.Manifest != nil && r.Manifest.Version == 0 {
		r.Manifest = nil
	}
	if err := json.Unmarshal([]byte(verification), &r.RestoreVerification); err != nil {
		return nil, errors.New("backup recovery evidence is malformed")
	}
	r.Status = RunStatus(status)
	r.StartedAt = time.Unix(started, 0).UTC()
	if ends > 0 {
		e := time.Unix(ends, 0).UTC()
		r.EndedAt = &e
		r.Duration = e.Sub(r.StartedAt).String()
	}
	return &r, nil
}

// RunMark is the part of a run drawn by a job's history strip. Logs, paths,
// manifests and restore evidence are only needed when opening a run.
type RunMark struct {
	ID        int64     `json:"id"`
	StartedAt time.Time `json:"startedAt,omitzero"`
	Status    RunStatus `json:"status"`
	SizeBytes int64     `json:"sizeBytes"`
}

// RecentRuns reads the strips in one statement. Drive the lookup from the
// jobs so each indexed scan can stop after fourteen entries even on a host
// retaining years of hourly backups. Runs orders ties by the larger id too.
func (s *Store) RecentRuns(ctx context.Context) (map[int64][]RunMark, error) {
	rows, err := s.st.Reader().QueryContext(ctx, `SELECT j.id, r.id, r.started_at, r.status, r.size_bytes
        FROM backup_jobs AS j CROSS JOIN backup_runs AS r
        WHERE r.id IN (
            SELECT id FROM backup_runs WHERE job_id = j.id
            ORDER BY started_at DESC, id DESC LIMIT 14
        )
        ORDER BY j.id, r.started_at DESC, r.id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[int64][]RunMark)
	for rows.Next() {
		var job, started int64
		var mark RunMark
		if err := rows.Scan(&job, &mark.ID, &started, &mark.Status, &mark.SizeBytes); err != nil {
			return nil, err
		}
		mark.StartedAt = time.Unix(started, 0).UTC()
		out[job] = append(out[job], mark)
	}
	return out, rows.Err()
}

func (s *Store) Runs(ctx context.Context, jobID int64, limit int) ([]*Run, error) {
	return s.runs(ctx, jobID, limit, runCols)
}

// RunsWithoutLogs is Runs with every Log empty, for a list that is polled:
// fifty logs of up to 16 kB each, of which a page shows one (RunLog).
func (s *Store) RunsWithoutLogs(ctx context.Context, jobID int64, limit int) ([]*Run, error) {
	return s.runs(ctx, jobID, limit, runColsNoLog)
}

// RunLog is one run's log, empty while the run is out: it is written when the
// run ends.
func (s *Store) RunLog(ctx context.Context, runID int64) (string, error) {
	var log string
	err := s.st.Reader().QueryRowContext(ctx, `SELECT log FROM backup_runs WHERE id = ?`, runID).Scan(&log)
	if err == sql.ErrNoRows {
		return "", ErrNotFound
	}
	return log, err
}

func (s *Store) runs(ctx context.Context, jobID int64, limit int, cols string) ([]*Run, error) {
	if limit <= 0 || limit > 500 {
		limit = 50
	}
	rows, err := s.st.DB.QueryContext(ctx,
		`SELECT `+cols+` FROM backup_runs WHERE job_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`, jobID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Run{}
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) LastRun(ctx context.Context, jobID int64) (*Run, error) {
	row := s.st.DB.QueryRowContext(ctx,
		`SELECT `+runCols+` FROM backup_runs WHERE job_id = ? ORDER BY started_at DESC, id DESC LIMIT 1`, jobID)
	r, err := scanRun(row)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	return r, err
}

// NewestSuccessfulRun is the newest run of jobID that succeeded and kept an
// artifact: the one a restore test examines when none is named, and the one
// whose size the hub link reports. A failed run has nothing to restore, so a
// newer failure does not hide it. ErrNotFound when there is none.
func (s *Store) NewestSuccessfulRun(ctx context.Context, jobID int64) (*Run, error) {
	var id int64
	err := s.st.DB.QueryRowContext(ctx,
		`SELECT id FROM backup_runs WHERE job_id = ? AND status = ? AND artifact != '' ORDER BY started_at DESC, id DESC LIMIT 1`,
		jobID, string(StatusSuccess)).Scan(&id)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return s.Run(ctx, id)
}

func (s *Store) Run(ctx context.Context, runID int64) (*Run, error) {
	row := s.st.DB.QueryRowContext(ctx, `SELECT `+runCols+` FROM backup_runs WHERE id = ?`, runID)
	r, err := scanRun(row)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	return r, err
}

// SuccessfulRuns is what retention prunes against: a failed run has no
// artifact worth counting or deleting.
func (s *Store) SuccessfulRuns(ctx context.Context, jobID int64) ([]*Run, error) {
	rows, err := s.st.DB.QueryContext(ctx,
		`SELECT `+runCols+` FROM backup_runs WHERE job_id = ? AND status = ? AND artifact != ''
		 ORDER BY started_at DESC, id DESC`, jobID, string(StatusSuccess))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Run{}
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) DeleteRun(ctx context.Context, runID int64) error {
	_, err := s.st.DB.ExecContext(ctx, `DELETE FROM backup_runs WHERE id = ?`, runID)
	return err
}

// prepareRemoteTarget settles what an SFTP or rclone destination takes from
// its credentials and from the job it replaces (current is nil on create):
// credentials a new destination cannot work without, the host key pinned
// for the same server, and the service an rclone remote names.
func prepareRemoteTarget(j *Job, secrets *TargetSecrets, current *Job) error {
	sameKind := current != nil && current.TargetKind == j.TargetKind && current.HasCredentials
	switch j.TargetKind {
	case TargetS3, TargetB2:
		var keyID, secret string
		if secrets != nil {
			keyID, secret = strings.TrimSpace(secrets.AccessKeyID), strings.TrimSpace(secrets.SecretAccessKey)
		}
		if (keyID == "") != (secret == "") {
			return errors.New("Enter both the access key ID and the secret access key.")
		}
		if keyID != "" || sameKind {
			return nil
		}
		// Plain Amazon S3 may sign in with the server's own role. B2 and
		// another service behind an endpoint have nothing to fall back on,
		// and would fail at the first run.
		if j.TargetKind == TargetB2 {
			return errors.New("Backblaze B2 needs an access key ID and a secret access key.")
		}
		if strings.TrimSpace(j.Target.Endpoint) != "" {
			return errors.New("This storage service needs an access key ID and a secret access key.")
		}
	case TargetSFTP:
		if secrets.Empty() && !sameKind {
			return errors.New("an SFTP destination needs a password or a private key")
		}
		if !secrets.Empty() {
			if _, err := sftpAuth(secrets); err != nil {
				return err
			}
		}
		switch {
		case j.ForgetHostKey:
			j.Target.HostKey, j.Target.HostKeyFingerprint = "", ""
		case j.Target.HostKey == "" && current != nil && current.TargetKind == TargetSFTP && sameSFTPServer(current.Target, j.Target):
			// The same server keeps the key it was pinned to; another
			// server is pinned again the first time it is reached.
			j.Target.HostKey = current.Target.HostKey
		}
		j.Target.HostKeyFingerprint = ""
		if j.Target.HostKey != "" {
			key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(j.Target.HostKey))
			if err != nil {
				return errors.New("the pinned host key is not an SSH public key line")
			}
			j.Target.HostKey = strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)))
			j.Target.HostKeyFingerprint = FingerprintHostKey(key)
		}
	case TargetRclone:
		if secrets.Empty() || strings.TrimSpace(secrets.RcloneConfig) == "" {
			if !sameKind {
				return errors.New("an rclone destination needs the remote's configuration")
			}
			j.Target.RemoteType = current.Target.RemoteType
			return nil
		}
		remote, err := ParseRcloneRemote(secrets.RcloneConfig)
		if err != nil {
			return err
		}
		j.Target.RemoteType = remote.Type
	}
	return nil
}

// PinHostKey records the key an SFTP destination presented the first time
// it was reached. A key already pinned is never replaced here; only an
// edit of the destination forgets one.
func (s *Store) PinHostKey(ctx context.Context, jobID int64, key ssh.PublicKey) error {
	_, err := s.st.DB.ExecContext(ctx, `
		UPDATE backup_jobs SET target_cfg = json_set(target_cfg, '$.hostKey', ?, '$.hostKeyFingerprint', ?)
		 WHERE id = ? AND target_kind = 'sftp' AND COALESCE(json_extract(target_cfg, '$.hostKey'), '') = ''`,
		strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key))), FingerprintHostKey(key), jobID)
	return err
}

// Pinner is PinHostKey for one job, as a transfer needs it.
func (s *Store) Pinner(jobID int64) HostKeyPinner {
	return func(ctx context.Context, key ssh.PublicKey) error {
		return s.PinHostKey(ctx, jobID, key)
	}
}
