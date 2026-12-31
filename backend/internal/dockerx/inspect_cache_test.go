package dockerx

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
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
	policy      string
	networks    int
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
		one, _ := json.Marshal(map[string]any{"Id": "db", "Name": "/db", "Config": map[string]any{"Labels": map[string]string{"owner": "me"}},
			"State":           map[string]any{"Status": "running", "Running": true, "StartedAt": h.started.Format(time.RFC3339Nano), "Health": map[string]any{"Status": h.health}},
			"HostConfig":      map[string]any{"Memory": memory, "RestartPolicy": map[string]any{"Name": h.policy}},
			"NetworkSettings": map[string]any{"Networks": networksNamed(h.networks)}})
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
			var update struct{ RestartPolicy struct{ Name string } }
			_ = json.NewDecoder(r.Body).Decode(&update)
			if update.RestartPolicy.Name != "" {
				h.set(func(h *inspectHost) { h.policy = update.RestartPolicy.Name })
			}
			fmt.Fprint(w, `{"Warnings":[]}`)
		case strings.HasSuffix(r.URL.Path, "/containers/db/stop"):
			w.WriteHeader(http.StatusInternalServerError)
			fmt.Fprint(w, `{"message":"it would not stop"}`)
		case strings.HasSuffix(r.URL.Path, "/networks/shop/connect"):
			h.set(func(h *inspectHost) { h.networks++ })
		case strings.HasSuffix(r.URL.Path, "/networks/shop/disconnect"):
			h.set(func(h *inspectHost) { h.networks-- })
		default:
			t.Errorf("unexpected daemon request: %s", r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	return c, h
}

func networksNamed(n int) map[string]any {
	out := map[string]any{}
	for i := range n {
		out[fmt.Sprintf("net%d", i)] = map[string]any{}
	}
	return out
}

// showing is the context of a page's read.
func showing(t *testing.T) context.Context { return ReadToShow(cacheTestContext(t), true) }

// listOne lists, as a page does, and returns the one container.
func listOne(t *testing.T, c *Client) Container {
	t.Helper()
	list, err := c.ListContainers(showing(t), true)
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

	// An isolation that could set the policy and not stop the container.
	h.set(func(h *inspectHost) { h.policy = "always" })
	c.inspections.forget("db")
	if got := listOne(t, c); got.RestartPolicy != "always" {
		t.Fatalf("restart policy: %q", got.RestartPolicy)
	}
	if err := c.StopOwnedForIsolation(cacheTestContext(t), "db", map[string]string{"owner": "me"}); err == nil {
		t.Fatal("the stop was to fail")
	}
	if got := listOne(t, c); got.RestartPolicy != "no" {
		t.Fatalf("restart policy after an isolation: %q", got.RestartPolicy)
	}
}

// A join or a leave made here is in what the next read is told of the
// container, however the caller named it.
func TestANetworkChangeMadeHereForgetsTheContainer(t *testing.T) {
	c, _ := newInspectHost(t)
	connected(c)
	networks := func() int {
		t.Helper()
		detail, err := c.Inspect(c.WithReadSnapshot(showing(t)), "db")
		if err != nil {
			t.Fatal(err)
		}
		return len(detail.Networks)
	}
	if got := networks(); got != 0 {
		t.Fatalf("networks at first: %d", got)
	}
	for i, name := range []string{"db", "/db", "d"} {
		if err := c.ConnectNetwork(cacheTestContext(t), "shop", name, nil); err != nil {
			t.Fatal(err)
		}
		if got := networks(); got != i+1 {
			t.Fatalf("networks after %q joined: %d, want %d", name, got, i+1)
		}
	}
	if err := c.DisconnectNetwork(cacheTestContext(t), "shop", "db", false); err != nil {
		t.Fatal(err)
	}
	if got := networks(); got != 2 {
		t.Fatalf("networks after one was left: %d, want 2", got)
	}
}

func TestForgettingByName(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name string
		gone []string
	}{
		{"web", []string{"aaa111", "out"}}, {"/web", []string{"aaa111", "out"}}, {"aaa111", []string{"aaa111", "out"}},
		{"bbb", []string{"bbb222", "out"}}, {"other", []string{"out"}},
	} {
		var k inspectCache
		k.follow(true, now.Add(-2*followingSettles))
		for id, name := range map[string]string{"aaa111": "/web", "bbb222": "/webhook"} {
			k.keep(id, k.begin(id, now), now, container.InspectResponse{ContainerJSONBase: &container.ContainerJSONBase{ID: id, Name: name}}, nil, nil)
		}
		// Asked for and not answered: it may be the one that was named.
		k.begin("out", now)
		k.forgetNamed(tc.name)
		for _, id := range []string{"aaa111", "bbb222", "out"} {
			if _, kept := k.kept[id]; kept == slices.Contains(tc.gone, id) {
				t.Errorf("forgetting %q: %s kept is %v", tc.name, id, kept)
			}
		}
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
	h.expect(t, 4, "one inside a snapshot that shows nothing")
	if _, err := c.Inspect(c.WithReadSnapshot(showing(t)), "db"); err != nil {
		t.Fatal(err)
	}
	h.expect(t, 4, "one inside a page's snapshot")
}

// What was kept since the last event is for showing. A read a change may be
// decided on, which is any read nobody marked, asks the Engine every time.
func TestNothingKeptIsReadUnmarked(t *testing.T) {
	c, h := newInspectHost(t)
	hears(c)
	listOne(t, c)
	h.expect(t, 1, "a page's listing")
	marked := c.WithReadSnapshot(showing(t))
	if _, err := c.ListContainers(marked, true); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Inspect(marked, "db"); err != nil {
		t.Fatal(err)
	}
	h.expect(t, 1, "a page's snapshot")

	plain := cacheTestContext(t)
	limit := func(ctx context.Context) int64 {
		t.Helper()
		list, err := c.ListContainers(ctx, true)
		if err != nil || len(list) != 1 {
			t.Fatalf("%d containers, %v", len(list), err)
		}
		return list[0].MemoryLimit
	}
	for i, tc := range []struct {
		name string
		read func() int64
	}{
		{"a listing", func() int64 { return limit(plain) }},
		{"a listing in a snapshot", func() int64 { return limit(c.WithReadSnapshot(plain)) }},
		{"an inventory", func() int64 { return limit(c.WithInventorySnapshot(plain)) }},
		{"a page's snapshot whose mark was taken off", func() int64 { return limit(ReadToShow(marked, false)) }},
		{"an inspection there", func() int64 {
			detail, err := c.Inspect(ReadToShow(marked, false), "db")
			if err != nil {
				t.Fatal(err)
			}
			return detail.MemoryLimit
		}},
		{"the running containers' inspections", func() int64 {
			raw, err := c.InspectRunning(plain)
			var all []struct{ HostConfig struct{ Memory int64 } }
			if err != nil || json.Unmarshal(raw, &all) != nil || len(all) != 1 {
				t.Fatalf("%s, %v", raw, err)
			}
			return all[0].HostConfig.Memory
		}},
	} {
		// Changed behind the dashboard's back, its event still on the way.
		want := int64(i+1) << 20
		h.set(func(h *inspectHost) { h.memory = want })
		if got := tc.read(); got != want {
			t.Errorf("%s was told a limit of %d, want %d", tc.name, got, want)
		}
	}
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
		raw, err := c.InspectRunning(showing(t))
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
