package dockerx

import (
	"testing"
	"time"
)

// A reader that joins is handed the feed's latest frames only while they are
// fresh for the feed's own pace: during a daemon's hang nothing new is
// published, and the pair from before it is not the figures now.
func TestFeedReplaysItsLatestOnlyWhileFresh(t *testing.T) {
	latest := []ContainerUpdate{{Kind: "containers"}, {Kind: "stats"}}
	for _, tc := range []struct {
		name  string
		age   time.Duration
		cycle time.Duration
		want  int
	}{
		{"a healthy two-second feed", time.Second, 2 * time.Second, 2},
		{"three two-second beats and more of silence", 7 * time.Second, 2 * time.Second, 0},
		{"a slow host's cycle stretches the window", 20 * time.Second, 8 * time.Second, 2},
		{"never past thirty seconds", 31 * time.Second, 20 * time.Second, 0},
		{"before a cycle is known, thirty seconds", 25 * time.Second, 0, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &containerFeed{
				cancel:   func() {},
				readers:  map[chan ContainerUpdate]struct{}{},
				latest:   latest,
				latestAt: time.Now().Add(-tc.age),
				cycle:    tc.cycle,
			}
			c := &Client{feed: f}
			ch, unsubscribe := c.SubscribeContainers()
			defer unsubscribe()
			if got := len(ch); got != tc.want {
				t.Fatalf("handed %d frames, want %d", got, tc.want)
			}
		})
	}
}

// The cycle is the time from one inventory to the next, read as they are
// published.
func TestFeedMeasuresItsCycleFromInventoryToInventory(t *testing.T) {
	f := &containerFeed{cancel: func() {}, readers: map[chan ContainerUpdate]struct{}{}}
	c := &Client{feed: f}
	c.publishContainers(f, ContainerUpdate{Kind: "containers"})
	c.publishContainers(f, ContainerUpdate{Kind: "stats"})
	if f.cycle != 0 {
		t.Fatalf("one inventory gave a cycle of %v", f.cycle)
	}
	time.Sleep(20 * time.Millisecond)
	c.publishContainers(f, ContainerUpdate{Kind: "containers"})
	if f.cycle < 20*time.Millisecond || f.cycle > time.Second {
		t.Fatalf("cycle = %v", f.cycle)
	}
	if time.Since(f.latestAt) > time.Second {
		t.Fatalf("latestAt = %v", f.latestAt)
	}
}
