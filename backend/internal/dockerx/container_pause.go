package dockerx

import (
	"context"
	"errors"
	"io"
	"time"

	"github.com/docker/docker/api/types/events"
	"github.com/docker/docker/api/types/filters"
)

type PauseState struct {
	ID, StartedAt   string
	Running, Paused bool
}

// InspectPause bypasses read snapshots. In particular, the resume check must
// see changes made since this same request asked for the pause.
func (c *Client) InspectPause(ctx context.Context, ref string) (PauseState, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return PauseState{}, err
	}
	insp, err := cli.ContainerInspect(ctx, ref)
	if err != nil {
		return PauseState{}, err
	}
	if insp.ContainerJSONBase == nil || !fullContainerID(insp.ID) || insp.State == nil ||
		(insp.State.Running && insp.State.StartedAt == "") {
		return PauseState{}, errors.New("Docker did not identify the container and its state")
	}
	return PauseState{ID: insp.ID, StartedAt: insp.State.StartedAt, Running: insp.State.Running, Paused: insp.State.Paused}, nil
}

// PauseEvent returns a single uninterrupted pause. A later transition ends
// ownership. An empty history proves nothing because the daemon evicts old
// events, including the original pause, even while a writer stays frozen.
func (c *Client) PauseEvent(ctx context.Context, id string, since time.Time) (time.Time, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return time.Time{}, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// Query from the start of the second to avoid losing the boundary
	// event to timestamp rounding. Compare nanoseconds locally below.
	msgs, errs := cli.Events(ctx, events.ListOptions{
		Since: since.Truncate(time.Second).UTC().Format(time.RFC3339Nano), Until: time.Now().UTC().Format(time.RFC3339Nano),
		Filters: filters.NewArgs(filters.Arg("type", "container"), filters.Arg("container", id),
			filters.Arg("event", "pause"), filters.Arg("event", "unpause")),
	})
	var pause time.Time
	for {
		select {
		case <-ctx.Done():
			return time.Time{}, ctx.Err()
		case err := <-errs:
			if err != io.EOF {
				return time.Time{}, err
			}
			if pause.IsZero() {
				return time.Time{}, errors.New("Docker has no record of the original pause. Check the container manually before resuming it")
			}
			return pause, nil
		case msg := <-msgs:
			// Docker also matches container names by prefix.
			if msg.Actor.ID != id || msg.TimeNano < since.UnixNano() || (msg.Action != "pause" && msg.Action != "unpause") {
				continue
			}
			if msg.Action == "unpause" || !pause.IsZero() {
				return time.Time{}, nil
			}
			pause = time.Unix(0, msg.TimeNano)
		}
	}
}
