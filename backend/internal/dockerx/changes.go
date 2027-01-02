package dockerx

import (
	"context"
	"sync"
	"time"
)

// changeCount is the event log's answer to "has anything happened since I last
// looked", for work that repeats on a timer.
//
// Asking the Engine is dear: with Docker's containerd image store one listing
// makes dockerd walk every container's image manifests, about half a second of
// processor time on a server of twenty-five containers, so a loop that lists
// every few seconds is the busiest thing on a server where nothing happens.
// The stream already says when something does.
type changeCount struct {
	mu         sync.Mutex
	count      uint64
	following  bool
	reliableAt time.Time
}

const (
	// The daemon answers the request a moment before subscribing it.
	changesSettle = 2 * time.Second
	// A network or pause event can precede the corresponding change in
	// Docker's container listing. Allow it to settle before trusting a pass.
	changedListingSettle = time.Second
)

// connected records the stream connecting or ending. Both count as a change,
// because what happened while it was away was not heard.
func (c *changeCount) connected(v bool, now time.Time) {
	c.mu.Lock()
	c.count++
	c.following, c.reliableAt = v, now.Add(changesSettle)
	c.mu.Unlock()
}

func (c *changeCount) moved(ev Event) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.count++
	if ev.Type == "network" || ev.Type == "container" && (ev.Action == "pause" || ev.Action == "unpause") {
		// Start at receipt so a different daemon clock cannot cut the wait
		// short. A change during startup must preserve the subscription wait.
		if ready := time.Now().Add(changedListingSettle); ready.After(c.reliableAt) {
			c.reliableAt = ready
		}
	}
}

func (c *changeCount) read(now time.Time) (uint64, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.count, c.following && !now.Before(c.reliableAt)
}

// Changes is a number that moves on every event the log keeps, a network's
// joins included, and whenever the stream connects or ends. Only compare
// counts from before two passes when following is true for both. It is false
// while disconnected or while the subscription or Docker's listing settles.
// Reading before the pass catches events that arrive during it on the next one.
func (e *EventLog) Changes() (count uint64, following bool) {
	if e == nil {
		return 0, false
	}
	return e.changes.read(time.Now())
}

// ListVolumesUnmeasured is ListVolumes without the sizes, for a reader of
// names and labels: a size is a walk of every volume on the disk, once a
// minute for as long as anybody asks.
func (c *Client) ListVolumesUnmeasured(ctx context.Context) ([]Volume, error) {
	return c.listVolumes(ctx, false)
}
