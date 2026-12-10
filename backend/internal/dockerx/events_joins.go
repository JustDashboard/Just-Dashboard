package dockerx

import "time"

// A network's joins and leaves, kept apart from the rest of the record.
//
// Docker sends a network connect for every network a container is on each
// time it starts, and a disconnect each time it stops, so a container in a
// restart loop on three networks writes six of them a cycle. In the host's
// ring they would evict the rare events it exists to keep — the overnight
// OOM kill — and to the host feed they say nothing its starts and stops do
// not. On a network's own page they are the answer to "who came and went",
// and an attach pressed on a running container is nothing but one of them.
// So they have a smaller ring of their own, which only a question about
// networks alone reads (EventFilter.asksForNetworks).

// joinBufferSize is a few hundred starts and stops of a host's containers,
// or a week of a quiet host's.
const joinBufferSize = 1000

// JoinsNetwork reports whether an event is a container joining or leaving a
// network: the events the join ring keeps rather than the host's, and that
// reach no reader but one asking about networks alone.
func (ev Event) JoinsNetwork() bool {
	return ev.Type == "network" && (ev.Action == "connect" || ev.Action == "disconnect")
}

// eventRing keeps the newest events up to its size, newest written last.
type eventRing struct {
	buffer []Event
	next   int
	filled bool
}

func newEventRing(size int) eventRing {
	return eventRing{buffer: make([]Event, size)}
}

func (r *eventRing) add(ev Event) {
	r.buffer[r.next] = ev
	r.next = (r.next + 1) % len(r.buffer)
	if r.next == 0 {
		r.filled = true
	}
}

func (r *eventRing) count() int {
	if r.filled {
		return len(r.buffer)
	}
	return r.next
}

// newest is the i-th newest event held, from 0.
func (r *eventRing) newest(i int) Event {
	return r.buffer[(r.next-1-i+len(r.buffer))%len(r.buffer)]
}

// oldest is the oldest event a full ring still holds, which is the slot
// about to be written; zero before the ring has filled.
func (r *eventRing) oldest() time.Time {
	if !r.filled {
		return time.Time{}
	}
	return r.buffer[r.next].Time
}

// find walks the ring from the newest and keeps what the filter keeps, up
// to the limit.
func (r *eventRing) find(limit int, f EventFilter) []Event {
	out := []Event{}
	for i := 0; i < r.count() && len(out) < limit; i++ {
		ev := r.newest(i)
		if ev.Time.IsZero() || !f.Match(ev) {
			continue
		}
		out = append(out, ev)
	}
	return out
}

// mergeNewest merges two newest-first lists into one, at most limit long.
func mergeNewest(a, b []Event, limit int) []Event {
	out := make([]Event, 0, min(limit, len(a)+len(b)))
	for len(out) < limit && (len(a) > 0 || len(b) > 0) {
		if len(b) == 0 || (len(a) > 0 && !a[0].Time.Before(b[0].Time)) {
			out, a = append(out, a[0]), a[1:]
		} else {
			out, b = append(out, b[0]), b[1:]
		}
	}
	return out
}
