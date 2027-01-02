package dockerx

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/events"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// The container listing kept between requests.
//
// Listing is the dearest thing the dashboard asks the Engine: with the
// containerd image store the daemon reads every container's image manifests
// again for each listing, about half a processor-second for twenty-six
// containers, where an inspection is a hundredth of that. Every page of the
// Docker, Deploy, Databases and Network areas lists, most of them more than
// once and all of them on a timer, and the live container feed lists every two
// seconds, for an answer that changes when a container does.
//
// So one unfiltered listing is kept, under the rules inspections are kept by
// (inspect_cache.go) and some of its own:
//
//   - nothing is kept while the event stream is not connected, or longer than
//     listingAge whatever was heard;
//   - any event that could change a line of it drops it, and a listing that
//     was out when one arrived is answered to whoever waits for it and not
//     kept;
//   - so does any change this client makes itself, once the Engine has
//     answered it (engineTransport): the page drawn after a Stop shows the stop,
//     whether or not its event has arrived yet;
//   - a listing asked for within listingSettles of an event the daemon sends
//     before its listings show the change (settlesLate) is answered and not
//     kept;
//   - it serves only reads that were marked as made to show something
//     (ReadToShow). A deployment's checks, a mutation's preconditions and
//     everything else unmarked ask the Engine as they always did.
//
// A read of the running containers, or of the ones with some labels, is taken
// from the same listing, as the Engine's own filters would.
type listingCache struct {
	mu sync.Mutex
	// following and from are inspectCache's: whether the event stream is
	// connected, and when an answer may first be kept.
	following bool
	from      time.Time
	// settled is when listings show what the last settlesLate event said. One
	// asked for before that may be from before the change.
	settled time.Time
	// generation moves whenever what is kept may have stopped being true.
	generation uint64
	kept       *listingRead
	// flight is a listing that is out and that nothing has overtaken yet; a
	// reader who arrives now may wait for it.
	flight *listingRead
}

// listingRead is one unfiltered listing. items, answered and err are written
// before done closes, and items and all it points at are never written again:
// readers share it.
type listingRead struct {
	done     chan struct{}
	asked    time.Time
	answered time.Time
	items    []container.Summary
	err      error
}

const (
	// listingAge bounds a kept listing: long enough that the feed's two-second
	// beat and a screen of polls share one, short enough that an event Docker
	// dropped is not missed for longer than a page would have waited anyway.
	listingAge = 15 * time.Second
	// listingSettles is how long after a settlesLate event a listing may still
	// be from before it.
	listingSettles = time.Second
	// listingWithin bounds a listing nobody may be waiting for any more.
	listingWithin = 30 * time.Second
)

type readToShowKey struct{}

// ReadToShow marks a context whose container listings are only going to be
// shown, or turned into a figure, so they may be answered from the one kept
// since the Engine last reported a change. Never mark a read a change is
// decided on: false takes the mark off again.
func ReadToShow(ctx context.Context, show bool) context.Context {
	return context.WithValue(ctx, readToShowKey{}, show)
}

func readsToShow(ctx context.Context) bool {
	show, _ := ctx.Value(readToShowKey{}).(bool)
	return show
}

// MarkGETs marks every GET as made to show something, and every other
// request as not, whatever the context it came in with says: the assistant's
// calls reach the router with the context of the request that asked for them.
func MarkGETs(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		show := r.Method == http.MethodGet || r.Method == http.MethodHead
		next.ServeHTTP(w, r.WithContext(ReadToShow(r.Context(), show)))
	})
}

// follow records the event stream connecting or ending, as
// inspectCache.follow does.
func (k *listingCache) follow(connected bool, now time.Time) {
	k.mu.Lock()
	k.following, k.from = connected, now.Add(followingSettles)
	k.dropLocked()
	k.mu.Unlock()
}

// changed says that a container, or what a listing says of one, may be
// different from now on.
func (k *listingCache) changed() {
	k.mu.Lock()
	k.dropLocked()
	k.mu.Unlock()
}

// current is the generation a read that begins now belongs to.
func (k *listingCache) current() uint64 {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.generation
}

func (k *listingCache) dropLocked() {
	k.generation++
	k.kept, k.flight = nil, nil
}

// heard drops the listing for an event that can change one.
func (k *listingCache) heard(msg events.Message, now time.Time) {
	if !changesListing(msg) {
		return
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	if settlesLate(msg) {
		k.settled = now.Add(listingSettles)
	}
	k.dropLocked()
}

// settlesLate knows the events the daemon sends while it is still making the
// change: it reports a container joining or leaving a network, pausing and
// unpausing before it writes the state its listings are read from.
func settlesLate(msg events.Message) bool {
	return msg.Type == events.NetworkEventType ||
		msg.Type == events.ContainerEventType && (msg.Action == events.ActionPause || msg.Action == events.ActionUnPause)
}

// changesListing leaves out only what cannot change a line of a listing: the
// daemon answering a question about a container, or copying out of it, and
// the events of volumes, builders and plugins, which a listing does not name.
// An image's do count, since the listing says a container's image by the tag
// that is on it now; so do a network's, whose joins and leaves change its
// addresses.
func changesListing(msg events.Message) bool {
	switch msg.Type {
	case events.ContainerEventType:
		action, _, _ := strings.Cut(string(msg.Action), ":")
		switch events.Action(action) {
		case events.ActionTop, events.ActionResize, events.ActionAttach, events.ActionDetach,
			events.ActionExport, events.ActionCommit, events.ActionArchivePath, events.ActionCopy:
			return false
		}
		return !strings.HasPrefix(action, "exec_")
	case events.ImageEventType:
		return msg.Action != events.ActionPush && msg.Action != events.ActionSave
	case events.NetworkEventType, events.DaemonEventType:
		return true
	default:
		return false
	}
}

// read is the unfiltered listing: the kept one, the one that is out, or a new
// one, which list asks for. Not kept (nil, false) while the event stream is not
// connected, when nothing would say that it stopped being true.
func (k *listingCache) read(ctx context.Context, now time.Time, list func(context.Context) ([]container.Summary, error)) (*listingRead, bool) {
	k.mu.Lock()
	if !k.following || now.Before(k.from) {
		k.mu.Unlock()
		return nil, false
	}
	if k.kept != nil && now.Sub(k.kept.asked) < listingAge {
		defer k.mu.Unlock()
		return k.kept, true
	}
	read := k.flight
	if read == nil {
		read = &listingRead{done: make(chan struct{}), asked: now}
		k.flight = read
		generation := k.generation
		// Outside any one reader's request: another may be waiting when this
		// one leaves, and what it finds is the next reader's answer.
		go func() {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), listingWithin)
			defer cancel()
			read.err = safego.Try(nil, "container listing", func() error {
				var err error
				read.items, err = list(ctx)
				return err
			})
			read.answered = time.Now()
			k.mu.Lock()
			if k.generation == generation {
				k.flight = nil
				if read.err == nil && !read.asked.Before(k.settled) {
					k.kept = read
				}
			}
			k.mu.Unlock()
			close(read.done)
		}()
	}
	k.mu.Unlock()
	select {
	case <-ctx.Done():
		return &listingRead{err: ctx.Err()}, true
	case <-read.done:
		return read, true
	}
}

// engineList is the Engine's container listing, running containers only or
// all, with the labels asked for, and the moment its words ("Up 3 minutes")
// speak of. What it returns may be shared with other readers.
func (c *Client) engineList(ctx context.Context, all bool, labels map[string]string) ([]container.Summary, time.Time, error) {
	if err := ctx.Err(); err != nil {
		return nil, time.Time{}, err
	}
	cli, err := c.api(ctx)
	if err != nil {
		return nil, time.Time{}, err
	}
	if readsToShow(ctx) {
		now := time.Now()
		read, ok := c.listing.read(ctx, now, func(ctx context.Context) ([]container.Summary, error) {
			return cli.ContainerList(ctx, container.ListOptions{All: true})
		})
		if ok {
			if read.err != nil {
				return nil, time.Time{}, read.err
			}
			return read.pick(all, labels, time.Now()), read.answered, nil
		}
	}
	items, err := cli.ContainerList(ctx, container.ListOptions{All: all, Filters: labelFilters(labels)})
	return items, time.Now(), err
}

// followed and heard are the event log's word to both caches.
func (c *Client) followed(connected bool, now time.Time) {
	c.inspections.follow(connected, now)
	c.listing.follow(connected, now)
}

func (c *Client) heard(msg events.Message) {
	c.inspections.heard(msg)
	c.listing.heard(msg, time.Now())
}

// pick is the part of a listing a narrower one would have been, its counts of
// seconds brought up to now.
func (r *listingRead) pick(all bool, labels map[string]string, now time.Time) []container.Summary {
	out := make([]container.Summary, 0, len(r.items))
	for _, item := range r.items {
		if !all && !runs(item.State) || !carries(item.Labels, labels) {
			continue
		}
		item.Status = statusAfter(item.Status, now.Sub(r.answered))
		out = append(out, item)
	}
	return out
}

// runs says whether a listing that was not asked for stopped containers has
// one in this state. The Engine counts a paused container, and one between two
// restarts, as running.
func runs(state string) bool {
	return state == container.StateRunning || state == container.StatePaused || state == container.StateRestarting
}

var statusSeconds = regexp.MustCompile(`(?:Less than a second|\b\d+ seconds?)`)

// statusAfter is a listing's status some time later. Only an age still counted
// in seconds is said again, in the words the Engine has for it: a minute or
// more is out by listingAge at the most, which is less than the word leaves
// open.
func statusAfter(status string, later time.Duration) string {
	if later < time.Second {
		return status
	}
	at := statusSeconds.FindStringIndex(status)
	if at == nil {
		return status
	}
	count, _, _ := strings.Cut(status[at[0]:at[1]], " ")
	seconds, _ := strconv.Atoi(count)
	seconds += int(later / time.Second)
	words := fmt.Sprintf("%d seconds", seconds)
	switch {
	case seconds == 1:
		words = "1 second"
	case seconds >= 120:
		words = fmt.Sprintf("%d minutes", seconds/60)
	case seconds >= 60:
		words = "About a minute"
	}
	return status[:at[0]] + words + status[at[1]:]
}
