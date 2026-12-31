package dockerx

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/docker/docker/api/types/container"
)

type snapshotKey struct{}

type snapshotRead[T any] struct {
	once  sync.Once
	done  chan struct{}
	value T
	err   error
}

func (r *snapshotRead[T]) get(ctx, owner context.Context, read func(context.Context) (T, error)) (T, error) {
	if err := ctx.Err(); err != nil {
		var zero T
		return zero, err
	}
	r.once.Do(func() {
		r.done = make(chan struct{})
		go func() { r.value, r.err = read(owner); close(r.done) }()
	})
	select {
	case <-ctx.Done():
		var zero T
		return zero, ctx.Err()
	case <-r.done:
		return r.value, r.err
	}
}

type readSnapshot struct {
	client         *Client
	ctx            context.Context
	lists          [2]snapshotRead[[]Container]
	shareInventory bool
	mu             sync.Mutex
	inspections    map[string]*snapshotRead[container.InspectResponse]
}

// WithReadSnapshot scopes duplicate discovery reads to one request. It is for
// read-only inventory handlers, never mutation preconditions. Each new request
// starts fresh, or, marked ReadToShow, from what is kept since the Engine last
// reported a change (listing_cache.go, inspect_cache.go).
func (c *Client) WithReadSnapshot(ctx context.Context) context.Context {
	if c == nil {
		return ctx
	}
	snapshot := &readSnapshot{client: c, inspections: make(map[string]*snapshotRead[container.InspectResponse])}
	ctx = context.WithValue(ctx, snapshotKey{}, snapshot)
	snapshot.ctx = ctx
	return ctx
}

// WithInventorySnapshot is for the container and stack listings and backup
// coverage only. Marked ReadToShow, their complete inventory can join the live
// feed's read while it is running. Mutation guards, ordinary snapshots and
// whatever is not marked never join it.
func (c *Client) WithInventorySnapshot(ctx context.Context) context.Context {
	ctx = c.WithReadSnapshot(ctx)
	if snapshot := c.snapshot(ctx); snapshot != nil {
		snapshot.shareInventory = true
	}
	return ctx
}

type inventoryRead struct {
	done   chan struct{}
	cancel context.CancelFunc
	// since is the listing's generation when this began (listingCache).
	since   uint64
	readers int
	list    []Container
	err     error
}

// sharedInventory returns one immutable inventory to overlapping readers. A
// reader leaving cancels the Engine work only if nobody else is waiting. A
// reader joins only a read that nothing has overtaken: one that arrives after
// an event, or after a change made here, starts its own, so the list drawn
// after a Stop is not the one that was already on its way. What is retained
// afterwards is the Engine's listing and inspections, by their own rules
// (listing_cache.go, inspect_cache.go), never this result.
func (c *Client) sharedInventory(ctx context.Context) ([]Container, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c.inventoryMu.Lock()
	read, since := c.inventory, c.listing.current()
	if read == nil || read.since != since {
		owner, cancel := context.WithTimeout(ReadToShow(context.Background(), true), 30*time.Second)
		read = &inventoryRead{done: make(chan struct{}), cancel: cancel, since: since}
		c.inventory = read
		go func() {
			defer cancel()
			read.err = safego.Try(nil, "container inventory", func() error {
				var err error
				read.list, err = c.loadInventory(owner)
				return err
			})
			c.inventoryMu.Lock()
			if c.inventory == read {
				c.inventory = nil
			}
			close(read.done)
			c.inventoryMu.Unlock()
		}()
	}
	read.readers++
	c.inventoryMu.Unlock()
	select {
	case <-ctx.Done():
		c.inventoryMu.Lock()
		read.readers--
		if read.readers == 0 {
			if c.inventory == read {
				c.inventory = nil
			}
			read.cancel()
		}
		c.inventoryMu.Unlock()
		return nil, ctx.Err()
	case <-read.done:
		return read.list, read.err
	}
}

// A few inspections at once keep the first frame from waiting on a sequence
// of socket round trips without opening one connection per container on a busy host.
func (c *Client) loadInventory(ctx context.Context) ([]Container, error) {
	list, err := c.listContainerSummaries(ctx, true, nil)
	if err != nil {
		return nil, err
	}
	var wg sync.WaitGroup
	var faults [4]error
	workers := min(len(faults), len(list))
	for start := range workers {
		wg.Go(func() {
			faults[start] = safego.Try(nil, "container inspections", func() error {
				for i := start; i < len(list) && ctx.Err() == nil; i += workers {
					c.enrichUptime(ctx, list[i:i+1], false)
				}
				return nil
			})
		})
	}
	wg.Wait()
	if err := errors.Join(faults[:]...); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c.keepOOMVerdicts(list)
	c.inspections.keepListed(list)
	return list, nil
}

// snapshot is the request's, and none for a context whose ReadToShow mark was
// taken off after a marked snapshot was made: what that one holds may have been
// kept from before.
func (c *Client) snapshot(ctx context.Context) *readSnapshot {
	snapshot, _ := ctx.Value(snapshotKey{}).(*readSnapshot)
	if snapshot == nil || snapshot.client != c || readsToShow(snapshot.ctx) && !readsToShow(ctx) {
		return nil
	}
	return snapshot
}

// inspectContainer is one inspection. Outside a snapshot it is the Engine's
// answer now; inside one it is shared by the request, and in one marked
// ReadToShow may be the one kept since an earlier listing (inspectCache).
func (c *Client) inspectContainer(ctx context.Context, id string) (container.InspectResponse, error) {
	snapshot := c.snapshot(ctx)
	if snapshot == nil {
		response, _, err := c.inspectNow(ctx, id)
		return response, err
	}
	snapshot.mu.Lock()
	result := snapshot.inspections[id]
	if result == nil {
		result = &snapshotRead[container.InspectResponse]{}
		snapshot.inspections[id] = result
	}
	snapshot.mu.Unlock()
	return result.get(ctx, snapshot.ctx, func(ctx context.Context) (container.InspectResponse, error) {
		if kept, ok := c.keptInspection(ctx, id, time.Now()); ok {
			return kept.response, nil
		}
		response, _, err := c.inspectNow(ctx, id)
		return response, err
	})
}
