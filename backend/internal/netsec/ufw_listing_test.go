package netsec

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

func TestAPageIsGivenTheListingUntilUFWsStateMoves(t *testing.T) {
	state, runs, fail := "one", 0, error(nil)
	l := &ufwListings{state: func(context.Context, commandRunner) string {
		if state == "" {
			return ""
		}
		return state + ufwChainsLoaded
	}}
	run := func(context.Context, string, ...string) (string, error) {
		runs++
		return "Status: active", fail
	}
	page := hostexec.WithSharedReads(t.Context())
	ask := func(ctx context.Context, form string, want int, what string) {
		t.Helper()
		if out, err := l.status(ctx, run, form); err == nil && out != "Status: active" || runs != want {
			t.Fatalf("%s: %q, ufw run %d times and not %d", what, out, runs, want)
		}
	}
	ask(page, "numbered", 1, "the first page")
	ask(page, "numbered", 1, "the next page")
	ask(page, "verbose", 2, "the other listing")
	ask(t.Context(), "numbered", 3, "a change's own check")
	state = "two"
	ask(page, "numbered", 4, "after a rule was added")
	state = ""
	ask(page, "numbered", 5, "with no evidence")
	ask(page, "numbered", 6, "with no evidence again")
	state = "two"
	ask(page, "numbered", 6, "the evidence back as it was")
	kept := l.kept["numbered"]
	kept.at = time.Now().Add(-ufwListingLongest)
	l.kept["numbered"] = kept
	ask(page, "numbered", 7, "past its longest")
	state, fail = "three", errors.New("ufw: lock held")
	ask(page, "numbered", 8, "a failure")
	fail = nil
	ask(page, "numbered", 9, "after a failure")
}

func TestUFWsFilesMoveItsState(t *testing.T) {
	root := t.TempDir()
	at := func(path string) string { return filepath.Join(root, path) }
	if got := ufwFilesState(at); got != "" {
		t.Fatalf("a server without ufw has state %q", got)
	}
	if err := os.MkdirAll(at("/etc/ufw"), 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(at(path), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("/etc/ufw/user.rules", "a")
	before := ufwFilesState(at)
	if before == "" || ufwFilesState(at) != before {
		t.Fatal("unchanged files moved")
	}
	write("/etc/ufw/user.rules", "ab")
	if after := ufwFilesState(at); after == before {
		t.Fatal("a new rule did not move the state")
	}
}

func TestUFWsChainsAreFoundInASave(t *testing.T) {
	saved := "*filter\n:INPUT DROP [12:34]\n:ufw-user-input - [0:0]\n:ufw-user-limit - [0:0]\n:ufw-user-output - [0:0]\n-A ufw-user-input -p tcp -j ACCEPT\nCOMMIT\n"
	found := ufwChain.FindAllStringSubmatch(saved, -1)
	if len(found) != 2 || found[0][1] != "ufw-user-input" || found[1][1] != "ufw-user-output" {
		t.Fatalf("%v", found)
	}
}
