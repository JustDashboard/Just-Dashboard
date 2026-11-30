package dockerx

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/docker/docker/client"
)

// The listing asks Docker for its OOM verdict on a 137 alone, once per exit:
// a later listing reads it from the cache, a run that exits again is asked
// again, and a container seen running is forgotten.
func TestListingCarriesDockersOOMVerdictForA137Once(t *testing.T) {
	finished := time.Now().Add(-5 * time.Minute).UTC()
	var mu sync.Mutex
	statusOf := map[string]string{
		"worker": "Exited (137) 5 minutes ago",
		"api":    "Exited (137) 5 minutes ago",
		"job":    "Exited (0) 5 minutes ago",
		"crash":  "Exited (1) 5 minutes ago",
	}
	stateOf := map[string]string{"worker": "exited", "api": "exited", "job": "exited", "crash": "exited"}
	killed := map[string]bool{"worker": true}
	finishedOf := map[string]time.Time{"worker": finished, "api": finished}
	inspected := map[string]int{}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1.47/containers/json" {
			list := []map[string]any{}
			for _, id := range []string{"worker", "api", "job", "crash"} {
				list = append(list, map[string]any{
					"Id": id, "Names": []string{"/" + id}, "Image": "node:22",
					"State": stateOf[id], "Status": statusOf[id],
				})
			}
			_ = json.NewEncoder(w).Encode(list)
			return
		}
		id, ok := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/v1.47/containers/"), "/json")
		if !ok {
			t.Errorf("unexpected Docker request: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		inspected[id]++
		_ = json.NewEncoder(w).Encode(map[string]any{
			"Id": id,
			"State": map[string]any{
				"Status": stateOf[id], "ExitCode": 137, "OOMKilled": killed[id],
				"FinishedAt": finishedOf[id].Format(time.RFC3339Nano),
			},
			"Config": map[string]any{"Image": "node:22"},
		})
	}))
	defer server.Close()
	cli, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close()
	docker := &Client{cli: cli}
	list := func() map[string]Container {
		t.Helper()
		items, err := docker.ListContainers(t.Context(), true)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]Container{}
		for _, item := range items {
			out[item.Name] = item
		}
		return out
	}
	count := func() map[string]int {
		mu.Lock()
		defer mu.Unlock()
		out := map[string]int{}
		for id, n := range inspected {
			out[id] = n
		}
		return out
	}

	first := list()
	if !first["worker"].WasOOMKilled || first["api"].WasOOMKilled || first["job"].WasOOMKilled {
		t.Fatalf("verdicts: worker=%v api=%v job=%v", first["worker"].WasOOMKilled,
			first["api"].WasOOMKilled, first["job"].WasOOMKilled)
	}
	// The 137s alone: a finish and a failure need no verdict.
	if got := count(); got["worker"] != 1 || got["api"] != 1 || got["job"] != 0 || got["crash"] != 0 {
		t.Fatalf("inspections after the first listing = %v", got)
	}
	// On the wire as oomKilled, and only where it is true.
	wire, _ := json.Marshal(first["worker"])
	if !strings.Contains(string(wire), `"oomKilled":true`) {
		t.Fatalf("the killed container's listing = %s", wire)
	}
	wire, _ = json.Marshal(first["api"])
	if strings.Contains(string(wire), "oomKilled") {
		t.Fatalf("a stopped 137 carried a verdict it does not have: %s", wire)
	}

	// The feed lists every two seconds: the verdict is read once per exit.
	list()
	list()
	if got := count(); got["worker"] != 1 || got["api"] != 1 {
		t.Fatalf("inspections after three listings = %v", got)
	}

	// The API ran again and was killed for memory a moment ago: its status
	// says a later exit than the one cached, so it is asked again.
	mu.Lock()
	statusOf["api"] = "Exited (137) 3 seconds ago"
	finishedOf["api"] = time.Now().Add(-3 * time.Second).UTC()
	killed["api"] = true
	mu.Unlock()
	if !list()["api"].WasOOMKilled {
		t.Fatal("a later exit kept the earlier verdict")
	}
	if got := count(); got["api"] != 2 || got["worker"] != 1 {
		t.Fatalf("inspections after a later exit = %v", got)
	}

	// Seen running, the worker's verdict goes; when it exits again it is asked.
	mu.Lock()
	stateOf["worker"], statusOf["worker"] = "running", "Up 2 seconds"
	mu.Unlock()
	if list()["worker"].WasOOMKilled {
		t.Fatal("a running container carried an exit's verdict")
	}
	// (A running container is inspected for its uptime, as every listing does.)
	before := count()["worker"]
	mu.Lock()
	stateOf["worker"], statusOf["worker"] = "exited", "Exited (137) 5 minutes ago"
	mu.Unlock()
	list()
	if got := count(); got["worker"] != before+1 {
		t.Fatalf("the worker's verdict outlived its next start: %d inspections, then %d", before,
			got["worker"])
	}
}

func TestExitedAtMostReadsDockersWordsAsTheTopOfTheirRange(t *testing.T) {
	for status, want := range map[string]time.Duration{
		"Exited (137) Less than a second ago": 2 * time.Second,
		"Exited (137) 1 second ago":           3 * time.Second,
		"Exited (137) 40 seconds ago":         41*time.Second + time.Second,
		"Exited (137) About a minute ago":     2*time.Minute + time.Second,
		"Exited (137) 12 minutes ago":         13*time.Minute + time.Second,
		"Exited (137) About an hour ago":      90*time.Minute + time.Second,
		"Exited (137) 5 hours ago":            5*time.Hour + 30*time.Minute + time.Second,
		"Exited (137) 3 days ago":             4*24*time.Hour + time.Second,
		"Exited (137) 2 weeks ago":            3*7*24*time.Hour + time.Second,
		"Exited (137) 2 months ago":           3*30*24*time.Hour + time.Second,
		"Exited (137) 2 years ago":            3*365*24*time.Hour + time.Second,
	} {
		if got, ok := exitedAtMost(status); !ok || got != want {
			t.Errorf("%q = %v %v, want %v", status, got, ok, want)
		}
	}
	for _, status := range []string{"Up 3 hours", "Exited (137) a while ago", "Created"} {
		if _, ok := exitedAtMost(status); ok {
			t.Errorf("%q was read as an exit's age", status)
		}
	}
	if code, ok := exitStatusCode("Exited (137) 5 minutes ago"); !ok || code != 137 {
		t.Errorf("code = %d %v", code, ok)
	}
	if _, ok := exitStatusCode("Up 5 minutes"); ok {
		t.Error("a running status read as an exit")
	}
}
