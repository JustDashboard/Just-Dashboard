package api

import (
	"context"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/Wayy01/Just-Dashboard/backend/internal/sysinfo"
)

// Rate counters need one collector per cadence. Only the host reading is
// shared. Each socket owns its authentication, lifetime and writes.
type systemStreams struct {
	mu     sync.Mutex
	active map[time.Duration]*systemStream
}

type systemStream struct {
	subs   map[chan systemFrame]struct{}
	cancel context.CancelFunc
}

type systemFrame struct {
	snapshot *sysinfo.Snapshot
	err      error
}

type collectSystem func(context.Context) (*sysinfo.Snapshot, error)

func (s *systemStreams) subscribe(interval time.Duration, collect collectSystem) (<-chan systemFrame, func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	stream := s.active[interval]
	if stream == nil {
		if s.active == nil {
			s.active = make(map[time.Duration]*systemStream)
		}
		ctx, cancel := context.WithCancel(context.Background())
		stream = &systemStream{subs: make(map[chan systemFrame]struct{}), cancel: cancel}
		s.active[interval] = stream
		go s.run(ctx, interval, stream, collect)
	}
	frames := make(chan systemFrame, 1)
	stream.subs[frames] = struct{}{}
	return frames, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(stream.subs, frames)
		if len(stream.subs) == 0 && s.active[interval] == stream {
			delete(s.active, interval)
			stream.cancel()
		}
	}
}

func (s *systemStreams) run(ctx context.Context, interval time.Duration, stream *systemStream, collect collectSystem) {
	defer safego.Recover(nil, "system metrics stream")
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		// A collector fault should close the affected sockets so they can
		// reconnect. Their replacement may already be sampling.
		if s.active[interval] == stream {
			delete(s.active, interval)
			stream.cancel()
			for frames := range stream.subs {
				close(frames)
			}
		}
	}()
	collect(ctx) // prime the counters so the first frame carries rates
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			snapshot, err := collect(ctx)
			frame := systemFrame{snapshot, err}
			s.mu.Lock()
			for frames := range stream.subs {
				// A slow socket needs the newest reading, never a backlog.
				select {
				case <-frames:
				default:
				}
				frames <- frame
			}
			s.mu.Unlock()
		}
	}
}
