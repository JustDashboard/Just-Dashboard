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

// PauseChanged checks the daemon's recent events, including those while
// this backend was down. An operator can unpause and pause the very same
// process again without changing either its ID or StartedAt. A later event
// rules out ownership. Docker's bounded history alone cannot establish it.
func (c *Client) PauseChanged(ctx context.Context, id string, confirmed time.Time) (bool, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return false, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	msgs, errs := cli.Events(ctx, events.ListOptions{
		Since: confirmed.UTC().Format(time.RFC3339Nano), Until: time.Now().UTC().Format(time.RFC3339Nano),
		Filters: filters.NewArgs(filters.Arg("type", "container"), filters.Arg("container", id),
			filters.Arg("event", "pause"), filters.Arg("event", "unpause")),
	})
	select {
	case <-ctx.Done():
		return false, ctx.Err()
	case err := <-errs:
		if errors.Is(err, io.EOF) {
			return false, nil
		}
		return false, err
	case <-msgs:
		return true, nil
	}
}
