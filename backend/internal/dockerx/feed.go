package dockerx

import (
	"context"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// ContainerUpdate is immutable once published. Inventory and stats retain the
// stream's existing order and cadence; slow readers retain only the latest pair.
type ContainerUpdate struct {
	Kind       string
	Containers []Container
	Stats      []ContainerStats
	Err        error
}

type containerFeed struct {
	cancel  context.CancelFunc
	readers map[chan ContainerUpdate]struct{}
	latest  []ContainerUpdate
	// When the latest was published, and how long the cycle before it took
	// from one inventory to the next: a new reader is handed the latest only
	// while it is fresh for the feed's own pace (replayFresh).
	latestAt  time.Time
	inventory time.Time
	cycle     time.Duration
}

// The window a feed's latest frames stay worth replaying: three of its own
// cycles, never under six seconds nor over thirty, which is how long the
// overview lets a feed go quiet before it says the figures are not updating.
// Before a cycle is known, the thirty.
const (
	replayFloor   = 6 * time.Second
	replayCeiling = 30 * time.Second
)

// replayFresh says whether the latest frames are still the feed's word at
// now. A daemon that hangs blocks the listing and nothing new is published,
// and a page that reconnected was handed the pair from before the hang: the
// dots breathed and the old figures stood until its own silence ran out.
func (f *containerFeed) replayFresh(now time.Time) bool {
	window := replayCeiling
	if f.cycle > 0 {
		window = min(max(3*f.cycle, replayFloor), replayCeiling)
	}
	return now.Sub(f.latestAt) <= window
}

// SubscribeContainers shares one sampler between the table's viewers. It stops
// when the last viewer leaves and keeps no cached inventory between visits.
func (c *Client) SubscribeContainers() (<-chan ContainerUpdate, func()) {
	if c == nil {
		ch := make(chan ContainerUpdate, 1)
		ch <- ContainerUpdate{Err: ErrUnavailable}
		close(ch)
		return ch, func() {}
	}
	c.feedMu.Lock()
	f := c.feed
	if f == nil {
		ctx, cancel := context.WithCancel(context.Background())
		f = &containerFeed{cancel: cancel, readers: make(map[chan ContainerUpdate]struct{})}
		c.feed = f
		go c.runContainerFeed(ctx, f)
	}
	ch := make(chan ContainerUpdate, 2)
	f.readers[ch] = struct{}{}
	if f.replayFresh(time.Now()) {
		for _, update := range f.latest {
			ch <- update
		}
	}
	c.feedMu.Unlock()
	return ch, func() {
		c.feedMu.Lock()
		defer c.feedMu.Unlock()
		if _, ok := f.readers[ch]; !ok {
			return
		}
		delete(f.readers, ch)
		close(ch)
		if len(f.readers) == 0 {
			f.cancel()
			if c.feed == f {
				c.feed = nil
			}
		}
	}
}

func (c *Client) publishContainers(f *containerFeed, update ContainerUpdate) {
	c.feedMu.Lock()
	defer c.feedMu.Unlock()
	if c.feed != f {
		return
	}
	now := time.Now()
	if update.Kind == "containers" {
		f.latest = nil
		if !f.inventory.IsZero() {
			f.cycle = now.Sub(f.inventory)
		}
		f.inventory = now
	}
	f.latestAt = now
	if len(f.latest) == 2 {
		f.latest = f.latest[1:]
	}
	f.latest = append(f.latest, update)
	for ch := range f.readers {
		select {
		case ch <- update:
		default:
			// A socket never holds the collector or another viewer behind it.
			select {
			case <-ch:
			default:
			}
			ch <- update
		}
	}
}

func (c *Client) runContainerFeed(ctx context.Context, f *containerFeed) {
	// Started by the first page that subscribes, outside any request's
	// recovery. Deferred first so it runs last: the readers are closed below
	// as for any feed that ended, and the next subscriber starts a new one.
	defer safego.Recover(nil, "container feed")
	defer func() {
		c.feedMu.Lock()
		defer c.feedMu.Unlock()
		for ch := range f.readers {
			close(ch)
			delete(f.readers, ch)
		}
		if c.feed == f {
			c.feed = nil
		}
	}()
	// The beat is the list and its readings: a sample never waits for the
	// disk-usage walk, whose sizes no reader of the feed shows.
	sampler := c.NewStatsSampler().WithCachedSizes()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		list, err := c.ListContainers(ctx, true)
		if err != nil {
			c.publishContainers(f, ContainerUpdate{Err: err})
			return
		}
		c.publishContainers(f, ContainerUpdate{Kind: "containers", Containers: list})
		ids := make([]string, 0, len(list))
		for _, item := range list {
			if item.State == "running" {
				ids = append(ids, item.ID)
			}
		}
		if stats, err := sampler.Sample(ctx, ids); err == nil {
			c.publishContainers(f, ContainerUpdate{Kind: "stats", Stats: stats})
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
