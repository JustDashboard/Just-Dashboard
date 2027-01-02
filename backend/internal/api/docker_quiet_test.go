package api

import (
	"testing"
	"time"
)

func TestALoopSkipsItsPassWhileDockerIsQuiet(t *testing.T) {
	count, following := uint64(1), true
	q := &dockerQuiet{changes: func() (uint64, bool) { return count, following }, every: time.Minute, retry: 15 * time.Second}
	now := time.Now()
	step := func(after time.Duration, state string, want bool, why string) {
		t.Helper()
		now = now.Add(after)
		if got := q.due(now, state); got != want {
			t.Fatalf("%s: due = %v, want %v", why, got, want)
		}
	}
	step(0, "a", true, "the first pass")
	step(5*time.Second, "a", false, "nothing happened")
	count++
	step(5*time.Second, "a", true, "Docker reported an event")
	step(5*time.Second, "a", false, "the event was dealt with")
	step(5*time.Second, "b", true, "the loop's own state changed")
	step(5*time.Second, "b", false, "that was dealt with")
	step(time.Minute, "b", true, "a minute passed whatever was heard")
	q.failedPass()
	step(5*time.Second, "b", false, "a failed pass is not repeated at once")
	step(10*time.Second, "b", true, "a failed pass is repeated")
	step(5*time.Second, "b", false, "and succeeded")
	following = false
	step(5*time.Second, "b", true, "the stream is not connected")
	step(5*time.Second, "b", true, "and still is not")
	following = true
	step(5*time.Second, "b", true, "the stream settled without reporting an event")
	step(5*time.Second, "b", false, "nothing happened since the first reliable pass")
}

func TestALoopWithNoEventStreamAlwaysPasses(t *testing.T) {
	q := &dockerQuiet{every: time.Hour, retry: time.Hour}
	for range 3 {
		if !q.due(time.Now(), "") {
			t.Fatal("a loop with no event stream skipped a pass")
		}
	}
}
