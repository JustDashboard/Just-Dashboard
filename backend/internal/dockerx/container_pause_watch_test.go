package dockerx

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/docker/docker/api/types/events"
)

func TestBackupPauseHistoryRequiresOverlappingWindows(t *testing.T) {
	id, other := strings.Repeat("a", 64), strings.Repeat("b", 64)
	for _, last := range []string{"continuous", "gap", "manual", "foreign actor", "bad response"} {
		t.Run(last, func(t *testing.T) {
			at := time.Now().Add(-time.Minute)
			var call atomic.Int32
			c := cacheTestClient(t, func(w http.ResponseWriter, req *http.Request) {
				if !strings.HasSuffix(req.URL.Path, "/events") || req.URL.Query().Get("filters") != "" {
					t.Errorf("wanted global events: %s", req.URL)
				}
				n := call.Add(1)
				emit := func(offset int, actor, action string) {
					msg := events.Message{Type: "container", Action: events.Action(action), TimeNano: at.UnixNano() + int64(offset)}
					msg.Actor.ID = actor
					if err := json.NewEncoder(w).Encode(msg); err != nil {
						t.Error(err)
					}
				}
				if n == 1 {
					emit(0, id, "pause")
					for i := 1; i <= 255; i++ {
						emit(i, other, "exec_die")
					}
					return
				}
				if last == "gap" {
					emit(255, id, "exec_die")
				} else {
					emit(255, other, "exec_die")
				}
				if last == "manual" {
					emit(256, id, "unpause")
					emit(257, id, "pause")
				}
				if last == "foreign actor" {
					emit(256, other, "unpause")
				}
				if last == "bad response" {
					fmt.Fprint(w, "{")
				}
			})
			w := c.WatchPause(id, at)
			w.Close()
			if err := w.advance(t.Context()); err != nil {
				t.Fatal(err)
			}
			if w.mark.at != at.UnixNano()+255 {
				t.Fatal("lost latest checkpoint")
			}
			same, err := w.Unchanged(t.Context())
			if same != (last == "continuous" || last == "foreign actor") || (err != nil) != (last == "gap" || last == "bad response") {
				t.Fatalf("same=%t, err=%v", same, err)
			}
		})
	}
}

func TestBackupPauseWatchStopsOnClose(t *testing.T) {
	c := cacheTestClient(t, func(http.ResponseWriter, *http.Request) { t.Error("unexpected read") })
	w := c.WatchPause("writer", time.Now())
	w.Close()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if same, err := w.Unchanged(ctx); same || err == nil {
		t.Fatalf("cancelled read: %v %v", same, err)
	}
}

func TestBackupPauseWatchKeepsUpWithHealthChecks(t *testing.T) {
	id := strings.Repeat("a", 64)
	at := time.Now().Add(-time.Minute)
	var calls atomic.Int32
	advanced := make(chan struct{})
	c := cacheTestClient(t, func(w http.ResponseWriter, req *http.Request) {
		call := calls.Add(1)
		if call == 1 {
			fmt.Fprintf(w, `{"Type":"container","Action":"pause","Actor":{"ID":%q},"timeNano":%d}`, id, at.UnixNano())
		}
		// By the second window, only the unrelated health check remains.
		fmt.Fprintf(w, `{"Type":"container","Action":"exec_die","Actor":{"ID":"other"},"timeNano":%d}`, at.UnixNano()+1)
		if call == 2 {
			close(advanced)
		}
	})
	watch := c.watchPause(id, at, 10*time.Millisecond)
	defer watch.Close()
	select {
	case <-advanced:
	case <-time.After(5 * time.Second):
		t.Fatal("the sampler missed the first two windows")
	}
	if original, err := watch.Unchanged(t.Context()); err != nil || !original {
		t.Fatalf("lost a continuous pause: %v %v", original, err)
	}
}
