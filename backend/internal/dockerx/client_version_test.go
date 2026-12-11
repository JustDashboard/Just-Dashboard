package dockerx

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/docker/docker/api"
)

// The library settles a client's API version on a request's first versioned
// call, under a lock, but Events and a filtered list read it before that call
// and outside the lock. The first requests on a fresh client, started
// together with nothing ordering them, then raced whichever of them settled
// it: each read is unordered with the other's write, whichever runs first, so
// under -race the unsettled client is reported every time (the race gate
// failed 0.9.3's stack tests on Events). Settled in api, before any request
// is handed the client, there is nothing left to race.
func TestTheFirstRequestsOnAFreshClientDoNotRaceItsVersion(t *testing.T) {
	engine := versionEngine(t, nil)
	c := New(engine.URL)
	t.Cleanup(func() { _ = c.Close() })
	firstRequestsTogether(t, c, engine)
}

// A socket proxy whose Engine is not up yet refuses the ping. The request
// goes at the library's own version, as the library sends one whose ping
// failed, and the version stays unsettled rather than being left to the
// library's settling: the requests after the Engine is up, started together,
// must not race it either, and go at the version it answers. A request handed
// a client while the ping was refused may still hold it when a later ping
// settles the version, so that client must not be the one the version is
// written to.
func TestAVersionPingTheEngineRefusesLeavesNoRaceBehind(t *testing.T) {
	var up atomic.Bool
	engine := versionEngine(t, func(w http.ResponseWriter, r *http.Request) bool {
		if up.Load() {
			return false
		}
		w.WriteHeader(http.StatusServiceUnavailable)
		return true
	})
	c := New(engine.URL)
	t.Cleanup(func() { _ = c.Close() })

	if _, err := c.ListContainersWithLabels(t.Context(), map[string]string{labelProject: "shop"}); err != nil {
		t.Fatalf("a request after a refused ping: %v", err)
	}
	if got, want := engine.versions(), []string{"/v" + api.DefaultVersion}; !slices.Equal(got, want) {
		t.Fatalf("after a refused ping the list went at %v, want the library's own %v", got, want)
	}
	held, err := c.api(t.Context())
	if err != nil {
		t.Fatalf("a client after a refused ping: %v", err)
	}
	up.Store(true)
	firstRequestsTogether(t, c, engine)
	if got := engine.versions()[1:]; len(got) != 2 || got[0] != "/v1.47" || got[1] != "/v1.47" {
		t.Fatalf("once the Engine answered, the lists went at %v, want its /v1.47", got)
	}
	if v := held.ClientVersion(); v != api.DefaultVersion {
		t.Fatalf("a client handed out after a refused ping went from %s to %s while held", api.DefaultVersion, v)
	}
}

// A daemon that takes the ping and says nothing holds a request only as long
// as the request's own deadline, and the next request asks again once the
// ping's bound has passed rather than waiting on it for ever. Requests that
// arrive while a ping is out wait on that one rather than sending their own,
// so the Engine is pinged twice: the ping it left unanswered and the one
// after it. (Counted, not watched: the Engine notices an abandoned ping's
// request ending a moment after the client has moved on.)
func TestAVersionPingTheEngineLeavesUnansweredIsAskedAgain(t *testing.T) {
	// The library sends a ping as a HEAD and, when that fails without a
	// connection failing, again as a GET; the HEADs are the pings sent.
	var pings atomic.Int32
	engine := versionEngine(t, func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method != http.MethodHead || pings.Add(1) > 1 {
			return false
		}
		<-r.Context().Done()
		return true
	})
	c := New(engine.URL)
	c.settleWithin = 300 * time.Millisecond
	t.Cleanup(func() { _ = c.Close() })
	labels := map[string]string{labelProject: "shop"}

	short, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	began := time.Now()
	if _, err := c.ListContainersWithLabels(short, labels); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a request whose deadline passed while the ping was out: err = %v", err)
	}
	if took := time.Since(began); took > time.Second {
		t.Fatalf("the request waited %s past its 50ms deadline", took)
	}

	var listed sync.WaitGroup
	for range 3 {
		listed.Add(1)
		go func() {
			defer listed.Done()
			if _, err := c.ListContainersWithLabels(t.Context(), labels); err != nil {
				t.Errorf("a request after the unanswered ping: %v", err)
			}
		}()
	}
	listed.Wait()
	if n := pings.Load(); n != 2 {
		t.Fatalf("the Engine was pinged %d times; the requests should have shared one after the unanswered one", n)
	}
}

// fakeVersionEngine is a fake Engine answering a ping with its version, a
// container list with nothing, and an event stream by holding it open. It
// remembers the version each list went at.
type fakeVersionEngine struct {
	*httptest.Server
	streamed atomic.Bool
	mu       sync.Mutex
	listedAt []string
}

func (e *fakeVersionEngine) versions() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return slices.Clone(e.listedAt)
}

// versionEngine starts a fakeVersionEngine; ping, when given, answers a ping
// first and returns whether it did.
func versionEngine(t *testing.T, ping func(http.ResponseWriter, *http.Request) bool) *fakeVersionEngine {
	t.Helper()
	e := &fakeVersionEngine{}
	e.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			if ping != nil && ping(w, r) {
				return
			}
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			e.mu.Lock()
			e.listedAt = append(e.listedAt, strings.TrimSuffix(r.URL.Path, "/containers/json"))
			e.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte("[]"))
		case strings.HasSuffix(r.URL.Path, "/events"):
			e.streamed.Store(true)
			w.Header().Set("Content-Type", "application/json")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(e.Close)
	return e
}

// firstRequestsTogether starts two filtered container lists and the event
// log at once, with nothing ordering them, and waits for all three.
func firstRequestsTogether(t *testing.T, c *Client, engine *fakeVersionEngine) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var listed sync.WaitGroup
	for _, project := range []string{"shop", "blog"} {
		listed.Add(1)
		go func() {
			defer listed.Done()
			if _, err := c.ListContainersWithLabels(ctx, map[string]string{labelProject: project}); err != nil {
				t.Errorf("list %s: %v", project, err)
			}
		}()
	}
	c.NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil))).Start(ctx)
	listed.Wait()

	deadline := time.Now().Add(10 * time.Second)
	for !engine.streamed.Load() {
		if time.Now().After(deadline) {
			t.Fatal("the event log never opened its stream")
		}
		time.Sleep(10 * time.Millisecond)
	}
}
