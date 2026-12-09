package dockerx

import (
	"io"
	"log/slog"
	"slices"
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
	}
	close(stop)
	<-done
}
