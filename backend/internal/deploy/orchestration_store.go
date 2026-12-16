package deploy

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	basestore "github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

var (
	ErrEnvironmentNotFound  = errors.New("deployment environment not found")
	ErrRunNotFound          = errors.New("deployment run not found")
	ErrStepNotFound         = errors.New("deployment step not found")
	ErrIdempotencyConflict  = errors.New("deployment idempotency key conflicts with another request")
	ErrLeaseLost            = errors.New("deployment queue lease was lost")
	ErrRunTerminal          = errors.New("deployment run is terminal")
	ErrRunNotCancellable    = errors.New("deployment run is not cancellable")
	ErrRunNotRetryable      = errors.New("deployment run is not retryable")
	ErrEventPayloadTooLarge = errors.New("deployment event payload is too large")
)

const (
	maxLogTextBytes = 64 << 10
	maxEventBytes   = 256 << 10
	defaultPriority = 100
	defaultLeaseTTL = 30 * time.Second
)

// OrchestrationStore owns atomic deployment run state. It is separate from
// Store while the 0.6.6 response shape remains supported; both address the
// same stable deploy_projects and deploy_runs identities.
type OrchestrationStore struct {
	db     *sql.DB
	st     *basestore.Store
	now    func() time.Time
	broker *eventBroker
	// SQLite permits concurrent readers but one writer. Serializing this
	// process's short orchestration transactions prevents a cancellation from
	// racing a heartbeat/state transition through a deferred read-to-write
	// upgrade and leaking SQLITE_BUSY_SNAPSHOT instead of a fenced domain
	// result. Database constraints and claim tokens remain the cross-process
	// authority.
	writeMu sync.Mutex
}

func NewOrchestrationStore(st *basestore.Store) *OrchestrationStore {
	return &OrchestrationStore{db: st.DB, st: st, now: time.Now, broker: newEventBroker()}
}

// reader is the store's read pool, for the reads a page polls or pages
// through: the fleet and its summaries, run lists, transcripts. They are the
// long and the frequent ones, and on a pool of their own they cannot stand
// between the engine, or a request's session check, and the database. They
// see every commit made before they began. Nothing that is part of a write
// reads through it.
func (s *OrchestrationStore) reader() *sql.DB { return s.st.Reader() }

const engineRunColumns = `
id, run_number, source_revision, project_id, environment_id, state, operation, trigger, actor,
requested_at, queued_at, claimed_at, heartbeat_at, ended_at,
cancel_requested, superseded_by, retry_of_run_id, idempotency_key,
request_digest, plan_revision, release_id, candidate_release_id,
terminal_code, terminal_reason, lease_until, priority, slot_class,
metadata_json`

type scanner interface{ Scan(...any) error }

// withColumns scans a row that carries more columns after the ones a scan
// function reads, so a list can select what it would otherwise look up row by
// row while its cursor is open.
type withColumns struct {
	row   scanner
	extra []any
}

func (w withColumns) Scan(dest ...any) error {
	return w.row.Scan(append(dest[:len(dest):len(dest)], w.extra...)...)
}

func scanEngineRun(row scanner) (*EngineRun, error) {
	var (
		r                                            EngineRun
		requested, queued, claimed, heartbeat, ended int64
		leaseUntil                                   int64
		cancelRequested                              int
		metadata                                     string
	)
	if err := row.Scan(
		&r.ID, &r.RunNumber, &r.SourceRevision, &r.ProjectID, &r.EnvironmentID, &r.State, &r.Operation, &r.Trigger,
		&r.Actor, &requested, &queued, &claimed, &heartbeat, &ended,
		&cancelRequested, &r.SupersededBy, &r.RetryOfRunID, &r.IdempotencyKey,
		&r.RequestDigest, &r.PlanRevision, &r.ReleaseID, &r.CandidateReleaseID,
		&r.TerminalCode, &r.TerminalReason, &leaseUntil, &r.Priority, &r.SlotClass,
		&metadata,
	); err != nil {
		return nil, err
	}
	r.RequestedAt = unixTime(requested)
	r.QueuedAt = unixTimePtr(queued)
	r.ClaimedAt = unixTimePtr(claimed)
	r.HeartbeatAt = unixTimePtr(heartbeat)
	r.EndedAt = unixTimePtr(ended)
	r.LeaseUntil = unixTimePtr(leaseUntil)
	r.CancelRequested = cancelRequested != 0
	r.Metadata = json.RawMessage(metadata)
	if !json.Valid(r.Metadata) {
		r.Metadata = json.RawMessage(`{}`)
	}
	return &r, nil
}

func (s *OrchestrationStore) Run(ctx context.Context, runID int64) (*EngineRun, error) {
	run, err := scanEngineRun(s.db.QueryRowContext(ctx,
		`SELECT `+engineRunColumns+` FROM deploy_runs WHERE id = ?`, runID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrRunNotFound
	}
	return run, err
}

// MergeRunMetadata folds additional key/value pairs into a run's persisted
// metadata, keeping every key the run was enqueued with (targetReleaseId,
// compatibility, changedPaths, …). It is the one path that mutates
// deploy_runs.metadata_json after enqueue: today only acquire_source uses it,
// to attach a Git commit summary the frozen source identity does not carry on
// its own. A retry copies the run row it retries verbatim, so a later retry
// of a run this has already annotated carries the same metadata forward.
func (s *OrchestrationStore) MergeRunMetadata(
	ctx context.Context,
	runID int64,
	updates map[string]any,
) (*EngineRun, error) {
	if len(updates) == 0 {
		return s.Run(ctx, runID)
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	run, err := scanEngineRun(tx.QueryRowContext(ctx,
		`SELECT `+engineRunColumns+` FROM deploy_runs WHERE id = ?`, runID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrRunNotFound
	}
	if err != nil {
		return nil, err
	}
	merged := map[string]any{}
	// The stored metadata is always valid JSON (Enqueue defaults it to `{}`),
	// but never one written by an attacker: an object is required here so a
	// merge cannot silently discard whatever the run was enqueued with.
	if err := json.Unmarshal(run.Metadata, &merged); err != nil {
		return nil, fmt.Errorf("run metadata is not a JSON object: %w", err)
	}
	for key, value := range updates {
		merged[key] = value
	}
	encoded, err := json.Marshal(merged)
	if err != nil {
		return nil, err
	}
	if len(encoded) > maxEventBytes {
		return nil, ErrEventPayloadTooLarge
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE deploy_runs SET metadata_json = ? WHERE id = ?`, string(encoded), runID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	run.Metadata = json.RawMessage(encoded)
	return run, nil
}

func (s *OrchestrationStore) ProductionEnvironment(
	ctx context.Context,
	projectID int64,
) (environmentID int64, planRevision int, err error) {
	err = s.db.QueryRowContext(ctx, `
		SELECT id, desired_revision FROM deploy_environments
		 WHERE project_id = ? AND slug = 'production' AND archived_at = 0`, projectID).
		Scan(&environmentID, &planRevision)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrEnvironmentNotFound
	}
	return
}

func (s *OrchestrationStore) ProjectActive(ctx context.Context, projectID int64) (bool, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM deploy_runs
		 WHERE project_id = ? AND state IN (
		   'requested', 'validating', 'queued', 'preparing', 'running', 'verifying',
		   'activating', 'failed_activation', 'restoring_previous', 'cancelling'
		 )`, projectID).Scan(&count)
	return count > 0, err
}

func (s *OrchestrationStore) Retry(
	ctx context.Context,
	runID int64,
	actor, idempotencyKey string,
) (*EngineRun, bool, error) {
	prior, err := s.Run(ctx, runID)
	if err != nil {
		return nil, false, err
	}
	if prior.State != RunFailed && prior.State != RunCancelled {
		return nil, false, ErrRunNotRetryable
	}
	steps, err := s.Steps(ctx, runID)
	if err != nil {
		return nil, false, err
	}
	digest := prior.RequestDigest + ":retry:" + fmt.Sprint(runID)
	return s.Enqueue(ctx, RunRequest{
		ProjectID: prior.ProjectID, EnvironmentID: prior.EnvironmentID,
		Operation: prior.Operation, Trigger: TriggerManual, Actor: actor,
		IdempotencyKey: idempotencyKey, RequestDigest: digest,
		PlanRevision: prior.PlanRevision, RetryOfRunID: prior.ID,
		SourceRevision:        prior.SourceRevision,
		VariableSnapshotRunID: prior.ID,
		Priority:              prior.Priority, SlotClass: prior.SlotClass,
		Metadata: append(json.RawMessage(nil), prior.Metadata...), Steps: orderedKeys(steps),
	})
}

// Enqueue commits the request, full step list and requested/validating/queued
// events together. Returning a run therefore proves it can be recovered after
// the caller disconnects. The bool is false for an idempotent replay.
func (s *OrchestrationStore) Enqueue(ctx context.Context, req RunRequest) (*EngineRun, bool, error) {
	if err := RequireSupportedProject(ctx, s.db, req.ProjectID); err != nil {
		return nil, false, err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if err := normalizeRunRequest(&req); err != nil {
		return nil, false, err
	}
	_, restoring := hubRestoreAdmission(ctx)
	if req.IdempotencyKey != "" && !restoring {
		if existing, err := s.idempotentRun(ctx, req); existing != nil || err != nil {
			return existing, false, err
		}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()

	var environmentKind string
	var desiredRevision int
	var held bool
	err = tx.QueryRowContext(ctx, `
		SELECT e.kind, e.desired_revision, h.project_id IS NOT NULL FROM deploy_environments e
		JOIN deploy_projects p ON p.id = e.project_id
		LEFT JOIN deploy_restore_holds h ON h.project_id = p.id
		 WHERE e.id = ? AND e.project_id = ? AND e.archived_at = 0 AND p.archived_at = 0`,
		req.EnvironmentID, req.ProjectID).Scan(&environmentKind, &desiredRevision, &held)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, ErrEnvironmentNotFound
	}
	if err != nil {
		return nil, false, err
	}
	if held && !restoring {
		return nil, false, fmt.Errorf("%w: deployment awaits verified volume recovery", ErrRevisionConflict)
	}
	if req.ExpectedPlanRevision != 0 && desiredRevision != req.ExpectedPlanRevision {
		return nil, false, ErrRevisionConflict
	}
	if err := admitRestore(ctx, tx, req); err != nil {
		return nil, false, err
	}
	if err := validateGitPolicyAdmissionTx(ctx, tx, req); err != nil {
		return nil, false, err
	}
	if EnvironmentKind(environmentKind) == EnvironmentPreview {
		if err := validatePreviewAdmissionTx(ctx, tx, req); err != nil {
			return nil, false, err
		}
	}
	if err := validatePromotionAdmissionTx(ctx, tx, req, EnvironmentKind(environmentKind)); err != nil {
		return nil, false, err
	}
	// Provider deliveries and the private branch monitor may observe the same
	// push. Serialize their enqueue against the latest attempted commit, while
	// manual rebuilds and a branch moving back to an older commit remain valid.
	if req.Operation == OperationDeploy && req.SourceRevision != "" && sourceTriggered(req.Trigger) {
		latest, lookupErr := scanEngineRun(tx.QueryRowContext(ctx, `SELECT `+engineRunColumns+`
			FROM deploy_runs WHERE environment_id = ? AND operation IN ('deploy','force_build')
			ORDER BY id DESC LIMIT 1`, req.EnvironmentID))
		if lookupErr != nil && !errors.Is(lookupErr, sql.ErrNoRows) {
			return nil, false, lookupErr
		}
		if latest != nil && latest.SourceRevision == req.SourceRevision && latest.PlanRevision == req.PlanRevision {
			return latest, false, nil
		}
	}

	// Existing workloads keep restart/removal controls, but a blueprint this
	// dashboard cannot deploy end to end must not enter the queue through a
	// stale draft or a direct API call.
	switch req.Operation {
	case OperationDeploy, OperationRedeploy, OperationForceBuild, OperationPreviewCreate, OperationPreviewUpdate:
		var kind, configJSON string
		sourceErr := tx.QueryRowContext(ctx, `SELECT kind, config_json FROM deploy_sources WHERE environment_id = ? ORDER BY revision DESC LIMIT 1`, req.EnvironmentID).Scan(&kind, &configJSON)
		if sourceErr != nil && !errors.Is(sourceErr, sql.ErrNoRows) {
			return nil, false, sourceErr
		}
		// A Compose template is a Compose source rendered from a blueprint,
		// so the blueprint mode, not the kind, is what asks for this check.
		var source DraftSourceConfig
		decoded := json.Unmarshal([]byte(configJSON), &source) == nil
		if SourceKind(kind) == SourceBlueprint || (decoded && source.Mode == SourceModeBlueprint) {
			if !decoded {
				return nil, false, fmt.Errorf("%w: blueprint source configuration is malformed", ErrInvalidPlan)
			}
			if err := source.ValidateForDeployment(); err != nil {
				return nil, false, err
			}
		}
	}

	now := s.now().UTC()
	metadata := string(req.Metadata)
	result, err := tx.ExecContext(ctx, `
		INSERT INTO deploy_runs(
		  project_id, environment_id, started_at, status, state, operation, trigger,
		  actor, requested_at, retry_of_run_id, idempotency_key, request_digest,
		  plan_revision, priority, slot_class, metadata_json, source_revision)
		VALUES(?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		req.ProjectID, req.EnvironmentID, now.Unix(), RunRequested, req.Operation,
		req.Trigger, req.Actor, now.Unix(), req.RetryOfRunID, req.IdempotencyKey,
		req.RequestDigest, req.PlanRevision, req.Priority, req.SlotClass, metadata, req.SourceRevision)
	if err != nil {
		if !restoring && req.IdempotencyKey != "" && isUniqueConstraint(err) {
			_ = tx.Rollback()
			existing, existingErr := s.idempotentRun(ctx, req)
			return existing, false, existingErr
		}
		return nil, false, err
	}
	runID, err := result.LastInsertId()
	if err != nil {
		return nil, false, err
	}
	if err := snapshotRunVariablesTx(
		ctx, tx, runID, req.EnvironmentID, req.VariableSnapshotRunID, now,
	); err != nil {
		return nil, false, err
	}
	if err := snapshotRunPlanInputsTx(
		ctx, tx, runID, req.EnvironmentID, req.VariableSnapshotRunID, now,
	); err != nil {
		return nil, false, err
	}

	for ordinal, key := range req.Steps {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO deploy_steps(run_id, step_key, ordinal, status, attempt)
			VALUES(?, ?, ?, ?, 1)`, runID, key, ordinal+1, StepPending); err != nil {
			return nil, false, err
		}
	}

	var events []RunEvent
	for _, state := range []RunState{RunRequested, RunValidating, RunQueued} {
		if state != RunRequested {
			if err := setRunStateTx(ctx, tx, runID, state, now); err != nil {
				return nil, false, err
			}
		}
		event, err := appendEventTx(ctx, tx, now, runID, 0, EventRunState, "status", "",
			mustJSON(map[string]any{"state": state}))
		if err != nil {
			return nil, false, err
		}
		events = append(events, event)
	}

	if err := s.supersedeEligibleTx(ctx, tx, req, runID, environmentKind, now, &events); err != nil {
		return nil, false, err
	}
	run, err := scanEngineRun(tx.QueryRowContext(ctx,
		`SELECT `+engineRunColumns+` FROM deploy_runs WHERE id = ?`, runID))
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	s.publish(events)
	return run, true, nil
}

type runVariableRevisionRef struct {
	id       int64
	snapshot ReleaseVariableSnapshot
}

func snapshotRunVariablesTx(
	ctx context.Context,
	tx *sql.Tx,
	runID, environmentID, copyFromRunID int64,
	now time.Time,
) error {
	refs := []runVariableRevisionRef{}
	expectedDigest := ""
	if copyFromRunID != 0 {
		var sourceEnvironmentID int64
		if err := tx.QueryRowContext(ctx, `
			SELECT environment_id, digest
			  FROM deploy_run_variable_snapshots
			 WHERE run_id = ?`, copyFromRunID).
			Scan(&sourceEnvironmentID, &expectedDigest); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("%w: retry source has no variable snapshot", ErrInvalidPlan)
			}
			return err
		}
		if sourceEnvironmentID != environmentID {
			return fmt.Errorf("%w: retry variable snapshot belongs to another environment", ErrInvalidPlan)
		}
	}

	query := `
		SELECT v.id, v.key, v.sensitivity, v.scopes, v.value_digest, v.value_mode
		  FROM deploy_variable_revisions v`
	args := []any{environmentID}
	if copyFromRunID == 0 {
		query += ` WHERE v.environment_id = ? AND v.active = 1 ORDER BY v.key, v.id`
	} else {
		query += `
		  JOIN deploy_run_variable_revisions rv ON rv.variable_revision_id = v.id
		 WHERE rv.run_id = ? AND v.environment_id = ?
		 ORDER BY rv.ordinal`
		args = []any{copyFromRunID, environmentID}
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	for rows.Next() {
		var ref runVariableRevisionRef
		if err := rows.Scan(
			&ref.id, &ref.snapshot.Name, &ref.snapshot.Sensitivity,
			&ref.snapshot.Scopes, &ref.snapshot.ValueDigest, &ref.snapshot.ValueMode,
		); err != nil {
			rows.Close()
			return err
		}
		if !contentDigestRE.MatchString(ref.snapshot.ValueDigest) {
			rows.Close()
			return fmt.Errorf("%w: variable %s has no immutable value digest", ErrInvalidPlan, ref.snapshot.Name)
		}
		if len(refs) != 0 && refs[len(refs)-1].snapshot.Name == ref.snapshot.Name {
			rows.Close()
			return fmt.Errorf("%w: variable %s has multiple active revisions", ErrInvalidPlan, ref.snapshot.Name)
		}
		refs = append(refs, ref)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	variables := make([]ReleaseVariableSnapshot, 0, len(refs))
	for _, ref := range refs {
		variables = append(variables, ref.snapshot)
	}
	digest := digestReleaseVariables(variables)
	if expectedDigest != "" && expectedDigest != digest {
		return fmt.Errorf("%w: retry variable snapshot digest does not match its revisions", ErrInvalidPlan)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO deploy_run_variable_snapshots(
		  run_id, environment_id, digest, copied_from_run_id, created_at)
		VALUES(?, ?, ?, ?, ?)`, runID, environmentID, digest, copyFromRunID, now.Unix()); err != nil {
		return err
	}
	for ordinal, ref := range refs {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO deploy_run_variable_revisions(run_id, variable_revision_id, ordinal)
			VALUES(?, ?, ?)`, runID, ref.id, ordinal+1); err != nil {
			return err
		}
	}
	return nil
}

func snapshotRunPlanInputsTx(
	ctx context.Context,
	tx *sql.Tx,
	runID, environmentID, copyFromRunID int64,
	now time.Time,
) error {
	var dependenciesJSON, checksJSON []byte
	expectedDigest := ""
	if copyFromRunID != 0 {
		var sourceEnvironmentID int64
		var dependencies, checks string
		if err := tx.QueryRowContext(ctx, `
			SELECT environment_id, dependencies_json, checks_json, digest
			  FROM deploy_run_plan_snapshots
			 WHERE run_id = ?`, copyFromRunID).
			Scan(&sourceEnvironmentID, &dependencies, &checks, &expectedDigest); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("%w: retry source has no dependency/check snapshot", ErrInvalidPlan)
			}
			return err
		}
		if sourceEnvironmentID != environmentID {
			return fmt.Errorf("%w: retry plan snapshot belongs to another environment", ErrInvalidPlan)
		}
		dependenciesJSON, checksJSON = []byte(dependencies), []byte(checks)
	} else {
		dependencies, checks, err := currentPlanInputs(ctx, tx, environmentID)
		if err != nil {
			return err
		}
		dependenciesJSON, err = json.Marshal(dependencies)
		if err != nil {
			return err
		}
		checksJSON, err = json.Marshal(checks)
		if err != nil {
			return err
		}
	}
	if !json.Valid(dependenciesJSON) || !json.Valid(checksJSON) {
		return fmt.Errorf("%w: dependency/check snapshot is malformed", ErrInvalidPlan)
	}
	digest := digestBytes(dependenciesJSON, checksJSON)
	if expectedDigest != "" && expectedDigest != digest {
		return fmt.Errorf("%w: retry dependency/check snapshot digest is inconsistent", ErrInvalidPlan)
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO deploy_run_plan_snapshots(
		  run_id, environment_id, dependencies_json, checks_json, digest,
		  copied_from_run_id, created_at)
		VALUES(?, ?, ?, ?, ?, ?, ?)`, runID, environmentID, string(dependenciesJSON),
		string(checksJSON), digest, copyFromRunID, now.Unix())
	return err
}

// currentPlanInputs are an environment's dependencies and checks as a run
// would freeze them now, in the canonical order the snapshot digest is over.
func currentPlanInputs(ctx context.Context, q interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, environmentID int64) ([]json.RawMessage, []json.RawMessage, error) {
	dependencies := []json.RawMessage{}
	checks := []json.RawMessage{}
	for _, query := range []struct {
		sql    string
		target *[]json.RawMessage
	}{
		{`SELECT json_object('kind', kind, 'ownership', ownership, 'resourceKind', resource_kind,
		                    'resourceId', resource_id, 'config', json(config_json))
		    FROM deploy_dependencies WHERE environment_id = ? AND release_id = 0
		   ORDER BY kind, resource_kind, resource_id`, &dependencies},
		{`SELECT json_object('name', name, 'kind', kind, 'phase', phase, 'config', json(config_json),
		                    'required', json(CASE WHEN required <> 0 THEN 'true' ELSE 'false' END))
		    FROM deploy_checks WHERE environment_id = ? ORDER BY ordinal, name`, &checks},
	} {
		rows, err := q.QueryContext(ctx, query.sql, environmentID)
		if err != nil {
			return nil, nil, err
		}
		for rows.Next() {
			var raw string
			if err := rows.Scan(&raw); err != nil {
				rows.Close()
				return nil, nil, err
			}
			*query.target = append(*query.target, json.RawMessage(raw))
		}
		if err := rows.Close(); err != nil {
			return nil, nil, err
		}
	}
	return dependencies, checks, nil
}

func normalizeRunRequest(req *RunRequest) error {
	if req.SourceRevision != "" && !validGitObjectID(req.SourceRevision) {
		return fmt.Errorf("%w: source revision is not an immutable Git object id", ErrInvalidRef)
	}
	if req.ProjectID <= 0 || req.EnvironmentID <= 0 {
		return fmt.Errorf("invalid deployment or environment id")
	}
	if !ValidOperation(req.Operation) {
		return fmt.Errorf("invalid deployment operation %q", req.Operation)
	}
	if !validTrigger(req.Trigger) {
		return fmt.Errorf("invalid deployment trigger %q", req.Trigger)
	}
	if req.RequestDigest == "" {
		return fmt.Errorf("request digest is required")
	}
	if len(req.IdempotencyKey) > 256 || len(req.RequestDigest) > 256 {
		return fmt.Errorf("idempotency key or request digest is too long")
	}
	if req.PlanRevision <= 0 {
		return fmt.Errorf("plan revision must be positive")
	}
	if req.Priority == 0 {
		req.Priority = defaultPriority
	}
	if req.SlotClass == "" {
		req.SlotClass = SlotLight
	}
	if !req.SlotClass.valid() {
		return fmt.Errorf("invalid deployment slot class %q", req.SlotClass)
	}
	if len(req.Metadata) == 0 {
		req.Metadata = json.RawMessage(`{}`)
	}
	if !json.Valid(req.Metadata) || len(req.Metadata) > maxEventBytes {
		return fmt.Errorf("invalid or oversized deployment metadata")
	}
	if len(req.Steps) == 0 {
		req.Steps = append([]StepKey(nil), DefaultStepKeys...)
	}
	seen := make(map[StepKey]bool, len(req.Steps))
	for _, key := range req.Steps {
		if !validStepKey(key) || seen[key] {
			return fmt.Errorf("invalid or duplicate deployment step %q", key)
		}
		seen[key] = true
	}
	return nil
}

func sourceTriggered(trigger TriggerKind) bool {
	switch trigger {
	case TriggerGitPush, TriggerGitHub, TriggerGitLab, TriggerBitbucket, TriggerGitea, TriggerGenericHook:
		return true
	default:
		return false
	}
}

// RunByIdempotencyKey finds the run an earlier request with this key created
// in the environment, whatever operation label it carried. It lets a retried
// request answer with the same run when the label itself depends on state the
// first request changed (a preview that exists only because it was created).
func (s *OrchestrationStore) RunByIdempotencyKey(ctx context.Context, environmentID int64, key string) (*EngineRun, error) {
	if key == "" {
		return nil, nil
	}
	run, err := scanEngineRun(s.db.QueryRowContext(ctx, `
		SELECT `+engineRunColumns+` FROM deploy_runs
		 WHERE environment_id = ? AND idempotency_key = ? ORDER BY id LIMIT 1`, environmentID, key))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return run, err
}

func (s *OrchestrationStore) idempotentRun(ctx context.Context, req RunRequest) (*EngineRun, error) {
	run, err := scanEngineRun(s.db.QueryRowContext(ctx, `
		SELECT `+engineRunColumns+` FROM deploy_runs
		 WHERE project_id = ? AND environment_id = ? AND operation = ? AND idempotency_key = ?`,
		req.ProjectID, req.EnvironmentID, req.Operation, req.IdempotencyKey))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if run.RequestDigest != req.RequestDigest {
		return nil, ErrIdempotencyConflict
	}
	// Shipped request digests omitted manual source overrides. Compare their
	// persisted request metadata as well so old keys retain their identity.
	// A ref names the request, while its resolved commit may move on a retry.
	requestedSource := func(metadata json.RawMessage) (string, string, error) {
		if len(metadata) == 0 {
			return "", "", nil
		}
		var source struct {
			Revision string `json:"requestedRevision"`
			Ref      string `json:"requestedRef"`
		}
		err := json.Unmarshal(metadata, &source)
		if source.Ref != "" {
			source.Revision = ""
		}
		return source.Revision, source.Ref, err
	}
	priorRevision, priorRef, priorErr := requestedSource(run.Metadata)
	nextRevision, nextRef, nextErr := requestedSource(req.Metadata)
	if priorErr != nil || nextErr != nil || priorRevision != nextRevision || priorRef != nextRef {
		return nil, ErrIdempotencyConflict
	}
	return run, nil
}

func setRunStateTx(ctx context.Context, tx *sql.Tx, runID int64, state RunState, now time.Time) error {
	queuedAt := int64(0)
	if state == RunQueued {
		queuedAt = now.Unix()
	}
	_, err := tx.ExecContext(ctx, `
		UPDATE deploy_runs
		   SET state = ?, queued_at = CASE WHEN ? <> 0 THEN ? ELSE queued_at END
		 WHERE id = ?`, state, queuedAt, queuedAt, runID)
	return err
}

func isUniqueConstraint(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "unique constraint")
}

func mustJSON(value any) json.RawMessage {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return raw
}

func newClaimToken() (string, error) {
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

func unixTime(value int64) time.Time { return time.Unix(value, 0).UTC() }

func unixTimePtr(value int64) *time.Time {
	if value == 0 {
		return nil
	}
	result := unixTime(value)
	return &result
}

func legacyStatus(state RunState) string {
	switch state {
	case RunSucceeded, RunRolledBack:
		return string(StatusSuccess)
	case RunFailed, RunCancelled, RunSuperseded:
		return string(StatusFailed)
	default:
		return string(StatusRunning)
	}
}

func truncateUTF8(value string, limit int) (string, bool) {
	if len(value) <= limit {
		return value, false
	}
	value = value[:limit]
	for !utf8.ValidString(value) {
		value = value[:len(value)-1]
	}
	return value, true
}
