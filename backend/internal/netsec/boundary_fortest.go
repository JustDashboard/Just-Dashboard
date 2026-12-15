package netsec

import (
	"context"
	"errors"
	"net/netip"
	"testing"
	"time"
)

// UseBoundaryHostForTest stands in for this machine's sshd and Tailscale until
// restore is called, for the reads the access boundary, the exposure grade and
// the SSH page make. sshd's files are read under root, and `sshd -T` prints
// dump (no sshd binary at all when dump is empty, so an empty root is a host
// without sshd); its socket unit is off; nothing is created, tested or
// reloaded; the firewall and SELinux are unread. Tailscale names this node's
// addresses as tailnet. The cached tailnet answer is forgotten on the way in
// and out. A handler test outside this package that reads the boundary,
// /exposure or the SSH configuration, or posts a change the boundary judges,
// takes it: without it the test ran this machine's `sshd -T`, `systemctl
// is-active` and `tailscale status --json`, and read every account's keys.
// Outside a test binary it panics: it swaps the package's host seams without
// a lock, and a call from production code would answer every SSH read with a
// stand-in.
func UseBoundaryHostForTest(root, dump string, tailnet ...netip.Addr) (restore func()) {
	if !testing.Testing() {
		panic("netsec.UseBoundaryHostForTest called outside a test")
	}
	prevHost, prevBin, prevDump, prevSock, prevPriv := sshdHost, sshdBinary, sshdDump, readSSHSocket, ensurePrivsep
	prevTest, prevReload, prevFW, prevSE, prevAsk := sshdTest, reloadSSHD, sshFirewallStatus, hostSELinux, askTailscaleSelf
	sshdHost = sshHost{root: root}
	sshdBinary = func() (string, bool) { return "/usr/sbin/sshd", dump != "" }
	sshdDump = func(context.Context, string, ...string) (string, string, bool) {
		return dump, "", dump != ""
	}
	readSSHSocket = func(context.Context) SSHSocket { return SSHSocket{} }
	ensurePrivsep = func(context.Context, string) bool { return false }
	sshdTest = func(context.Context) (bool, string) { return false, "no sshd in this test" }
	reloadSSHD = func(context.Context) (bool, error) { return false, errors.New("no sshd in this test") }
	sshFirewallStatus = func(context.Context, *Service) (*FirewallStatus, error) {
		return nil, errors.New("no firewall in this test")
	}
	hostSELinux = selinux{mode: func(context.Context) string { return "" }}
	addrs := append([]netip.Addr(nil), tailnet...)
	askTailscaleSelf = func(context.Context) []netip.Addr { return addrs }
	forgetTailnetSelf()
	return func() {
		sshdHost, sshdBinary, sshdDump, readSSHSocket, ensurePrivsep = prevHost, prevBin, prevDump, prevSock, prevPriv
		sshdTest, reloadSSHD, sshFirewallStatus, hostSELinux, askTailscaleSelf = prevTest, prevReload, prevFW, prevSE, prevAsk
		forgetTailnetSelf()
	}
}

// forgetTailnetSelf drops the cached tailnet answer, so the next read asks.
func forgetTailnetSelf() {
	tailnetSelf.mu.Lock()
	tailnetSelf.at, tailnetSelf.addrs, tailnetSelf.asking = time.Time{}, nil, nil
	tailnetSelf.mu.Unlock()
}
