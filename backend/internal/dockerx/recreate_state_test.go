package dockerx

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/docker/docker/client"
)

// stateEngine is a daemon holding one container, web, that records each
// change asked of it in order. pull answers an image pull (nil: one that
// works), and stop, when set, answers a stop instead of at once.
type stateEngine struct {
	mu      sync.Mutex
	calls   []string
	running bool
	present bool
	// parked is web set aside under its parking name, so the name is free.
	parked bool
	pull   func(w http.ResponseWriter)
	stop   func(w http.ResponseWriter, r *http.Request)
}

func (e *stateEngine) record() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return slices.Clone(e.calls)
}

func (e *stateEngine) client(t *testing.T) *Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		e.mu.Lock()
		if r.Method != http.MethodGet {
			e.calls = append(e.calls, r.Method+" "+path)
		}
		running, present, parked := e.running, e.present, e.parked
		switch {
		case path == "/containers/web-id/rename":
			e.parked = r.URL.Query().Get("name") != "web"
		case r.Method == http.MethodDelete:
			// The replacement has the name now, and answers by it.
			e.parked = false
		}
		e.mu.Unlock()
		switch {
		case r.Method == http.MethodGet && path == "/containers/web/json" && parked:
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"message":"No such container: web"}`)
		case r.Method == http.MethodGet && (path == "/containers/web/json" || path == "/containers/web-id/json"):
			fmt.Fprintf(w, `{"Id":"web-id","Name":"/web","Image":"sha256:old","State":{"Running":%t},
				"Config":{"Image":"app:1"},"HostConfig":{"Memory":67108864,"MemorySwap":-1}}`, running)
		case r.Method == http.MethodGet && path == "/images/app:2/json":
			if !present {
				w.WriteHeader(http.StatusNotFound)
				fmt.Fprint(w, `{"message":"No such image: app:2"}`)
				return
			}
			fmt.Fprint(w, `{"Id":"sha256:new"}`)
		case r.Method == http.MethodGet && strings.HasPrefix(path, "/images/"):
			fmt.Fprint(w, `{"Id":"sha256:old"}`)
		case path == "/images/create":
			if e.pull != nil {
				e.pull(w)
				return
			}
			e.mu.Lock()
			e.present = true
			e.mu.Unlock()
			fmt.Fprint(w, `{"status":"Downloaded newer image for app:2"}`)
		case path == "/containers/web-id/stop":
			if e.stop != nil {
				e.stop(w, r)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case path == "/containers/web-id/rename", path == "/containers/web-id/start",
			path == "/containers/new-id/start", r.Method == http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		case path == "/containers/create":
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"Id":"new-id","Warnings":[]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"message":"No such object"}`)
		}
	}))
	t.Cleanup(server.Close)
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { api.Close() })
	return &Client{cli: api}
}

func had(calls []string, call string) bool { return slices.Contains(calls, call) }

// The Docker page's replacement changes a container, not whether it runs: a
// stopped one is replaced and left created. The database paths, which go on
// to reach the server, start the replacement whatever the container was.
func TestAReplacementKeepsWhetherTheContainerRuns(t *testing.T) {
	for _, c := range []struct {
		name          string
		running, keep bool
		started       bool
	}{
		{"running, kept", true, true, true},
		{"stopped, kept", false, true, false},
		{"running, started", true, false, true},
		{"stopped, started", false, false, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			e := &stateEngine{running: c.running, present: true}
			res, err := e.client(t).Recreate(t.Context(), "web",
				RecreateOptions{Spec: &ContainerSpec{Image: "app:2"}, KeepRunState: c.keep}, nil)
			if err != nil {
				t.Fatal(err)
			}
			calls := e.record()
			if res.Started != c.started || had(calls, "POST /containers/new-id/start") != c.started {
				t.Fatalf("started %v; calls %q", res.Started, calls)
			}
			if had(calls, "POST /containers/web-id/stop") != c.running || !had(calls, "DELETE /containers/web-id") {
				t.Fatalf("calls %q", calls)
			}
		})
	}
}

// The image comes first, while the container still runs where it is: a pull
// that fails (a tag that does not exist, a rate limit said in the stream)
// leaves the container as it was, and one that works is done before the stop
// and not again after it.
func TestAReplacementPullsBeforeItTouchesTheContainer(t *testing.T) {
	refused := func(w http.ResponseWriter) {
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprint(w, `{"message":"manifest for app:2 not found: manifest unknown"}`)
	}
	limited := func(w http.ResponseWriter) {
		fmt.Fprint(w, `{"status":"Pulling from library/app"}`+"\n"+`{"error":"toomanyrequests: You have reached your pull rate limit"}`)
	}
	for name, pull := range map[string]func(http.ResponseWriter){"refused": refused, "limited": limited} {
		t.Run(name, func(t *testing.T) {
			e := &stateEngine{running: true, pull: pull}
			_, err := e.client(t).Recreate(t.Context(), "web", RecreateOptions{Spec: &ContainerSpec{Image: "app:2"}}, nil)
			if err == nil || !strings.Contains(err.Error(), "web was left as it was") {
				t.Fatalf("error %v", err)
			}
			if calls := e.record(); !slices.Equal(calls, []string{"POST /images/create"}) {
				t.Fatalf("the container was touched: %q", calls)
			}
		})
	}

	e := &stateEngine{running: true, present: true}
	if _, err := e.client(t).Recreate(t.Context(), "web", RecreateOptions{Spec: &ContainerSpec{Image: "app:2"}, PullLatest: true}, nil); err != nil {
		t.Fatal(err)
	}
	calls := e.record()
	if len(calls) < 3 || calls[0] != "POST /images/create" || !strings.HasPrefix(calls[1], "POST /containers/web-id/rename") ||
		slices.Index(calls, "POST /containers/web-id/stop") < 2 || strings.Count(strings.Join(calls, "\n"), "/images/create") != 1 {
		t.Fatalf("calls %q", calls)
	}
}

// A second replacement of a container whose first is still waiting on the
// stop is refused, rather than reading the container under its parking name
// and leaving two replacements on its volumes.
func TestASecondReplacementWaitsForTheFirst(t *testing.T) {
	arrived, release, stops := make(chan struct{}), make(chan struct{}), atomic.Int32{}
	e := &stateEngine{running: true, present: true, stop: func(w http.ResponseWriter, _ *http.Request) {
		// Only the first stop is slow.
		if stops.Add(1) == 1 {
			close(arrived)
			<-release
		}
		w.WriteHeader(http.StatusNoContent)
	}}
	c := e.client(t)
	first := make(chan error, 1)
	go func() {
		_, err := c.Recreate(context.Background(), "web", RecreateOptions{Spec: &ContainerSpec{Image: "app:2"}}, nil)
		first <- err
	}()
	<-arrived
	// By its id, as the page asks: its name is the parking name's now.
	_, err := c.Recreate(t.Context(), "web-id", RecreateOptions{Spec: &ContainerSpec{Image: "app:2"}}, nil)
	close(release)
	if !errors.Is(err, ErrBeingReplaced) || !strings.Contains(err.Error(), "web") {
		t.Fatalf("second: %v", err)
	}
	if err := <-first; err != nil {
		t.Fatalf("first: %v", err)
	}
	if n := strings.Count(strings.Join(e.record(), "\n"), "/rename"); n != 1 {
		t.Fatalf("renamed %d times: %q", n, e.record())
	}
	// And once it is done, the container can be replaced again.
	if _, err := c.Recreate(t.Context(), "web", RecreateOptions{Spec: &ContainerSpec{Image: "app:2"}}, nil); err != nil {
		t.Fatalf("after: %v", err)
	}
}

// A caller that goes away during the stop (a closed tab, a reload) does not
// cut the replacement short: the daemon finishes a stop it was asked for, so
// one put back then would be said to be restored and then stop. It is
// carried through instead, within the caller's deadline.
func TestAReplacementIsCarriedThroughWhenTheCallerGoesAway(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	e := &stateEngine{running: true, present: true, stop: func(w http.ResponseWriter, r *http.Request) {
		cancel()
		time.Sleep(50 * time.Millisecond)
		if r.Context().Err() != nil {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}}
	res, err := e.client(t).Recreate(ctx, "web", RecreateOptions{Spec: &ContainerSpec{Image: "app:2"}}, nil)
	if err != nil || res.ID != "new-id" {
		t.Fatalf("result %+v, error %v", res, err)
	}
	calls := e.record()
	if !had(calls, "DELETE /containers/web-id") || strings.Count(strings.Join(calls, "\n"), "/containers/web-id/rename") != 1 {
		t.Fatalf("calls %q", calls)
	}
}

// The spec the editor reads says whether the container runs, since the
// replacement keeps that.
func TestTheReplacementSpecSaysWhetherTheContainerRuns(t *testing.T) {
	for _, running := range []bool{true, false} {
		e := &stateEngine{running: running, present: true}
		spec, _, err := e.client(t).ReplacementSpec(t.Context(), "web")
		if err != nil {
			t.Fatal(err)
		}
		if spec.Start != running {
			t.Fatalf("running %v: start %v", running, spec.Start)
		}
		read, _ := json.Marshal(spec)
		if !strings.Contains(string(read), fmt.Sprintf(`"start":%t`, running)) {
			t.Fatalf("spec %s", read)
		}
	}
}
