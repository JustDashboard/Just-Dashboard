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

// The event stream once shared the Engine client every request uses. Events
// reads the client's API version before its own request and outside the lock
// a request takes to settle it, so a stream opened after another goroutine had
// settled it, with nothing ordering the two, read the field that goroutine
// wrote: the race gate failed 0.9.3's stack tests on it. Nothing here orders
// the list's settling before the stream's read but the sleep, which the race
// detector does not count, so under -race the shared client is reported.
func TestTheEventStreamSettlesAVersionOfItsOwn(t *testing.T) {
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
	listed.Add(1)
	go func() {
		defer listed.Done()
		if _, err := c.ListContainers(ctx, true); err != nil {
			t.Errorf("list: %v", err)
		}
	}()
	time.Sleep(200 * time.Millisecond)

	c.NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil))).Start(ctx)
	deadline := time.Now().Add(5 * time.Second)
	for !streamed.Load() {
		if time.Now().After(deadline) {
			t.Fatal("the event log never opened its stream")
		}
		time.Sleep(10 * time.Millisecond)
	}
	listed.Wait()
}
