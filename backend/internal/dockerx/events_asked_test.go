package dockerx

import (
	"slices"
	"testing"
	"time"
)

// The rule is the browser's settleAskedExits (lib/docker-events.test.js has
// the same cases), so a deployment's pages say of an exit what the container
// and stack pages say of it.

func askedAt(s float64, action string, ev Event) Event {
	ev.Time = time.Date(2026, 12, 9, 4, 0, 0, 0, time.UTC).Add(time.Duration(s * float64(time.Second)))
	ev.Type, ev.Action = "container", action
	if ev.ID == "" {
		ev.ID, ev.Name = "api333333333", "shop-api-1"
	}
	ev.Level, ev.Message = describeEvent(ev)
	return ev
}

func exitLevels(events []Event) []string {
	out := []string{}
	for _, ev := range SettleAskedExits(events) {
		if ev.Action == "die" {
			out = append(out, ev.Level)
		}
	}
	return out
}

func TestKillEndsProcessOnlyForAStopsSignals(t *testing.T) {
	for _, signal := range []string{"", "15", "9", "2", "3", "SIGTERM", "sigkill", " INT ", "QUIT"} {
		if !KillEndsProcess(signal) {
			t.Errorf("%q ends a process", signal)
		}
	}
	for _, signal := range []string{"1", "SIGHUP", "10", "USR1", "28", "SIGWINCH", "  "} {
		if KillEndsProcess(signal) {
			t.Errorf("%q asks for something else than an end", signal)
		}
	}
}

func TestSettleAskedExitsDrawsAnAskedExitAsTheStopItWas(t *testing.T) {
	exit := func(s float64, code string) Event { return askedAt(s, "die", Event{ExitCode: code}) }
	kill := func(s float64, signal string) Event { return askedAt(s, "kill", Event{Signal: signal}) }
	web := Event{ID: "web222222222", Name: "shop-web-1"}
	for _, c := range []struct {
		name   string
		events []Event
		want   []string
	}{
		{"docker kill -s TERM, by name", []Event{kill(0, "SIGTERM"), exit(1, "143")}, []string{"notice"}},
		{"docker kill, by number", []Event{kill(0, "9"), exit(1, "137")}, []string{"notice"}},
		{"a HUP's exit is the program's own", []Event{kill(0, "1"), exit(5, "1")}, []string{"error"}},
		{"a SIGHUP's too", []Event{kill(0, "SIGHUP"), exit(5, "129")}, []string{"error"}},
		{"a stop whose grace outran the kill's window", []Event{kill(0, ""), exit(45, "143"), askedAt(45.05, "stop", Event{})}, []string{"notice"}},
		{"an image's own stop signal", []Event{kill(0, "28"), exit(3, "143"), askedAt(3.01, "stop", Event{})}, []string{"notice"}},
		{"Docker 29 writes the stop first", []Event{kill(0, "28"), askedAt(2.983, "stop", Event{}), exit(3, "143")}, []string{"notice"}},
		{"a kill is answered by one exit", []Event{kill(0, "15"), exit(1, "143"), exit(3, "1")}, []string{"notice", "error"}},
		{"a stop answers the process the policy restarted", []Event{exit(0, "1"), askedAt(0.1, "start", Event{}), askedAt(0.6, "stop", Event{}), exit(0.61, "143")}, []string{"error", "notice"}},
		{"143 with nothing asked", []Event{exit(10, "143")}, []string{"error"}},
		{"a stop long after a crash", []Event{exit(10, "1"), askedAt(20, "stop", Event{})}, []string{"error"}},
		{"another container's kill and stop", []Event{askedAt(0, "kill", web), askedAt(1.01, "stop", web), exit(1, "143")}, []string{"error"}},
		{"a kill long before", []Event{kill(0, "15"), exit(60, "1")}, []string{"error"}},
		{"a restart that crashes on boot", []Event{kill(0, "15"), exit(0.4, "143"), askedAt(0.41, "stop", Event{}), askedAt(1, "start", Event{}), exit(3, "1")}, []string{"notice", "error"}},
		{"an OOM kill", []Event{askedAt(10, "oom", Event{}), exit(10.2, "137")}, []string{"error"}},
		{"newest first reads the same", []Event{askedAt(45.05, "stop", Event{}), exit(45, "143"), kill(0, "")}, []string{"notice"}},
	} {
		if got := exitLevels(c.events); !slices.Equal(got, c.want) {
			t.Errorf("%s: exits %v, want %v", c.name, got, c.want)
		}
	}
}

func TestSettleAskedExitsKeepsTheStatusAndTheStoresVerdict(t *testing.T) {
	events := []Event{askedAt(0, "kill", Event{Signal: "15"}), askedAt(1, "die", Event{ExitCode: "143"})}
	settled := SettleAskedExits(events)
	if settled[1].Level != "notice" || !settled[1].Requested || settled[1].ExitCode != "143" || settled[1].Message != "shop-api-1 exited with status 143" {
		t.Fatalf("settled exit = %+v", settled[1])
	}
	if events[1].Level != "error" || events[1].Requested {
		t.Fatal("the list it was given is not changed")
	}
	// A row the store judged when the kill or the stop passed, which the
	// list may no longer hold.
	stored := askedAt(1, "die", Event{ExitCode: "1", Requested: true})
	if got := SettleAskedExits([]Event{stored}); got[0].Level != "notice" {
		t.Fatalf("the store's verdict stands: %+v", got[0])
	}
}

func TestExitSettlerSettlesAStreamByWhatWasHeardBeforeEachExit(t *testing.T) {
	settler := NewExitSettler()
	var got []string
	for _, ev := range []Event{
		askedAt(0, "kill", Event{Signal: "15"}),
		askedAt(1, "die", Event{ExitCode: "143"}),
		askedAt(1.01, "stop", Event{}),
		askedAt(2, "start", Event{}),
		askedAt(4, "die", Event{ExitCode: "1"}),
		askedAt(60, "kill", Event{Signal: "1"}),
		askedAt(61, "die", Event{ExitCode: "129"}),
		askedAt(70, "start", Event{}),
		askedAt(80, "kill", Event{Signal: "28"}),
		askedAt(82, "stop", Event{}),
		askedAt(82.02, "die", Event{ExitCode: "130"}),
	} {
		if ev = settler.Settle(ev); ev.Action == "die" {
			got = append(got, ev.Level)
		}
	}
	if want := []string{"notice", "error", "error", "notice"}; !slices.Equal(got, want) {
		t.Fatalf("streamed exits %v, want %v", got, want)
	}
}
