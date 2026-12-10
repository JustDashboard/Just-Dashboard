package dockerx

import (
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/docker/docker/api/types/events"
)

// recorded is an event log holding these events, oldest first, as the
// follower would have recorded them.
func recorded(events ...Event) *EventLog {
	log := New("unix:///nonexistent").NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil)))
	base := time.Date(2026, 9, 27, 10, 0, 0, 0, time.UTC)
	for i, ev := range events {
		ev.Time = base.Add(time.Duration(i) * time.Second)
		ev.Level, ev.Message = describeEvent(ev)
		log.record(ev)
	}
	return log
}

func actions(events []Event) []string {
	out := []string{}
	for _, ev := range events {
		out = append(out, ev.Name+" "+ev.Action)
	}
	return out
}

const (
	webID  = "1111111111111111111111111111111111111111111111111111111111111111"
	dbID   = "2222222222222222222222222222222222222222222222222222222222222222"
	oldWeb = "3333333333333333333333333333333333333333333333333333333333333333"
)

func shopEvents() *EventLog {
	return recorded(
		Event{Type: "container", Action: "start", Name: "shop-web-1", ID: oldWeb, Stack: "shop"},
		Event{Type: "container", Action: "destroy", Name: "shop-web-1", ID: oldWeb, Stack: "shop"},
		Event{Type: "container", Action: "start", Name: "shop-web-1", ID: webID, Stack: "shop"},
		Event{Type: "container", Action: "die", Name: "shop-db-1", ID: dbID, Stack: "shop", ExitCode: "1"},
		Event{Type: "image", Action: "pull", Name: "postgres:17", ID: "postgres:17"},
		Event{Type: "container", Action: "start", Name: "shop-db-1", ID: dbID, Stack: "shop"},
		Event{Type: "container", Action: "start", Name: "blog-web-1", ID: "4444", Stack: "blog"},
		// The daemon sends a network's name and type, never its labels, so
		// compose's own network belongs to no stack as far as an event says.
		Event{Type: "network", Action: "create", Name: "shop_default", ID: "net1"},
	)
}

// A container's page asks by id, and gets that container's events only —
// not the ones of the container it replaced under the same name, and not
// its neighbours'. Twelve characters of the id are enough, as everywhere
// Docker prints one.
func TestEventsForOneContainer(t *testing.T) {
	log := shopEvents()
	for _, ref := range []string{webID, webID[:12]} {
		if got := actions(log.Find(50, EventFilter{Container: ref})); !slices.Equal(got, []string{"shop-web-1 start"}) {
			t.Fatalf("container=%s: %v", ref, got)
		}
	}
	// A name is every container that carried it, newest first.
	got := actions(log.Find(50, EventFilter{Container: "shop-web-1"}))
	want := []string{"shop-web-1 start", "shop-web-1 destroy", "shop-web-1 start"}
	if !slices.Equal(got, want) {
		t.Fatalf("container=shop-web-1: %v, want %v", got, want)
	}
	// Too short to be an id, and nobody's name: nothing, rather than every
	// container whose id happens to start with it.
	if got := log.Find(50, EventFilter{Container: "1111"}); len(got) != 0 {
		t.Fatalf("a short prefix matched %v", actions(got))
	}
}

// A stack's page asks by compose project, and the limit counts the stack's
// events rather than the host's.
func TestEventsForOneStack(t *testing.T) {
	log := shopEvents()
	got := actions(log.Find(50, EventFilter{Stack: "shop"}))
	want := []string{
		"shop-db-1 start", "shop-db-1 die", "shop-web-1 start", "shop-web-1 destroy", "shop-web-1 start",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("stack=shop: %v, want %v", got, want)
	}
	if got := actions(log.Find(2, EventFilter{Stack: "shop"})); !slices.Equal(got, []string{"shop-db-1 start", "shop-db-1 die"}) {
		t.Fatalf("the newest two of the stack's: %v", got)
	}
}

// The host feed's own filters keep their meaning: kinds by object type, an
// empty kind narrowing nothing, search over the visible text.
func TestEventsByKindAndText(t *testing.T) {
	log := shopEvents()
	if got := log.Recent(50, []string{"image"}, ""); !slices.Equal(actions(got), []string{"postgres:17 pull"}) {
		t.Fatalf("kinds=image: %v", actions(got))
	}
	if got := log.Recent(50, []string{""}, ""); len(got) != 8 {
		t.Fatalf("an empty kind narrowed the feed to %d events", len(got))
	}
	if got := log.Recent(50, nil, "EXITED with status 1"); !slices.Equal(actions(got), []string{"shop-db-1 die"}) {
		t.Fatalf("search: %v", actions(got))
	}
	if got := log.Find(50, EventFilter{Stack: "blog", Search: "shop"}); len(got) != 0 {
		t.Fatalf("every narrowing applies at once: %v", actions(got))
	}
}

// A network's connect names the container only by id, and that id is the
// whole answer to "who joined": the event's own name is the network's.
func TestNetworkEventsCarryTheContainerTheyMoved(t *testing.T) {
	ev := convertEvent(events.Message{
		Type:   events.NetworkEventType,
		Action: events.ActionConnect,
		Actor: events.Actor{
			ID:         "net1",
			Attributes: map[string]string{"container": webID, "name": "shop_default", "type": "bridge"},
		},
		TimeNano: time.Date(2026, 10, 8, 9, 0, 0, 0, time.UTC).UnixNano(),
	})
	if ev.Name != "shop_default" || ev.Container != webID || ev.Message != "a container joined network shop_default" {
		t.Fatalf("network connect = %+v", ev)
	}
	// A container's own events keep the field empty: its id is already ID.
	if ev := convertEvent(events.Message{
		Type:   events.ContainerEventType,
		Action: events.ActionStart,
		Actor:  events.Actor{ID: webID, Attributes: map[string]string{"name": "shop-web-1", "container": "x"}},
	}); ev.Container != "" {
		t.Fatalf("container start carried a container: %+v", ev)
	}
}

// An event missing from the buffer is evidence only for a moment the log was
// listening and still holds: not before the stream connected, and not once
// the ring has overwritten that far back.
func TestEventLogCoversOnlyWhatItStillHolds(t *testing.T) {
	log := recorded(Event{Type: "container", Action: "start", Name: "web", ID: webID})
	at := time.Date(2026, 9, 27, 10, 0, 0, 0, time.UTC)
	if log.Covers(at) {
		t.Fatal("a log that never connected covers nothing")
	}
	log.running, log.since = true, at.Add(-time.Hour)
	if !log.Covers(at) || log.Covers(at.Add(-2*time.Hour)) {
		t.Fatal("a connected log covers from when it connected")
	}
	for i := 0; i < eventBufferSize; i++ {
		log.record(Event{Type: "container", Action: "start", Name: "web", ID: webID, Time: at.Add(time.Duration(i+1) * time.Minute)})
	}
	if log.Covers(at) || !log.Covers(at.Add(2*time.Minute)) {
		t.Fatal("a full ring covers only back to its oldest event")
	}
	log.running = false
	if log.Covers(at.Add(2 * time.Minute)) {
		t.Fatal("a disconnected log is not listening")
	}
}

// Once the ring has overwritten its oldest events, the record starts at the
// oldest one it still holds, not when the stream was first followed: the
// page's "since" is a claim that nothing between then and now went unseen.
func TestKeptSinceFollowsTheRing(t *testing.T) {
	log := New("unix:///nonexistent").NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if got := log.KeptSince(); !got.IsZero() {
		t.Fatalf("before the stream is followed, KeptSince = %v, want zero", got)
	}
	log.setRunning(true)
	followed := log.KeptSince()
	if followed.IsZero() {
		t.Fatal("a followed stream keeps from when it was first followed")
	}
	base := followed.Add(time.Minute)
	for i := 0; i < eventBufferSize; i++ {
		log.record(Event{Type: "container", Action: "start", Time: base.Add(time.Duration(i) * time.Second)})
	}
	// A full ring cannot tell whether it has lost anything yet, so it says
	// only what it holds.
	if got := log.KeptSince(); !got.Equal(base) {
		t.Fatalf("a full ring keeps from its oldest event %v, got %v", base, got)
	}
	log.record(Event{Type: "container", Action: "start", Time: base.Add(time.Duration(eventBufferSize) * time.Second)})
	if got, want := log.KeptSince(), base.Add(time.Second); !got.Equal(want) {
		t.Fatalf("after the first overwrite KeptSince = %v, want the oldest kept %v", got, want)
	}
}

// A socket that closes while an event is on its way to it: the send and the
// close must not meet, or the send panics and takes the process with it.
func TestStoppingASubscriptionWhileAnEventIsSentDoesNotPanic(t *testing.T) {
	log := New("unix:///nonexistent").NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil)))
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			default:
				log.record(Event{Type: "container", Action: "start"})
			}
		}
	}()
	for range 20000 {
		_, unsubscribe := log.Subscribe()
		unsubscribe()
		unsubscribe() // a second stop is harmless
		_, stopFor := log.SubscribeFor(EventFilter{Kinds: []string{"container"}})
		stopFor()
	}
	close(stop)
	<-done
}

const (
	shopNetID  = "5555555555555555555555555555555555555555555555555555555555555555"
	proxyNetID = "6666666666666666666666666666666666666666666666666666666666666666"
)

func networkEvents() *EventLog {
	return recorded(
		Event{Type: "network", Action: "create", Name: "shop_default", ID: shopNetID},
		Event{Type: "network", Action: "connect", Name: "shop_default", ID: shopNetID, Container: webID},
		Event{Type: "container", Action: "start", Name: "shop-web-1", ID: webID, Stack: "shop"},
		Event{Type: "network", Action: "connect", Name: "proxy", ID: proxyNetID, Container: webID},
		Event{Type: "network", Action: "disconnect", Name: "shop_default", ID: shopNetID, Container: dbID},
		Event{Type: "network", Action: "destroy", Name: "old_default", ID: "7777"},
	)
}

// A network's page asks by id or name and gets that network's events only,
// its joins and leaves among them, newest first; twelve characters of the
// id are enough, and a container's events never answer it.
func TestEventsForOneNetwork(t *testing.T) {
	log := networkEvents()
	want := []string{"shop_default disconnect", "shop_default connect", "shop_default create"}
	for _, ref := range []string{shopNetID, shopNetID[:12], "shop_default"} {
		if got := actions(log.Find(50, EventFilter{Network: ref})); !slices.Equal(got, want) {
			t.Fatalf("network=%s: %v, want %v", ref, got, want)
		}
	}
	if got := log.Find(50, EventFilter{Network: "5555"}); len(got) != 0 {
		t.Fatalf("a short prefix matched %v", actions(got))
	}
	// The limit counts the network's events, across both rings.
	if got := actions(log.Find(2, EventFilter{Network: "shop_default"})); !slices.Equal(got, want[:2]) {
		t.Fatalf("the newest two: %v", got)
	}
}

// Joins and leaves answer only a question about networks alone: the host
// feed, a deployment's and a container's or a stack's page see what they saw
// before they were kept.
func TestJoinsAnswerOnlyAQuestionAboutNetworks(t *testing.T) {
	log := networkEvents()
	host := actions(log.Recent(50, nil, ""))
	if want := []string{"old_default destroy", "shop-web-1 start", "shop_default create"}; !slices.Equal(host, want) {
		t.Fatalf("the host feed = %v, want %v", host, want)
	}
	if got := actions(log.Find(50, EventFilter{Stack: "shop"})); !slices.Equal(got, []string{"shop-web-1 start"}) {
		t.Fatalf("stack=shop: %v", got)
	}
	kind := actions(log.Recent(50, []string{"network"}, ""))
	want := []string{"old_default destroy", "shop_default disconnect", "proxy connect", "shop_default connect", "shop_default create"}
	if !slices.Equal(kind, want) {
		t.Fatalf("kinds=network = %v, want %v", kind, want)
	}
	// A question about containers as well, a deployment's, reads no joins.
	both := actions(log.Recent(50, []string{"container", "network"}, ""))
	if want := []string{"old_default destroy", "shop-web-1 start", "shop_default create"}; !slices.Equal(both, want) {
		t.Fatalf("kinds=container,network = %v, want %v", both, want)
	}
	if !(EventFilter{Network: "x"}).Match(Event{Type: "network", Action: "connect", Name: "x"}) ||
		(EventFilter{Kinds: []string{"container", "network"}}).Match(Event{Type: "network", Action: "connect", Name: "x"}) ||
		(EventFilter{}).Match(Event{Type: "network", Action: "connect", Name: "x"}) {
		t.Fatal("Match disagrees with Find on a join")
	}
	// An empty name, what "kinds=network," splits into, names nothing, as
	// it does for wantsKind; on its own it is every kind, not networks.
	for kinds, want := range map[string]bool{"network,": true, ",network": true, ",": false, "": false} {
		if got := (EventFilter{Kinds: strings.Split(kinds, ",")}).asksForNetworks(); got != want {
			t.Errorf("kinds=%q asks for networks = %v, want %v", kinds, got, want)
		}
	}
}

// A busy host's joins fill their own ring and leave the host's alone: the
// one OOM kill an hour ago is still there after a thousand restarts' joins.
func TestJoinsNeverEvictTheHostsRecord(t *testing.T) {
	log := New("unix:///nonexistent").NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil)))
	log.setRunning(true)
	start := log.KeptSince()
	base := start.Add(time.Minute)
	log.record(Event{Type: "container", Action: "oom", Name: "db", ID: dbID, Time: base})
	for i := range joinBufferSize + eventBufferSize {
		log.record(Event{Type: "network", Action: "connect", Name: "shop_default", ID: shopNetID, Container: webID, Time: base.Add(time.Duration(i+1) * time.Second)})
	}
	if got := actions(log.Find(50, EventFilter{Container: dbID})); !slices.Equal(got, []string{"db oom"}) {
		t.Fatalf("the OOM kill was evicted: %v", got)
	}
	if got := log.Find(eventBufferSize, EventFilter{Network: "shop_default"}); len(got) != joinBufferSize {
		t.Fatalf("the join ring held %d", len(got))
	}
	// The host's record still starts when it was followed; a network's, at
	// the oldest join its ring still holds.
	if got := log.KeptSince(); !got.Equal(start) {
		t.Fatalf("KeptSince = %v, want %v", got, start)
	}
	oldest := base.Add(time.Duration(eventBufferSize+1) * time.Second)
	if got := log.KeptSinceFor(EventFilter{Network: "shop_default"}); !got.Equal(oldest) {
		t.Fatalf("a network's record starts %v, want %v", got, oldest)
	}
	if got := log.KeptSinceFor(EventFilter{Container: dbID}); !got.Equal(start) {
		t.Fatalf("a container's record starts %v, want %v", got, start)
	}
}

// The joins are handed to a subscriber asking about networks alone, and to
// no other: not to a plain subscription (the tailnet shares, a deployment's
// socket, the host feed), whose buffer they would fill with what its
// container events already say, and never to the keepers, which read
// containers' own events.
func TestJoinsReachOnlySubscribersAskingAboutNetworks(t *testing.T) {
	log := New("unix:///nonexistent").NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil)))
	kept := 0
	log.Keep(func(Event) { kept++ })
	plain, stopPlain := log.Subscribe()
	defer stopPlain()
	mixed, stopMixed := log.SubscribeFor(EventFilter{Kinds: []string{"container", "network"}})
	defer stopMixed()
	page, stopPage := log.SubscribeFor(EventFilter{Network: "proxy"})
	defer stopPage()
	kind, stopKind := log.SubscribeFor(EventFilter{Kinds: []string{"network"}})
	defer stopKind()

	now := time.Now()
	log.record(Event{Type: "network", Action: "connect", Name: "proxy", ID: proxyNetID, Container: webID, Time: now})
	log.record(Event{Type: "container", Action: "start", Name: "shop-web-1", ID: webID, Time: now.Add(time.Second)})
	for name, ch := range map[string]<-chan Event{"the network's page": page, "kinds=network": kind} {
		if ev := <-ch; ev.Action != "connect" {
			t.Fatalf("%s got %+v first", name, ev)
		}
	}
	for name, ch := range map[string]<-chan Event{"a plain subscription": plain, "kinds=container,network": mixed} {
		if ev := <-ch; ev.Action != "start" {
			t.Fatalf("%s was handed %+v before the start", name, ev)
		}
		select {
		case ev := <-ch:
			t.Fatalf("%s was handed %+v", name, ev)
		default:
		}
	}
	if kept != 1 {
		t.Fatalf("the keepers were handed %d events, want the start alone", kept)
	}
}

// A restart loop's joins cannot fill a plain subscriber's buffer and push
// out the container event it follows.
func TestJoinsNeverCrowdAPlainSubscription(t *testing.T) {
	log := New("unix:///nonexistent").NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil)))
	ch, stop := log.Subscribe()
	defer stop()
	now := time.Now()
	for i := range 200 {
		log.record(Event{Type: "network", Action: "connect", Name: "shop_default", ID: shopNetID, Container: webID, Time: now.Add(time.Duration(i) * time.Millisecond)})
	}
	log.record(Event{Type: "container", Action: "die", Name: "shop-web-1", ID: webID, Time: now.Add(time.Second)})
	if ev := <-ch; ev.Action != "die" {
		t.Fatalf("the subscriber was handed %+v first", ev)
	}
}

// A subscriber is handed only what its question asks: a restart loop on
// another network, or another container's burst, cannot fill a page's
// buffer and push out the one event it is open for.
func TestASubscriberIsHandedOnlyWhatItAsks(t *testing.T) {
	log := New("unix:///nonexistent").NewEventLog(slog.New(slog.NewTextHandler(io.Discard, nil)))
	network, stopNetwork := log.SubscribeFor(EventFilter{Network: proxyNetID})
	defer stopNetwork()
	container, stopContainer := log.SubscribeFor(EventFilter{Container: webID})
	defer stopContainer()
	now := time.Now()
	for i := range 200 {
		at := now.Add(time.Duration(i) * time.Millisecond)
		log.record(Event{Type: "network", Action: "connect", Name: "shop_default", ID: shopNetID, Container: dbID, Time: at})
		log.record(Event{Type: "container", Action: "start", Name: "shop-db-1", ID: dbID, Time: at})
	}
	log.record(Event{Type: "network", Action: "connect", Name: "proxy", ID: proxyNetID, Container: webID, Time: now.Add(time.Second)})
	log.record(Event{Type: "container", Action: "die", Name: "shop-web-1", ID: webID, Time: now.Add(time.Second)})
	if ev := <-network; ev.ID != proxyNetID || ev.Action != "connect" {
		t.Fatalf("the network's page was handed %+v first", ev)
	}
	if ev := <-container; ev.ID != webID || ev.Action != "die" {
		t.Fatalf("the container's page was handed %+v first", ev)
	}
	for name, ch := range map[string]<-chan Event{"the network's page": network, "the container's page": container} {
		select {
		case ev := <-ch:
			t.Fatalf("%s was handed %+v as well", name, ev)
		default:
		}
	}
}

// Merging two newest-first lists keeps the order and the limit, and an even
// time keeps the host's event first.
func TestMergeNewest(t *testing.T) {
	at := func(s int) Event { return Event{Name: string(rune('a' + s)), Time: time.Unix(int64(s), 0)} }
	got := mergeNewest([]Event{at(5), at(3), at(1)}, []Event{at(4), at(3), at(0)}, 5)
	names := []string{}
	for _, ev := range got {
		names = append(names, ev.Name)
	}
	if want := []string{"f", "e", "d", "d", "b"}; !slices.Equal(names, want) {
		t.Fatalf("merged = %v, want %v", names, want)
	}
	if got := mergeNewest(nil, nil, 10); len(got) != 0 {
		t.Fatalf("two empty lists merged to %v", got)
	}
}
