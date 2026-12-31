package dockerx

import (
	"context"
	"hash/fnv"
	"regexp"
	"strconv"
	"sync"
	"time"
)

// oomVerdicts is what the listing remembers of each stopped container it
// inspected for Docker's own OOM verdict: the finish the verdict belongs to,
// and the verdict.
//
// A container that exited 137 was killed: by the kernel for memory, or by
// `docker stop` after its timeout. The listing's status cannot tell the two
// apart and the event log, which can, forgets (a restart of the dashboard,
// the ring's eviction); Docker keeps `State.OOMKilled` until the container
// next starts. It is set by any process the kernel killed for memory in that
// run, the container's own or a child's, so beside a 137 it is the kernel's
// kill nearly always and a stop after a child's now and then; the pages let
// the event log's word win where it holds the exit. The listing asks it for
// the 137s only, once per exit: a host's feed lists every two seconds, and an
// inspect per stopped container per tick is the cost the listing exists to
// avoid.
type oomVerdicts struct {
	mu   sync.Mutex
	seen map[string]oomVerdict
}

type oomVerdict struct {
	finished time.Time
	killed   bool
	// When Docker was asked: a verdict is asked again after askAgainAfter
	// whatever the status says, since two exits inside one of its words
	// (a stop, a start nobody listed, a kill a minute later) read the same.
	asked time.Time
}

// oomVerdictsKept bounds the cache. A complete listing drops the containers
// it no longer lists (keepOOMVerdicts), so the bound is met only by a host
// with more 137s than this standing at once. Past it the oldest exits are
// the ones left out: a newer exit takes the place of the oldest kept, and an
// exit older than every one kept is asked on each listing. Starting over, as
// the cache once did, read every one of them again on every listing, and
// putting out the one asked longest ago does the same to a listing that
// walks more than the bound in one order.
const oomVerdictsKept = 4096

// oomVerdictAge is the longest a cached verdict stands without asking again;
// each container's comes due after a share of it fixed by its id
// (askAgainAfter).
const oomVerdictAge = 10 * time.Minute

// askAgainAfter is how long a container's verdict stands: between half of
// oomVerdictAge and all of it, by its id. Every 137 is asked in one listing
// (the first after a start of the dashboard), and with one age for all they
// came due in one listing too, every ten minutes for good: an inspect of
// each in turn inside the feed's two-second beat.
func askAgainAfter(id string) time.Duration {
	h := fnv.New32a()
	_, _ = h.Write([]byte(id))
	half := oomVerdictAge / 2
	return half + time.Duration(h.Sum32()%uint32(half/time.Second))*time.Second
}

var exitedStatus = regexp.MustCompile(`^Exited \((-?\d+)\) (.+) ago$`)

// exitStatusCode is the code in Docker's "Exited (137) 5 minutes ago".
func exitStatusCode(status string) (int, bool) {
	m := exitedStatus.FindStringSubmatch(status)
	if m == nil {
		return 0, false
	}
	code, err := strconv.Atoi(m[1])
	return code, err == nil
}

var humanCount = regexp.MustCompile(`^(\d+) (second|minute|hour|day|week|month|year)s?$`)

// exitedAtMost is how long ago, at the most, Docker's status says the
// container exited: its words are `units.HumanDuration`'s, each a range, and
// this is the top of it (with a second of slack for the moment between the
// listing and this). False for a status that is not an exit.
func exitedAtMost(status string) (time.Duration, bool) {
	m := exitedStatus.FindStringSubmatch(status)
	if m == nil {
		return 0, false
	}
	return humanAtMost(m[2])
}

// humanAtMost is the longest time `units.HumanDuration` says in these words,
// with a second of slack; false for words it does not know.
func humanAtMost(words string) (time.Duration, bool) {
	const slack = time.Second
	day := 24 * time.Hour
	switch words {
	case "Less than a second":
		return time.Second + slack, true
	case "About a minute":
		return 2*time.Minute + slack, true
	case "About an hour":
		return 90*time.Minute + slack, true
	default:
		n := humanCount.FindStringSubmatch(words)
		if n == nil {
			return 0, false
		}
		count, err := strconv.Atoi(n[1])
		if err != nil {
			return 0, false
		}
		next := time.Duration(count + 1)
		switch n[2] {
		case "second":
			return next*time.Second + slack, true
		case "minute":
			return next*time.Minute + slack, true
		case "hour":
			// Rounded to the hour, not floored.
			return time.Duration(count)*time.Hour + 30*time.Minute + slack, true
		case "day":
			return next*day + slack, true
		case "week":
			return next*7*day + slack, true
		case "month":
			return next*30*day + slack, true
		default:
			return next*365*day + slack, true
		}
	}
}

// oomKilled reads Docker's verdict for a container the listing shows exited
// 137, from the cache when the exit it holds is still the one the status
// describes. A status that says it exited more recently than the cached
// finish is a later run, and is asked again.
func (c *Client) oomKilled(ctx context.Context, ct *Container, now time.Time) bool {
	c.oom.mu.Lock()
	cached, ok := c.oom.seen[ct.ID]
	c.oom.mu.Unlock()
	// A status that says a later exit than the one kept is a new question,
	// and the kept verdict is another run's.
	later := false
	if ok {
		if atMost, known := exitedAtMost(ct.Status); known && ct.said(now).Sub(cached.finished) > atMost {
			later = true
		}
		if !later && now.Sub(cached.asked) < askAgainAfter(ct.ID) {
			return cached.killed
		}
	}
	insp, err := c.inspectContainer(ctx, ct.ID)
	if err != nil || insp.State == nil {
		// A read that failed keeps what was known of this exit, so a card
		// does not flip for one frame; nothing known, or a later exit, is no
		// verdict.
		return ok && !later && cached.killed
	}
	finished, err := time.Parse(time.RFC3339Nano, insp.State.FinishedAt)
	if err != nil {
		finished = now
	}
	verdict := oomVerdict{finished: finished, killed: insp.State.OOMKilled, asked: now}
	c.oom.mu.Lock()
	if c.oom.seen == nil {
		c.oom.seen = make(map[string]oomVerdict)
	}
	if _, kept := c.oom.seen[ct.ID]; kept || len(c.oom.seen) < oomVerdictsKept ||
		c.evictOlderOOMVerdict(verdict.finished) {
		c.oom.seen[ct.ID] = verdict
	}
	c.oom.mu.Unlock()
	return verdict.killed
}

// evictOlderOOMVerdict makes room past the bound for an exit at `finished`:
// it drops the kept verdict whose exit is oldest when that one is older, and
// says whether it did. Called with the lock held; a walk of the map, which
// only a host with more 137s standing than the bound ever pays.
func (c *Client) evictOlderOOMVerdict(finished time.Time) bool {
	oldest, at := "", time.Time{}
	for id, verdict := range c.oom.seen {
		if oldest == "" || verdict.finished.Before(at) {
			oldest, at = id, verdict.finished
		}
	}
	if oldest == "" || !at.Before(finished) {
		return false
	}
	delete(c.oom.seen, oldest)
	return true
}

// keepOOMVerdicts drops the verdicts of containers a complete listing no
// longer has: removed, they are never listed again to be forgotten.
func (c *Client) keepOOMVerdicts(list []Container) {
	c.oom.mu.Lock()
	defer c.oom.mu.Unlock()
	if len(c.oom.seen) == 0 {
		return
	}
	listed := make(map[string]bool, len(list))
	for _, ct := range list {
		listed[ct.ID] = true
	}
	for id := range c.oom.seen {
		if !listed[id] {
			delete(c.oom.seen, id)
		}
	}
}

// forgetOOMVerdict drops a container's verdict once the listing shows it not
// exited: it has started again, and its next exit is a new question.
func (c *Client) forgetOOMVerdict(id string) {
	c.oom.mu.Lock()
	delete(c.oom.seen, id)
	c.oom.mu.Unlock()
}
