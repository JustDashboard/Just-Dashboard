package api

import (
	"encoding/json"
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

// backgroundFixture is a server over an Engine with one container, and what
// the test says the event stream has reported.
func backgroundFixture(t *testing.T) (s *Server, lists *atomic.Int32, events *atomic.Uint64, broken *atomic.Bool) {
	t.Helper()
	s = testServer(t)
	lists, events, broken = &atomic.Int32{}, &atomic.Uint64{}, &atomic.Bool{}
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/_ping"):
			w.Header().Set("Api-Version", "1.47")
		case broken.Load():
			w.WriteHeader(http.StatusInternalServerError)
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			lists.Add(1)
			_ = json.NewEncoder(w).Encode([]map[string]any{{"Id": "copy", "Names": []string{"/copy"}, "Image": "postgres:17", "State": "exited", "Status": "Exited (0) 1 day ago",
				"Labels": map[string]string{"io.just-dashboard.managed": "true", dataCopyLabel: "7", "com.docker.compose.project": "shop"}}})
		case strings.HasSuffix(r.URL.Path, "/volumes"):
			_ = json.NewEncoder(w).Encode(map[string]any{"Volumes": []map[string]any{{"Name": "copy-data", "Labels": map[string]string{dataCopyLabel: "8"}}}})
		case strings.HasSuffix(r.URL.Path, "/system/df"):
			t.Error("a sweep measured every volume on the disk")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(engine.Close)
	s.modules.docker = dockerx.New("tcp" + strings.TrimPrefix(engine.URL, "http"))
	b := s.modules.background
	b.docker = s.modules.docker
	b.quiet = &dockerQuiet{changes: func() (uint64, bool) { return events.Load(), true }, every: time.Hour}
	return s, lists, events, broken
}

func TestTheLoopsShareOneListingUntilDockerReportsAnEvent(t *testing.T) {
	s, lists, events, broken := backgroundFixture(t)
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

func TestAStackSavedOnDiskReachesTheBackgroundWithinAMinute(t *testing.T) {
	s, lists, _, _ := backgroundFixture(t)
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
	s, _, _, _ := backgroundFixture(t)
	ids, err := s.labelledRows(t.Context(), dataCopyLabel)
	if err != nil || len(ids) != 2 || !ids[7] || !ids[8] {
		t.Fatalf("rows %v, %v; want 7 of the container and 8 of the volume", ids, err)
	}
}
