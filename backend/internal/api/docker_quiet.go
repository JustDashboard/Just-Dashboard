package api

import "time"

// dockerQuiet lets a loop that repairs or sweeps something in Docker skip a
// pass when nothing has happened since its last one. Each of these loops was a
// few container listings every few seconds for as long as the server ran, and
// together they were most of what dockerd and containerd did on a server where
// nobody was doing anything (dockerx.EventLog.Changes says why a listing is
// dear).
//
// A pass is due when Docker reported an event since the last one began, when
// what the loop reads of its own state differs, when the last pass failed and
// retry has passed, when every has passed whatever was heard, and always while
// the subscription or Docker's listing is unreliable. The loop keeps its
// own tick, so what is repaired is repaired as soon as it was before.
//
// It is one loop's, and is not safe for two goroutines.
type dockerQuiet struct {
	// changes is dockerx.EventLog.Changes; nil never lets a pass be skipped.
	changes func() (uint64, bool)
	every   time.Duration
	retry   time.Duration

	count    uint64
	state    string
	at       time.Time
	followed bool
	failed   bool
}

// due says whether to pass now, for the loop's own state as it reads it now.
// A pass that is due is counted as begun.
func (q *dockerQuiet) due(now time.Time, state string) bool {
	count, following := uint64(0), false
	if q.changes != nil {
		count, following = q.changes()
	}
	since := now.Sub(q.at)
	if following && q.followed && count == q.count && state == q.state && since < q.every && !(q.failed && since >= q.retry) {
		return false
	}
	// A pass begun while Docker was subscribing or updating its listing
	// could miss a change. Settling does not itself move the count.
	q.count, q.state, q.at = count, state, now
	q.followed, q.failed = following, false
	return true
}

// failedPass records that the pass just made did not do its work.
func (q *dockerQuiet) failedPass() { q.failed = true }

// dockerQuiet is a gate for one loop of the server's (see the type).
func (s *Server) dockerQuiet(every, retry time.Duration) *dockerQuiet {
	return &dockerQuiet{changes: s.modules.dockerEvents.Changes, every: every, retry: retry}
}
