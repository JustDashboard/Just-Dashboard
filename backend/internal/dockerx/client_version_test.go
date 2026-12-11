package dockerx

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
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
	var streamed atomic.Bool
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte("[]"))
		case strings.HasSuffix(r.URL.Path, "/events"):
			streamed.Store(true)
			w.Header().Set("Content-Type", "application/json")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(engine.Close)

	c := New(engine.URL)
	t.Cleanup(func() { _ = c.Close() })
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
	for !streamed.Load() {
		if time.Now().After(deadline) {
			t.Fatal("the event log never opened its stream")
		}
		time.Sleep(10 * time.Millisecond)
	}
}
