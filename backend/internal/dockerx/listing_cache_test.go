package dockerx

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/events"
)

// listingHost is a daemon that answers its container listing, filters and all,
// an inspection, its event stream and any change, through the client New makes.
type listingHost struct {
	mu      sync.Mutex
	states  map[string]string
	memory  int64
	lists   atomic.Int32
	listing func()
	// following is told each time the event stream is asked for; the stream
	// is answered once a test takes it, sends what is put on events, and ends
	// on hangUp.
	following chan struct{}
	events    chan events.Message
	hangUp    chan struct{}
}

// stream answers the daemon's event stream.
func (h *listingHost) stream(w http.ResponseWriter, r *http.Request) {
	select {
	case h.following <- struct{}{}:
	case <-r.Context().Done():
		return
	}
	w.(http.Flusher).Flush()
	for {
		select {
		case msg := <-h.events:
			_ = json.NewEncoder(w).Encode(msg)
			w.(http.Flusher).Flush()
		case <-h.hangUp:
			return
		case <-r.Context().Done():
			return
		}
	}
}

func (h *listingHost) set(name, state string) {
	h.mu.Lock()
	h.states[name] = state
	h.mu.Unlock()
}

// holdFirst keeps the next listing, and no other, from being answered until
// release closes; out closes once the Engine has it.
func (h *listingHost) holdFirst() (out, release chan struct{}) {
	out, release = make(chan struct{}), make(chan struct{})
	var held atomic.Bool
	h.listing = func() {
		if held.CompareAndSwap(false, true) {
			close(out)
			<-release
		}
	}
	return out, release
}

func newListingHost(t *testing.T) (*Client, *listingHost) {
	t.Helper()
	h := &listingHost{states: map[string]string{"api": "running", "db": "running", "job": "exited", "held": "paused"},
		following: make(chan struct{}), events: make(chan events.Message), hangUp: make(chan struct{})}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			h.lists.Add(1)
			h.mu.Lock()
			var out []map[string]any
			for _, name := range []string{"api", "db", "held", "job"} {
				state := h.states[name]
				if state == "" || (r.URL.Query().Get("all") != "1" && state == "exited") {
					continue
				}
				project := "shop"
				if name == "db" {
					project = "data"
				}
				if want := r.URL.Query().Get("filters"); want != "" && !strings.Contains(want, "="+project) {
					continue
				}
				out = append(out, map[string]any{"Id": name, "Names": []string{"/" + name}, "Image": "app", "State": state,
					"Status": "Up 5 seconds", "Labels": map[string]string{labelProject: project}})
			}
			listing := h.listing
			h.mu.Unlock()
			if listing != nil {
				listing()
			}
			_ = json.NewEncoder(w).Encode(out)
		case strings.HasSuffix(r.URL.Path, "/_ping"):
			w.Header().Set("Api-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/events"):
			h.stream(w, r)
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/json"):
			id := strings.Split(strings.TrimSuffix(r.URL.Path, "/json"), "/")
			h.mu.Lock()
			memory, state := h.memory, h.states[id[len(id)-1]]
			h.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"Id": id[len(id)-1], "Name": "/" + id[len(id)-1], "Config": map[string]any{},
				"State":      map[string]any{"Status": state, "Running": state != "exited", "StartedAt": time.Now().Add(-5 * time.Second).Format(time.RFC3339Nano)},
				"HostConfig": map[string]any{"Memory": memory, "PortBindings": map[string]any{"80/tcp": []map[string]string{{"HostPort": fmt.Sprint(8000 + memory)}}}}})
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/stop"):
			h.set("api", "exited")
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/exec"):
			fmt.Fprint(w, `{"Id":"e1"}`)
		default:
			t.Errorf("unexpected daemon request: %s %s", r.Method, r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	c := New("tcp://" + strings.TrimPrefix(server.URL, "http://"))
	if c.err != nil {
		t.Fatal(c.err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c, h
}

func hears(c *Client) { c.followed(true, time.Now().Add(-2*followingSettles)) }

// shownNames lists what a read shows, by summary, so nothing is inspected.
func shownNames(t *testing.T, c *Client, ctx context.Context, all bool, labels map[string]string) []string {
	t.Helper()
	list, err := c.listContainerSummaries(ctx, all, labels)
	if err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, ct := range list {
		out = append(out, ct.Name)
	}
	slices.Sort(out)
	return out
}

func (h *listingHost) expect(t *testing.T, want int32, when string) {
	t.Helper()
	if got := h.lists.Load(); got != want {
		t.Fatalf("%s: the Engine listed %d times, want %d", when, got, want)
	}
}

func TestAListingIsKeptUntilTheEngineReportsAChange(t *testing.T) {
	c, h := newListingHost(t)
	show := ReadToShow(cacheTestContext(t), true)
	shownNames(t, c, show, true, nil)
	shownNames(t, c, show, true, nil)
	h.expect(t, 2, "with no event stream nothing is kept")

	hears(c)
	shop := map[string]string{labelProject: "shop"}
	for range 3 {
		for _, read := range []struct {
			all    bool
			labels map[string]string
			want   string
		}{{true, nil, "api db held job"}, {false, nil, "api db held"}, {true, shop, "api held job"}, {false, shop, "api held"}} {
			if got := strings.Join(shownNames(t, c, show, read.all, read.labels), " "); got != read.want {
				t.Fatalf("all=%v labels=%v from the kept listing: %s, want %s", read.all, read.labels, got, read.want)
			}
		}
	}
	h.expect(t, 3, "twelve reads under one stream")

	// The Engine's own filters agree with the ones applied to what is kept.
	plain := cacheTestContext(t)
	if got := strings.Join(shownNames(t, c, plain, false, shop), " "); got != "api held" {
		t.Fatalf("the Engine's filter: %s", got)
	}
	h.expect(t, 4, "a read that was not marked")
	shownNames(t, c, ReadToShow(show, false), true, nil)
	h.expect(t, 5, "a read whose mark was taken off")

	for i, msg := range []events.Message{
		{Type: events.ContainerEventType, Action: "exec_start: pg_isready"},
		{Type: events.ContainerEventType, Action: events.ActionTop},
		{Type: events.VolumeEventType, Action: events.ActionMount},
		{Type: events.ImageEventType, Action: events.ActionPush},
	} {
		c.heard(msg)
		shownNames(t, c, show, true, nil)
		h.expect(t, 5, fmt.Sprintf("after harmless event %d", i))
	}
	for i, msg := range []events.Message{
		{Type: events.ContainerEventType, Action: events.ActionDie},
		{Type: events.ContainerEventType, Action: "health_status: unhealthy"},
		{Type: events.ContainerEventType, Action: events.ActionRename},
		{Type: events.ImageEventType, Action: events.ActionTag},
		{Type: events.DaemonEventType, Action: events.ActionReload},
	} {
		c.heard(msg)
		shownNames(t, c, show, true, nil)
		h.expect(t, int32(6+i), fmt.Sprintf("after event %d", i))
	}

	c.listing.mu.Lock()
	c.listing.kept.asked = time.Now().Add(-listingAge)
	c.listing.mu.Unlock()
	shownNames(t, c, show, true, nil)
	h.expect(t, 11, "once it is as old as it may be")
	c.followed(false, time.Now())
	shownNames(t, c, show, true, nil)
	shownNames(t, c, show, true, nil)
	h.expect(t, 13, "once the stream ended")
}

// The page drawn after a Stop shows the stop, whether or not Docker's event
// about it has arrived.
func TestAChangeMadeHereIsInTheNextListing(t *testing.T) {
	c, h := newListingHost(t)
	hears(c)
	ctx := cacheTestContext(t)
	show := ReadToShow(ctx, true)
	shownNames(t, c, show, false, nil)
	cli, err := c.api(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cli.ContainerExecCreate(ctx, "api", container.ExecOptions{Cmd: []string{"true"}}); err != nil {
		t.Fatal(err)
	}
	shownNames(t, c, show, false, nil)
	h.expect(t, 1, "after an exec")
	if err := cli.ContainerStop(ctx, "api", container.StopOptions{}); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(shownNames(t, c, show, false, nil), " "); got != "db held" {
		t.Fatalf("running after api was stopped: %s", got)
	}
	h.expect(t, 2, "after a stop")
}

// A listing that was out when something changed answers the reader who was
// waiting for it, and nobody who came after.
func TestAListingOvertakenByAChangeIsNotKept(t *testing.T) {
	c, h := newListingHost(t)
	hears(c)
	show := ReadToShow(cacheTestContext(t), true)
	out, release := h.holdFirst()
	first := make(chan []string)
	go func() { first <- shownNames(t, c, show, false, nil) }()
	<-out
	h.set("db", "exited")
	c.heard(events.Message{Type: events.ContainerEventType, Action: events.ActionDie, Actor: events.Actor{ID: "db"}})
	if got := strings.Join(shownNames(t, c, show, false, nil), " "); got != "api held" {
		t.Fatalf("a reader after the change was given %s", got)
	}
	close(release)
	if got := strings.Join(<-first, " "); got != "api db held" {
		t.Fatalf("the reader before it was given %s", got)
	}
	if got := strings.Join(shownNames(t, c, show, false, nil), " "); got != "api held" {
		t.Fatalf("the overtaken listing was kept: %s", got)
	}
	h.expect(t, 2, "one overtaken, one kept")
}

// Everything a page asks at once waits for one listing, and one of them
// leaving takes it from nobody.
func TestReadersThatArriveTogetherShareOneListing(t *testing.T) {
	c, h := newListingHost(t)
	hears(c)
	show := ReadToShow(cacheTestContext(t), true)
	out, release := h.holdFirst()
	leaving, leave := context.WithCancel(show)
	left := make(chan error)
	go func() { _, err := c.listContainerSummaries(leaving, true, nil); left <- err }()
	<-out
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			list, err := c.listContainerSummaries(show, true, nil)
			if err != nil || len(list) != 4 {
				t.Errorf("%d containers, %v", len(list), err)
				return
			}
			// Each reader's copy is its own to write on.
			list[0].Labels["seen"] = "yes"
		})
	}
	leave()
	if err := <-left; err == nil {
		t.Fatal("a reader who left was answered")
	}
	close(release)
	wg.Wait()
	h.expect(t, 1, "nine readers")
	for name, read := range map[string]func(context.Context) ([]Container, error){
		"the summaries": func(ctx context.Context) ([]Container, error) { return c.listContainerSummaries(ctx, true, nil) },
		"the running":   c.ListRunning,
	} {
		for range 2 {
			list, err := read(show)
			if err != nil || len(list) == 0 {
				t.Fatalf("%s: %d containers, %v", name, len(list), err)
			}
			for _, ct := range list {
				if ct.Labels["seen"] != "" {
					t.Fatalf("%s: %s carries what another reader wrote on it", name, ct.Name)
				}
				ct.Labels["seen"] = "yes"
			}
		}
	}
	h.expect(t, 1, "and four after them")
}

// eventually asks until the answer is the wanted one, for what the event
// stream has still to bring.
func eventually(t *testing.T, what string, done func() bool) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); !done(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("waited 10 s for %s", what)
		}
	}
}

// What the event log hears is what the caches live by: they keep once the
// stream is connected, drop on an event, and stop when it ends.
func TestTheEventLogKeepsAndDropsTheListing(t *testing.T) {
	t.Parallel()
	c, h := newListingHost(t)
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	show := ReadToShow(ctx, true)
	limits := func() (names string, memory int64) {
		t.Helper()
		list, err := c.ListContainers(show, false)
		if err != nil || len(list) == 0 {
			t.Fatalf("%d containers, %v", len(list), err)
		}
		for _, ct := range list {
			names += ct.Name + " "
		}
		return names, list[0].MemoryLimit
	}
	// asks says whether a listing is asked of the Engine now.
	asks := func() bool {
		before := h.lists.Load()
		limits()
		return h.lists.Load() > before
	}
	c.NewEventLog(slog.New(slog.DiscardHandler)).Start(ctx)
	<-h.following
	eventually(t, "a listing to be kept", func() bool { return !asks() })

	// An event: the kept listing and the container's inspection both go.
	h.mu.Lock()
	h.states["db"], h.memory = "exited", 64<<20
	h.mu.Unlock()
	if names, memory := limits(); names != "api db held " || memory != 0 {
		t.Fatalf("before the event: %s with a limit of %d", names, memory)
	}
	for _, msg := range []events.Message{
		{Type: events.ContainerEventType, Action: events.ActionDie, Actor: events.Actor{ID: "db"}},
		{Type: events.ContainerEventType, Action: events.ActionUpdate, Actor: events.Actor{ID: "api"}},
	} {
		h.events <- msg
	}
	eventually(t, "the listing after the event", func() bool {
		names, memory := limits()
		return names == "api held " && memory == 64<<20
	})
	eventually(t, "it to be kept in turn", func() bool { return !asks() })

	// The stream ends, and until it is back nothing is kept.
	h.hangUp <- struct{}{}
	eventually(t, "a listing with no stream", asks)
	for range 3 {
		if !asks() {
			t.Fatal("a listing was kept with no event stream to drop it")
		}
	}
	h.set("api", "exited")
	<-h.following
	eventually(t, "a listing to be kept again", func() bool { return !asks() })
	if list, err := c.ListContainers(show, false); err != nil || len(list) != 1 || list[0].Name != "held" {
		t.Fatalf("after the stream came back: %+v, %v", list, err)
	}
}

// Neither cache trusts a stream in its first second, when the daemon has
// answered it and may not have subscribed it, nor what was kept before it.
func TestNothingIsKeptAcrossAConnection(t *testing.T) {
	var listings listingCache
	var inspections inspectCache
	now := time.Now()
	lists := 0
	read := func(at time.Time) bool {
		t.Helper()
		_, ok := listings.read(t.Context(), at, func(context.Context) ([]container.Summary, error) { lists++; return nil, nil })
		return ok
	}
	for round := 1; round <= 2; round++ {
		listings.follow(true, now)
		inspections.follow(true, now)
		if early := now.Add(followingSettles - time.Millisecond); read(early) || inspections.begin("db", early) != nil {
			t.Fatal("kept within a second of the stream connecting")
		}
		later := now.Add(followingSettles)
		if _, kept := inspections.get("db", later); kept {
			t.Fatal("an inspection outlived the stream it was kept under")
		}
		if !read(later) || !read(later) || lists != round {
			t.Fatalf("connection %d: %d listings", round, lists)
		}
		inspections.keep("db", inspections.begin("db", later), later, container.InspectResponse{ContainerJSONBase: &container.ContainerJSONBase{ID: "db"}}, nil, nil)
		if _, kept := inspections.get("db", later); !kept {
			t.Fatal("an inspection was not kept")
		}
		now = later
	}
}

// The daemon says a container joined or left a network, was paused or
// unpaused, before its listings do. A listing asked for right then may be from
// before it, and no later reader is to be given it.
func TestAListingRightAfterALateSettlingEventIsNotKept(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		msg  events.Message
		late bool
	}{
		{events.Message{Type: events.NetworkEventType, Action: events.ActionConnect}, true},
		{events.Message{Type: events.NetworkEventType, Action: events.ActionDisconnect}, true},
		{events.Message{Type: events.ContainerEventType, Action: events.ActionPause}, true},
		{events.Message{Type: events.ContainerEventType, Action: events.ActionUnPause}, true},
		{events.Message{Type: events.ContainerEventType, Action: events.ActionDie}, false},
	} {
		var k listingCache
		k.follow(true, now.Add(-2*followingSettles))
		lists := 0
		listings := func(at time.Time) int {
			t.Helper()
			if _, ok := k.read(t.Context(), at, func(context.Context) ([]container.Summary, error) { lists++; return nil, nil }); !ok {
				t.Fatal("not read")
			}
			return lists
		}
		listings(now)
		if listings(now) != 1 {
			t.Fatalf("%s: nothing was kept before it", tc.msg.Action)
		}
		k.heard(tc.msg, now)
		soon := now.Add(listingSettles - time.Millisecond)
		if got := listings(soon); got != 2 {
			t.Errorf("%s: the listing from before it was kept", tc.msg.Action)
		}
		if got := listings(soon); (got == 3) != tc.late {
			t.Errorf("%s: %d listings right after it", tc.msg.Action, got)
		}
		before := lists
		if got := listings(now.Add(listingSettles)); (got == before+1) != tc.late {
			t.Errorf("%s: %d listings a second after it, of %d", tc.msg.Action, got, before)
		}
		if before = lists; listings(now.Add(listingSettles)) != before {
			t.Errorf("%s: nothing is kept a second after it", tc.msg.Action)
		}
	}
}

// An inventory that is out when something changes is for whoever was waiting
// for it. A page that asks afterwards is not given it.
func TestAnInventoryOvertakenByAChangeIsNotJoined(t *testing.T) {
	c, h := newListingHost(t)
	hears(c)
	names := func() string {
		list, err := c.sharedInventory(showing(t))
		if err != nil {
			return err.Error()
		}
		out := []string{}
		for _, ct := range list {
			if ct.State == "running" {
				out = append(out, ct.Name)
			}
		}
		return strings.Join(out, " ")
	}
	out, release := h.holdFirst()
	first := make(chan string)
	go func() { first <- names() }()
	<-out
	h.set("db", "exited")
	c.heard(events.Message{Type: events.ContainerEventType, Action: events.ActionDie, Actor: events.Actor{ID: "db"}})
	if got := names(); got != "api" {
		t.Errorf("a page that asked after the change was given %q", got)
	}
	close(release)
	if got := <-first; got != "api db" {
		t.Fatalf("the page that asked before it was given %q", got)
	}
}

// Compose changes containers in a process of its own, which the transport
// never sees: the page drawn when it has ended is not drawn from before it.
func TestComposeEndingDropsTheListing(t *testing.T) {
	c, h := newListingHost(t)
	hears(c)
	dir := filepath.Join(t.TempDir(), "shop")
	writeFiles(t, dir, map[string]string{"compose.yaml": "services: {}\n", "pins.yaml": "services: {}\n"})
	fakeComposeBinary(t, "{}")
	project := StackActionProject(&ComposeStack{Name: "shop", WorkingDir: dir})
	quiet := func(LogLine) error { return nil }
	show := ReadToShow(t.Context(), true)
	for name, run := range map[string]func() error{
		"the runner": func() error {
			_, err := c.FollowCompose(t.Context(), project, ComposeUp, "", quiet)
			return err
		},
		"a removal": func() error {
			_, err := c.RunCompose(t.Context(), project, ComposeDown, "")
			return err
		},
		"a release": func() error {
			return c.RunComposeRelease(t.Context(), ComposeReleaseSpec{ProjectName: "shop", ProjectDirectory: dir,
				Files: []string{"compose.yaml"}, OverrideFile: filepath.Join(dir, "pins.yaml")}, ComposeReleaseStop, 5, quiet)
		},
	} {
		shownNames(t, c, show, true, nil)
		before := h.lists.Load()
		shownNames(t, c, show, true, nil)
		h.expect(t, before, name+": kept before it")
		if err := run(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		shownNames(t, c, show, true, nil)
		h.expect(t, before+1, name+": after it ended")
	}
}

// Whether a port is taken decides where something is published, so only a page
// is answered from what is kept.
func TestHostPortsAreReadAgainToDecide(t *testing.T) {
	c, h := newListingHost(t)
	hears(c)
	ports := func(ctx context.Context) int {
		t.Helper()
		bindings, err := c.HostPortBindings(ctx)
		if err != nil || len(bindings) == 0 {
			t.Fatalf("%+v, %v", bindings, err)
		}
		return bindings[0].HostPort
	}
	inspected := func(ctx context.Context, memory int64) int {
		h.mu.Lock()
		h.memory = memory
		h.mu.Unlock()
		return ports(ctx)
	}
	h.mu.Lock()
	h.states = map[string]string{"held": "paused"}
	h.mu.Unlock()
	if got := inspected(showing(t), 1); got != 8001 {
		t.Fatalf("a page's first read: %d", got)
	}
	if got := inspected(showing(t), 2); got != 8001 {
		t.Fatalf("a page's read of what is kept: %d", got)
	}
	if got := inspected(cacheTestContext(t), 3); got != 8003 {
		t.Fatalf("a read a change is decided on: %d", got)
	}
}

func TestAKeptListingSaysItsSecondsAgain(t *testing.T) {
	for _, tc := range []struct {
		was   string
		later time.Duration
		want  string
	}{
		{"Up 5 seconds", 900 * time.Millisecond, "Up 5 seconds"},
		{"Up 5 seconds", 7 * time.Second, "Up 12 seconds"},
		{"Up Less than a second (health: starting)", time.Second, "Up 1 second (health: starting)"},
		{"Up 1 second", 3 * time.Second, "Up 4 seconds"},
		{"Up 55 seconds (healthy)", 14 * time.Second, "Up About a minute (healthy)"},
		{"Exited (137) 50 seconds ago", 71 * time.Second, "Exited (137) 2 minutes ago"},
		{"Restarting (1) 9 seconds ago", 2 * time.Second, "Restarting (1) 11 seconds ago"},
		{"Up 3 minutes (Paused)", 14 * time.Second, "Up 3 minutes (Paused)"},
		{"Created", 14 * time.Second, "Created"},
	} {
		if got := statusAfter(tc.was, tc.later); got != tc.want {
			t.Errorf("%q after %s: %q, want %q", tc.was, tc.later, got, tc.want)
		}
	}
}

// A change's own checks never read what is kept, even one the assistant makes
// while it answers a page's request.
func TestOnlyAGetReadsToShow(t *testing.T) {
	var marked bool
	handler := MarkGETs(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { marked = readsToShow(r.Context()) }))
	for method, want := range map[string]bool{"GET": true, "HEAD": true, "POST": false, "PUT": false, "PATCH": false, "DELETE": false} {
		for _, inherited := range []bool{false, true} {
			marked = !want
			handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ReadToShow(t.Context(), inherited), method, "/", nil))
			if marked != want {
				t.Errorf("%s inside a request marked %v: marked %v, want %v", method, inherited, marked, want)
			}
		}
	}
	if readsToShow(t.Context()) {
		t.Error("a context nobody marked reads to show")
	}
}
