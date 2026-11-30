package dockerx

import (
	"context"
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
// the ring's eviction); Docker keeps the answer itself in `State.OOMKilled`
// until the container next starts. So the listing asks it, for the 137s only,
// once per exit: a host's feed lists every two seconds, and an inspect per
// stopped container per tick is the cost the listing exists to avoid.
type oomVerdicts struct {
	mu   sync.Mutex
	seen map[string]oomVerdict
}

type oomVerdict struct {
	finished time.Time
	killed   bool
}

// oomVerdictsKept bounds the cache: a host that churns through thousands of
// killed containers starts over rather than growing without end.
const oomVerdictsKept = 1024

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
// listing and this). False for words it does not know.
func exitedAtMost(status string) (time.Duration, bool) {
	m := exitedStatus.FindStringSubmatch(status)
	if m == nil {
		return 0, false
	}
	const slack = time.Second
	day := 24 * time.Hour
	switch words := m[2]; words {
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
	if ok {
		if atMost, known := exitedAtMost(ct.Status); !known || now.Sub(cached.finished) <= atMost {
			return cached.killed
		}
	}
	insp, err := c.inspectContainer(ctx, ct.ID)
	if err != nil || insp.State == nil {
		return false
	}
	finished, err := time.Parse(time.RFC3339Nano, insp.State.FinishedAt)
	if err != nil {
		finished = now
	}
	verdict := oomVerdict{finished: finished, killed: insp.State.OOMKilled}
	c.oom.mu.Lock()
	if c.oom.seen == nil || len(c.oom.seen) >= oomVerdictsKept {
		c.oom.seen = make(map[string]oomVerdict)
	}
	c.oom.seen[ct.ID] = verdict
	c.oom.mu.Unlock()
	return verdict.killed
}

// forgetOOMVerdict drops a container's verdict once the listing shows it not
// exited: it has started again, and its next exit is a new question.
func (c *Client) forgetOOMVerdict(id string) {
	c.oom.mu.Lock()
	delete(c.oom.seen, id)
	c.oom.mu.Unlock()
}
