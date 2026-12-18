package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
)

// A real child with controlled output on either side of a disconnect, over
// the fake Engine. No command here can reach the host's Docker.
func heldCompose(t *testing.T) (*Server, http.Handler, string, func()) {
	t.Helper()
	root := t.TempDir()
	capture := fakeDockerOnPath(t)
	path := filepath.Join(filepath.SplitList(os.Getenv("PATH"))[0], "docker")
	release := filepath.Join(root, "release")
	t.Setenv("JD_TEST_RELEASE", release)
	const script = `#!/bin/sh
echo "$*" >> "$JD_FAKE_DOCKER_ARGV"
echo "started"
while [ ! -f "$JD_TEST_RELEASE" ]; do sleep .02; done
echo "private-value" >&2
exit 7
`
	if err := os.WriteFile(path, []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	s, r := ownStackRouter(t, root, func(s *Server) []ownStackContainer { return dashboardAndShop(t, s, root, "just-dashboard") })
	t.Cleanup(func() {
		for _, job := range s.modules.jobs.List() {
			if job.Status == jobs.StatusRunning && strings.HasPrefix(job.Kind, composeJobPrefix) {
				s.modules.jobs.Cancel(job.ID)
				waitForJob(t, s, job.ID)
			}
		}
	})
	return s, r, capture, func() {
		if err := os.WriteFile(release, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestComposeWatcherCanLeaveAndResumeByID(t *testing.T) {
	s, r, capture, release := heldCompose(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	socketURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/docker/stacks/shop/run?action=restart&service=web"
	conn, _, err := websocket.DefaultDialer.Dial(socketURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	kind, raw := readFrame(t, conn)
	var job jobs.Job
	if kind != "job" || json.Unmarshal(raw, &job) != nil || job.ID == "" || job.Status != jobs.StatusRunning || job.StartedBy != "tester" || job.Kind != "docker.compose.shop.restart" {
		t.Fatalf("first frame: %s %s", kind, raw)
	}
	kind, raw = readFrame(t, conn)
	if kind != "output" || !strings.Contains(string(raw), "started") {
		t.Fatalf("live: %s %s", kind, raw)
	}
	conn.Close()
	if rec := gwDo(r, http.MethodPost, "/docker/stacks/shop/stop?async=true", ""); rec.Code != http.StatusConflict {
		t.Fatalf("second start: %d %s", rec.Code, rec.Body)
	}
	cookie := signIn(t, s)
	api := httptest.NewServer(s.Routes())
	defer api.Close()
	resumed := dialJobStream(t, api, cookie, job.ID, 1)
	defer resumed.Close()
	if k, _ := readFrame(t, resumed); k != "job" {
		t.Fatalf("missing running frame: %s", k)
	}
	release()
	kind, raw = readFrame(t, resumed)
	var lines []jobs.Line
	if kind != "output" || json.Unmarshal(raw, &lines) != nil || len(lines) != 1 || lines[0].Seq != 2 || lines[0].Text != "private-value" || lines[0].Stream != "stderr" {
		t.Fatalf("resumed: %s %s", kind, raw)
	}
	kind, raw = readFrame(t, resumed)
	var final jobs.Job
	if kind != "job" || json.Unmarshal(raw, &final) != nil || final.ID != job.ID || final.Status != jobs.StatusFailed || final.ExitCode != 7 || final.EndedAt == nil {
		t.Fatalf("terminal: %s %s", kind, raw)
	}
	if argv, _ := os.ReadFile(capture); strings.Count(string(argv), "\n") != 1 || !strings.Contains(string(argv), "restart web") {
		t.Fatalf("commands: %q", argv)
	}
	entries, _, err := s.Audit.List(context.Background(), audit.Filter{ActionPrefixes: []string{"docker.stack.restart"}, Limit: 10})
	if err != nil || len(entries) != 2 {
		t.Fatalf("audit: %+v %v", entries, err)
	}
	for _, entry := range entries {
		if entry.Username != "tester" || entry.Target != "shop" || !strings.Contains(entry.Detail, job.ID) || strings.Contains(entry.Detail, "private-value") || entry.Success != (entry.Action == "docker.stack.restart") {
			t.Fatalf("audit: %+v", entry)
		}
	}
	var sealed string
	if err := s.Store.DB.QueryRow("SELECT record_enc FROM docker_compose_jobs WHERE id=? AND finished=1", job.ID).Scan(&sealed); err != nil || strings.Contains(sealed, "private-value") {
		t.Fatalf("unsealed or missing transcript: %v", err)
	}
	// An operation that ended before the browser attached still has
	// its complete backlog before the frame that ends the subscription.
	late := dialJobStream(t, api, cookie, job.ID, 0)
	defer late.Close()
	if k, b := readFrame(t, late); k != "output" || !strings.Contains(string(b), "private-value") {
		t.Fatalf("late output: %s %s", k, b)
	}
	if k, b := readFrame(t, late); k != "job" || !strings.Contains(string(b), `"status":"failed"`) {
		t.Fatalf("late result: %s %s", k, b)
	}
	s.modules.jobs = jobs.New(s.Log)
	if err := s.restoreComposeJobs(); err != nil {
		t.Fatal(err)
	}
	restored, log, ok := s.modules.jobs.Get(job.ID)
	if !ok || restored.ExitCode != 7 || len(log) != 2 || log[1].Text != "private-value" {
		t.Fatalf("restored: %+v %+v", restored, log)
	}
}

func TestComposeJobsArePrivateAndDownRequiresConfirmation(t *testing.T) {
	s, r, capture, _ := heldCompose(t)
	const url = "/docker/stacks/shop/down?async=true"
	scoped := httptest.NewRequest(http.MethodPost, url+"&service=web", nil)
	scoped.Header.Set("X-Confirm", "shop")
	denied := httptest.NewRecorder()
	r.ServeHTTP(denied, scoped)
	if denied.Code != http.StatusBadRequest {
		t.Fatalf("service-scoped down: %d", denied.Code)
	}
	if w := gwDo(r, http.MethodPost, url+"&confirm=shop", ""); w.Code != http.StatusPreconditionRequired {
		t.Fatalf("query confirmed POST: %d %s", w.Code, w.Body)
	}
	srv := httptest.NewServer(r)
	defer srv.Close()
	socketURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/docker/stacks/shop/run?action=down"
	for _, tc := range []struct {
		query  string
		header http.Header
		want   int
	}{
		{"", nil, http.StatusPreconditionRequired},
		{"&confirm=other", nil, http.StatusPreconditionFailed},
		{"&confirm=shop", http.Header{"Origin": {"https://foreign.invalid"}}, http.StatusForbidden},
	} {
		conn, res, err := websocket.DefaultDialer.Dial(socketURL+tc.query, tc.header)
		if err == nil {
			conn.Close()
			t.Fatal("opened an unconfirmed socket")
		}
		if res == nil || res.StatusCode != tc.want {
			t.Fatalf("handshake: %v, %v", res, err)
		}
	}
	if len(s.modules.jobs.List()) != 0 {
		t.Fatal("refusal started work")
	}
	if _, err := os.Stat(capture); !os.IsNotExist(err) {
		t.Fatal("refusal ran compose")
	}
	req := httptest.NewRequest(http.MethodPost, url, nil)
	req.Header.Set("X-Confirm", "shop")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var job jobs.Job
	if w.Code != http.StatusAccepted || json.Unmarshal(w.Body.Bytes(), &job) != nil || job.Capability != auth.CapSystemAdmin || job.Status != jobs.StatusRunning || job.ID == "" {
		t.Fatalf("start: %d %s", w.Code, w.Body)
	}
	h := s.Routes()
	path := "/api/v1/jobs/" + job.ID
	for _, role := range []auth.Role{auth.RoleLimited, auth.RoleReadOnly} {
		c := &client{t: t, h: h, cookie: signInAs(t, s, string(role), role)}
		if res := c.do(http.MethodGet, "/api/v1/jobs/", "", nil); res.Code != 200 || strings.Contains(res.Body.String(), job.ID) {
			t.Fatalf("%s list: %d %s", role, res.Code, res.Body)
		}
		for _, suffix := range []string{"", "/stream", "/cancel"} {
			method := http.MethodGet
			if suffix == "/cancel" {
				method = http.MethodPost
			}
			if res := c.do(method, path+suffix, "", nil); res.Code != http.StatusForbidden {
				t.Fatalf("%s %s: %d %s", role, suffix, res.Code, res.Body)
			}
		}
	}
	admin := &client{t: t, h: h, cookie: signIn(t, s)}
	if res := admin.do(http.MethodGet, path, "", nil); res.Code != 200 || !strings.Contains(res.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("private metadata: %d %v", res.Code, res.Header())
	}
	if res := admin.do(http.MethodPost, path+"/cancel", "{}", nil); res.Code != 204 {
		t.Fatalf("cancel: %d %s", res.Code, res.Body)
	}
	if final := waitForJob(t, s, job.ID); final.Status != jobs.StatusCancelled || final.ExitCode == 0 {
		t.Fatalf("cancelled: %+v", final)
	}
}

func TestComposeRestartNeverRetriesAnInterruptedOperation(t *testing.T) {
	s := testServer(t)
	capture := fakeDockerOnPath(t)
	job := jobs.Job{ID: "lost", Kind: composeFamily("shop") + "down", Target: "shop", Capability: auth.CapSystemAdmin, Status: jobs.StatusRunning, StartedAt: time.Now().UTC()}
	if err := s.saveComposeJob(composeRecord{Job: job, Who: audit.Entry{Action: "docker.stack.down", Target: "shop"}}); err != nil {
		t.Fatal(err)
	}
	// A failed terminal write must not leave a successful audit row behind
	// for a job that recovery will have to report as interrupted.
	if _, err := s.Store.DB.Exec("CREATE TRIGGER fail_compose BEFORE UPDATE ON docker_compose_jobs WHEN NEW.finished=1 BEGIN SELECT RAISE(ABORT,'fixture'); END"); err != nil {
		t.Fatal(err)
	}
	ended := time.Now().UTC()
	final := job
	final.EndedAt, final.Status = &ended, jobs.StatusSucceeded
	if err := s.saveComposeJob(composeRecord{Job: final, Who: audit.Entry{Action: "docker.stack.down", Target: "shop"}}); err == nil {
		t.Fatal("terminal write unexpectedly succeeded")
	}
	if _, err := s.Store.DB.Exec("DROP TRIGGER fail_compose"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		s.modules.jobs = jobs.New(s.Log)
		if err := s.restoreComposeJobs(); err != nil {
			t.Fatal(err)
		}
		got, _, ok := s.modules.jobs.Get(job.ID)
		if !ok || got.Status != jobs.StatusFailed || got.ExitCode != -1 || got.EndedAt == nil || !strings.Contains(got.Error, "Nothing was retried") || s.modules.jobs.Cancel(job.ID) {
			t.Fatalf("after restart: %+v", got)
		}
	}
	if _, err := os.Stat(capture); !os.IsNotExist(err) {
		t.Fatal("replayed a command")
	}
	entries, _, err := s.Audit.List(context.Background(), audit.Filter{Action: "docker.stack.down.finished", Limit: 10})
	if err != nil || len(entries) != 1 || entries[0].Success {
		t.Fatalf("interruption recorded %v %v", entries, err)
	}
}

// The list and other POST clients wait for a result. That wait can end
// independently of the work, just like a streaming subscription.
func TestComposeSynchronousWaitCanDisconnect(t *testing.T) {
	s, r, _, release := heldCompose(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/docker/stacks/shop/restart", nil)
	done := make(chan struct{})
	go func() { defer close(done); r.ServeHTTP(httptest.NewRecorder(), req) }()
	var id string
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); {
		if list := s.modules.jobs.List(); len(list) == 1 && list[0].Lines == 1 {
			id = list[0].ID
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if id == "" {
		t.Fatal("no running Compose command")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the abandoned request kept waiting")
	}
	release()
	final := waitForJob(t, s, id)
	if final.Status != jobs.StatusFailed || final.ExitCode != 7 || final.Lines != 2 {
		t.Fatalf("request cancellation affected the job: %+v", final)
	}
}
