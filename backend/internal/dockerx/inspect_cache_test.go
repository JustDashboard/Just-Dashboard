package dockerx

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/events"
)

// inspectHost is a daemon with one container, whose facts a test changes.
type inspectHost struct {
	mu          sync.Mutex
	status      string
	started     time.Time
	health      string
	memory      int64
	inspections atomic.Int32
	// inspecting runs inside each inspection, after its answer is settled.
	inspecting func()
}

func (h *inspectHost) set(change func(*inspectHost)) {
	h.mu.Lock()
	change(h)
	h.mu.Unlock()
}

func newInspectHost(t *testing.T) (*Client, *inspectHost) {
	t.Helper()
	h := &inspectHost{status: "Up 3 days (healthy)", started: time.Now().Add(-75 * time.Hour), health: "healthy"}
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		h.mu.Lock()
		inspecting, memory := h.inspecting, h.memory
		list, _ := json.Marshal([]map[string]any{{"Id": "db", "Names": []string{"/db"}, "Image": "postgres:16", "State": "running", "Status": h.status}})
		one, _ := json.Marshal(map[string]any{"Id": "db", "Name": "/db", "Config": map[string]any{},
			"State":      map[string]any{"Status": "running", "Running": true, "StartedAt": h.started.Format(time.RFC3339Nano), "Health": map[string]any{"Status": h.health}},
			"HostConfig": map[string]any{"Memory": memory}})
		h.mu.Unlock()
		switch {
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			_, _ = w.Write(list)
		case strings.HasSuffix(r.URL.Path, "/containers/db/json"):
			h.inspections.Add(1)
			if inspecting != nil {
				inspecting()
			}
			_, _ = w.Write(one)
		case strings.HasSuffix(r.URL.Path, "/containers/db/update"):
			fmt.Fprint(w, `{"Warnings":[]}`)
		default:
			t.Errorf("unexpected daemon request: %s", r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	return c, h
}

// listOne lists and returns the one container.
func listOne(t *testing.T, c *Client) Container {
	t.Helper()
	list, err := c.ListContainers(cacheTestContext(t), true)
	if err != nil || len(list) != 1 || !list[0].Inspected {
		t.Fatalf("listing: %+v, %v", list, err)
	}
	return list[0]
}

func connected(c *Client) { c.inspections.follow(true, time.Now().Add(-2*followingSettles)) }

func containerEvent(action events.Action) events.Message {
	return events.Message{Type: events.ContainerEventType, Action: action, Actor: events.Actor{ID: "db"}}
}

func (h *inspectHost) expect(t *testing.T, want int32, when string) {
	t.Helper()
	if got := h.inspections.Load(); got != want {
		t.Fatalf("%s: %d inspections, want %d", when, got, want)
	}
}

func TestAListingAsksAgainOnlyAfterAnEvent(t *testing.T) {
	c, h := newInspectHost(t)
	listOne(t, c)
	listOne(t, c)
	h.expect(t, 2, "with no event stream nothing is kept")

	connected(c)
	for range 5 {
		if got := listOne(t, c); got.Health != "healthy" || got.UptimeSecond < 74*3600 {
			t.Fatalf("facts: %+v", got)
		}
	}
	h.expect(t, 3, "five listings under one stream")

	// A health check's own exec is not a change; a network join is.
	c.inspections.heard(containerEvent("exec_create: pg_isready"))
	listOne(t, c)
	h.expect(t, 3, "after an exec event")
	c.inspections.heard(events.Message{Type: events.NetworkEventType, Action: "connect",
		Actor: events.Actor{ID: "net", Attributes: map[string]string{"container": "db"}}})
	listOne(t, c)
	h.expect(t, 4, "after a network join")

	h.set(func(h *inspectHost) { h.memory = 64 << 20 })
	c.inspections.heard(containerEvent(events.ActionUpdate))
	if got := listOne(t, c); got.MemoryLimit != 64<<20 {
		t.Fatalf("memory limit after an update event: %d", got.MemoryLimit)
	}
	h.expect(t, 5, "after an update event")

	c.inspections.follow(false, time.Now())
	listOne(t, c)
	listOne(t, c)
	h.expect(t, 7, "once the stream ended")
}

// The listing is always the Engine's, so what it says of a container wins
// over what is kept while the event that says the same is still on its way.
func TestAKeptInspectionTheListingContradictsIsReadAgain(t *testing.T) {
	c, h := newInspectHost(t)
	connected(c)
	listOne(t, c)
	h.set(func(h *inspectHost) { h.status, h.health = "Up 3 days (unhealthy)", "unhealthy" })
	if got := listOne(t, c); got.Health != "unhealthy" {
		t.Fatalf("health: %q", got.Health)
	}
	h.expect(t, 2, "after the check failed")
	h.set(func(h *inspectHost) {
		h.status, h.health, h.started = "Up 2 seconds (health: starting)", "starting", time.Now().Add(-2*time.Second)
	})
	if got := listOne(t, c); got.UptimeSecond > 60 {
		t.Fatalf("a restarted container kept its old uptime: %d", got.UptimeSecond)
	}
	h.expect(t, 3, "after a restart")
}

// An answer that was out when the event arrived may be from before it.
func TestAnInspectionAnEventOvertookIsNotKept(t *testing.T) {
	c, h := newInspectHost(t)
	connected(c)
	h.set(func(h *inspectHost) {
		h.inspecting = func() { c.inspections.heard(containerEvent(events.ActionUpdate)) }
	})
	listOne(t, c)
	h.set(func(h *inspectHost) { h.inspecting = nil })
	listOne(t, c)
	h.expect(t, 2, "a read overtaken by an event")
	listOne(t, c)
	h.expect(t, 2, "the read after it")
}

func TestAChangeMadeHereShowsInTheNextListing(t *testing.T) {
	c, h := newInspectHost(t)
	connected(c)
	listOne(t, c)
	h.set(func(h *inspectHost) { h.memory = 128 << 20 })
	if _, err := c.UpdateResources(cacheTestContext(t), "db", ResourceLimits{MemoryMB: 128}); err != nil {
		t.Fatal(err)
	}
	if got := listOne(t, c); got.MemoryLimit != 128<<20 {
		t.Fatalf("memory limit: %d", got.MemoryLimit)
	}
}

// A page about one container, and a check before a change, ask the Engine.
func TestInspectOutsideASnapshotIsAlwaysTheEnginesAnswer(t *testing.T) {
	c, h := newInspectHost(t)
	connected(c)
	listOne(t, c)
	for range 2 {
		if _, err := c.Inspect(cacheTestContext(t), "db"); err != nil {
			t.Fatal(err)
		}
	}
	h.expect(t, 3, "two inspections by name")
	ctx := c.WithReadSnapshot(cacheTestContext(t))
	if _, err := c.Inspect(ctx, "db"); err != nil {
		t.Fatal(err)
	}
	h.expect(t, 3, "one inside a read snapshot")
}

func TestInspectionsAreBoundedByAgeAndByTheListing(t *testing.T) {
	var k inspectCache
	now := time.Now()
	k.follow(true, now.Add(-2*followingSettles))
	keep := func(id string) {
		k.keep(id, k.begin(id, now), now, container.InspectResponse{ContainerJSONBase: &container.ContainerJSONBase{ID: id}}, nil, nil)
	}
	keep("a")
	keep("b")
	if _, ok := k.get("a", now.Add(inspectionAge-time.Second)); !ok {
		t.Fatal("an inspection was dropped early")
	}
	if _, ok := k.get("a", now.Add(inspectionAge)); ok {
		t.Fatal("an inspection outlived its age")
	}
	k.keepListed([]Container{{ID: "a"}})
	if _, ok := k.get("b", now); ok {
		t.Fatal("a removed container's inspection was kept")
	}
	// Asked for by name: events would never say so.
	k.keep("web", k.begin("web", now), now, container.InspectResponse{ContainerJSONBase: &container.ContainerJSONBase{ID: "c"}}, nil, nil)
	if _, ok := k.get("web", now); ok {
		t.Fatal("an inspection was kept under a name")
	}
}

// The proxy's lookup of its ingress reads what the listings keep, as the bytes
// the daemon wrote, and asks again when the listing says something else.
func TestInspectRunningUsesWhatIsKept(t *testing.T) {
	c, h := newInspectHost(t)
	connected(c)
	read := func() string {
		t.Helper()
		raw, err := c.InspectRunning(cacheTestContext(t))
		if err != nil || !strings.HasPrefix(string(raw), `[{"Config":`) {
			t.Fatalf("inspect running: %s, %v", raw, err)
		}
		return string(raw)
	}
	first := read()
	if again := read(); again != first {
		t.Fatalf("the kept bytes differ:\n%s\n%s", first, again)
	}
	listOne(t, c)
	h.expect(t, 1, "two lookups and a listing")
	h.set(func(h *inspectHost) { h.status, h.started = "Up 2 seconds (healthy)", time.Now().Add(-2*time.Second) })
	if restarted := read(); restarted == first {
		t.Fatal("a restarted container was answered from before its restart")
	}
	h.expect(t, 2, "after a restart whose event is still on the way")
}
