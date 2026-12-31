package netx

import (
	"context"
	"sort"
	"sync"
	"time"
)

// A chart over a window is worked out from every sample in it, and a page asks
// for the same window again and again: a day of thirty containers is a hundred
// and fifty thousand samples, and three seconds of a core for each half minute
// it was looked at. The steps of a window that have ended do not change, so
// what was worked out of them is kept and a poll reads the samples since.
//
// What is kept is names and figures, the same for everyone who may ask, in
// memory alone, for the last few windows looked at.

const (
	// windowSettle is how long after its end a step can still gain a sample: a
	// recorder stamps one when it begins to read and writes it when it is done.
	windowSettle = 2 * time.Minute
	// windowsKept bounds the windows remembered at once.
	windowsKept = 8
)

// stepped is what a series holds for one step of a window. Its place is its
// samples' time over the step's length.
type stepped interface{ place() int64 }

// windowKey is what makes two readings the same window at another moment.
type windowKey struct {
	seconds, step int64
	only          string
}

// keptWindow is the ended steps of one window, [from, through), by series.
type keptWindow[C stepped] struct {
	// turn is held by the one reading: who asks for the same window beside it
	// waits and finds it read.
	turn          chan struct{}
	from, through int64
	// since is when the window began that was read last. The first step kept was
	// measured against the samples from then on.
	since  int64
	series map[string][]C
	used   time.Time
}

type keptWindows[C stepped] struct {
	mu    sync.Mutex
	byKey map[windowKey]*keptWindow[C]
}

// take returns what is kept of a window, held until release is called.
func (w *keptWindows[C]) take(ctx context.Context, key windowKey) (kept *keptWindow[C], release func(), err error) {
	w.mu.Lock()
	kept = w.byKey[key]
	if kept == nil {
		if w.byKey == nil {
			w.byKey = map[windowKey]*keptWindow[C]{}
		}
		for len(w.byKey) >= windowsKept {
			var oldest windowKey
			var at time.Time
			for k, v := range w.byKey {
				if at.IsZero() || v.used.Before(at) {
					oldest, at = k, v.used
				}
			}
			delete(w.byKey, oldest)
		}
		kept = &keptWindow[C]{turn: make(chan struct{}, 1)}
		w.byKey[key] = kept
	}
	kept.used = time.Now()
	w.mu.Unlock()
	select {
	case kept.turn <- struct{}{}:
		return kept, func() { <-kept.turn }, nil
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	}
}

// read brings what is kept up to now and returns the rest of the window: the
// step it starts in the middle of, and the ones that have not settled. load
// works out the steps of the samples in [from, to]; before is a series' last
// step ahead of them, for one that is measured against the sample before it.
func (k *keptWindow[C]) read(from, now, step int64,
	load func(from, to int64, before func(series string) *C) (map[string][]C, error)) (head, tail map[string][]C, err error) {
	firstWhole := from/step + 1
	settled := max((now-int64(windowSettle/time.Second))/step, firstWhole)
	head, tail = map[string][]C{}, map[string][]C{}
	// One that is kept to no use: it is of a later window than the one asked
	// for (the clock was set back), or of one that has wholly passed.
	if k.series == nil || k.since > from || k.through <= firstWhole || k.through*step > now {
		all, err := load(from, now, func(string) *C { return nil })
		if err != nil {
			return nil, nil, err
		}
		k.series = map[string][]C{}
		for name, steps := range all {
			a, b := firstAt(steps, firstWhole), firstAt(steps, settled)
			put(head, name, steps[:a])
			put(k.series, name, steps[a:b:b])
			put(tail, name, steps[b:])
		}
		k.from, k.through, k.since = firstWhole, settled, from
		return head, tail, nil
	}

	if head, err = load(from, firstWhole*step-1, func(string) *C { return nil }); err != nil {
		return nil, nil, err
	}
	latest, err := load(k.through*step, now, func(series string) *C {
		if steps := k.series[series]; len(steps) > 0 {
			return &steps[len(steps)-1]
		}
		if steps := head[series]; len(steps) > 0 {
			return &steps[len(steps)-1]
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	// Only now that all of it was read is anything kept or let go.
	for name, steps := range latest {
		b := firstAt(steps, settled)
		if b > 0 {
			k.series[name] = append(k.series[name], steps[:b]...)
		}
		put(tail, name, steps[b:])
	}
	for name, steps := range k.series {
		if a := firstAt(steps, firstWhole); a == len(steps) {
			delete(k.series, name)
		} else if a > 0 {
			// Copied rather than cut, so the front of the array goes too.
			k.series[name] = append([]C(nil), steps[a:]...)
		}
	}
	k.from, k.through, k.since = firstWhole, max(settled, k.through), from
	return head, tail, nil
}

func firstAt[C stepped](steps []C, place int64) int {
	return sort.Search(len(steps), func(i int) bool { return steps[i].place() >= place })
}

func put[C any](into map[string][]C, name string, steps []C) {
	if len(steps) > 0 {
		into[name] = steps
	}
}
