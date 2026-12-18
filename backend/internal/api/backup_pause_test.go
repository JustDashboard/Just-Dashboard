package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// Exercise the SDK's actual requests with the server's wired runner. The
// name is reassigned during pause, before the next inspect or mutation.
func TestBackupPauseDockerIdentityAndRecovery(t *testing.T) {
	id, other, own := strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)
	var paused, failResume, manual, evicted, checkpointOnly atomic.Bool
	var event atomic.Int64
	var resumes atomic.Int32
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		path := req.URL.Path
		if i := strings.Index(path, "/containers/"); i >= 0 {
			path = path[i:]
		}
		switch {
		case strings.HasSuffix(path, "/_ping"):
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(path, "/system/df"):
			fmt.Fprint(w, `{}`)
		case path == "/containers/json":
			fmt.Fprintf(w, `[{"Id":%q,"Names":["/web"],"State":"running"},{"Id":%q,"Names":["/caddy"],"State":"running","Labels":{"com.docker.compose.project":"just-dashboard"}}]`, id, own)
		case path == "/containers/missing/json":
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"message":"No such container: missing"}`)
		case strings.HasPrefix(path, "/containers/") && strings.HasSuffix(path, "/json"):
			ref := strings.TrimSuffix(strings.TrimPrefix(path, "/containers/"), "/json")
			switch ref {
			case "web":
				ref = id
				if paused.Load() {
					ref = other
				}
			case "manual":
				ref = other
			case "caddy":
				ref = own
			}
			fmt.Fprintf(w, `{"Id":%q,"State":{"StartedAt":"2026-11-01T01:02:03.123456789Z","Running":true,"Paused":%t}}`, ref, ref == other || (ref == id && paused.Load()))
		case path == "/containers/"+id+"/pause" && req.Method == http.MethodPost:
			event.Store(time.Now().UnixNano())
			if paused.Swap(true) {
				t.Error("double pause")
			}
			w.WriteHeader(http.StatusNoContent)
		case strings.HasSuffix(path, "/events"):
			q := req.URL.Query()
			if q.Get("since") == "" || q.Get("until") == "" || (q.Get("filters") != "" && !strings.Contains(q.Get("filters"), id)) {
				t.Errorf("unbounded or misdirected event check: %s", req.URL)
			}
			fmt.Fprintf(w, `{"Type":"container","Action":"unpause","Actor":{"ID":%q},"timeNano":%d}`, other, event.Load())
			if evicted.Load() {
				return
			}
			if !checkpointOnly.Load() {
				fmt.Fprintf(w, `{"Type":"container","Action":"pause","Actor":{"ID":%q},"timeNano":%d}`, id, event.Load())
			}
			if q.Get("filters") == "" {
				fmt.Fprintf(w, `{"Type":"container","Action":"exec_die","Actor":{"ID":%q},"timeNano":%d}`, other, event.Load()+1)
			}
			if manual.Load() {
				fmt.Fprintf(w, `{"Type":"container","Action":"unpause","Actor":{"ID":%q},"timeNano":%d}`, id, event.Load()+2)
			}
		case path == "/containers/"+id+"/unpause" && req.Method == http.MethodPost:
			resumes.Add(1)
			if failResume.Load() {
				w.WriteHeader(http.StatusInternalServerError)
				fmt.Fprint(w, `{"message":"resume refused"}`)
				return
			}
			paused.Store(false)
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected Docker call: %s %s", req.Method, req.URL)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	t.Cleanup(engine.Close)
	cfg := testServerConfig(t)
	cfg.DockerHost = engine.URL
	s := newTestServer(t, cfg, nil)
	root := cfg.FileRoots[0]
	source := filepath.Join(root, "source")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	job, err := s.modules.backupStore.Create(t.Context(), &backups.Job{Name: "nightly", Sources: []string{source},
		TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: filepath.Join(root, "target")},
		PauseContainers: []string{"missing", "manual", "caddy", "web", id}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := s.modules.backupRunner
	run, err := r.Execute(t.Context(), job.ID, "schedule")
	if err != nil || run.Status != backups.StatusSuccess || !slices.Equal(run.Manifest.PausedContainers, []string{"web"}) ||
		!strings.Contains(run.Log, "own containers") || paused.Load() || resumes.Load() != 1 {
		t.Fatalf("wrong pause or resume: %+v %v", run, err)
	}
	var audited int
	if err := s.Store.DB.QueryRow(`SELECT count(*) FROM audit_log WHERE actor='system' AND target=? AND success=1
		AND action IN ('backup.container.pause','backup.container.unpause')`, id).Scan(&audited); err != nil || audited != 2 {
		t.Fatalf("missing Docker actions in audit: %d %v", audited, err)
	}
	failResume.Store(true)
	run, err = r.Execute(t.Context(), job.ID, "manual")
	if err != nil || run.Status != backups.StatusFailed || !strings.Contains(run.Log, "resume refused") || !paused.Load() || resumes.Load() != 2 {
		t.Fatalf("resume failure disappeared: %+v %v", run, err)
	}
	// An operator unpaused and paused the same process again before the
	// next start. StartedAt did not change, but Docker recorded the action.
	failResume.Store(false)
	evicted.Store(true)
	if err := r.RecoverInterruptedRuns(t.Context()); err == nil || !strings.Contains(err.Error(), "manually") || !paused.Load() || resumes.Load() != 2 {
		t.Fatalf("accepted evicted history: %v", err)
	}
	evicted.Store(false)
	manual.Store(true)
	if err := r.RecoverInterruptedRuns(t.Context()); err != nil || !paused.Load() || resumes.Load() != 2 {
		t.Fatalf("resumed an operator's newer pause: %v", err)
	}

	// A failed first resume can retry from its final overlapping event
	// even when the original pause has since fallen out of the buffer.
	paused.Store(false)
	manual.Store(false)
	failResume.Store(true)
	run, err = r.Execute(t.Context(), job.ID, "manual")
	if err != nil || run.Status != backups.StatusFailed || !paused.Load() || resumes.Load() != 3 {
		t.Fatalf("expected failed first resume: %+v %v", run, err)
	}
	failResume.Store(false)
	checkpointOnly.Store(true)
	if err := r.RecoverInterruptedRuns(t.Context()); err != nil || paused.Load() || resumes.Load() != 4 {
		t.Fatalf("lost final checkpoint on retry: %v", err)
	}
}

// A real daemon is needed here. A mock cannot tell whether Docker interprets
// the nanosecond event window as including the dashboard's own pause.
func TestLiveBackupContainerResumeAfterInterruption(t *testing.T) {
	if os.Getenv("JD_DEPLOY_LIVE") != "1" {
		t.Skip("set JD_DEPLOY_LIVE=1 to test Docker pause recovery")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	cfg := testServerConfig(t)
	cfg.DockerHost = os.Getenv("DOCKER_HOST")
	if cfg.DockerHost == "" {
		cfg.DockerHost = "unix:///var/run/docker.sock"
	}
	s := newTestServer(t, cfg, nil)
	out, err := exec.CommandContext(ctx, "docker", "--host", cfg.DockerHost, "run", "-d", "--network=none", "--cap-drop=ALL", "--read-only", "alpine:3.20", "sleep", "180").Output()
	if err != nil {
		t.Fatal(err)
	}
	id := strings.TrimSpace(string(out))
	t.Cleanup(func() {
		cleanup, stop := context.WithTimeout(context.Background(), 30*time.Second)
		defer stop()
		if out, err := exec.CommandContext(cleanup, "docker", "--host", cfg.DockerHost, "rm", "-f", id).CombinedOutput(); err != nil {
			t.Errorf("remove fixture: %v %s", err, out)
		}
	})
	source := filepath.Join(cfg.FileRoots[0], "input")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	job, err := s.modules.backupStore.Create(ctx, &backups.Job{Name: "pause recovery", Sources: []string{source}, TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: filepath.Join(cfg.FileRoots[0], "copies")}, PauseContainers: []string{id}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	run, err := s.modules.backupRunner.Execute(ctx, job.ID, "manual")
	if err != nil || run.Status != backups.StatusSuccess || !slices.Equal(run.Manifest.PausedContainers, []string{id}) {
		t.Fatalf("ordinary capture: %+v %v", run, err)
	}
	change := func(action dockerx.LifecycleAction) {
		t.Helper()
		if err := s.modules.docker.Lifecycle(ctx, id, action, nil); err != nil {
			t.Fatal(err)
		}
	}
	for _, manual := range []bool{false, true} {
		runID, err := s.modules.backupStore.StartRun(ctx, job.ID, "schedule")
		if err != nil {
			t.Fatal(err)
		}
		before := time.Now()
		change(dockerx.ActionPause)
		event, err := s.modules.docker.PauseEvent(ctx, id, before)
		if err != nil || event.IsZero() {
			t.Fatalf("pause event: %v %v", event, err)
		}
		confirmed := event.UnixNano()
		state, err := s.modules.docker.InspectPause(ctx, id)
		if err != nil || !state.Paused {
			t.Fatalf("pause fixture: %+v %v", state, err)
		}
		if _, err := s.Store.DB.ExecContext(ctx, `INSERT INTO backup_container_pauses (container_id,run_id,name,started_at,confirmed_ns) VALUES (?,?,?,?,?)`, id, runID, id, state.StartedAt, confirmed); err != nil {
			t.Fatal(err)
		}
		if manual {
			change(dockerx.ActionUnpause)
			change(dockerx.ActionPause)
		}
		if err := s.modules.backupRunner.RecoverInterruptedRuns(ctx); err != nil {
			t.Fatal(err)
		}
		state, err = s.modules.docker.InspectPause(ctx, id)
		if err != nil || !state.Running || state.Paused != manual {
			t.Fatalf("manual=%t: %+v %v", manual, state, err)
		}
		previous, err := s.modules.backupStore.Run(ctx, runID)
		if err != nil || previous.Status != backups.StatusFailed {
			t.Fatalf("interrupted run: %+v %v", previous, err)
		}
	}
}
