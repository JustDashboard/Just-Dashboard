package dockerx

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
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
// and any change, through the client New makes.
type listingHost struct {
	mu      sync.Mutex
	states  map[string]string
	lists   atomic.Int32
	listing func()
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
	h := &listingHost{states: map[string]string{"api": "running", "db": "running", "job": "exited", "held": "paused"}}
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
		{Type: events.NetworkEventType, Action: events.ActionDisconnect},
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
