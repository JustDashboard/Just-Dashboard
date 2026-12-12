package netsec

import (
	"context"
	"path/filepath"
	"testing"
)

// UseHostReadsForTest answers every host command the login and session reads
// make (who, last, lastb, loginctl, journalctl) with tools, and reads their
// files (btmp, the auth logs, /proc) under root, until restore is called. It
// forgets the cached reads on the way in and out. The account and Logins
// routes reach these reads, and a handler test outside this package must
// never run the machine's own tools. Outside a test binary it panics: it
// swaps the package's host seams without a lock, and a call from production
// code would answer every login read with a stand-in.
func UseHostReadsForTest(root string, tools func(name string, args []string) ([]byte, error)) (restore func()) {
	if !testing.Testing() {
		panic("netsec.UseHostReadsForTest called outside a test")
	}
	prevHost, prevJournal, prevPath, prevProc := hostCommand, runJournal, hostPathOf, procRoot
	hostCommand = func(_ context.Context, name string, args ...string) ([]byte, error) {
		return tools(name, args)
	}
	runJournal = func(_ context.Context, args ...string) ([]byte, error) {
		return tools("journalctl", args)
	}
	hostPathOf = func(p string) string { return filepath.Join(root, p) }
	procRoot = filepath.Join(root, "proc")
	forgetLoginReads()
	return func() {
		// Forgotten first: a read still under way is stopped and waited
		// for before the seams it reads go back.
		forgetLoginReads()
		hostCommand, runJournal, hostPathOf, procRoot = prevHost, prevJournal, prevPath, prevProc
	}
}

func forgetLoginReads() {
	resetLoginCaches()
	summaryCache.mu.Lock()
	summaryCache.summary = nil
	summaryCache.mu.Unlock()
}
