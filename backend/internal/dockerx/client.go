// Package dockerx talks to the Docker Engine API over its unix socket through
// the official Go SDK. The socket is the interface for everything the Engine
// API offers: shelling out would both lose typed errors and widen the
// command-injection surface. What the API does not offer runs the docker CLI
// with an explicit argument vector, never a shell string: Compose
// (composeops.go, compose_ports.go, compose_storage.go) and image builds
// (imagedetail.go, buildkit.go).
//
// Access to /var/run/docker.sock is root-equivalent — a caller who can create
// a container can bind-mount the host root and escape. Every route that
// reaches this package therefore sits behind authentication, a capability
// check and the audit trail, and the destructive ones behind the destructive
// capability and its tighter rate budget as well.
package dockerx

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/docker/docker/api"
	dtypes "github.com/docker/docker/api/types"
	"github.com/docker/docker/api/types/system"
	"github.com/docker/docker/client"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

var ErrUnavailable = errors.New("docker is not available on this host")

// Unreachable reports whether err is the daemon not being reached at all: no
// client, or no connection to its socket or address (missing, refused, not
// permitted, timed out). The daemon has refused nothing then, and saying it
// did sends a person looking in the wrong place.
func Unreachable(err error) bool {
	return errors.Is(err, ErrUnavailable) || client.IsErrConnectionFailed(err)
}

type Client struct {
	mu   sync.RWMutex
	cli  *client.Client
	host string
	err  error

	// Whether the SDK client asks the Engine its API version, as the one New
	// makes does. A client a test makes with a fixed version has none to
	// settle, and its fake Engine need not answer a ping (settleVersion).
	// fixed is the same Engine's client at the SDK's own version, for a
	// request the Engine has not told its version (settleVersion).
	// settleWithin is settleAPIVersionWithin, which a test shortens rather
	// than wait half a minute for an unanswered ping.
	negotiates   bool
	fixed        *client.Client
	settleWithin time.Duration
	settled      atomic.Bool
	settleMu     sync.Mutex
	settling     *versionSettle

	feedMu sync.Mutex
	feed   *containerFeed

	inventoryMu sync.Mutex
	inventory   *inventoryRead

	// Disk usage is the one Docker query that walks every layer and volume on
	// disk; on a modest server it takes seconds. It is cached because the
	// volume list needs it only to answer "how big, and is anything using
	// it" — figures that do not move between two page refreshes.
	duMu         sync.Mutex
	duVal        *dtypes.DiskUsage
	duAt         time.Time
	duGeneration uint64
	duFlight     *diskUsageRead

	// What each stack's files declare, as compose last read them
	// (declared_cache.go).
	declaredMu sync.Mutex
	declared   map[string]declaredServices

	updateMu      sync.Mutex
	updates       map[string]updateEntry
	updateFlights map[string]*registryRead

	// How much memory and how many CPUs this host has, cached forever.
	//
	// Needed to read a container's own numbers honestly. Docker reports a
	// container with no memory limit as having a limit equal to the machine's
	// RAM, which a dashboard then shows as "97 MB / 62.7 GB" — a budget that
	// does not exist, next to a percentage of it that means nothing. The only
	// way to tell "limited to all of it" from "not limited" is to know what
	// all of it is. Neither number changes while the process runs.
	hostMu     sync.Mutex
	hostMemory int64
	hostCPUs   int

	// Which image store builds export into (build_export.go).
	imageStore imageStoreReading

	// Docker's OOM verdict for each stopped container that exited 137, kept
	// until it next starts (oom_verdict.go).
	oom oomVerdicts

	// Each image's baked-in environment, by image id (image_env.go).
	imageEnv imageEnvCache

	// Each container's last inspection, until the Engine reports an event
	// about it (inspect_cache.go).
	inspections inspectCache

	// The whole container listing, until the Engine reports an event that
	// could change it (listing_cache.go).
	listing listingCache

	// The containers being replaced now, by id (Recreate).
	replacing sync.Map
}

// HostCapacity is the memory and CPU this server has, as Docker sees it.
//
// Read once and kept: it is what makes "no limit" and "0.4% of this server"
// sayable instead of showing host RAM as though a container had asked for it.
func (c *Client) HostCapacity(ctx context.Context) (memory int64, cpus int) {
	c.hostMu.Lock()
	memory, cpus = c.hostMemory, c.hostCPUs
	c.hostMu.Unlock()
	if memory > 0 {
		return memory, cpus
	}
	info, err := c.Info(ctx)
	if err != nil {
		return 0, 0
	}
	c.hostMu.Lock()
	c.hostMemory, c.hostCPUs = info.MemTotal, info.NCPU
	memory, cpus = c.hostMemory, c.hostCPUs
	c.hostMu.Unlock()
	return memory, cpus
}

const (
	diskUsageTTL = 60 * time.Second
	// Keep the fast background refresh, but never pass an indefinitely old
	// snapshot off as current when Docker repeatedly fails to answer.
	diskUsageMaxAge = diskUsageTTL + 2*time.Minute
)

type diskUsageRead struct {
	done       chan struct{}
	cancel     context.CancelFunc
	generation uint64
	value      *dtypes.DiskUsage
}

// diskUsage returns Docker's disk accounting, refreshing it at most once per
// TTL. A stale reading is served immediately while a refresh runs in the
// background within a bounded grace period. Cold and expired readers share one
// walk, but cancelling a reader does not cancel the walk for everybody else.
func (c *Client) diskUsage(ctx context.Context) *dtypes.DiskUsage {
	if !c.hasClient() {
		return nil
	}

	for ctx.Err() == nil {
		c.duMu.Lock()
		val, age := c.duVal, time.Since(c.duAt)
		if val != nil && age < diskUsageTTL {
			c.duMu.Unlock()
			return val
		}
		flight := c.duFlight
		if flight == nil {
			readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
			flight = &diskUsageRead{done: make(chan struct{}), cancel: cancel, generation: c.duGeneration}
			c.duFlight = flight
			go c.readDiskUsage(readCtx, flight)
		}
		c.duMu.Unlock()
		if val != nil && age < diskUsageMaxAge {
			return val
		}
		select {
		case <-ctx.Done():
			return nil
		case <-flight.done:
			c.duMu.Lock()
			valid := flight.generation == c.duGeneration
			c.duMu.Unlock()
			if valid {
				return flight.value
			}
		}
	}
	return nil
}

// diskUsageReady is diskUsage for a reader that must not wait for the walk:
// the reading the cache has while it is not too old, else nil, with the
// refresh started when one is due.
func (c *Client) diskUsageReady(ctx context.Context) *dtypes.DiskUsage {
	if !c.hasClient() {
		return nil
	}
	c.duMu.Lock()
	defer c.duMu.Unlock()
	age := time.Since(c.duAt)
	if c.duVal != nil && age < diskUsageTTL {
		return c.duVal
	}
	if c.duFlight == nil {
		readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
		flight := &diskUsageRead{done: make(chan struct{}), cancel: cancel, generation: c.duGeneration}
		c.duFlight = flight
		go c.readDiskUsage(readCtx, flight)
	}
	if c.duVal != nil && age < diskUsageMaxAge {
		return c.duVal
	}
	return nil
}

// readDiskUsage takes the client itself, so a reader that must not wait does
// not wait for a fresh client's version either (settleVersion).
func (c *Client) readDiskUsage(ctx context.Context, flight *diskUsageRead) {
	defer flight.cancel()
	started := time.Now()
	var du dtypes.DiskUsage
	cli, err := c.api(ctx)
	if err == nil {
		du, err = cli.DiskUsage(ctx, dtypes.DiskUsageOptions{})
	}
	c.duMu.Lock()
	defer c.duMu.Unlock()
	if flight.generation == c.duGeneration && err == nil {
		flight.value = &du
		c.duVal, c.duAt = &du, started
	}
	if c.duFlight == flight {
		c.duFlight = nil
	}
	close(flight.done)
}

// forgetDiskUsage drops the cached reading so the next caller pays for a fresh
// walk of the layer store.
//
// Every prune calls this, and the reason is the whole complaint it fixes: the
// cache serves a stale value *immediately* and refreshes behind the request,
// so without it the page that just reclaimed forty gigabytes redraws with the
// figure it had before — which is indistinguishable from a button that did
// nothing, and was exactly how a working prune came to look broken.
func (c *Client) forgetDiskUsage() {
	c.duMu.Lock()
	c.duGeneration++
	c.duVal, c.duAt = nil, time.Time{}
	// An older read may still complete, but it can no longer publish or be
	// joined by a request made after this mutation.
	if c.duFlight != nil {
		c.duFlight.cancel()
		c.duFlight = nil
	}
	c.duMu.Unlock()
}

// WarmCaches primes the expensive queries in the background so the first
// operator to open a page does not pay for them.
func (c *Client) WarmCaches() {
	safego.Once(nil, "docker disk usage warm-up", func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		c.diskUsage(ctx)
	})
}

// New never fails hard: a host without Docker should still serve the rest of
// the dashboard. The connection error is retained and surfaced per request.
func New(host string) *Client {
	c := &Client{host: host, negotiates: true, settleWithin: settleAPIVersionWithin}
	cli, err := newEngineClient(host, c.listing.changed, client.WithAPIVersionNegotiation())
	if err != nil {
		c.err = err
		return c
	}
	fixed, err := newEngineClient(host, c.listing.changed, client.WithVersion(api.DefaultVersion))
	if err != nil {
		_ = cli.Close()
		c.err = err
		return c
	}
	c.cli, c.fixed = cli, fixed
	return c
}

// hasClient reports whether there is a client to ask at all, without waiting
// for its version.
func (c *Client) hasClient() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.cli != nil
}

// api hands a request the SDK client, once the client's API version is
// settled (settleVersion). ctx is the request's own: it bounds the wait for
// the version as it bounds the request.
func (c *Client) api(ctx context.Context) (*client.Client, error) {
	c.mu.RLock()
	cli, fixed, err := c.cli, c.fixed, c.err
	c.mu.RUnlock()
	if cli == nil {
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		return nil, ErrUnavailable
	}
	if c.negotiates {
		return c.settleVersion(ctx, cli, fixed)
	}
	return cli, nil
}

// settleAPIVersionWithin bounds one ping asking the Engine its version, so a
// daemon that takes the connection and says nothing does not hold the
// settling for ever; the next request asks again. It is long enough that a
// slow daemon still answers within it.
const settleAPIVersionWithin = 30 * time.Second

// versionSettle is one ping, shared by every request that arrives while it is
// out. err, a failure to reach the Engine at all, is written before done
// closes.
type versionSettle struct {
	done chan struct{}
	err  error
}

// settleVersion returns cli once its API version is settled, and no request
// has cli before then. The SDK would settle it lazily, under a lock, on a
// request's first versioned call; but Events, a filtered container, image,
// volume or network list and a few other calls read the version before that
// call and outside the lock, so the first requests on a fresh client raced
// each other's settling (the race gate caught Events, then a filtered
// container list, in 0.9.22). Settled here, the version is written once,
// before any request can read it, and never again: the SDK does not settle a
// client it has been told the version of.
//
// A ping that cannot reach the Engine fails the requests waiting on it with
// that error, as each would have failed on its own connection, and sooner. One
// that fails otherwise (an error status, as from a socket proxy that refuses
// /_ping, or no answer within settleAPIVersionWithin) leaves them to go at the
// SDK's own version, as the SDK sends a request whose ping failed, through
// fixed, which never settles a version, so nothing writes one while it is
// read. Either way the next request asks again.
func (c *Client) settleVersion(ctx context.Context, cli, fixed *client.Client) (*client.Client, error) {
	if c.settled.Load() {
		return cli, nil
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s := c.settleAttempt(cli)
	select {
	case <-s.done:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	switch {
	case c.settled.Load():
		return cli, nil
	case s.err != nil:
		return nil, s.err
	}
	return fixed, nil
}

// settleAttempt joins the ping that is out, or sends one. Checking settled
// under settleMu matters: NegotiateAPIVersionPing writes the version every
// time it is called, so a second ping after a settled one would write it
// while requests read it.
func (c *Client) settleAttempt(cli *client.Client) *versionSettle {
	c.settleMu.Lock()
	defer c.settleMu.Unlock()
	if c.settling != nil {
		return c.settling
	}
	s := &versionSettle{done: make(chan struct{})}
	if c.settled.Load() {
		close(s.done)
		return s
	}
	c.settling = s
	safego.Once(nil, "docker api version", func() {
		pctx, cancel := context.WithTimeout(context.Background(), c.settleWithin)
		defer cancel()
		ping, err := cli.Ping(pctx)
		if err == nil {
			cli.NegotiateAPIVersionPing(ping)
			c.settled.Store(true)
			return
		}
		// A connection the library could not make, or one whose dial timed
		// out before the ping's own bound (the library returns that bare, as
		// a deadline).
		if client.IsErrConnectionFailed(err) || (pctx.Err() == nil && errors.Is(err, context.DeadlineExceeded)) {
			s.err = err
		}
	}, func() {
		c.settleMu.Lock()
		c.settling = nil
		c.settleMu.Unlock()
		close(s.done)
	})
	return s
}

// Close tolerates a nil client so a host with no Docker can shut the dashboard
// down. Every other module is optional at shutdown; this one was not, and a
// degraded install panicked on the way out.
func (c *Client) Close() error {
	if c == nil {
		return nil
	}
	c.feedMu.Lock()
	if c.feed != nil {
		c.feed.cancel()
	}
	c.feedMu.Unlock()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.fixed != nil {
		_ = c.fixed.Close()
	}
	if c.cli != nil {
		return c.cli.Close()
	}
	return nil
}

type Availability struct {
	Available     bool   `json:"available"`
	Host          string `json:"host"`
	Error         string `json:"error,omitempty"`
	ServerVersion string `json:"serverVersion,omitempty"`
	APIVersion    string `json:"apiVersion,omitempty"`
}

// Answers asks the daemon for nothing but a reply, and returns the client's
// error when there is none: ErrUnavailable, a failed connection, or ctx
// ending first.
func (c *Client) Answers(ctx context.Context) error {
	cli, err := c.api(ctx)
	if err != nil {
		return err
	}
	_, err = cli.Ping(ctx)
	return err
}

// Host is the daemon address this client was made for.
func (c *Client) Host() string { return c.host }

// Ping is what the UI calls before rendering the Docker section, so an
// unreachable daemon reads as "not configured" rather than a wall of errors.
func (c *Client) Ping(ctx context.Context) Availability {
	a := Availability{Host: c.host}
	cli, err := c.api(ctx)
	if err != nil {
		a.Error = err.Error()
		return a
	}
	p, err := cli.Ping(ctx)
	if err != nil {
		a.Error = err.Error()
		return a
	}
	a.Available = true
	a.APIVersion = p.APIVersion
	if info, err := cli.ServerVersion(ctx); err == nil {
		a.ServerVersion = info.Version
	}
	return a
}

func (c *Client) Info(ctx context.Context) (system.Info, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return system.Info{}, err
	}
	return cli.Info(ctx)
}
