package dockerx

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/docker/docker/api/types/events"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// The Docker event stream, kept rather than merely forwarded.
//
// Everything the daemon does emits an event: a container started, an image
// pulled, a network created, a container killed by the OOM reaper. Docker
// keeps none of them — `docker events` shows you what happens from the moment
// you run it, which means the answer to "what happened at 04:00" is nowhere,
// and the answer to "why did this container restart" is a shrug.
//
// This is the same argument the metrics recorder in internal/metrics makes
// about samples, and it has the same answer: the dashboard is a long-running
// process that is already connected to the thing producing the record, so it
// should be listening while nobody is looking. The buffer is in memory and
// bounded; everything this dashboard itself did is in the audit table, which
// survives a restart. What the daemon did on its own to a *deployment's*
// containers is the one part of the stream worth a table of its own, and
// EventStore (events_store.go) keeps that part: it hears every event the ring
// records, through Keep, and writes down the ones a deployment owns.

// Event is one thing that happened, in a shape the UI can render directly.
type Event struct {
	Time time.Time `json:"time,omitzero"`
	// Type is Docker's object class: container, image, volume, network,
	// daemon, plugin.
	Type   string `json:"type"`
	Action string `json:"action"`
	// Name is the human-facing name of whatever it happened to, resolved from
	// the event's own attributes — Docker puts the container name in there,
	// so this does not cost an inspect against an object that may already be
	// gone.
	Name     string `json:"name"`
	ID       string `json:"id,omitempty"`
	Image    string `json:"image,omitempty"`
	Stack    string `json:"stack,omitempty"`
	ExitCode string `json:"exitCode,omitempty"`
	// Signal is what a kill sent, as Docker names it ("15", "SIGKILL"): a
	// stop's TERM and the OOM reaper's KILL are the same action with a
	// different number in here.
	Signal string `json:"signal,omitempty"`
	// Requested is set on a row read back from the store, and on an exit a
	// deployment's feed settles: the stop or kill was asked of the daemon, or
	// this exit was asked for — a kill that ends a process just before it or
	// the stop just after it (events_asked.go) — as against a process that
	// fell over on its own. The ring does not carry it; the store works it
	// out as the stream passes.
	Requested bool `json:"requested,omitempty"`
	// Service is the compose service, which is what a stack's log names a
	// container by: `db`, where the event's name is `shop-db-1`.
	Service string `json:"service,omitempty"`
	// Container is the container a network's connect or disconnect moved.
	// Docker names only its id there, so the reader joins it to a name.
	Container string `json:"container,omitempty"`
	// Message is the event as a sentence. The raw pair — "container", "die" —
	// is precise and means nothing to somebody who has not read the event
	// reference, and this is the layer where that gets fixed once rather than
	// in every component that shows an event.
	Message string `json:"message"`
	// Level lets the feed be scanned rather than read: "error" for the
	// handful of actions that mean something broke, "notice" for the ones
	// worth noticing, "info" for the rest.
	Level string `json:"level"`

	// Source is who did this, as far as the event itself can say: "compose"
	// when the object carries compose's project labels, "daemon" for something
	// Docker did on its own — a restart policy firing, an OOM kill — and
	// "docker" otherwise.
	//
	// "The dashboard did this" cannot be read from the event: Docker records
	// what happened, never who asked. That answer comes from correlating
	// against the audit log, which the API layer does, and which is why
	// Trigger below is separate from this.
	Source string `json:"source"`

	// Trigger is the audit entry this event was caused by, when one can be
	// matched. The distinction it makes is the one an operator actually wants
	// on an unexplained restart: something in this dashboard did it, or
	// something outside it did.
	Trigger *EventTrigger `json:"trigger,omitempty"`

	// Owner carries the dashboard's own labels off the object this happened
	// to — for a deployment's container, which environment and release it
	// belonged to. Docker puts every label in the actor's attributes, and
	// keeping this one namespace is what lets a project page show its own
	// restarts and OOM kills without inspecting a container that is by then
	// already gone. Only the dashboard's prefix is kept: an arbitrary image's
	// label set is unbounded and none of it is ours to render.
	Owner map[string]string `json:"owner,omitempty"`
}

// ownerLabelPrefix is the namespace the dashboard stamps on what it creates.
const ownerLabelPrefix = "io.just-dashboard."

// EventTrigger links a Docker event to the dashboard action that caused it.
type EventTrigger struct {
	AuditID int64  `json:"auditId"`
	Action  string `json:"action"`
	Actor   string `json:"actor"`
	// Confidence is always "likely": the match is a time window and a target
	// name, not a causal record, and two things happening within a few seconds
	// of each other is evidence rather than proof.
	Confidence string `json:"confidence"`
}

// eventBufferSize is roughly an hour of a busy host, and a week of a quiet
// one. A container in a tight restart loop can emit four events a second, so
// the bound is what stops one broken container from evicting the record of
// everything else — which is exactly when the record matters most.
const eventBufferSize = 2000

// EventLog follows the daemon's event stream and keeps the recent past.
type EventLog struct {
	client *Client
	log    *slog.Logger

	mu     sync.RWMutex
	buffer []Event
	// next is the write cursor into a ring, so keeping N events costs no
	// allocation and no copying per event.
	next   int
	filled bool
	// joins is a network's joins and leaves, kept apart (events_joins.go).
	joins   eventRing
	subs    map[int]subscriber
	nextSub int
	// keepers hear every event as it is recorded, in the recording
	// goroutine and in order, which a subscriber's channel does not promise:
	// a slow subscriber is dropped frames, and a record kept past the
	// process cannot afford to miss the one OOM kill in a burst of starts.
	keepers []func(Event)
	// running reports whether the stream is currently connected, so the UI
	// can distinguish "nothing happened" from "not listening".
	running bool
	since   time.Time
}

func (c *Client) NewEventLog(log *slog.Logger) *EventLog {
	return &EventLog{
		client: c,
		log:    log,
		buffer: make([]Event, eventBufferSize),
		joins:  newEventRing(joinBufferSize),
		subs:   map[int]subscriber{},
	}
}

// Start follows the stream until the context ends, reconnecting on failure.
//
// Docker being unavailable is not an error here: a host with no daemon still
// serves the rest of the dashboard, and a recorder that logged a failure every
// five seconds would be the noisiest thing in the process log.
func (e *EventLog) Start(ctx context.Context) {
	safego.Go(ctx, e.log, "docker event log", func(ctx context.Context) {
		backoff := time.Second
		for {
			if ctx.Err() != nil {
				return
			}
			if err := e.follow(ctx); err != nil && ctx.Err() == nil {
				e.setRunning(false)
				// Logged at debug: on a host without Docker this is the
				// steady state, not an incident.
				e.log.Debug("docker event stream ended", "error", err, "retry_in", backoff)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < 30*time.Second {
				backoff *= 2
			}
		}
	})
}

func (e *EventLog) follow(ctx context.Context) error {
	if _, err := e.client.api(); err != nil {
		return err
	}
	// The stream has an Engine client of its own. A client settles its API
	// version on its first versioned request, under a lock, but Events reads
	// that version before its own request, outside the lock: on the shared
	// client, a stream opened while another request was settling it read the
	// field as it was written (the race gate caught it in 0.9.3). On its own
	// client only the stream's goroutine reads and settles it, in that order.
	cli, err := newAPIClient(e.client.host)
	if err != nil {
		return err
	}
	defer func() { _ = cli.Close() }()
	msgs, errs := cli.Events(ctx, events.ListOptions{})
	e.setRunning(true)
	for {
		select {
		case <-ctx.Done():
			return nil
		case err := <-errs:
			return err
		case msg := <-msgs:
			if worthKeeping(msg) {
				e.record(convertEvent(msg))
			}
		}
	}
}

// worthKeeping drops the events that are the daemon answering a question
// rather than something happening to the server.
//
// This is not tidiness, it is what makes the buffer work at all. A container
// with a health check that shells out emits exec_create, exec_start and
// exec_die every interval — three events per container per thirty seconds, so
// eight containers produce nearly fifty thousand a day. The ring is two
// thousand entries, so within about twenty minutes the record of an overnight
// OOM kill has been evicted by health checks reporting success. The events
// this exists to keep are precisely the rare ones.
func worthKeeping(msg events.Message) bool {
	action := string(msg.Action)
	switch {
	case strings.HasPrefix(action, "exec_"):
		return false
	case action == "top", action == "resize", action == "archive-path", action == "extract-to-dir":
		return false
	// A network's connect and disconnect are kept, in a ring of their own
	// (events_joins.go): emitted for every container a compose project
	// starts, they would crowd this one out.
	case msg.Type == events.VolumeEventType && (action == "mount" || action == "unmount"):
		return false
	case msg.Type == events.ImageEventType && action == "prune":
		return false
	default:
		return true
	}
}

func (e *EventLog) setRunning(v bool) {
	e.mu.Lock()
	e.running = v
	if v && e.since.IsZero() {
		e.since = time.Now().UTC()
	}
	e.mu.Unlock()
}

// Keep registers a function that is handed every event the log records,
// synchronously and in the order the daemon sent them. It is for the one
// reader that must not miss an event — the store that keeps a deployment's
// events past this process — and it is expected to return quickly: it runs
// on the goroutine following the daemon's stream.
func (e *EventLog) Keep(fn func(Event)) {
	e.mu.Lock()
	e.keepers = append(e.keepers, fn)
	e.mu.Unlock()
}

func (e *EventLog) record(ev Event) {
	join := ev.JoinsNetwork()
	e.mu.Lock()
	if join {
		e.joins.add(ev)
	} else {
		e.buffer[e.next] = ev
		e.next = (e.next + 1) % len(e.buffer)
		if e.next == 0 {
			e.filled = true
		}
	}
	keepers := e.keepers
	e.mu.Unlock()

	// The keepers are the deployments' store and the ingress upkeep, which
	// read a container's own events; a join is no part of either.
	if !join {
		for _, keep := range keepers {
			keep(ev)
		}
	}
	// Sent under the read lock: a subscriber that stops closes its channel
	// under the write lock, so a send never meets a closed channel (which
	// panics, and took the whole dashboard down when a socket closed while
	// an event was on its way to it).
	e.mu.RLock()
	defer e.mu.RUnlock()
	for _, sub := range e.subs {
		if !sub.filter.Match(ev) {
			continue
		}
		// Never block on a slow subscriber: a browser tab that has stopped
		// reading must not stall the recorder for every other reader.
		select {
		case sub.ch <- ev:
		default:
		}
	}
}

// Recent returns the buffered events, newest first.
//
// `kinds` filters by object type and `search` by any of the visible text,
// both applied here rather than in the browser: the buffer is two thousand
// entries and sending all of them so the client can show forty is bandwidth
// spent on nothing, in the same spirit as the server-side log filtering the
// rest of the dashboard already does.
func (e *EventLog) Recent(limit int, kinds []string, search string) []Event {
	return e.Find(limit, EventFilter{Kinds: kinds, Search: search})
}

// EventFilter is the question one reader asks of the buffer: the host feed
// narrows by kind and text, a container's page by the container, a stack's
// by its compose project, a network's by the network.
type EventFilter struct {
	Kinds  []string
	Search string
	// Container is a container's id — the whole of it, or twelve characters
	// or more of its start — or its name. A name matches every container
	// that has carried it, which is what a name is asked for; the pages ask
	// by id, so a container recreated under the same name is not this one.
	Container string
	// Stack is a compose project, matched against the label compose writes.
	Stack string
	// Network is a network's id — the whole of it, or twelve characters or
	// more of its start — or its name, and keeps only network events. A name
	// matches every network that has carried it, as a container's does.
	Network string
}

// asksForNetworks is whether the question is about networks alone — one of
// them, or the network kind and no other — which is the only question a
// network's joins and leaves answer (events_joins.go). A question that also
// asks about containers, as a deployment's does, already has each join in
// that container's start, and a ring of joins merged into its scan would
// push out older events it reads for.
func (f EventFilter) asksForNetworks() bool {
	if f.Network != "" {
		return true
	}
	// An empty name narrows nothing, as in wantsKind: "network," is networks.
	named := false
	for _, kind := range f.Kinds {
		switch kind {
		case "":
		case "network":
			named = true
		default:
			return false
		}
	}
	return named
}

// Match reports whether an event answers the filter.
func (f EventFilter) Match(ev Event) bool {
	if !f.wantsKind(ev.Type) {
		return false
	}
	if ev.JoinsNetwork() && !f.asksForNetworks() {
		return false
	}
	if needle := strings.ToLower(strings.TrimSpace(f.Search)); needle != "" &&
		!strings.Contains(strings.ToLower(ev.Message+" "+ev.Name+" "+ev.Image), needle) {
		return false
	}
	if f.Container != "" {
		if ev.Type != "container" {
			return false
		}
		byID := ev.ID == f.Container || (len(f.Container) >= 12 && strings.HasPrefix(ev.ID, f.Container))
		if !byID && ev.Name != f.Container {
			return false
		}
	}
	if f.Stack != "" && ev.Stack != f.Stack {
		return false
	}
	if f.Network != "" {
		if ev.Type != "network" {
			return false
		}
		byID := ev.ID == f.Network || (len(f.Network) >= 12 && strings.HasPrefix(ev.ID, f.Network))
		if !byID && ev.Name != f.Network {
			return false
		}
	}
	return true
}

// wantsKind is the kinds test. An empty name is what splitting "" or "a,,b"
// leaves, and it narrows nothing: no kind named is every kind.
func (f EventFilter) wantsKind(kind string) bool {
	named := false
	for _, k := range f.Kinds {
		if k == kind {
			return true
		}
		named = named || k != ""
	}
	return !named
}

// Find returns the buffered events the filter keeps, newest first.
//
// The filter is applied while the ring is walked rather than to a slice of
// its newest entries: one container's events are a small fraction of a busy
// host's, and a limit taken first would answer a quiet container with the
// last two hundred events of every other one and none of its own.
func (e *EventLog) Find(limit int, f EventFilter) []Event {
	e.mu.RLock()
	defer e.mu.RUnlock()

	if limit <= 0 || limit > eventBufferSize {
		limit = 200
	}

	out := make([]Event, 0, limit)
	count := len(e.buffer)
	if !e.filled {
		count = e.next
	}
	for i := 0; i < count && len(out) < limit; i++ {
		// Walk backwards from the newest.
		idx := (e.next - 1 - i + len(e.buffer)) % len(e.buffer)
		ev := e.buffer[idx]
		if ev.Time.IsZero() || !f.Match(ev) {
			continue
		}
		out = append(out, ev)
	}
	// A network's joins are a ring of their own, merged in by time where the
	// question is about networks.
	if f.asksForNetworks() {
		out = mergeNewest(out, e.joins.find(limit, f), limit)
	}
	return out
}

// Status says whether the stream is connected and since when, so an empty feed
// can explain itself.
func (e *EventLog) Status() (running bool, since time.Time, buffered int) {
	e.mu.RLock()
	defer e.mu.RUnlock()
	count := e.next
	if e.filled {
		count = len(e.buffer)
	}
	return e.running, e.since, count
}

// KeptSince is when the record a reader is shown starts: when the stream was
// first followed, or, once the ring has overwritten its oldest events, the
// oldest event it still holds. "Watching since" the first moment claimed a
// week of history a busy host's ring had already dropped. Zero before the
// stream has been followed at all.
func (e *EventLog) KeptSince() time.Time {
	e.mu.RLock()
	defer e.mu.RUnlock()
	if e.filled {
		if oldest := e.buffer[e.next].Time; oldest.After(e.since) {
			return oldest
		}
	}
	return e.since
}

// KeptSinceFor is KeptSince for one question: a network's, which reads the
// join ring too, starts at the later of the two rings' starts, since an
// answer missing from either is not evidence it did not happen.
func (e *EventLog) KeptSinceFor(f EventFilter) time.Time {
	kept := e.KeptSince()
	if !f.asksForNetworks() || kept.IsZero() {
		return kept
	}
	e.mu.RLock()
	oldest := e.joins.oldest()
	e.mu.RUnlock()
	if oldest.After(kept) {
		return oldest
	}
	return kept
}

// Covers reports whether the buffer still holds everything the daemon said
// from t until now: the stream has been followed since before t and the ring
// has not overwritten anything that old. Only then is an event missing from
// the buffer evidence that it did not happen. A reconnect after the daemon
// restarted is not seen here; the containers it stopped are stopped again by
// the restart itself.
func (e *EventLog) Covers(t time.Time) bool {
	e.mu.RLock()
	defer e.mu.RUnlock()
	if !e.running || e.since.IsZero() || e.since.After(t) {
		return false
	}
	if !e.filled {
		return true
	}
	// The slot about to be written is the oldest one kept.
	oldest := e.buffer[e.next].Time
	return !oldest.After(t)
}

// subscriber is one reader following the stream as it happens.
type subscriber struct {
	ch chan Event
	// filter is its question, and it is handed only the events that answer
	// it (subscribe).
	filter EventFilter
}

// Subscribe returns a channel of events as they arrive, and a function to stop.
//
// A network's joins and leaves are not among them, as they were not before
// they were kept: every start and stop writes one per network, and in a
// subscriber's buffer of 64 they would push out the container events it
// follows — the tailnet shares' container starts, a deployment's own exits.
// A reader asking about networks subscribes with SubscribeFor.
func (e *EventLog) Subscribe() (<-chan Event, func()) {
	return e.subscribe(EventFilter{})
}

// SubscribeFor is Subscribe for one question: it is handed only the events
// the filter matches, so a question about networks alone (a network's page,
// the Networks list's recent changes) is handed the joins and leaves too,
// and any question is handed nothing it would throw away.
func (e *EventLog) SubscribeFor(f EventFilter) (<-chan Event, func()) {
	return e.subscribe(f)
}

// subscribe hands the subscriber what its filter matches, and nothing else.
// A send that finds its buffer of 64 full is dropped, never waited for, so
// an event a reader would only throw away must not take a slot from one it
// reads: a restart loop on another network, six joins and leaves a cycle,
// would push a network page's own join out of it.
func (e *EventLog) subscribe(f EventFilter) (<-chan Event, func()) {
	ch := make(chan Event, 64)
	e.mu.Lock()
	id := e.nextSub
	e.nextSub++
	e.subs[id] = subscriber{ch: ch, filter: f}
	e.mu.Unlock()
	var once sync.Once
	return ch, func() {
		once.Do(func() {
			e.mu.Lock()
			defer e.mu.Unlock()
			delete(e.subs, id)
			close(ch)
		})
	}
}

func convertEvent(msg events.Message) Event {
	attrs := msg.Actor.Attributes
	if attrs == nil {
		attrs = map[string]string{}
	}
	ev := Event{
		Type:     string(msg.Type),
		Action:   string(msg.Action),
		ID:       msg.Actor.ID,
		Name:     attrs["name"],
		Image:    attrs["image"],
		Stack:    attrs[labelProject],
		Service:  attrs[labelService],
		ExitCode: attrs["exitCode"],
		Signal:   attrs["signal"],
	}
	if ev.Type == "network" {
		ev.Container = attrs["container"]
	}
	for key, value := range attrs {
		if !strings.HasPrefix(key, ownerLabelPrefix) {
			continue
		}
		if ev.Owner == nil {
			ev.Owner = map[string]string{}
		}
		ev.Owner[strings.TrimPrefix(key, ownerLabelPrefix)] = value
	}
	if msg.TimeNano > 0 {
		ev.Time = time.Unix(0, msg.TimeNano).UTC()
	} else if msg.Time > 0 {
		ev.Time = time.Unix(msg.Time, 0).UTC()
	} else {
		ev.Time = time.Now().UTC()
	}
	if ev.Name == "" {
		// Images and volumes identify themselves by the id, which for an
		// image is its tag and for a volume is its name.
		ev.Name = ShortID(msg.Actor.ID)
	}
	ev.Source = eventSource(ev)
	ev.Level, ev.Message = describeEvent(ev)
	return ev
}

// eventSource says what kind of thing produced an event, from the event alone.
//
// Deliberately does not try to say "the dashboard did this": Docker records
// what happened and never who asked, so any claim about a human actor has to
// come from the audit log. What can be read here is whether compose owns the
// object, and whether the daemon acted on its own.
func eventSource(ev Event) string {
	switch {
	case ev.Type == "daemon":
		return "daemon"
	case ev.Action == "oom" || ev.Action == "die" || strings.HasPrefix(ev.Action, "health_status"):
		// Nobody asks for these. They are the daemon and the kernel reporting
		// something that happened to a container rather than to it.
		return "daemon"
	case ev.Stack != "":
		return "compose"
	default:
		return "docker"
	}
}

// describeEvent turns the object/action pair into a sentence and a severity.
//
// The list is deliberately not exhaustive. Docker emits about seventy actions
// and most of them — `exec_start`, `top`, `archive-path` — are the daemon
// answering a question, not something that happened to the server. Those fall
// through to a generic rendering rather than being enumerated, so the feed
// stays a record of changes rather than an API access log.
func describeEvent(ev Event) (level, message string) {
	name := ev.Name
	switch ev.Type {
	case "container":
		switch ev.Action {
		case "create":
			return "info", name + " was created"
		case "start":
			return "notice", name + " started"
		case "stop":
			return "notice", name + " was asked to stop"
		case "die":
			if ev.ExitCode != "" && ev.ExitCode != "0" {
				return "error", fmt.Sprintf("%s exited with status %s", name, ev.ExitCode)
			}
			return "notice", name + " exited cleanly"
		case "kill":
			return "notice", name + " was killed"
		case "oom":
			// The single most useful event Docker emits, and the one that is
			// nowhere to be found afterwards without this.
			return "error", name + " ran out of memory"
		case "restart":
			return "notice", name + " restarted"
		case "pause":
			return "notice", name + " was paused"
		case "unpause":
			return "notice", name + " was resumed"
		case "destroy":
			return "notice", name + " was removed"
		case "rename":
			return "info", name + " was renamed"
		case "update":
			return "info", name + "'s limits were changed"
		case "health_status: healthy":
			return "notice", name + " is healthy again"
		case "health_status: unhealthy":
			return "error", name + " is failing its health check"
		}
		if strings.HasPrefix(ev.Action, "health_status") {
			return "notice", name + ": " + ev.Action
		}
	case "image":
		switch ev.Action {
		case "pull":
			return "notice", "pulled " + name
		case "push":
			return "info", "pushed " + name
		case "delete":
			return "notice", "deleted image " + name
		case "tag":
			return "info", "tagged " + name
		case "untag":
			return "info", "untagged " + name
		}
	case "volume":
		switch ev.Action {
		case "create":
			return "info", "created volume " + name
		case "destroy":
			return "notice", "deleted volume " + name
		case "mount":
			return "info", "volume " + name + " was mounted"
		case "unmount":
			return "info", "volume " + name + " was unmounted"
		}
	case "network":
		switch ev.Action {
		case "create":
			return "info", "created network " + name
		case "destroy":
			return "notice", "deleted network " + name
		case "connect":
			return "info", "a container joined network " + name
		case "disconnect":
			return "info", "a container left network " + name
		}
	case "daemon":
		return "notice", "the Docker daemon " + ev.Action
	}
	return "info", strings.TrimSpace(ev.Type + " " + ev.Action + " " + name)
}
