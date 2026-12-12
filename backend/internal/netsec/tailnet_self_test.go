package netsec

import (
	"context"
	"net"
	"net/netip"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/selfcfg"
)

// No test of this package asks the test machine's own Tailscale: every one
// that grades exposure or names the tailnet device gets no answer, as on a
// host without it, unless it hands in its own (`tailnetSelfAnswering`).
func init() {
	askTailscaleSelf = func(context.Context) []netip.Addr { return nil }
}

// tailnetSelfAnswering hands in what Tailscale says, with a fresh cache, and
// puts both back after the test.
func tailnetSelfAnswering(t *testing.T, ask func(context.Context) []netip.Addr) {
	t.Helper()
	before := askTailscaleSelf
	askTailscaleSelf = ask
	tailnetSelfReset()
	t.Cleanup(func() {
		askTailscaleSelf = before
		tailnetSelfReset()
	})
}

func tailnetSelfReset() {
	tailnetSelf.mu.Lock()
	tailnetSelf.at, tailnetSelf.addrs, tailnetSelf.asking = time.Time{}, nil, nil
	tailnetSelf.mu.Unlock()
}

// A device renamed with --tun on a host with IPv6 off holds only a CGNAT
// address, as Cloudflare WARP's does. Tailscale's own word on this node's
// addresses tells them apart; without it neither is claimed.
func TestTheTailnetDeviceIsTheOneCarryingTailscalesAddresses(t *testing.T) {
	up := func(name string) net.Interface { return net.Interface{Name: name, Flags: net.FlagUp} }
	host := func(s string) net.Addr {
		ip, n, err := net.ParseCIDR(s)
		if err != nil {
			t.Fatal(err)
		}
		n.IP = ip
		return n
	}
	addrs := map[string][]net.Addr{
		"eth0":           {host("203.0.113.10/24")},
		"CloudflareWARP": {host("100.96.0.5/12")},
		"office":         {host("100.101.102.104/32")},
	}
	addrsOf := func(ifc net.Interface) []net.Addr { return addrs[ifc.Name] }
	ifaces := []net.Interface{up("eth0"), up("CloudflareWARP"), up("office")}
	own := []netip.Addr{netip.MustParseAddr("100.101.102.104"), netip.MustParseAddr("fd7a:115c:a1e0::77")}

	if name, ip := tailnetInterfaceFrom(ifaces, addrsOf, own...); name != "office" || ip != "100.101.102.104" {
		t.Fatalf("tailnet device %q %q, want office", name, ip)
	}
	names, ip := privateInterfacesFrom(ifaces, func(string) string { return "" }, addrsOf, own...)
	if len(names) != 1 || names[0] != "office" || ip != "100.101.102.104" {
		t.Fatalf("interfaces %v, tailnet address %q", names, ip)
	}
	// With no answer from Tailscale, a CGNAT address alone claims neither.
	if name, _ := tailnetInterfaceFrom(ifaces, addrsOf); name != "" {
		t.Fatalf("named %q without Tailscale's word", name)
	}
	// Tailscale's answer reaches the device through the package's own reader.
	tailnetSelfAnswering(t, func(context.Context) []netip.Addr { return own })
	if got := tailnetSelfAddrs(); len(got) != 2 || got[0] != own[0] {
		t.Fatalf("addresses %v", got)
	}
}

// Only a running node's addresses count: logged out or stopped, the device
// they were on is down, and nothing was answered at all when Tailscale is
// absent or did not answer.
func TestOnlyARunningTailnetNodeNamesItsDevice(t *testing.T) {
	addrs := []string{"100.101.102.104", "fd7a:115c:a1e0::77", "not an address"}
	for _, state := range []string{"NeedsLogin", "Stopped", "Starting", ""} {
		if got := tailnetSelfFrom(selfcfg.Identity{Available: true, State: state, Addresses: addrs}); got != nil {
			t.Fatalf("%q: %v, want none", state, got)
		}
	}
	got := tailnetSelfFrom(selfcfg.Identity{Available: true, State: "Running", Running: true, Addresses: addrs})
	if len(got) != 2 || got[0] != netip.MustParseAddr("100.101.102.104") {
		t.Fatalf("running: %v", got)
	}
}

// Tailscale is asked at most once in tailnetSelfTTL, with a deadline, and a
// slow answer holds only the request that asks while there is an earlier one.
func TestTailscaleIsAskedBrieflyAndRarely(t *testing.T) {
	var asked atomic.Int32
	answer := []netip.Addr{netip.MustParseAddr("100.64.0.9")}
	release := make(chan struct{})
	tailnetSelfAnswering(t, func(ctx context.Context) []netip.Addr {
		asked.Add(1)
		if deadline, ok := ctx.Deadline(); !ok || time.Until(deadline) > tailnetSelfTimeout {
			t.Errorf("asked without a deadline of at most %v", tailnetSelfTimeout)
		}
		<-release
		return answer
	})

	// Before any answer, every request waits for the one question.
	var wg sync.WaitGroup
	got := make([][]netip.Addr, 4)
	for i := range got {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got[i] = tailnetSelfAddrs()
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	for i, g := range got {
		if len(g) != 1 || g[0] != answer[0] {
			t.Fatalf("request %d got %v", i, g)
		}
	}
	if n := asked.Load(); n != 1 {
		t.Fatalf("asked %d times for four requests", n)
	}
	// Within the TTL nobody asks.
	tailnetSelfAddrs()
	if n := asked.Load(); n != 1 {
		t.Fatalf("asked again within the TTL (%d)", n)
	}

	// Past it, one request asks again; the others take the last answer at once.
	stuck := make(chan struct{})
	tailnetSelf.mu.Lock()
	tailnetSelf.at = time.Now().Add(-2 * tailnetSelfTTL)
	tailnetSelf.mu.Unlock()
	askTailscaleSelf = func(context.Context) []netip.Addr {
		asked.Add(1)
		<-stuck
		return nil
	}
	go tailnetSelfAddrs()
	for deadline := time.Now().Add(2 * time.Second); asked.Load() < 2; {
		if time.Now().After(deadline) {
			t.Fatal("the stale answer was not asked again")
		}
		time.Sleep(5 * time.Millisecond)
	}
	start := time.Now()
	if g := tailnetSelfAddrs(); len(g) != 1 || g[0] != answer[0] {
		t.Fatalf("while asking again, got %v, want the last answer", g)
	}
	if waited := time.Since(start); waited > time.Second {
		t.Fatalf("a request waited %v on another's question", waited)
	}
	close(stuck)
}
