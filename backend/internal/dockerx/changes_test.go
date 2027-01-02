package dockerx

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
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
	e.changes.reliableAt = time.Now()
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

func TestChangesWaitForTheListingAfterNetworkAndPauseEvents(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		log := (&Client{}).NewEventLog(nil)
		log.setRunning(true)
		log.record(Event{Type: "network", Action: "connect"})
		time.Sleep(time.Second)
		if _, reliable := log.Changes(); reliable {
			t.Fatal("an early network event shortened the subscription wait")
		}
		time.Sleep(changesSettle - time.Second)
		for _, ev := range []Event{
			{Type: "network", Action: "connect"},
			{Type: "network", Action: "disconnect"},
			{Type: "container", Action: "pause"},
			{Type: "container", Action: "unpause"},
		} {
			log.record(ev)
			count, reliable := log.Changes()
			if reliable {
				t.Errorf("a listing taken immediately after %s was trusted", ev.Action)
			}
			time.Sleep(time.Second - time.Millisecond)
			if _, reliable := log.Changes(); reliable {
				t.Errorf("a listing taken less than a second after %s was trusted", ev.Action)
			}
			time.Sleep(time.Millisecond)
			if after, reliable := log.Changes(); !reliable || after != count {
				t.Errorf("after %s settled, count %d (was %d), reliable %v", ev.Action, after, count, reliable)
			}
		}
		log.record(Event{Type: "container", Action: "start"})
		if _, reliable := log.Changes(); !reliable {
			t.Fatal("an ordinary container event forced an extra listing")
		}
	})
}

// A recorder samples all day: it is handed the containers, and measures their
// writable layers alone, on an interval of its own.
func TestARecordersSampleListsNothingAndMeasuresNoVolumes(t *testing.T) {
	var measured, sampled atomic.Int64
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/system/df"):
			if got := r.URL.Query()["type"]; len(got) != 1 || got[0] != "container" {
				t.Errorf("measured %q, want the containers alone", got)
			}
			_, _ = fmt.Fprintf(w, `{"Containers":[{"Id":"db","SizeRw":%d}]}`, measured.Add(1)*100)
		case strings.HasSuffix(r.URL.Path, "/containers/db/stats"):
			sampled.Add(1)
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
	if measured.Load() != 1 || sampled.Load() != 3 {
		t.Fatalf("%d measurements and %d samples, want 1 and 3", measured.Load(), sampled.Load())
	}
	s.mu.Lock()
	s.sizesDue = time.Now()
	s.mu.Unlock()
	wantSize(t, s, 200)
	if measured.Load() != 2 {
		t.Fatalf("five minutes later %d measurements", measured.Load())
	}
}

// wantSize samples until the one container has size, which the reading begun
// by an earlier sample brings.
func wantSize(t *testing.T, s *StatsSampler, size int64) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		stats, err := s.SampleAll(cacheTestContext(t))
		if err != nil || len(stats) != 1 {
			t.Fatalf("%+v, %v", stats, err)
		}
		if stats[0].SizeRw == size {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("its size is still %d, want %d", stats[0].SizeRw, size)
		}
	}
}

// Measuring the writable layers of a large, slow disk takes minutes. A sample
// carries the time it was begun at, and the next sample cannot start until
// this one is handed over.
func TestARecordersSampleDoesNotWaitForTheSizes(t *testing.T) {
	var measured atomic.Int64
	begun, slow := make(chan struct{}), make(chan struct{})
	release := sync.OnceFunc(func() { close(slow) })
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/system/df"):
			switch measured.Add(1) {
			case 1:
				_, _ = w.Write([]byte(`{"Containers":[{"Id":"db","SizeRw":100}]}`))
			case 2:
				close(begun)
				<-slow
				_, _ = w.Write([]byte(`{"Containers":[{"Id":"db","SizeRw":200}]}`))
			case 3, 4:
				w.WriteHeader(http.StatusInternalServerError)
			default:
				_, _ = w.Write([]byte(`{"Containers":[{"Id":"db","SizeRw":300}]}`))
			}
		case strings.HasSuffix(r.URL.Path, "/containers/db/stats"):
			_, _ = fmt.Fprintf(w, `{"read":%q,"memory_stats":{"usage":50,"limit":1000}}`, time.Now().UTC().Format(time.RFC3339Nano))
		default:
			_, _ = w.Write([]byte(`{"MemTotal":1000,"NCPU":2}`))
		}
	})
	t.Cleanup(release)
	s := c.NewStatsSampler().WithSizesEvery(5 * time.Minute).Listing(func(context.Context) ([]Container, error) {
		return []Container{{ID: "db", State: "running", Inspected: true, MemoryLimit: 100}}, nil
	})
	due := func() {
		s.mu.Lock()
		s.sizesDue = time.Now()
		s.mu.Unlock()
	}
	wantSize(t, s, 100)
	due()
	for range 3 {
		sampled := make(chan int64, 1)
		go func() {
			stats, err := s.SampleAll(cacheTestContext(t))
			if err != nil || len(stats) != 1 {
				t.Errorf("%+v, %v", stats, err)
				sampled <- 0
				return
			}
			sampled <- stats[0].SizeRw
		}()
		select {
		case size := <-sampled:
			if size != 100 {
				t.Fatalf("while the sizes are measured the last is %d", size)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("a sample waits for the sizes")
		}
		awaitCacheSignal(t, begun)
	}
	s.mu.Lock()
	s.sizesUntil = time.Now()
	s.mu.Unlock()
	if stats, err := s.SampleAll(cacheTestContext(t)); err != nil || len(stats) != 1 || stats[0].SizeRw != 0 {
		t.Fatalf("expired sizes during a slow refresh: %+v, %v", stats, err)
	}
	if n := measured.Load(); n != 2 {
		t.Fatalf("samples began %d measurements beside the first", n-1)
	}
	release()
	wantSize(t, s, 200)

	// Failed retries may change when to try again, never how long the
	// previous reading can stand. Move the deadlines instead of sleeping.
	s.mu.Lock()
	expires, next := s.sizesUntil, s.sizesDue
	s.mu.Unlock()
	if expires.Sub(next) != s.sizesEvery {
		t.Errorf("last reading good for %v after the next is due, want %v", expires.Sub(next), s.sizesEvery)
	}
	for range 2 {
		due()
		wantSize(t, s, 200)
		s.mu.Lock()
		out := s.sizesOut
		s.mu.Unlock()
		if out != nil {
			awaitCacheSignal(t, out)
		}
		s.mu.Lock()
		until := s.sizesUntil
		s.mu.Unlock()
		if !until.Equal(expires) {
			t.Fatal("a failed retry extended the old reading")
		}
	}
	s.mu.Lock()
	s.sizesUntil = time.Now()
	s.mu.Unlock()
	for range 3 {
		stats, err := s.SampleAll(cacheTestContext(t))
		if err != nil || len(stats) != 1 || stats[0].SizeRw != 0 {
			t.Fatalf("expired sizes after repeated failures: %+v, %v", stats, err)
		}
	}
	if n := measured.Load(); n != 4 {
		t.Fatalf("a measurement that failed was made %d times, want two attempts", n-2)
	}
	due()
	wantSize(t, s, 300)
}
