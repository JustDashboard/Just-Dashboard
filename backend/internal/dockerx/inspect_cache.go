package dockerx

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/events"
)

// Inspections kept between requests.
//
// A listing asks the Engine for every running container's inspection, because
// uptime, limits and health are nowhere else, and nearly every page of the
// dashboard lists: forty containers were forty-one calls for each open page
// at each of its polls, and forty-one more every two seconds behind the
// containers socket, for answers that change when somebody does something to a
// container and not otherwise.
//
// Docker says when that is. The event log follows the daemon's stream for the
// life of the process, so an inspection is kept until the daemon reports an
// event about its container, and every rule here is about not trusting that
// further than it goes:
//
//   - nothing is kept while the stream is not connected, and everything is
//     dropped when it connects, since what happened in between was not heard;
//   - an inspection that was out when an event arrived is not kept, because it
//     may be from either side of it;
//   - a kept inspection whose state, health or start contradicts the listing's
//     own words is dropped and read again (agrees). The listing is asked for,
//     or kept by stricter rules than these (listing_cache.go), so a restart
//     made here shows even while its event is still on the way;
//   - nothing is kept longer than inspectionAge, whatever was or was not heard.
//
// It serves the listings and the reads scoped by WithReadSnapshot of a context
// marked ReadToShow, as a kept listing does. Everything else asks the Engine:
// what is not marked, a listing's inspections included, and an Inspect outside
// a snapshot, so a page about one container, and every check made before a
// change, has the daemon's answer of that moment.
type inspectCache struct {
	mu sync.Mutex
	// following is set while the event stream is connected; from is when
	// inspections may first be kept, a moment after it connected, because the
	// daemon answers the request before it has subscribed it.
	following bool
	from      time.Time
	kept      map[string]*keptInspection
}

type keptInspection struct {
	// at is when the inspection was asked for; zero while it is still out.
	at       time.Time
	response container.InspectResponse
	// raw is the answer as the daemon wrote it, for InspectRunning.
	raw []byte
}

const (
	inspectionAge = time.Minute
	// followingSettles is the wait after the stream connects before anything
	// is kept.
	followingSettles = time.Second
	// inspectionsKept bounds the cache on a host with thousands of
	// containers, or one whose list is never read whole (keepListed).
	inspectionsKept = 2000
)

// follow records the event stream connecting or ending. Either way nothing
// kept until now is worth anything.
func (k *inspectCache) follow(connected bool, now time.Time) {
	k.mu.Lock()
	k.following, k.from, k.kept = connected, now.Add(followingSettles), nil
	k.mu.Unlock()
}

// heard drops what is kept of the container an event is about: its own
// events, and a network's, whose joins and leaves change its addresses. The
// exec events of a health check are the daemon at work and change nothing an
// inspection says.
func (k *inspectCache) heard(msg events.Message) {
	id := ""
	switch msg.Type {
	case events.ContainerEventType:
		if strings.HasPrefix(string(msg.Action), "exec_") {
			return
		}
		id = msg.Actor.ID
	case events.NetworkEventType:
		id = msg.Actor.Attributes["container"]
	}
	if id != "" {
		k.forget(id)
	}
}

// forget drops one container's inspection, and keeps one that is out from
// being kept when it lands (keep).
func (k *inspectCache) forget(id string) {
	k.mu.Lock()
	delete(k.kept, id)
	k.mu.Unlock()
}

// forgetNamed is forget for a container the caller may have given by its name,
// or by the start of its id, as the Engine takes them.
func (k *inspectCache) forgetNamed(name string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	name = strings.TrimPrefix(name, "/")
	for id, entry := range k.kept {
		// One that is still out has no name to go by yet, and may be this one.
		if strings.HasPrefix(id, name) || entry.response.ContainerJSONBase == nil ||
			strings.TrimPrefix(entry.response.Name, "/") == name {
			delete(k.kept, id)
		}
	}
}

// get is the inspection kept for a container.
func (k *inspectCache) get(id string, now time.Time) (keptInspection, bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	entry := k.kept[id]
	if entry == nil || entry.at.IsZero() || now.Sub(entry.at) >= inspectionAge {
		return keptInspection{}, false
	}
	return *entry, true
}

// begin is called before an inspection is asked for, and returns the place
// its answer goes; nil when it is not to be kept.
func (k *inspectCache) begin(id string, now time.Time) *keptInspection {
	k.mu.Lock()
	defer k.mu.Unlock()
	if !k.following || now.Before(k.from) {
		return nil
	}
	if _, have := k.kept[id]; !have && len(k.kept) >= inspectionsKept {
		return nil
	}
	if k.kept == nil {
		k.kept = make(map[string]*keptInspection)
	}
	entry := &keptInspection{}
	k.kept[id] = entry
	return entry
}

// keep stores an answer in the place begin gave it, unless that place has
// gone: an event, a change made here or the stream ending came between. A
// container asked for by its name is not kept, because events name the id.
func (k *inspectCache) keep(id string, entry *keptInspection, asked time.Time, response container.InspectResponse, raw []byte, err error) {
	if entry == nil {
		return
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.kept[id] != entry {
		return
	}
	if err != nil || response.ContainerJSONBase == nil || response.ID != id {
		delete(k.kept, id)
		return
	}
	entry.at, entry.response, entry.raw = asked, response, raw
}

// keepListed drops the containers a complete listing no longer has.
func (k *inspectCache) keepListed(list []Container) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if len(k.kept) == 0 {
		return
	}
	listed := make(map[string]bool, len(list))
	for i := range list {
		listed[list[i].ID] = true
	}
	for id := range k.kept {
		if !listed[id] {
			delete(k.kept, id)
		}
	}
}

// keptInspection is the inspection kept for a container, for a read marked
// ReadToShow and for no other: every use of what is kept comes through here.
func (c *Client) keptInspection(ctx context.Context, id string, now time.Time) (keptInspection, bool) {
	if !readsToShow(ctx) {
		return keptInspection{}, false
	}
	return c.inspections.get(id, now)
}

// keptFor is the inspection kept for a listed container while it says what the
// listing says; one that does not is dropped.
func (c *Client) keptFor(ctx context.Context, ct *Container, now time.Time) (keptInspection, bool) {
	kept, ok := c.keptInspection(ctx, ct.ID, now)
	if ok && !agrees(ct, kept.response, ct.said(now)) {
		c.inspections.forget(ct.ID)
		return keptInspection{}, false
	}
	return kept, ok
}

// said is the moment a listed container's status speaks of.
func (ct *Container) said(now time.Time) time.Time {
	if ct.saidAt.IsZero() {
		return now
	}
	return ct.saidAt
}

// inspectListed is a listed container's inspection: the kept one, else the
// Engine's.
func (c *Client) inspectListed(ctx context.Context, ct *Container, now time.Time) (container.InspectResponse, error) {
	if kept, ok := c.keptFor(ctx, ct, now); ok {
		return kept.response, nil
	}
	return c.inspectContainer(ctx, ct.ID)
}

// inspectNow asks the Engine, and keeps the answer for the next listing. The
// bytes are the answer as the daemon wrote it.
func (c *Client) inspectNow(ctx context.Context, id string) (container.InspectResponse, []byte, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return container.InspectResponse{}, nil, err
	}
	asked := time.Now()
	entry := c.inspections.begin(id, asked)
	response, raw, err := cli.ContainerInspectWithRaw(ctx, id, false)
	c.inspections.keep(id, entry, asked, response, raw, err)
	return response, raw, err
}

// agrees says whether a kept inspection is still the run the listing
// describes: the same state, health and name, and a start no older than the
// listing's "Up 5 minutes" allows, which a container restarted since is not.
func agrees(ct *Container, kept container.InspectResponse, now time.Time) bool {
	if kept.ContainerJSONBase == nil || kept.State == nil || string(kept.State.Status) != ct.State ||
		strings.TrimPrefix(kept.Name, "/") != ct.Name {
		return false
	}
	age, up := strings.CutPrefix(ct.Status, "Up ")
	if !up {
		// The exit it names is the one that was inspected.
		code, exited := exitStatusCode(ct.Status)
		if !exited {
			return ct.State == "created"
		}
		finished, err := time.Parse(time.RFC3339Nano, kept.State.FinishedAt)
		atMost, known := exitedAtMost(ct.Status)
		return err == nil && known && code == kept.State.ExitCode && now.Sub(finished) <= atMost
	}
	words, probe, _ := strings.Cut(age, " (")
	started, err := time.Parse(time.RFC3339Nano, kept.State.StartedAt)
	atMost, known := humanAtMost(words)
	return err == nil && known && now.Sub(started) <= atMost && probeWords(kept) == strings.TrimSuffix(probe, ")")
}

// probeWords is a health check's state as the Engine writes it after "Up 5
// minutes", and "" for a container with no check.
func probeWords(kept container.InspectResponse) string {
	if kept.State.Paused {
		return "Paused"
	}
	if kept.State.Health == nil {
		return ""
	}
	switch status := string(kept.State.Health.Status); status {
	case "", string(container.NoHealthcheck):
		return ""
	case string(container.Starting):
		return "health: starting"
	default:
		return status
	}
}
