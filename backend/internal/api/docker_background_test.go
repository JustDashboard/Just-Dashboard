package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// backgroundEngine follows a fake Engine whose event count and listing can
// change separately, as they do while Docker is updating a network.
func backgroundEngine(t *testing.T, handler http.HandlerFunc) (*Server, *atomic.Uint64) {
	t.Helper()
	s := testServer(t)
	events := &atomic.Uint64{}
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/_ping") {
			w.Header().Set("Api-Version", "1.47")
			return
		}
		handler(w, r)
	}))
	t.Cleanup(engine.Close)
	s.modules.docker = dockerx.New("tcp" + strings.TrimPrefix(engine.URL, "http"))
	b := s.modules.background
	b.docker = s.modules.docker
	b.quiet = &dockerQuiet{changes: func() (uint64, bool) { return events.Load(), true }, every: time.Hour}
	return s, events
}

// backgroundFixture is a server over an Engine with one container, and what
// the test says the event stream has reported. With an inspect handler the
// container is running, otherwise it has exited.
func backgroundFixture(t *testing.T, inspect http.HandlerFunc) (s *Server, lists *atomic.Int32, events *atomic.Uint64, broken *atomic.Bool) {
	t.Helper()
	lists, broken = &atomic.Int32{}, &atomic.Bool{}
	s, events = backgroundEngine(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case broken.Load():
			w.WriteHeader(http.StatusInternalServerError)
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			lists.Add(1)
			state, status := "exited", "Exited (0) 1 day ago"
			if inspect != nil {
				state, status = "running", "Up 3 days"
			}
			_ = json.NewEncoder(w).Encode([]map[string]any{{"Id": "copy", "Names": []string{"/copy"}, "Image": "postgres:17", "State": state, "Status": status,
				"Labels": map[string]string{"io.just-dashboard.managed": "true", dataCopyLabel: "7", "com.docker.compose.project": "shop"}}})
		case inspect != nil && strings.HasSuffix(r.URL.Path, "/containers/copy/json"):
			inspect(w, r)
		case strings.HasSuffix(r.URL.Path, "/volumes"):
			_ = json.NewEncoder(w).Encode(map[string]any{"Volumes": []map[string]any{{"Name": "copy-data", "Labels": map[string]string{dataCopyLabel: "8"}}}})
		case strings.HasSuffix(r.URL.Path, "/system/df"):
			t.Error("a sweep measured every volume on the disk")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	return s, lists, events, broken
}

func TestTheLoopsShareOneListingUntilDockerReportsAnEvent(t *testing.T) {
	s, lists, events, broken := backgroundFixture(t, nil)
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if list, err := s.backgroundContainers(t.Context()); err != nil || len(list) != 1 {
				t.Errorf("%d containers, %v", len(list), err)
			}
		})
	}
	wg.Wait()
	if stacks, err := s.backgroundStacks(t.Context()); err != nil || len(stacks) != 1 || stacks[0].Name != "shop" {
		t.Fatalf("stacks %+v, %v", stacks, err)
	}
	if got := lists.Load(); got != 1 {
		t.Fatalf("nine readers made %d listings", got)
	}
	events.Add(1)
	if _, err := s.backgroundStacks(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := lists.Load(); got != 2 {
		t.Fatalf("%d listings after an event, want 2", got)
	}
	// A failure is the reader's to know of, and is not kept.
	events.Add(1)
	broken.Store(true)
	if _, err := s.backgroundContainers(t.Context()); err == nil {
		t.Fatal("the listing from before the event was passed off as the answer")
	}
	broken.Store(false)
	if _, err := s.backgroundContainers(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestBackgroundReadersSeeADisconnectReportedBeforeTheListingChanges(t *testing.T) {
	var lists atomic.Int32
	var detached atomic.Bool
	s, events := backgroundEngine(t, func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/containers/json") {
			t.Errorf("unexpected request to %s", r.URL)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		lists.Add(1)
		networks := map[string]any{}
		if !detached.Load() {
			networks["private"] = map[string]any{}
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{{
			"Id": "app", "State": "exited", "NetworkSettings": map[string]any{"Networks": networks},
		}})
	})
	reliable := true
	s.modules.background.quiet.changes = func() (uint64, bool) { return events.Load(), reliable }
	// A background refresh must not inherit the request's earlier snapshot.
	ctx := s.modules.docker.WithReadSnapshot(t.Context())
	check := func(want int) {
		t.Helper()
		list, err := s.backgroundContainers(ctx)
		if err != nil || len(list) != 1 || len(list[0].Networks) != want {
			t.Fatalf("want %d networks, got %+v, %v", want, list, err)
		}
	}
	check(1)
	events.Add(1)
	reliable = false
	check(1)
	detached.Store(true)
	reliable = true
	check(0)
	check(0)
	if got := lists.Load(); got != 3 {
		t.Fatalf("%d listings, want one before the event, one during the change and one after", got)
	}
}

func TestAnUnreadContainerIsJudgedOnlyAfterTheNextInspection(t *testing.T) {
	var inspections atomic.Int32
	s, lists, _, _ := backgroundFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		if inspections.Add(1) == 1 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte(`{"Id":"copy","State":{"Running":true,"Health":{"Status":"unhealthy"}},"HostConfig":{"Memory":1048576}}`))
	})
	read := func() hostAlertReading {
		list, ok := s.observeHostContainers(t.Context(), s.modules.hostAlerts, time.Now())
		return containerAlertReading(hostAlertRule{Kind: hostAlertContainerDown}, list, ok)
	}
	first := read()
	if !first.Unknown["copy"] || first.Now["copy"] != "" || len(first.Firing) != 0 {
		t.Errorf("a running container whose inspection failed was judged: %+v", first)
	}
	// The Engine sent no event. The next reader must still get the health
	// check and the declared memory budget, and later readers can share them.
	second := read()
	if len(second.Firing) != 1 || second.Firing[0].Subject != "copy" || !strings.Contains(second.Firing[0].Detail, "unhealthy") {
		t.Errorf("the next pass missed the unhealthy container: %+v", second)
	}
	list, err := s.backgroundContainers(t.Context())
	if err != nil || len(list) != 1 || !list[0].Inspected || list[0].MemoryLimit != 1<<20 {
		t.Errorf("declared memory limit was lost: %+v, %v", list, err)
	}
	if lists.Load() != 2 || inspections.Load() != 2 {
		t.Errorf("%d listings, %d inspections, want two of each", lists.Load(), inspections.Load())
	}
}

func TestAMissingHealthResultIsRetriedForBackgroundStacks(t *testing.T) {
	var inspections atomic.Int32
	s, lists, _, _ := backgroundFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		if inspections.Add(1) == 1 {
			_, _ = w.Write([]byte(`{"Id":"copy","State":{"Running":true},"Config":{"Healthcheck":{"Test":["CMD","true"]}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"Id":"copy","State":{"Running":true,"Health":{"Status":"healthy"}}}`))
	})
	for _, want := range []string{"", "healthy", "healthy"} {
		stacks, err := s.backgroundStacks(t.Context())
		if err != nil || len(stacks) != 1 || len(stacks[0].Services) != 1 || stacks[0].Services[0].Health != want {
			t.Fatalf("want service health %q, got %+v, %v", want, stacks, err)
		}
	}
	if lists.Load() != 2 || inspections.Load() != 2 {
		t.Fatalf("%d listings, %d inspections, want two of each", lists.Load(), inspections.Load())
	}
}

func TestACancelledInspectionDoesNotSupplyTheNextBackgroundReader(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var inspections atomic.Int32
	s, lists, _, _ := backgroundFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		if inspections.Add(1) == 1 {
			cancel()
			return
		}
		_, _ = w.Write([]byte(`{"Id":"copy","State":{"Running":true},"HostConfig":{}}`))
	})
	if _, err := s.backgroundStacks(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("listing cancelled during inspection: %v", err)
	}
	for range 2 {
		list, err := s.backgroundContainers(t.Context())
		if err != nil || len(list) != 1 || !list[0].Inspected {
			t.Fatalf("the next reader got an incomplete listing: %+v, %v", list, err)
		}
	}
	if lists.Load() != 2 || inspections.Load() != 2 {
		t.Fatalf("%d listings, %d inspections, want two of each", lists.Load(), inspections.Load())
	}
}

func TestAStackSavedOnDiskReachesTheBackgroundWithinAMinute(t *testing.T) {
	s, lists, _, _ := backgroundFixture(t, nil)
	root := t.TempDir()
	s.Cfg.ComposeRoots = []string{root}
	if _, err := s.backgroundStacks(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "wiki"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "wiki", "compose.yml"), []byte("services:\n  web:\n    image: nginx\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	s.modules.background.stacksAt = time.Now().Add(-backgroundStacksEvery)
	stacks, err := s.backgroundStacks(t.Context())
	if err != nil || len(stacks) != 2 {
		t.Fatalf("stacks %+v, %v", stacks, err)
	}
	if got := lists.Load(); got != 1 {
		t.Fatalf("looking at the disk again made %d listings, want 1", got)
	}
}

func TestASweepStartsFromTheRowsStillInDocker(t *testing.T) {
	s, _, _, _ := backgroundFixture(t, nil)
	ids, err := s.labelledRows(t.Context(), dataCopyLabel)
	if err != nil || len(ids) != 2 || !ids[7] || !ids[8] {
		t.Fatalf("rows %v, %v; want 7 of the container and 8 of the volume", ids, err)
	}
}

func TestASweepKeepsTheLabelsItCouldRead(t *testing.T) {
	for _, failed := range []string{"/containers/json", "/volumes"} {
		t.Run(failed, func(t *testing.T) {
			s, _ := backgroundEngine(t, func(w http.ResponseWriter, r *http.Request) {
				switch {
				case strings.HasSuffix(r.URL.Path, failed):
					w.WriteHeader(http.StatusInternalServerError)
				case strings.HasSuffix(r.URL.Path, "/containers/json"):
					_ = json.NewEncoder(w).Encode([]map[string]any{{"Id": "copy", "State": "exited", "Labels": dataCopyLabels(1, 7)}})
				case strings.HasSuffix(r.URL.Path, "/volumes"):
					_ = json.NewEncoder(w).Encode(map[string]any{"Volumes": []map[string]any{{"Name": "copy-data", "Labels": dataCopyLabels(1, 8)}}})
				default:
					t.Errorf("unexpected request %s", r.URL)
				}
			})
			ids, err := s.labelledRows(t.Context(), dataCopyLabel)
			want := int64(7)
			if failed == "/containers/json" {
				want = 8
			}
			if err == nil || len(ids) != 1 || !ids[want] {
				t.Fatalf("got %v, %v, want row %d and a listing error", ids, err, want)
			}
		})
	}
}

func TestOrphanSweepsRetryUnreadableRowsAndUsePartialListings(t *testing.T) {
	for _, label := range []string{dataCopyLabel, previewBranchLabel} {
		t.Run(label, func(t *testing.T) {
			labels := dataCopyLabels(1, 7)
			if label == previewBranchLabel {
				labels = previewBranchLabels(1, 7)
			}
			var removed, failVolumes atomic.Bool
			s, _ := backgroundEngine(t, func(w http.ResponseWriter, r *http.Request) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/containers/json"):
					if filters := r.URL.Query().Get("filters"); filters != "" && !strings.Contains(filters, labels[rehearsalLabel]) {
						t.Errorf("cleanup used the wrong labels: %s", filters)
					}
					if removed.Load() {
						_, _ = w.Write([]byte("[]"))
						return
					}
					_ = json.NewEncoder(w).Encode([]map[string]any{{"Id": "leftover", "State": "exited", "Labels": labels}})
				case strings.HasSuffix(r.URL.Path, "/volumes"):
					if failVolumes.Swap(false) {
						w.WriteHeader(http.StatusInternalServerError)
						return
					}
					_, _ = w.Write([]byte(`{"Volumes":[]}`))
				case strings.HasSuffix(r.URL.Path, "/networks"):
					_, _ = w.Write([]byte("[]"))
				case r.Method == http.MethodDelete && strings.HasSuffix(r.URL.Path, "/containers/leftover"):
					removed.Store(true)
					w.WriteHeader(http.StatusNoContent)
				default:
					t.Errorf("unexpected request %s %s", r.Method, r.URL)
				}
			})
			project, env, _ := insertDeploymentConfigurationAPI(t, s)
			// A nonnumeric port fails the individual row scan, but leaves
			// the owner's id/state comparison unchanged when repaired.
			var err error
			sweep := s.modules.dataCopies.sweepOrphans
			fix := "UPDATE deploy_data_copies SET port=0 WHERE id=7"
			if label == dataCopyLabel {
				release := insertDataRollbackRelease(t, s, project, env, 1, "retained")
				_, err = s.Store.DB.Exec(`INSERT INTO deploy_data_copies
					(id,project_id,environment_id,release_id,connection_id,state,source_kind,created_at,port)
					VALUES(7,?,?,?,1,'removed','dump',1,'unreadable')`, project, env, release)
			} else {
				sweep = s.modules.previewBranches.sweepOrphans
				fix = "UPDATE deploy_preview_branches SET port=0 WHERE id=7"
				_, err = s.Store.DB.Exec(`INSERT INTO deploy_preview_branches
					(id,project_id,environment_id,source_environment_id,connection_id,state,mode,created_at,port)
					VALUES(7,?,?,?,1,'removed','branch',1,'unreadable')`, project, env, env)
			}
			if err != nil {
				t.Fatal(err)
			}
			quiet := &dockerQuiet{changes: func() (uint64, bool) { return 1, true }, every: 10 * time.Minute, retry: 15 * time.Second}
			sweep(t.Context(), quiet)
			if removed.Load() || !quiet.failed {
				t.Fatalf("unreadable row: removed=%v, retry=%v", removed.Load(), quiet.failed)
			}
			if _, err := s.Store.DB.Exec(fix); err != nil {
				t.Fatal(err)
			}
			quiet.at = time.Now().Add(-quiet.retry)
			failVolumes.Store(true)
			sweep(t.Context(), quiet)
			if !removed.Load() || !quiet.failed {
				t.Fatalf("partial listing: removed=%v, retry=%v", removed.Load(), quiet.failed)
			}
			quiet.at = time.Now().Add(-quiet.retry)
			sweep(t.Context(), quiet)
			if quiet.failed {
				t.Fatal("the complete sweep kept retrying")
			}
		})
	}
}
