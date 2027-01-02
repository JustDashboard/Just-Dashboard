package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
)

// The page polls a job's runs without their logs and reads one run's on its
// own. A client that asks for the runs as it always did still gets the logs.
func TestAJobsRunsAreListedWithoutTheirLogs(t *testing.T) {
	s := testServer(t)
	store := s.modules.backupStore
	var jobID int64
	if err := s.Store.DB.QueryRow(`INSERT INTO backup_jobs(name, sources, target_kind, created_at)
		VALUES('nightly','[]','local',1) RETURNING id`).Scan(&jobID); err != nil {
		t.Fatal(err)
	}
	ended := func(log string) int64 {
		t.Helper()
		id, err := store.StartRun(t.Context(), jobID, "manual")
		if err == nil {
			err = store.FinishRun(t.Context(), id, backups.StatusSuccess, "archive", 7, log)
		}
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	first, silent := ended("archiving\ndone\n"), ended("")
	out, err := store.StartRun(t.Context(), jobID, "manual")
	if err != nil {
		t.Fatal(err)
	}

	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "run-reader", auth.RoleReadOnly)}
	read := func(path string, answer any) {
		t.Helper()
		rec := reader.do(http.MethodGet, "/api/v1/backups/"+path, "", nil)
		if err := json.Unmarshal(rec.Body.Bytes(), answer); rec.Code != http.StatusOK || err != nil {
			t.Fatalf("%s = %d %s", path, rec.Code, rec.Body)
		}
	}
	type answer struct {
		Runs    []map[string]any
		Running bool
	}
	var whole, listed answer
	read(fmt.Sprintf("%d/runs", jobID), &whole)
	read(fmt.Sprintf("%d/runs?log=false", jobID), &listed)
	want := []string{"", "", "archiving\ndone\n"}
	if len(whole.Runs) != len(want) || len(listed.Runs) != len(want) {
		t.Fatalf("%d runs, and %d without logs", len(whole.Runs), len(listed.Runs))
	}
	for i, run := range whole.Runs {
		if log, ok := run["log"]; !ok || log != want[i] {
			t.Errorf("run %v is listed with the log %q, want %q", run["id"], log, want[i])
		}
		delete(run, "log")
		if got, kept := fmt.Sprint(listed.Runs[i]), fmt.Sprint(run); got != kept {
			t.Errorf("without its log a run is %s, want %s", got, kept)
		}
	}

	// Not read from the disk either, rather than left out of the answer.
	unread, err := store.RunsWithoutLogs(t.Context(), jobID, 0)
	if err != nil || len(unread) != 3 || unread[2].ID != first || unread[2].Log != "" {
		t.Errorf("the store read %+v, %v", unread, err)
	}

	for id, want := range map[int64]string{first: "archiving\ndone\n", silent: "", out: ""} {
		var one struct{ Log *string }
		if read(fmt.Sprintf("runs/%d/log", id), &one); one.Log == nil || *one.Log != want {
			t.Errorf("the log of run %d: %v, want %q", id, one.Log, want)
		}
	}
	for path, status := range map[string]int{
		"runs/999/log":                         http.StatusNotFound,
		"runs/x/log":                           http.StatusBadRequest,
		fmt.Sprintf("%d/runs?log=some", jobID): http.StatusBadRequest,
	} {
		if rec := reader.do(http.MethodGet, "/api/v1/backups/"+path, "", nil); rec.Code != status {
			t.Errorf("%s = %d %s, want %d", path, rec.Code, rec.Body, status)
		}
	}
	anonymous := &client{t: t, h: reader.h}
	if rec := anonymous.do(http.MethodGet, fmt.Sprintf("/api/v1/backups/runs/%d/log", first), "", nil); rec.Code != http.StatusUnauthorized || strings.Contains(rec.Body.String(), "archiving") {
		t.Errorf("with no session: %d %s", rec.Code, rec.Body)
	}
}

func TestBackupRunLogHidesStoreFailures(t *testing.T) {
	s := testServer(t)
	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "run-reader", auth.RoleReadOnly)}
	if _, err := s.Store.DB.Exec(`DROP TABLE backup_runs`); err != nil {
		t.Fatal(err)
	}
	rec := reader.do(http.MethodGet, "/api/v1/backups/runs/1/log", "", nil)
	var body struct {
		Error struct{ Code, Message string }
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusInternalServerError ||
		body.Error.Code != "internal" || body.Error.Message != "internal error" || strings.Contains(rec.Body.String(), "backup_runs") {
		t.Fatalf("unreadable log: %d %s", rec.Code, rec.Body)
	}
}
