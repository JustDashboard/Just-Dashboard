package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/Wayy01/Just-Dashboard/backend/internal/storehealth"
)

func TestATaskThatPanickedIsReportedForHalfAnHour(t *testing.T) {
	now := time.Date(2026, 11, 10, 9, 0, 0, 0, time.UTC)
	recent, old := now.Add(-5*time.Minute), now.Add(-3*time.Hour)
	got := troubledTasks([]safego.Task{
		{Name: "nginx status sampler", Panics: 4, LastPanic: "index out of range [3]", LastPanicAt: &recent},
		{Name: "blocklist refresh", Panics: 1, LastPanic: "nil map", LastPanicAt: &old},
	}, now)
	if len(got) != 1 || got[0].Name != "nginx status sampler" {
		t.Fatalf("troubled = %+v, want only the task that panicked five minutes ago", got)
	}
	if none := troubledTasks(nil, now); none == nil {
		t.Fatal("no tasks must encode as an empty list, not null")
	}
}

func TestDashboardHealthNamesATaskThatIsCrashing(t *testing.T) {
	c, s := newClient(t)
	s.modules.storeHealth.Check(context.Background())
	at := time.Now().Add(-time.Minute)
	s.faultedTasks = func() []safego.Task {
		return []safego.Task{{Name: "api test crashing task", Running: true, Panics: 1, LastPanic: "unusual line", LastPanicAt: &at}}
	}
	got := dashboardHealthOf(t, c)
	if got.OK {
		t.Fatalf("health = %+v, want not ok with a task that just panicked", got)
	}
	found := false
	for _, task := range got.Tasks {
		found = found || (task.Name == "api test crashing task" && task.LastPanic == "unusual line" && task.Panics == 1)
	}
	if !found {
		t.Fatalf("tasks = %+v, want the task that panicked", got.Tasks)
	}
}

func dashboardHealthOf(t *testing.T, c *client) dashboardHealth {
	t.Helper()
	rec := c.do(http.MethodGet, "/api/v1/dashboard/health", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /dashboard/health = %d: %s", rec.Code, rec.Body.String())
	}
	var out dashboardHealth
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestDashboardHealthReportsTheStoreToEveryRole(t *testing.T) {
	s := testServer(t)
	s.modules.storeHealth.Check(context.Background())
	h := s.Routes()
	for _, role := range []auth.Role{auth.RoleAdmin, auth.RoleReadOnly} {
		c := &client{t: t, h: h, cookie: signInAs(t, s, "health-"+string(role), role)}
		got := dashboardHealthOf(t, c)
		if !got.OK || !got.Store.OK || got.Store.Path != s.Cfg.DataDir || got.Store.TotalBytes == 0 || got.Store.LastWriteAt == nil {
			t.Fatalf("%s: health = %+v, want a healthy store on the data directory's filesystem", role, got)
		}
	}
}

// The container's health check, and through it the updater's wait and its
// rollback, read /healthz. A store that cannot be written must not turn it
// red: the stack would restart-loop on a full disk and an update would be
// rolled back for a reason the old version shares.
func TestAStoreProblemIsSaidToTheOperatorAndNotToLiveness(t *testing.T) {
	c, s := newClient(t)
	full := &os.PathError{Op: "write", Path: s.Cfg.DataDir, Err: syscall.ENOSPC}
	s.modules.storeHealth = storehealth.New(storehealth.Options{
		Dir:   s.Cfg.DataDir,
		Space: func(string) (uint64, uint64, error) { return 0, 1 << 30, nil },
		Write: func(context.Context) error { return full },
		Read:  func(context.Context) error { return nil },
	})
	s.modules.storeHealth.Check(context.Background())

	got := dashboardHealthOf(t, c)
	if got.OK || got.Store.OK || got.Store.Code != storehealth.CodeDiskFull || got.Store.Since == nil {
		t.Fatalf("health = %+v, want the store's disk_full", got)
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	req.RemoteAddr = "203.0.113.5:9999"
	c.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != `{"status":"ok"}` {
		t.Fatalf("/healthz = %d %s with a full disk, want its fixed 200", rec.Code, rec.Body.String())
	}
}

func TestDashboardHealthReportsSchedulerFailureWithoutFailingACommittedPause(t *testing.T) {
	admin, s := newClient(t)
	reader := &client{t: t, h: admin.h, cookie: signInAs(t, s, "health-reader", auth.RoleReadOnly)}
	s.modules.storeHealth.Check(t.Context())
	s.modules.backupSched.Start(t.Context())
	job, _ := fileBackupJob(t, s, admin, "scheduled", map[string]any{"schedule": "@every 12h"})
	// The pause itself can commit, but reading the other job's revision
	// fails. The scheduler must not expose the database error to readers.
	if _, err := s.Store.DB.Exec(`INSERT INTO backup_jobs(name,sources,target_kind,created_at,schedule,revision)
		VALUES('private-job','[]','local',1,'@daily','private-value')`); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/api/v1/backups/%d/enabled", job.ID)
	resp := admin.do(http.MethodPost, path, `{"enabled":false}`, nil)
	var paused backups.Job
	if resp.Code != http.StatusOK || json.Unmarshal(resp.Body.Bytes(), &paused) != nil ||
		paused.Enabled || paused.Revision != job.Revision+1 || paused.NextRun != nil {
		t.Fatalf("pause: %d %s", resp.Code, resp.Body.String())
	}
	var audits int
	if err := s.Store.DB.QueryRow(`SELECT COUNT(*) FROM audit_log WHERE action='backup.job.pause' AND success=1`).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("successful pauses: %d, %v", audits, err)
	}
	health := dashboardHealthOf(t, reader)
	if health.OK || !health.Store.OK || health.BackupScheduler == nil || health.BackupScheduler.OK ||
		health.BackupScheduler.Code != "reload_failed" || health.BackupScheduler.Since.IsZero() {
		t.Fatalf("scheduler failure not reported: %+v", health)
	}
	if raw := reader.do(http.MethodGet, "/api/v1/dashboard/health", "", nil); strings.Contains(raw.Body.String(), "private-") {
		t.Fatalf("scheduler exposed job details: %s", raw.Body.String())
	}
	if _, err := s.Store.DB.Exec(`DELETE FROM backup_jobs WHERE name='private-job'`); err != nil {
		t.Fatal(err)
	}
	s.modules.backupSched.Reload()
	health = dashboardHealthOf(t, reader)
	if !health.OK || !health.BackupScheduler.OK || health.BackupScheduler.LastSuccessAt.IsZero() {
		t.Fatalf("scheduler did not recover: %+v", health)
	}
}
