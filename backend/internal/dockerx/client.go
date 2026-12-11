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
	"time"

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
	// negotiates is set by New, whose client settles its API version with
	// the Engine; settle asks the Engine that version once, before the first
	// request is handed the client (api, settleAPIVersion). A client given a
	// fixed version, as tests build, has nothing to settle.
	negotiates bool
	settle     sync.Once

	feedMu sync.Mutex
	feed   *containerFeed

	// Disk usage is the one Docker query that walks every layer and volume on
	// disk; on a modest server it takes seconds. It is cached because the
	// volume list needs it only to answer "how big, and is anything using
	// it" — figures that do not move between two page refreshes.
	duMu         sync.Mutex
	duVal        *dtypes.DiskUsage
	duAt         time.Time
	duGeneration uint64
	duFlight     *diskUsageRead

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
	cli, err := c.api()
	if err != nil {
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
			go c.readDiskUsage(readCtx, cli, flight)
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
	cli, err := c.api()
	if err != nil {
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
		go c.readDiskUsage(readCtx, cli, flight)
	}
	if c.duVal != nil && age < diskUsageMaxAge {
		return c.duVal
	}
	return nil
}

func (c *Client) readDiskUsage(ctx context.Context, cli *client.Client, flight *diskUsageRead) {
	defer flight.cancel()
	started := time.Now()
	du, err := cli.DiskUsage(ctx, dtypes.DiskUsageOptions{})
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
	c := &Client{host: host, negotiates: true}
	cli, err := client.NewClientWithOpts(
		client.WithHost(host),
		client.WithAPIVersionNegotiation(),
	)
	if err != nil {
		c.err = err
		return c
	}
	c.cli = cli
	return c
}

func (c *Client) api() (*client.Client, error) {
	c.mu.RLock()
	cli, err := c.cli, c.err
	c.mu.RUnlock()
	if cli == nil {
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		return nil, ErrUnavailable
	}
	if c.negotiates {
		c.settle.Do(func() { settleAPIVersion(cli) })
	}
	return cli, nil
}

// settleAPIVersionWithin bounds the one ping: an Engine that does not answer
// leaves the version to the library, and every request waits for it once.
const settleAPIVersionWithin = 5 * time.Second

// settleAPIVersion asks the Engine its API version once, before any request
// can use the client. The library settles the version lazily, on a request's
// first versioned call and under a lock, but Events, a filtered container,
// image, volume or network list and a few others read it before that call
// and outside the lock, so the first requests on a fresh client raced each
// other's settling (the race gate caught Events, then a filtered container
// list, in 0.9.3). Settled here, the version is written before any request
// reads it and never again. An Engine that cannot be pinged now is left to
// the library's lazy settling, as before.
func settleAPIVersion(cli *client.Client) {
	ctx, cancel := context.WithTimeout(context.Background(), settleAPIVersionWithin)
	defer cancel()
	if ping, err := cli.Ping(ctx); err == nil {
		cli.NegotiateAPIVersionPing(ping)
	}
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
	cli, err := c.api()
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
	cli, err := c.api()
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
	cli, err := c.api()
	if err != nil {
		return system.Info{}, err
	}
	return cli.Info(ctx)
}
