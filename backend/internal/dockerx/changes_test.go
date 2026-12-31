package dockerx

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestChangesMoveOnEveryEventAndEveryConnection(t *testing.T) {
	var none *EventLog
	if _, following := none.Changes(); following {
		t.Fatal("no log follows nothing")
	}
	e := (&Client{}).NewEventLog(nil)
	start, following := e.Changes()
	if following {
		t.Fatal("a log that never connected says it follows")
	}
	e.setRunning(true)
	connected, following := e.Changes()
	if connected == start {
		t.Fatal("connecting did not count as a change")
	}
	if following {
		t.Fatal("a stream connected this moment is relied on")
	}
	e.changes.since = time.Now().Add(-changesSettle)
	if _, following = e.Changes(); !following {
		t.Fatal("a settled stream is not relied on")
	}
	last := connected
	for _, ev := range []Event{
		{Type: "container", Action: "start", ID: "a"},
		{Type: "network", Action: "connect", Container: "a"},
		{Type: "volume", Action: "destroy"},
	} {
		e.record(ev)
		now, _ := e.Changes()
		if now == last {
			t.Fatalf("%s %s did not count as a change", ev.Type, ev.Action)
		}
		last = now
	}
	e.setRunning(false)
	if now, following := e.Changes(); now == last || following {
		t.Fatalf("the stream ending: count moved %v, following %v", now != last, following)
	}
}

// A recorder samples all day: it is handed the containers, and measures their
// writable layers alone, on an interval of its own.
func TestARecordersSampleListsNothingAndMeasuresNoVolumes(t *testing.T) {
	var measured, sampled int
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/system/df"):
			if got := r.URL.Query()["type"]; len(got) != 1 || got[0] != "container" {
				t.Errorf("measured %q, want the containers alone", got)
			}
			measured++
			_, _ = fmt.Fprintf(w, `{"Containers":[{"Id":"db","SizeRw":%d}]}`, measured*100)
		case strings.HasSuffix(r.URL.Path, "/containers/db/stats"):
			sampled++
			_, _ = fmt.Fprintf(w, `{"read":%q,"memory_stats":{"usage":50,"limit":1000}}`, time.Now().UTC().Format(time.RFC3339Nano))
		case strings.HasSuffix(r.URL.Path, "/info"):
			_, _ = w.Write([]byte(`{"MemTotal":1000,"NCPU":2}`))
		default:
			t.Errorf("unexpected daemon request: %s", r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	s := c.NewStatsSampler().WithSizesEvery(5 * time.Minute).Listing(func(context.Context) ([]Container, error) {
		return []Container{{ID: "db", State: "running", Inspected: true, MemoryLimit: 100}, {ID: "old", State: "exited"}}, nil
	})
	for range 3 {
		stats, err := s.SampleAll(cacheTestContext(t))
		if err != nil || len(stats) != 1 || stats[0].SizeRw != 100 || !stats[0].MemLimited || stats[0].MemPercent != 50 {
			t.Fatalf("sample %+v, %v", stats, err)
		}
	}
	if measured != 1 || sampled != 3 {
		t.Fatalf("%d measurements and %d samples, want 1 and 3", measured, sampled)
	}
	s.sizesAt = time.Now().Add(-5 * time.Minute)
	if stats, err := s.SampleAll(cacheTestContext(t)); err != nil || len(stats) != 1 || stats[0].SizeRw != 200 {
		t.Fatalf("five minutes later: %+v, %v", stats, err)
	}
}
