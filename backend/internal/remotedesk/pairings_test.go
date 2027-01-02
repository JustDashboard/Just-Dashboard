package remotedesk

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// hangingBridge lists its hosts only once hold is closed, and counts how
// often it was asked: a bridge that is up and does not answer.
type hangingBridge struct {
	srv   *httptest.Server
	asked atomic.Int32
	hold  chan struct{}
}

func newHangingBridge(t *testing.T) *hangingBridge {
	b := &hangingBridge{hold: make(chan struct{})}
	b.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != BridgePrefix+"/api/hosts" {
			http.NotFound(w, r)
			return
		}
		b.asked.Add(1)
		select {
		case <-b.hold:
		case <-r.Context().Done():
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"hosts": []map[string]any{{"host_id": 41, "paired": "Paired"}}})
	}))
	t.Cleanup(func() {
		select {
		case <-b.hold:
		default:
			close(b.hold)
		}
		b.srv.Close()
	})
	return b
}

// A bridge that is up and does not answer costs one read its wait, not
// every read: the reads at the same moment share the one question, and the
// reads after it leave the bridge alone for a while and say not paired.
func TestABridgeThatHangsCostsOneReadNotEveryPoll(t *testing.T) {
	held := pairingsWait
	pairingsWait = 300 * time.Millisecond
	t.Cleanup(func() { pairingsWait = held })
	b := newHangingBridge(t)
	s := newTestService(t, &fakeEngine{status: EngineStatus{State: EngineRunning}})
	s.bridge = &fakeEngine{status: EngineStatus{State: EngineRunning, Address: strings.TrimPrefix(b.srv.URL, "http://")}}
	// The computer's own port refuses at once, so the reads time the bridge.
	var d net.Dialer
	s.dial = func(ctx context.Context, network, address string) (net.Conn, error) {
		if strings.HasPrefix(address, "192.0.2.") {
			return nil, errors.New("connection refused")
		}
		return d.DialContext(ctx, network, address)
	}
	ctx := t.Context()
	c, _ := s.Add(ctx, ComputerInput{Name: "studio-mac", OS: OSMac, Host: "192.0.2.10"})
	if err := s.store.setStreamHost(ctx, c.ID, 41); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if v := pairedInOverview(t, s, c.ID); v.StreamPaired {
				t.Errorf("paired through a bridge that did not answer: %+v", v)
			}
		}()
	}
	wg.Wait()
	if n := b.asked.Load(); n != 1 {
		t.Fatalf("six reads at once asked the bridge %d times", n)
	}
	started := time.Now()
	for range 3 {
		if _, err := s.View(ctx, c.ID); err != nil {
			t.Fatal(err)
		}
	}
	if took, n := time.Since(started), b.asked.Load(); n != 1 || took > 250*time.Millisecond {
		t.Fatalf("reads after the bridge hung asked it again (%d) or waited %s", n, took)
	}
	// Once the bridge answers, and the quiet is over, it is read again.
	close(b.hold)
	s.pairings.invalidate()
	if v := pairedInOverview(t, s, c.ID); !v.StreamPaired || b.asked.Load() != 2 {
		t.Fatalf("after the bridge came back: %+v, asked %d", v, b.asked.Load())
	}
}

// A computer removed while a stream is open keeps its host on the bridge
// until the stream ends, since taking it would end the stream; one removed
// while the bridge is stopped has it taken when the bridge answers again.
func TestAForgottenHostWaitsForTheStreamAndForTheBridge(t *testing.T) {
	b := newFakeBridge(t)
	s := newStreamService(t, b)
	ctx := t.Context()
	hosted := func() bool {
		b.mu.Lock()
		defer b.mu.Unlock()
		_, ok := b.hosts[41]
		return ok
	}
	eventually := func(what string, ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for !ok() {
			if time.Now().After(deadline) {
				t.Fatal(what)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	pair := func(id string) {
		t.Helper()
		if _, err := s.Pair(ctx, id); err != nil {
			t.Fatal(err)
		}
		b.accepts <- true
		eventually("never paired", func() bool { v, _ := s.Stream(ctx, id); return v.Paired })
	}

	c, _ := s.Add(ctx, ComputerInput{Name: "studio-mac", OS: OSMac, Host: "192.0.2.10"})
	pair(c.ID)
	s.StreamOpened()
	if err := s.Delete(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	if !hosted() {
		t.Fatal("the host was taken from under an open stream")
	}
	s.StreamClosed()
	eventually("the host stayed after the stream ended", func() bool { return !hosted() })

	c, _ = s.Add(ctx, ComputerInput{Name: "studio-mac", OS: OSMac, Host: "192.0.2.10"})
	pair(c.ID)
	running := s.bridge
	s.bridge = &fakeEngine{status: EngineStatus{State: EngineStopped}}
	if err := s.Delete(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	s.bridge = running
	if !hosted() {
		t.Fatal("a stopped bridge was asked")
	}
	other, _ := s.Add(ctx, ComputerInput{Name: "office-pc", OS: "windows", Host: "192.0.2.10"})
	if err := s.store.setStreamHost(ctx, other.ID, 7); err != nil {
		t.Fatal(err)
	}
	pairedInOverview(t, s, other.ID)
	eventually("the host stayed once the bridge answered", func() bool { return !hosted() })
	eventually("the host was still to forget once taken", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return len(s.forgotten) == 0
	})
}

// A host the dashboard forgot is not taken once a computer names it again:
// a bridge installed again numbers its hosts from the start.
func TestAForgottenHostThatAComputerNamesAgainIsKept(t *testing.T) {
	b := newFakeBridge(t)
	s := newStreamService(t, b)
	ctx := t.Context()
	b.mu.Lock()
	b.hosts[41] = true
	b.mu.Unlock()
	c, _ := s.Add(ctx, ComputerInput{Name: "office-pc", OS: "windows", Host: "192.0.2.10"})
	if err := s.store.setStreamHost(ctx, c.ID, 41); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.forgotten[41] = true
	s.mu.Unlock()
	s.flushForgotten(ctx)
	b.mu.Lock()
	_, kept := b.hosts[41]
	b.mu.Unlock()
	s.mu.Lock()
	left := len(s.forgotten)
	s.mu.Unlock()
	if !kept || left != 0 {
		t.Fatalf("kept %v, still to forget %d", kept, left)
	}
}

// A device's host name is the weakest of its names: the tailnet numbers
// MagicDNS names apart, not host names. A computer named by a MagicDNS name
// is that device even when another device has it as its host name, and a
// host name two devices share names neither.
func TestAPeerIsMatchedByItsSurestName(t *testing.T) {
	peers := []Peer{
		{ID: "n1", Name: "desktop", DNSName: "desktop-1.example.ts.net.", Address: "100.64.0.1"},
		{ID: "n2", Name: "desktop", DNSName: "desktop.example.ts.net.", Address: "100.64.0.2"},
		{ID: "n3", Name: "Den", DNSName: "den-pc.example.ts.net.", Address: "100.64.0.3"},
		{ID: "n4", Name: "lab", Address: "100.64.0.4"},
		{ID: "n5", Name: "lab", Address: "100.64.0.5"},
	}
	cases := map[string]string{
		"desktop":                     "n2",
		"DESKTOP-1":                   "n1",
		"desktop-1.example.ts.net.":   "n1",
		"Desktop.Example.TS.net":      "n2",
		"100.64.0.3":                  "n3",
		"den":                         "n3",
		"den-pc.":                     "n3",
		"lab":                         "",
		"100.64.0.5":                  "n5",
		"example":                     "",
		"desktop.example.ts.net.evil": "",
	}
	for host, want := range cases {
		got := matchPeer(Computer{Host: host}, peers)
		if (got == nil) != (want == "") || (got != nil && got.ID != want) {
			t.Errorf("matchPeer(%q) = %+v, want %q", host, got, want)
		}
	}
	if got := matchPeer(Computer{Host: "desktop", PeerID: "n1"}, peers); got == nil || got.ID != "n1" {
		t.Errorf("the device a computer was added from did not win: %+v", got)
	}
}

// A read of the bridge under way when this dashboard changed its hosts
// answered from before the change: it is not kept, so the next read asks
// again and a computer paired a moment ago reads as paired.
func TestAReadFromBeforeAPairingChangeIsNotKept(t *testing.T) {
	var asked atomic.Int32
	var paired atomic.Bool
	first := make(chan struct{})
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The answer is as the bridge stood when asked.
		state := "NotPaired"
		if paired.Load() {
			state = "Paired"
		}
		if asked.Add(1) == 1 {
			close(first)
			<-release
		}
		json.NewEncoder(w).Encode(map[string]any{"hosts": []map[string]any{{"host_id": 41, "paired": state}}})
	}))
	t.Cleanup(srv.Close)
	s := newTestService(t, &fakeEngine{status: EngineStatus{State: EngineRunning}})
	bridge := EngineStatus{State: EngineRunning, Address: strings.TrimPrefix(srv.URL, "http://")}
	computers := []Computer{{ID: strings.Repeat("0a", 16), StreamHostID: 41}}
	done := make(chan map[int]bool)
	go func() { done <- s.streamPairings(t.Context(), bridge, computers) }()
	<-first
	// The pairing finishes while the read is on its way back.
	paired.Store(true)
	s.pairings.invalidate()
	close(release)
	if before := <-done; before[41] {
		t.Fatalf("the read from before the change said paired: %v", before)
	}
	if after := s.streamPairings(t.Context(), bridge, computers); !after[41] || asked.Load() != 2 {
		t.Fatalf("after the change: %v, asked %d", after, asked.Load())
	}
	if again := s.streamPairings(t.Context(), bridge, computers); !again[41] || asked.Load() != 2 {
		t.Fatalf("a fresh answer was not kept: %v, asked %d", again, asked.Load())
	}
}

// ownedBridge is the dashboard's own bridge, as the container is: every
// host on it is the dashboard's.
type ownedBridge struct{ fakeEngine }

func (ownedBridge) ownsHosts() bool { return true }

func hostsOn(b *fakeBridge) map[int]bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := map[int]bool{}
	for id := range b.hosts {
		out[id] = true
	}
	return out
}

// A host left on the dashboard's own bridge by a removal the dashboard did
// not live to finish is named by no computer, and is taken at the first
// read after start; one a computer names is kept, and the check is not made
// again for a while.
func TestTheOwnBridgeLosesTheHostsNoComputerNames(t *testing.T) {
	b := newFakeBridge(t)
	s := newStreamService(t, b)
	s.bridge = &ownedBridge{fakeEngine{status: EngineStatus{State: EngineRunning, Address: b.address()}}}
	clock := time.Date(2026, 12, 12, 9, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	s.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	ctx := t.Context()
	c, _ := s.Add(ctx, ComputerInput{Name: "office-pc", OS: "windows", Host: "192.0.2.10"})
	if err := s.store.setStreamHost(ctx, c.ID, 52); err != nil {
		t.Fatal(err)
	}
	b.mu.Lock()
	b.hosts[41], b.hosts[52] = true, true
	b.mu.Unlock()

	if v := pairedInOverview(t, s, c.ID); !v.StreamPaired {
		t.Fatalf("not paired: %+v", v)
	}
	eventually(t, "the host no computer names stayed", func() bool { return !hostsOn(b)[41] })
	if !hostsOn(b)[52] {
		t.Fatal("the computer's own host was taken")
	}
	eventually(t, "the tidy-up never finished", func() bool { return !s.tidying.Load() })

	// Checked again only once bridgeSweepEvery has passed.
	b.mu.Lock()
	b.hosts[63] = true
	b.mu.Unlock()
	s.pairings.invalidate()
	pairedInOverview(t, s, c.ID)
	eventually(t, "the tidy-up never finished", func() bool { return !s.tidying.Load() })
	if !hostsOn(b)[63] {
		t.Fatal("checked again before bridgeSweepEvery")
	}
	mu.Lock()
	clock = clock.Add(bridgeSweepEvery)
	mu.Unlock()
	s.pairings.invalidate()
	pairedInOverview(t, s, c.ID)
	eventually(t, "the host stayed past bridgeSweepEvery", func() bool { return !hostsOn(b)[63] })
	// The bridge drops the host before the sweep records its time. Wait before advancing the clock.
	eventually(t, "the tidy-up never finished", func() bool { return !s.tidying.Load() })

	// Nothing is taken while a stream is open.
	b.mu.Lock()
	b.hosts[74] = true
	b.mu.Unlock()
	mu.Lock()
	clock = clock.Add(bridgeSweepEvery)
	mu.Unlock()
	s.StreamOpened()
	s.flushForgotten(ctx)
	if !hostsOn(b)[74] {
		t.Fatal("a host was taken while a stream was open")
	}
	s.StreamClosed()
	eventually(t, "the host stayed after the stream ended", func() bool { return !hostsOn(b)[74] })
}

// With no computer paired, nothing reads the bridge for the overview, yet the
// dashboard's own bridge is still checked: the last paired computer removed
// while the bridge was down, before a restart, left a host there.
func TestTheOwnBridgeIsTidiedWithNoComputerPaired(t *testing.T) {
	b := newFakeBridge(t)
	s := newStreamService(t, b)
	s.bridge = &ownedBridge{fakeEngine{status: EngineStatus{State: EngineRunning, Address: b.address()}}}
	ctx := t.Context()
	if _, err := s.Add(ctx, ComputerInput{Name: "office-pc", OS: "windows", Host: "192.0.2.10"}); err != nil {
		t.Fatal(err)
	}
	b.mu.Lock()
	b.hosts[41] = true
	b.mu.Unlock()
	if _, err := s.Overview(ctx); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the host no computer names stayed", func() bool { return !hostsOn(b)[41] })
	eventually(t, "the tidy-up never finished", func() bool { return !s.tidying.Load() })
}

// A bridge JD_REMOTE_DESKTOP_BRIDGE names may carry computers the operator
// paired there themselves: only the hosts this dashboard forgot are taken.
func TestABridgeElsewhereKeepsTheHostsTheDashboardDidNotMake(t *testing.T) {
	b := newFakeBridge(t)
	s := newStreamService(t, b)
	ctx := t.Context()
	c, _ := s.Add(ctx, ComputerInput{Name: "office-pc", OS: "windows", Host: "192.0.2.10"})
	if err := s.store.setStreamHost(ctx, c.ID, 52); err != nil {
		t.Fatal(err)
	}
	b.mu.Lock()
	b.hosts[41], b.hosts[52], b.hosts[63] = true, true, true
	b.mu.Unlock()
	s.mu.Lock()
	s.forgotten[63] = true
	s.mu.Unlock()
	pairedInOverview(t, s, c.ID)
	eventually(t, "the forgotten host stayed", func() bool { return !hostsOn(b)[63] })
	s.flushForgotten(ctx)
	if on := hostsOn(b); !on[41] || !on[52] {
		t.Fatalf("hosts the dashboard did not make were taken: %v", on)
	}
	// The real bridge elsewhere is never the dashboard's own.
	remote, err := NewRemoteBridge("100.64.0.20:8080")
	if err != nil {
		t.Fatal(err)
	}
	if owner, ok := remote.(hostOwner); ok && owner.ownsHosts() {
		t.Fatal("a bridge elsewhere was taken for the dashboard's own")
	}
	if own := NewDockerStreamBridge("unix:///nonexistent.sock", nil).(hostOwner); !own.ownsHosts() {
		t.Fatal("the dashboard's container is not its own bridge")
	}
	if guacd := newDockerEngine("unix:///nonexistent.sock", guacdSpec).(hostOwner); guacd.ownsHosts() {
		t.Fatal("guacd was taken for a bridge")
	}
}

// A host the bridge has just added, and the dashboard has not yet saved as
// the computer's, is named by no computer for that moment: a tidy-up then
// leaves the bridge alone.
func TestAHostBeingAddedIsNotTakenBeforeItIsSaved(t *testing.T) {
	b := newFakeBridge(t)
	held := make(chan struct{})
	var release sync.Once
	b.addHeld = held
	// A failing check leaves the add waiting, and the server's Close on it.
	t.Cleanup(func() { release.Do(func() { close(held) }) })
	s := newStreamService(t, b)
	s.bridge = &ownedBridge{fakeEngine{status: EngineStatus{State: EngineRunning, Address: b.address()}}}
	ctx := t.Context()
	c, _ := s.Add(ctx, ComputerInput{Name: "studio-mac", OS: OSMac, Host: "192.0.2.10"})
	paired := make(chan error, 1)
	go func() {
		_, err := s.Pair(ctx, c.ID)
		paired <- err
	}()
	eventually(t, "the bridge never added the host", func() bool { return hostsOn(b)[41] })
	s.flushForgotten(ctx)
	if !hostsOn(b)[41] {
		t.Fatal("the host being added was taken before it was saved")
	}
	release.Do(func() { close(held) })
	b.accepts <- true
	if err := <-paired; err != nil {
		t.Fatal(err)
	}
	s.flushForgotten(ctx)
	if !hostsOn(b)[41] {
		t.Fatal("the saved host was taken")
	}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal(what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
