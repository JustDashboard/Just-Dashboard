package netx

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec/hostexectest"
)

func TestHostCommandPreservesCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := runOnHost(ctx, "true")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("host command lost cancellation: %v", err)
	}
}

func TestHostCommandCancellationStopsWrappedChildren(t *testing.T) {
	for _, stdin := range [][]byte{nil, []byte("input")} {
		ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
		started := time.Now()
		_, err := runOnHostStdin(ctx, stdin, "sh", "-c", "cat >/dev/null; sleep 30 & wait")
		cancel()
		if !errors.Is(err, context.DeadlineExceeded) || time.Since(started) > 2*time.Second {
			t.Fatalf("wrapped host command survived cancellation: %v", err)
		}
	}
}

// nft and ip take their changes on standard input, and a rollback whose time
// is up gives them with no request around it.
func TestAChangeGivenOnStandardInputIsNotHiddenByAnEarlierRead(t *testing.T) {
	ask := hostexectest.SharedAnswer(t)
	_ = ask()
	if _, err := runOnHostStdin(hostexec.WithSharedReads(t.Context()), nil, "true"); err != nil {
		t.Fatal(err)
	}
	if got := ask(); got != "1" {
		t.Fatalf("a read request's own dropped the answer of run 1: %s", got)
	}
	if _, err := runOnHostStdin(t.Context(), []byte("flush ruleset"), "cat"); err != nil {
		t.Fatal(err)
	}
	if got := ask(); got != "2" {
		t.Fatalf("asked after it: the answer of run %s", got)
	}
}
