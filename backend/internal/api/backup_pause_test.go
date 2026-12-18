package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
)

// Exercise the SDK's actual requests with the server's wired runner. The
// name is reassigned during pause, before the next inspect or mutation.
func TestBackupPauseDockerIdentityAndRecovery(t *testing.T) {
	id, other, own := strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)
	var paused, failResume, manual atomic.Bool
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
			if paused.Swap(true) {
				t.Error("double pause")
			}
			w.WriteHeader(http.StatusNoContent)
		case strings.HasSuffix(path, "/events"):
			q := req.URL.Query()
			if q.Get("since") == "" || q.Get("until") == "" || !strings.Contains(q.Get("filters"), id) {
				t.Errorf("unbounded or misdirected event check: %s", req.URL)
			}
			if manual.Load() {
				fmt.Fprintf(w, `{"Type":"container","Action":"unpause","Actor":{"ID":%q}}`, id)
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
	manual.Store(true)
	failResume.Store(false)
	if err := r.RecoverInterruptedRuns(t.Context()); err != nil || !paused.Load() || resumes.Load() != 2 {
		t.Fatalf("resumed an operator's newer pause: %v", err)
	}
}
