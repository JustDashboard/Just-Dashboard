package netsec

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// countedReads stands in for Status: each read is numbered, and a read can be
// held open until the test lets it finish.
type countedReads struct {
	reads atomic.Int32
	hold  chan struct{}
}

func (c *countedReads) read(ctx context.Context) (*FirewallStatus, error) {
	n := c.reads.Add(1)
	if c.hold != nil {
		select {
		case <-c.hold:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return &FirewallStatus{Available: true, Raw: string(rune('0' + n))}, nil
}

// A page that polls is answered from one read for a few seconds, and the
// answer after the dashboard changes the firewall is a new read.
func TestRecentStatusReusesOneReadUntilTheFirewallChanges(t *testing.T) {
	reads := &countedReads{}
	s := New()
	s.status.read = reads.read
	ctx := context.Background()

	first, err := s.RecentStatus(ctx)
	if err != nil || first.Raw != "1" {
		t.Fatalf("first read = %+v, %v", first, err)
	}
	if again, _ := s.RecentStatus(ctx); again != first || reads.reads.Load() != 1 {
		t.Fatalf("a read a moment old was not reused: %d reads", reads.reads.Load())
	}
	s.firewallChanged()
	if after, _ := s.RecentStatus(ctx); after.Raw != "2" {
		t.Fatalf("after a change the answer is %q, want a new read", after.Raw)
	}

	// Past the TTL the kept read is old and is read again.
	s.status.mu.Lock()
	s.status.at = time.Now().Add(-statusCacheTTL - time.Second)
	s.status.mu.Unlock()
	if later, _ := s.RecentStatus(ctx); later.Raw != "3" {
		t.Fatalf("an old read was reused: %q", later.Raw)
	}
}

// waitForReads waits until the stand-in has been asked n times.
func waitForReads(t *testing.T, reads *countedReads, n int32) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for reads.reads.Load() < n {
		if time.Now().After(deadline) {
			t.Fatalf("read %d never started", n)
		}
		time.Sleep(time.Millisecond)
	}
}

// The read runs apart from the request that started it: closing that tab
// fails only its own wait, and the callers who ask meanwhile share the read.
func TestRecentStatusSharesOneReadPastAClosedTab(t *testing.T) {
	reads := &countedReads{hold: make(chan struct{})}
	s := New()
	s.status.read = reads.read

	tab, closeTab := context.WithCancel(context.Background())
	first := make(chan error, 1)
	go func() {
		_, err := s.RecentStatus(tab)
		first <- err
	}()
	waitForReads(t, reads, 1)
	closeTab()
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Fatalf("the closed tab's wait ended with %v", err)
	}

	var wg sync.WaitGroup
	results := make([]*FirewallStatus, 3)
	for i := range results {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i], _ = s.RecentStatus(context.Background())
		}(i)
	}
	close(reads.hold)
	wg.Wait()
	if n := reads.reads.Load(); n != 1 {
		t.Fatalf("four callers made %d reads, want one", n)
	}
	for _, got := range results {
		if got == nil || got.Raw != "1" {
			t.Fatalf("a caller got %+v, want the shared read", got)
		}
	}
}

// A read the dashboard's own change overtook answers the caller who asked
// before the change, and is not kept for anyone after it.
func TestRecentStatusDropsAReadAChangeOvertook(t *testing.T) {
	reads := &countedReads{hold: make(chan struct{})}
	s := New()
	s.status.read = reads.read

	before := make(chan *FirewallStatus, 1)
	go func() {
		got, _ := s.RecentStatus(context.Background())
		before <- got
	}()
	waitForReads(t, reads, 1)
	s.firewallChanged()
	close(reads.hold)
	if got := <-before; got == nil || got.Raw != "1" {
		t.Fatalf("the caller who asked before the change got %+v", got)
	}
	after, err := s.RecentStatus(context.Background())
	if err != nil || after.Raw != "2" {
		t.Fatalf("after the change the answer is %+v, %v; want a new read", after, err)
	}
}

// A read that fails is handed to the callers who asked and not kept.
func TestRecentStatusKeepsNoFailedRead(t *testing.T) {
	calls := 0
	s := New()
	s.status.read = func(context.Context) (*FirewallStatus, error) {
		calls++
		return nil, errors.New("firewall did not answer")
	}
	for range 2 {
		if _, err := s.RecentStatus(context.Background()); err == nil {
			t.Fatal("a failed read was answered as a status")
		}
	}
	if calls != 2 {
		t.Fatalf("a failed read was kept: %d reads for two calls", calls)
	}
}

// A kept read is as old as its start: one that took longer than the TTL is
// not handed to the next caller as fresh, and the change another module
// reports (FirewallChanged) drops the kept read as the module's own do.
func TestRecentStatusCountsAReadsAgeFromItsStart(t *testing.T) {
	reads := &countedReads{}
	s := New()
	slow := true
	s.status.read = func(ctx context.Context) (*FirewallStatus, error) {
		st, err := reads.read(ctx)
		if slow {
			s.status.mu.Lock()
			s.status.flight.started = time.Now().Add(-statusCacheTTL - time.Second)
			s.status.mu.Unlock()
		}
		return st, err
	}
	ctx := context.Background()
	if first, _ := s.RecentStatus(ctx); first.Raw != "1" {
		t.Fatalf("first read = %q", first.Raw)
	}
	slow = false
	if again, _ := s.RecentStatus(ctx); again.Raw != "2" {
		t.Fatalf("a read begun past the TTL was reused: %q", again.Raw)
	}
	if kept, _ := s.RecentStatus(ctx); kept.Raw != "2" {
		t.Fatalf("a fresh read was not reused: %q", kept.Raw)
	}
	s.FirewallChanged()
	if after, _ := s.RecentStatus(ctx); after.Raw != "3" {
		t.Fatalf("after another module's change the answer is %q, want a new read", after.Raw)
	}
}

func TestSharedStatusJoinsOnlyAnOngoingReadInTheSameGeneration(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reads := &countedReads{hold: make(chan struct{})}
		s := New()
		s.status.read = reads.read
		results := make(chan *FirewallStatus, 3)
		read := func() {
			st, _ := s.SharedStatus(t.Context())
			results <- st
		}
		go read()
		go read()
		synctest.Wait()
		if reads.reads.Load() != 1 {
			t.Fatal("overlapping reads did not share a status")
		}
		s.FirewallChanged()
		go read()
		synctest.Wait()
		if reads.reads.Load() != 2 {
			t.Fatal("request after a mutation joined an obsolete read")
		}
		close(reads.hold)
		got := map[string]int{}
		for range 3 {
			got[(<-results).Raw]++
		}
		if got["1"] != 2 || got["2"] != 1 {
			t.Fatalf("reads crossed a change: %v", got)
		}
		if cached, _ := s.RecentStatus(t.Context()); cached.Raw != "2" {
			t.Fatal("the polling cache lost the newer read")
		}
		if fresh, _ := s.SharedStatus(t.Context()); fresh.Raw != "3" {
			t.Fatal("the firewall page received a completed read")
		}
	})
}

func TestSharedStatusReleasesReadersAfterCollectorPanic(t *testing.T) {
	s := New()
	s.status.read = func(context.Context) (*FirewallStatus, error) { panic("host parser") }
	if got, err := s.SharedStatus(t.Context()); err == nil || got != nil {
		t.Fatalf("collector fault returned %+v, %v", got, err)
	}
	reads := &countedReads{}
	s.status.read = reads.read
	if next, err := s.RecentStatus(t.Context()); err != nil || next == nil || next.Raw != "1" {
		t.Fatalf("read after fault returned %+v, %v", next, err)
	}
}
