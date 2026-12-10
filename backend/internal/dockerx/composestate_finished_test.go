package dockerx

import (
	"testing"
	"time"
)

func exitEvent(id, action string, at time.Time, extra ...string) Event {
	ev := Event{Type: "container", Action: action, ID: id, Name: id, Stack: "app", Time: at}
	if len(extra) > 0 {
		ev.Signal = extra[0]
	}
	return ev
}

// A job that ran and exited 0 with nobody asking is done, not down: the list
// says what the stack's page says of it, from the same events.
func TestAFinishedJobIsNotAStoppedService(t *testing.T) {
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	running := func() []ComposeStack {
		st := stack([]string{"web", "migrate"},
			ComposeService{Name: "web", Container: "w1", State: "running"},
			ComposeService{Name: "migrate", Container: "m1", State: "exited", Status: "Exited (0) 5 minutes ago"})
		st.State, st.Summary = describeStack(st)
		return []ComposeStack{*st}
	}
	cases := []struct {
		name    string
		events  []Event
		state   StackState
		summary string
	}{
		{"its exit unasked", []Event{exitEvent("m1", "start", at), exitEvent("m1", "die", at.Add(time.Minute))},
			StackRunning, "Running · 1/2 services · 1 finished"},
		{"stopped by somebody", []Event{exitEvent("m1", "kill", at, "15"), exitEvent("m1", "die", at.Add(time.Second))},
			StackPartial, "Partially running · 1/2 services"},
		{"a stop written after the exit", []Event{exitEvent("m1", "die", at), exitEvent("m1", "stop", at.Add(5*time.Millisecond))},
			StackPartial, "Partially running · 1/2 services"},
		{"started again since", []Event{exitEvent("m1", "die", at), exitEvent("m1", "start", at.Add(time.Minute))},
			StackPartial, "Partially running · 1/2 services"},
		{"nothing in the log", nil, StackPartial, "Partially running · 1/2 services"},
	}
	for _, c := range cases {
		stacks := running()
		SettleFinishedJobs(stacks, c.events)
		if stacks[0].State != c.state || stacks[0].Summary != c.summary {
			t.Errorf("%s: %q (%s), want %q (%s)", c.name, stacks[0].State, stacks[0].Summary, c.state, c.summary)
		}
	}

	// A failure is not finished, whatever the log says.
	failed := stack([]string{"web", "migrate"},
		ComposeService{Name: "web", Container: "w1", State: "running"},
		ComposeService{Name: "migrate", Container: "m1", State: "exited", Status: "Exited (1) 5 minutes ago"})
	failed.State, failed.Summary = describeStack(failed)
	stacks := []ComposeStack{*failed}
	SettleFinishedJobs(stacks, []Event{exitEvent("m1", "die", at)})
	if stacks[0].State != StackPartial {
		t.Errorf("an exit 1 = %q (%s)", stacks[0].State, stacks[0].Summary)
	}

	// Every service a job that is done: the stack finished.
	jobs := stack([]string{"seed", "migrate"},
		ComposeService{Name: "seed", Container: "s1", State: "exited", Status: "Exited (0) 2 hours ago"},
		ComposeService{Name: "migrate", Container: "m1", State: "exited", Status: "Exited (0) 2 hours ago"})
	stacks = []ComposeStack{*jobs}
	SettleFinishedJobs(stacks, []Event{exitEvent("s1", "die", at), exitEvent("m1", "die", at)})
	if stacks[0].State != StackFinished || stacks[0].Summary != "Finished · 2 services ran and exited" || stacks[0].State.Active() {
		t.Errorf("every job done = %q (%s)", stacks[0].State, stacks[0].Summary)
	}
	// One of them stopped by somebody: stopped, as before.
	stacks = []ComposeStack{*jobs}
	SettleFinishedJobs(stacks, []Event{exitEvent("s1", "die", at), exitEvent("m1", "kill", at, "9"), exitEvent("m1", "die", at)})
	if stacks[0].State != StackStopped {
		t.Errorf("one stopped by somebody = %q (%s)", stacks[0].State, stacks[0].Summary)
	}
	// A replica of a job still running is not a finished service.
	scaled := stack([]string{"web", "worker"},
		ComposeService{Name: "web", Container: "w1", State: "running"},
		ComposeService{Name: "worker", Container: "k1", State: "exited", Status: "Exited (0) 1 minute ago"},
		ComposeService{Name: "worker", Container: "k2", State: "exited", Status: "Exited (137) 1 minute ago"})
	scaled.State, scaled.Summary = describeStack(scaled)
	stacks = []ComposeStack{*scaled}
	SettleFinishedJobs(stacks, []Event{exitEvent("k1", "die", at), exitEvent("k2", "die", at)})
	if stacks[0].State != StackPartial {
		t.Errorf("a service with one replica done and one killed = %q (%s)", stacks[0].State, stacks[0].Summary)
	}
}
