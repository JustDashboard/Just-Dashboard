package api

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// backgroundInventory is the one listing of the server's containers behind
// everything that runs whether or not anybody is looking: the metrics
// recorder, the alert rules, both links' heartbeats, the log drains, the
// sweeps for leftovers. Each asked Docker for its own, several times a
// minute each, for an answer that changes when something happens to a
// container. This one is asked for again when Docker reports an event
// (dockerQuiet), and every five minutes whatever it reported.
//
// Its readers share the slices and must not change them, and may use only
// what an event announces: what there is, its state, health, limits, labels,
// ports and running containers' networks. A stopped container can join or
// leave a network silently. Uptime and status text are as of the listing.
// A page lists for itself, and so does anything about to change a container.
type backgroundInventory struct {
	// turn is held by the one that reads; the others wait for its answer.
	turn       chan struct{}
	docker     *dockerx.Client
	quiet      *dockerQuiet
	containers []dockerx.Container
	stacks     []dockerx.ComposeStack
	stacksAt   time.Time
}

const (
	backgroundListEvery = 5 * time.Minute
	// backgroundStacksEvery is how long the compose files found on disk are
	// kept: no event says that somebody saved one.
	backgroundStacksEvery = time.Minute
	// recordedSizesEvery is how often the metrics recorder reads the
	// containers' writable layers, a line drawn over days.
	recordedSizesEvery = 5 * time.Minute
)

func newBackgroundInventory() *backgroundInventory {
	return &backgroundInventory{turn: make(chan struct{}, 1)}
}

func (b *backgroundInventory) take(ctx context.Context) error {
	select {
	case b.turn <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// A request (for example the update notice) can trigger a refresh. Keep
// its cancellation and deadline, but never let a request's read snapshot
// from before the event become the background inventory after it.
type backgroundListingContext struct{ context.Context }

func (backgroundListingContext) Value(any) any { return nil }

// read is the kept listing, or a new one when it is due. The turn is held.
func (b *backgroundInventory) read(ctx context.Context, s *Server) ([]dockerx.Container, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if b.docker != s.modules.docker {
		b.docker, b.containers = s.modules.docker, nil
		b.quiet = s.dockerQuiet(backgroundListEvery, 0)
	}
	if !b.quiet.due(time.Now(), "") && b.containers != nil {
		return b.containers, nil
	}
	b.containers, b.stacks = nil, nil
	list, err := b.docker.ListContainers(backgroundListingContext{ctx}, true)
	if err == nil {
		err = ctx.Err()
	}
	if err != nil {
		b.quiet.failedPass()
		return nil, err
	}
	// ListContainers keeps the other rows when an inspection fails. This
	// reader can still use them, but the next must retry even without an event.
	for i := range list {
		if list[i].State == "running" && unknownContainerHealth(&list[i]) {
			b.quiet.failedPass()
			return list, nil
		}
	}
	b.containers = list
	return list, nil
}

// An inspected container with no check has no health to report. One with
// a missing inspection or a check whose result is missing is still unknown.
func unknownContainerHealth(ct *dockerx.Container) bool {
	return !ct.Inspected || ct.HasHealthchk && ct.Health == ""
}

// backgroundContainers is every container of the server, stopped ones
// included, for work nobody is waiting on (backgroundInventory).
func (s *Server) backgroundContainers(ctx context.Context) ([]dockerx.Container, error) {
	b := s.modules.background
	if err := b.take(ctx); err != nil {
		return nil, err
	}
	defer func() { <-b.turn }()
	return b.read(ctx, s)
}

// backgroundStacks is the server's compose stacks, those only on disk
// included, by the same rule.
func (s *Server) backgroundStacks(ctx context.Context) ([]dockerx.ComposeStack, error) {
	b := s.modules.background
	if err := b.take(ctx); err != nil {
		return nil, err
	}
	defer func() { <-b.turn }()
	list, err := b.read(ctx, s)
	if err != nil {
		return nil, err
	}
	if b.containers == nil {
		return dockerx.StacksOf(list, s.Cfg.ComposeRoots), nil
	}
	if b.stacks == nil || time.Since(b.stacksAt) >= backgroundStacksEvery {
		b.stacks, b.stacksAt = dockerx.StacksOf(list, s.Cfg.ComposeRoots), time.Now()
	}
	return b.stacks, nil
}

// labelledRows are the ids found in label on the dashboard's own containers
// and volumes: the rows of the store something of theirs is still in Docker
// for, which is what a sweep for leftovers starts from. Each listing can
// identify work on its own. Return what was read and an error to retry the rest.
func (s *Server) labelledRows(ctx context.Context, label string) (map[int64]bool, error) {
	containers, containerErr := s.backgroundContainers(ctx)
	volumes, volumeErr := s.modules.docker.ListVolumesUnmeasured(ctx)
	ids := map[int64]bool{}
	note := func(value string) {
		if id, err := strconv.ParseInt(value, 10, 64); err == nil && id > 0 {
			ids[id] = true
		}
	}
	for _, item := range containers {
		if item.Labels["io.just-dashboard.managed"] == "true" {
			note(item.Labels[label])
		}
	}
	for _, volume := range volumes {
		note(volume.Labels[label])
	}
	return ids, errors.Join(containerErr, volumeErr)
}
