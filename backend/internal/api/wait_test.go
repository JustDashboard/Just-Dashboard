package api

import (
	"testing"
	"time"
)

// waitFor polls done on the test's goroutine until it holds, and fails the
// test after a minute. The live tests wait on a real daemon with it and the
// unit tests on a reading that needs a window to pass, so it lives beside
// neither: a minute and a quarter-second poll are generous under -race and a
// loaded CI runner, and a check that holds at once costs no wait at all.
func waitFor(t *testing.T, what string, done func() bool) {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		if done() {
			return
		}
		time.Sleep(250 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}
