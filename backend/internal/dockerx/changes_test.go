package dockerx

import (
	"testing"
	"time"
)

func TestChangesMoveOnEveryEventAndEveryConnection(t *testing.T) {
	var none *EventLog
	if _, following := none.Changes(); following {
		t.Fatal("no log follows nothing")
	}
	e := (&Client{}).NewEventLog(nil)
	start, following := e.Changes()
	if following {
		t.Fatal("a log that never connected says it follows")
	}
	e.setRunning(true)
	connected, following := e.Changes()
	if connected == start {
		t.Fatal("connecting did not count as a change")
	}
	if following {
		t.Fatal("a stream connected this moment is relied on")
	}
	e.changes.since = time.Now().Add(-changesSettle)
	if _, following = e.Changes(); !following {
		t.Fatal("a settled stream is not relied on")
	}
	last := connected
	for _, ev := range []Event{
		{Type: "container", Action: "start", ID: "a"},
		{Type: "network", Action: "connect", Container: "a"},
		{Type: "volume", Action: "destroy"},
	} {
		e.record(ev)
		now, _ := e.Changes()
		if now == last {
			t.Fatalf("%s %s did not count as a change", ev.Type, ev.Action)
		}
		last = now
	}
	e.setRunning(false)
	if now, following := e.Changes(); now == last || following {
		t.Fatalf("the stream ending: count moved %v, following %v", now != last, following)
	}
}
