package dockerx

import (
	"context"
	"errors"
	"io"
	"time"

	"github.com/docker/docker/api/types/events"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// Docker keeps only 256 events across the entire daemon. Even health
// checks can evict a writer's pause during a large copy. While the worker
// lives, follow overlapping windows. Save no event attributes or payloads.
type PauseWatch struct {
	client  *Client
	id      string
	mark    pauseMark
	changed bool
	cancel  context.CancelFunc
	done    <-chan struct{}
}

type pauseMark struct {
	at     int64
	actor  string
	kind   events.Type
	action events.Action
}

func (c *Client) WatchPause(id string, confirmed time.Time) *PauseWatch {
	return c.watchPause(id, confirmed, 5*time.Second)
}

func (c *Client) watchPause(id string, confirmed time.Time, interval time.Duration) *PauseWatch {
	ctx, cancel := context.WithCancel(context.Background())
	w := &PauseWatch{client: c, id: id, mark: pauseMark{confirmed.UnixNano(), id, "container", "pause"}, cancel: cancel}
	w.done = safego.Once(nil, "backup pause history", func() {
		passes := safego.NewPasses(nil, "backup pause history")
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				// A transient failure leaves the previous checkpoint in
				// place. Only a complete overlapping read can advance it.
				attempt, stop := context.WithTimeout(ctx, 4*time.Second)
				passes.Report(ctx, w.advance(attempt))
				stop()
				if w.changed {
					return
				}
			}
		}
	})
	return w
}

func (w *PauseWatch) Close() {
	w.cancel()
	<-w.done
}

// Unchanged joins the sampler before checking the final window immediately
// before resume. A gap is never permission to unpause.
func (w *PauseWatch) Unchanged(ctx context.Context) (bool, error) {
	w.Close()
	if w.changed {
		return false, nil
	}
	if err := w.advance(ctx); err != nil {
		return false, err
	}
	return !w.changed, nil
}

func (w *PauseWatch) advance(ctx context.Context) error {
	cli, err := w.client.api(ctx)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	msgs, errs := cli.Events(ctx, events.ListOptions{
		Since: time.Unix(0, w.mark.at).Truncate(time.Second).UTC().Format(time.RFC3339Nano),
		Until: time.Now().UTC().Format(time.RFC3339Nano),
	})
	var next pauseMark
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-errs:
			if err != io.EOF {
				return err
			}
			if next.at == 0 {
				return errors.New("Docker no longer has a continuous history of this pause. Check the container manually before resuming it")
			}
			w.mark = next
			return nil
		case msg := <-msgs:
			mark := pauseMark{msg.TimeNano, msg.Actor.ID, msg.Type, msg.Action}
			if next.at == 0 {
				if mark == w.mark {
					next = mark
				}
				continue
			}
			if mark.kind == "container" && mark.actor == w.id && (mark.action == "pause" || mark.action == "unpause") {
				w.changed = true
				return nil
			}
			if mark.at > 0 {
				next = mark
			}
		}
	}
}
