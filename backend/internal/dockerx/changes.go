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
	mu        sync.Mutex
	count     uint64
	following bool
	since     time.Time
}

// changesSettle is how long after the stream connects it is relied on: the
// daemon answers the request a moment before it has subscribed it.
const changesSettle = 2 * time.Second

// connected records the stream connecting or ending. Both count as a change,
// because what happened while it was away was not heard.
func (c *changeCount) connected(v bool, now time.Time) {
	c.mu.Lock()
	c.count++
	c.following, c.since = v, now
	c.mu.Unlock()
}

func (c *changeCount) moved() {
	c.mu.Lock()
	c.count++
	c.mu.Unlock()
}

func (c *changeCount) read(now time.Time) (uint64, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.count, c.following && now.Sub(c.since) >= changesSettle
}

// Changes is a number that moves on every event the log keeps, a network's
// joins included, and whenever the stream connects or ends. following is false
// while the stream cannot be relied on, and the caller must then look for
// itself. Read it before looking: an event that arrives during the look moves
// the number, and the next comparison finds it.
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
