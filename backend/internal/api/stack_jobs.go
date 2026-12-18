package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
)

const composeJobPrefix = "docker.compose."

// A project name contains no dots. The trailing separator keeps shop from
// holding shop-test, while a single service still holds its whole project.
func composeFamily(name string) string { return composeJobPrefix + name + "." }

func composeExitMessage(action string, code int) string {
	return fmt.Sprintf("docker compose %s exited with status %d", action, code)
}

// The legacy responses already carry the exit code. A port recovery error
// can accompany that same code and is not in the original command's output.
func composeRunnerError(job jobs.Job) bool {
	action := strings.TrimPrefix(job.Kind, composeFamily(job.Target))
	return job.Error != "" && (job.ExitCode < 0 || job.Error != composeExitMessage(action, job.ExitCode))
}

func (s *Server) startComposeJob(parent context.Context, stack *dockerx.ComposeStack, action dockerx.ComposeAction, service string, who audit.Entry, commandID string) (jobs.Job, error) {
	if err := parent.Err(); err != nil {
		return jobs.Job{}, err
	}
	project := dockerx.StackActionProject(stack)
	family := composeFamily(project.Name)
	title := "Compose · " + project.Name + " · " + string(action)
	if service != "" {
		title += " " + service
	}
	spec := jobs.Spec{
		Kind: family + string(action), Target: project.Name, Title: title, StartedBy: who.Username,
		Capability: auth.CapSystemAdmin, Timeout: 30 * time.Minute,
		Record: func(job jobs.Job, lines []jobs.Line) error {
			return s.saveComposeJob(composeRecord{Job: job, Lines: lines, Who: who, CommandID: commandID})
		},
	}
	job, started := s.modules.jobs.StartExclusiveContext(parent, family, spec, func(ctx context.Context, out jobs.Emitter) error {
		// Take the rollback snapshot only after winning the project's turn,
		// and before the first step changes any containers or image tags.
		if err := ctx.Err(); err != nil {
			return err
		}
		s.recordStackDeploymentAs(ctx, who.Username, stack, string(action))
		if err := ctx.Err(); err != nil {
			return err
		}
		code, err := s.modules.docker.FollowCompose(ctx, project, action, service, func(line dockerx.LogLine) error {
			out.Line(line.Stream, line.Text)
			return ctx.Err()
		})
		if err == nil && code == 0 {
			return nil
		}
		if ctx.Err() != nil {
			err = ctx.Err()
		}
		if err == nil {
			err = errors.New(composeExitMessage(string(action), code))
		}
		if code == 0 {
			code = -1
		}
		return &jobs.ExitError{Code: code, Err: err}
	})
	if !started {
		return jobs.Job{}, httpx.Err(http.StatusConflict, "compose_running",
			fmt.Sprintf("Compose is already running for %s. Open the stack to follow it.", project.Name))
	}
	return job, nil
}

// Existing POST clients (including a bulk action's three lanes) expect the
// result. Waiting subscribes to the same job as a console. Losing this
// request only stops the wait.
func (s *Server) waitCompose(ctx context.Context, job jobs.Job, action dockerx.ComposeAction) (*dockerx.ComposeResult, error) {
	_, _, lines, unsubscribe, ok := s.modules.jobs.Subscribe(job.ID, 0)
	if !ok {
		return nil, httpx.ErrNotFound
	}
	defer unsubscribe()
	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case _, open := <-lines:
			if open {
				continue
			}
			final, output, ok := s.modules.jobs.Get(job.ID)
			if !ok || final.EndedAt == nil {
				return nil, httpx.Err(http.StatusServiceUnavailable, "compose_interrupted", "The operation's outcome is unknown. Check the stack before trying again.")
			}
			var text strings.Builder
			for _, line := range output {
				fmt.Fprintln(&text, line.Text)
			}
			if composeRunnerError(final) || (text.Len() == 0 && final.Error != "") {
				fmt.Fprintln(&text, final.Error)
			}
			return &dockerx.ComposeResult{Action: action, Stack: job.Target, ExitCode: final.ExitCode,
				Duration: final.EndedAt.Sub(job.StartedAt).Round(time.Millisecond).String(), Output: text.String()}, nil
		}
	}
}

// Output and errors can include interpolated environment values. Only the
// id, retention order and completion bit belong outside the sealed record.
// Nothing in a record is an instruction to run a command.
type composeRecord struct {
	Job       jobs.Job
	Lines     []jobs.Line
	Who       audit.Entry
	CommandID string `json:",omitempty"`
}

func (s *Server) saveComposeJob(rec composeRecord) error {
	job := rec.Job
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	raw, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	sealed, err := s.Sealer.Seal(string(raw))
	if err != nil {
		return err
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO docker_compose_jobs(id,started_at,finished,record_enc) VALUES(?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET finished=excluded.finished, record_enc=excluded.record_enc`,
		job.ID, job.StartedAt.UnixNano(), job.EndedAt != nil, sealed); err != nil {
		return err
	}
	if job.EndedAt != nil {
		if _, err := tx.ExecContext(ctx, `DELETE FROM docker_compose_jobs WHERE id IN (
			SELECT id FROM docker_compose_jobs WHERE finished=1 ORDER BY started_at DESC LIMIT -1 OFFSET 50)`); err != nil {
			return err
		}
	}
	var mirror func()
	if job.EndedAt != nil && rec.Who.Action != "" {
		entry := rec.Who
		entry.Action += ".finished"
		entry.Success = job.Status == jobs.StatusSucceeded
		entry.Status = http.StatusOK
		if !entry.Success {
			entry.Status = http.StatusBadGateway
		}
		detail := map[string]any{"jobId": job.ID, "status": job.Status, "exitCode": job.ExitCode}
		if rec.CommandID != "" {
			detail["command"] = rec.CommandID
		}
		entry.Detail = audit.Detail(detail)
		mirror, err = s.Audit.RecordTx(ctx, tx, entry)
		if err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if mirror != nil {
		mirror()
	}
	return nil
}

// Unlike systemd package units, the Compose client belongs to this backend.
// A lost client tells us nothing about what Docker already applied. Restore
// a terminal record under the original id, never a runner or a fresh start.
func (s *Server) restoreComposeJobs() error {
	rows, err := s.Store.DB.Query("SELECT id, record_enc FROM docker_compose_jobs ORDER BY started_at")
	if err != nil {
		return err
	}
	defer rows.Close()
	var interrupted []composeRecord
	for rows.Next() {
		var id, sealed string
		if err := rows.Scan(&id, &sealed); err != nil {
			return err
		}
		raw, err := s.Sealer.Open(sealed)
		var rec composeRecord
		if err != nil || json.Unmarshal([]byte(raw), &rec) != nil || rec.Job.ID != id ||
			!strings.HasPrefix(rec.Job.Kind, composeFamily(rec.Job.Target)) || rec.Job.Capability != auth.CapSystemAdmin {
			s.Log.Warn("could not read saved Compose job", "id", id)
			continue
		}
		job := &rec.Job
		if job.Status == jobs.StatusRunning {
			now := time.Now().UTC()
			job.Status, job.ExitCode, job.EndedAt = jobs.StatusFailed, -1, &now
			job.Error = "The dashboard restarted before Compose reported its result. Check the stack before trying again. Nothing was retried."
			interrupted = append(interrupted, rec)
		}
		s.modules.jobs.Restore(*job, rec.Lines)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, rec := range interrupted {
		if err := s.saveComposeJob(rec); err != nil {
			return err
		}
	}
	return nil
}
