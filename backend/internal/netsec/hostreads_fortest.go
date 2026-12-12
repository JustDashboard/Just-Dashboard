package netsec

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"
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

// UseBareHostForTest makes the package see a host with nothing on it until
// restore is called: every login read answers from an empty root (as
// UseHostReadsForTest with no tools), no firewall, engine or other tool is
// found, and no sshd. A handler test that posts a destructive route reaches
// the host's firewall, sshd and sessions through this package; with it, the
// route answers as on a bare host and the machine running the test is never
// read or changed. sshd's files, its socket and Tailscale are the empty root's
// too (UseBoundaryHostForTest with no sshd), so the SSH page's reads and the
// keys under every home are never this machine's. So are CrowdSec's and
// Suricata's files (hostRoots), fail2ban's configuration and its log. Tools
// found by name are found on PATH (hostexec), so a caller also empties PATH
// for the commands this package runs directly. Outside a test binary it
// panics.
func UseBareHostForTest(root string) (restore func()) {
	if !testing.Testing() {
		panic("netsec.UseBareHostForTest called outside a test")
	}
	boundary := UseBoundaryHostForTest(root, "")
	reads := UseHostReadsForTest(root, func(string, []string) ([]byte, error) {
		return nil, errors.New("no host tool in this test")
	})
	prevSSHD, prevHas, prevAvailable := sshdBinary, hasTool, availableOnHost
	prevRun, prevLong := run, runLong
	prevRoots, prevF2BLogs, prevF2BDirs := hostRoots, fail2banLogs, fail2banDirs
	hostRoots = []string{root}
	fail2banLogs = []string{filepath.Join(root, "var/log/fail2ban.log"), filepath.Join(root, "var/log/fail2ban.log.1")}
	fail2banDirs = []string{filepath.Join(root, "etc/fail2ban")}
	sshdBinary = func() (string, bool) { return "", false }
	hasTool = func(string) bool { return false }
	availableOnHost = func(string) bool { return false }
	run = func(context.Context, string, ...string) (string, error) {
		return "", errors.New("no host tool in this test")
	}
	runLong = func(context.Context, time.Duration, string, ...string) (string, error) {
		return "", errors.New("no host tool in this test")
	}
	return func() {
		sshdBinary, hasTool, availableOnHost = prevSSHD, prevHas, prevAvailable
		run, runLong = prevRun, prevLong
		hostRoots, fail2banLogs, fail2banDirs = prevRoots, prevF2BLogs, prevF2BDirs
		reads()
		boundary()
	}
}

func forgetLoginReads() {
	resetLoginCaches()
	summaryCache.mu.Lock()
	summaryCache.summary = nil
	summaryCache.mu.Unlock()
}
