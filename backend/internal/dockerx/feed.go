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
	// When the latest was published, and the gaps between the latest few
	// frames: the feed's pace. A new reader is handed the latest only while
	// it is fresh for that pace (replayFresh).
	latestAt time.Time
	gaps     []time.Duration
}

// When a beating feed has gone quiet: three times the longest of its last
// six gaps between frames, a gap under a quarter second being frames sent
// together rather than a beat, never under six seconds nor over thirty, and
// the thirty before a beat is known. It is the overview's own rule for when
// to say *Not updating* (`frontend/src/lib/feed-pace.ts`), so once a feed has
// been quiet that long its last pair is handed to nobody; one table holds the
// two to the same answers (`frontend/src/lib/feed-pace-cases.json`). Three
// whole cycles, as the window first was, were up to twice the page's.
const (
	silenceFloor   = 6 * time.Second
	silenceCeiling = 30 * time.Second
	paceGapsKept   = 6
	paceTogether   = 250 * time.Millisecond
)

// silenceAfter is how long a feed with these recent gaps may go quiet.
func silenceAfter(gaps []time.Duration) time.Duration {
	var longest time.Duration
	for _, gap := range gaps {
		if gap >= paceTogether && gap > longest {
			longest = gap
		}
	}
	if longest == 0 {
		return silenceCeiling
	}
	return min(max(3*longest, silenceFloor), silenceCeiling)
}

// withGap is the gaps with the one just measured, the oldest dropped past
// paceGapsKept.
func withGap(gaps []time.Duration, gap time.Duration) []time.Duration {
	gaps = append(gaps, gap)
	if len(gaps) > paceGapsKept {
		gaps = gaps[len(gaps)-paceGapsKept:]
	}
	return gaps
}

// replayFresh says whether the latest frames are still the feed's word at
// now. A daemon that hangs blocks the listing and nothing new is published,
// and a page that reconnected was handed the pair from before the hang: the
// dots breathed and the old figures stood until its own silence ran out.
func (f *containerFeed) replayFresh(now time.Time) bool {
	return now.Sub(f.latestAt) <= silenceAfter(f.gaps)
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
	if !f.latestAt.IsZero() {
		f.gaps = withGap(f.gaps, now.Sub(f.latestAt))
	}
	if update.Kind == "containers" {
		f.latest = nil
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
