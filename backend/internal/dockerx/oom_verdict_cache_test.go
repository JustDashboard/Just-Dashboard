package dockerx

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/docker/docker/client"
)

// A fake engine whose 137s the test moves between listings.
type oomEngine struct {
	mu        sync.Mutex
	order     []string
	image     map[string]string
	state     map[string]string
	status    map[string]string
	code      map[string]int
	killed    map[string]bool
	finished  map[string]time.Time
	inspected map[string]int
	broken    bool
}

func newOOMEngine() *oomEngine {
	return &oomEngine{image: map[string]string{}, state: map[string]string{}, status: map[string]string{},
		code: map[string]int{}, killed: map[string]bool{}, finished: map[string]time.Time{},
		inspected: map[string]int{}}
}

func (e *oomEngine) exited(id string, code int, ago time.Duration, words string, killed bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, ok := e.state[id]; !ok {
		e.order = append(e.order, id)
	}
	e.state[id], e.code[id], e.killed[id] = "exited", code, killed
	e.status[id] = fmt.Sprintf("Exited (%d) %s ago", code, words)
	e.finished[id] = time.Now().Add(-ago).UTC()
}

func (e *oomEngine) asked(id string) int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.inspected[id]
}

func (e *oomEngine) client(t *testing.T) *Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.mu.Lock()
		defer e.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1.47/containers/json" {
			list := []map[string]any{}
			for _, id := range e.order {
				image := e.image[id]
				if image == "" {
					image = "node:22"
				}
				list = append(list, map[string]any{"Id": id, "Names": []string{"/" + id}, "Image": image,
					"State": e.state[id], "Status": e.status[id]})
			}
			_ = json.NewEncoder(w).Encode(list)
			return
		}
		id, _ := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/v1.47/containers/"), "/json")
		e.inspected[id]++
		if e.broken {
			http.Error(w, `{"message":"busy"}`, http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Id": id,
			"State": map[string]any{"Status": e.state[id], "ExitCode": e.code[id], "OOMKilled": e.killed[id],
				"FinishedAt": e.finished[id].Format(time.RFC3339Nano)},
			"Config": map[string]any{"Image": "node:22"}})
	}))
	t.Cleanup(server.Close)
	cli, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cli.Close() })
	return &Client{cli: cli}
}

// Two exits inside one of Docker's words read the same, so a cached verdict
// is asked again once it is old, whatever the status says.
func TestOOMVerdictIsAskedAgainOnceOld(t *testing.T) {
	engine := newOOMEngine()
	engine.exited("w", 137, 5*time.Minute, "5 minutes", false)
	docker := engine.client(t)
	if items, _ := docker.ListContainers(t.Context(), true); items[0].WasOOMKilled {
		t.Fatal("a stop read as a kill")
	}
	// Started and killed for memory inside the same word, with no listing
	// that saw it run: the status alone cannot tell.
	engine.exited("w", 137, 4*time.Minute+30*time.Second, "4 minutes", true)
	if items, _ := docker.ListContainers(t.Context(), true); items[0].WasOOMKilled {
		t.Fatal("expected the word to hide the second exit until the verdict is old")
	}
	docker.oom.mu.Lock()
	verdict := docker.oom.seen["w"]
	verdict.asked = verdict.asked.Add(-oomVerdictAge)
	docker.oom.seen["w"] = verdict
	docker.oom.mu.Unlock()
	if items, _ := docker.ListContainers(t.Context(), true); !items[0].WasOOMKilled {
		t.Fatal("an old verdict was not asked again")
	}
}

// A complete listing drops the removed, and past the bound the oldest exits
// are the ones left out, rather than the cache starting over.
func TestOOMVerdictsFollowTheListingAndKeepTheirBound(t *testing.T) {
	engine := newOOMEngine()
	for i := range oomVerdictsKept + 10 {
		engine.exited(fmt.Sprintf("c%05d", i), 137, 5*time.Minute, "5 minutes", false)
	}
	docker := engine.client(t)
	docker.ListContainers(t.Context(), true)
	docker.oom.mu.Lock()
	full := len(docker.oom.seen)
	docker.oom.mu.Unlock()
	if full != oomVerdictsKept {
		t.Fatalf("the cache holds %d verdicts, its bound is %d", full, oomVerdictsKept)
	}
	// The newest exits are kept and the ten oldest are asked again, no more:
	// the cache neither started over nor turned over.
	total := func() int {
		engine.mu.Lock()
		defer engine.mu.Unlock()
		n := 0
		for _, each := range engine.inspected {
			n += each
		}
		return n
	}
	before, newest := total(), engine.asked(fmt.Sprintf("c%05d", oomVerdictsKept+9))
	docker.ListContainers(t.Context(), true)
	if asked := total() - before; asked != 10 {
		t.Fatalf("the second listing inspected %d, want the 10 oldest", asked)
	}
	if engine.asked(fmt.Sprintf("c%05d", oomVerdictsKept+9)) != newest {
		t.Fatal("past the bound the newest exit was read again")
	}
	// All but the newest removed: a complete listing drops their verdicts.
	engine.mu.Lock()
	engine.order = engine.order[len(engine.order)-1:]
	engine.mu.Unlock()
	docker.ListContainers(t.Context(), true)
	docker.oom.mu.Lock()
	kept := len(docker.oom.seen)
	docker.oom.mu.Unlock()
	if kept != 1 {
		t.Fatalf("a complete listing kept %d verdicts for one container", kept)
	}
}

// A container named by its image id is inspected whatever its exit, and the
// verdict it carries is a 137's alone, as for the rest.
func TestUnnamedStoppedContainerCarriesTheVerdictFor137Only(t *testing.T) {
	engine := newOOMEngine()
	engine.exited("job", 0, 5*time.Minute, "5 minutes", true)
	engine.image["job"] = "sha256:" + strings.Repeat("a", 64)
	docker := engine.client(t)
	if items, _ := docker.ListContainers(t.Context(), true); items[0].WasOOMKilled {
		t.Fatal("a job that finished carried a child's kill as its verdict")
	}
	engine.exited("job", 137, time.Minute, "About a minute", true)
	if items, _ := docker.ListContainers(t.Context(), true); !items[0].WasOOMKilled {
		t.Fatal("an unnamed 137 lost its verdict")
	}
}

// A read that fails keeps the verdict of the exit it holds, and not one of
// an earlier run's: a stop after a kill for memory is no kill.
func TestAFailedReadKeepsOnlyThisExitsVerdict(t *testing.T) {
	engine := newOOMEngine()
	engine.exited("w", 137, 5*time.Minute, "5 minutes", true)
	docker := engine.client(t)
	if items, _ := docker.ListContainers(t.Context(), true); !items[0].WasOOMKilled {
		t.Fatal("a kill for memory read as a stop")
	}
	engine.mu.Lock()
	engine.broken = true
	engine.mu.Unlock()
	docker.oom.mu.Lock()
	verdict := docker.oom.seen["w"]
	verdict.asked = verdict.asked.Add(-oomVerdictAge)
	docker.oom.seen["w"] = verdict
	docker.oom.mu.Unlock()
	if items, _ := docker.ListContainers(t.Context(), true); !items[0].WasOOMKilled {
		t.Fatal("an old verdict that could not be asked again was dropped")
	}
	// Started and stopped since, with the inspect still failing.
	engine.exited("w", 137, time.Minute, "About a minute", false)
	if items, _ := docker.ListContainers(t.Context(), true); items[0].WasOOMKilled {
		t.Fatal("a later exit took the earlier run's kill")
	}
}

// Verdicts asked together come due apart: each within the age, none sooner
// than half of it.
func TestOOMVerdictsComeDueApart(t *testing.T) {
	due := map[time.Duration]bool{}
	for i := range 64 {
		after := askAgainAfter(fmt.Sprintf("%064x", i))
		if after < oomVerdictAge/2 || after > oomVerdictAge {
			t.Fatalf("a verdict stands %v", after)
		}
		due[after] = true
	}
	if len(due) < 32 {
		t.Fatalf("64 verdicts come due at %d moments", len(due))
	}
}
