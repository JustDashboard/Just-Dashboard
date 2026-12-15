package netsec

import (
	"context"
	"net/netip"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/selfcfg"
)

// tailnetSelfTimeout bounds one question to Tailscale. The exposure grade and
// the boundary are drawn from a request, so a tailscaled that hangs costs at
// most this, and only to the one request that asks.
const tailnetSelfTimeout = 3 * time.Second

// tailnetSelfTTL is how long an answer is used before asking again: the
// pages poll every few seconds, and a node's addresses move only when it
// leaves or joins a tailnet.
const tailnetSelfTTL = 30 * time.Second

// askTailscaleSelf asks the host's Tailscale for this node's addresses, by the
// reader the settings page uses (`selfcfg.DetectTailscale`, `tailscale status
// --json` on the host). Nothing when Tailscale is absent, not running, or did
// not answer: the device is then found by name and prefix alone. A variable
// so tests hand in an answer instead of asking this machine's Tailscale.
var askTailscaleSelf = func(ctx context.Context) []netip.Addr {
	return tailnetSelfFrom(selfcfg.DetectTailscale(ctx))
}

// tailnetSelfFrom is the addresses of a node that is on its tailnet. A node
// logged out (NeedsLogin) or stopped still lists the addresses it last held,
// on a device that is down or gone: they name no device until it is running.
func tailnetSelfFrom(id selfcfg.Identity) []netip.Addr {
	if !id.Running {
		return nil
	}
	var out []netip.Addr
	for _, a := range id.Addresses {
		if addr, err := netip.ParseAddr(a); err == nil {
			out = append(out, addr.Unmap())
		}
	}
	return out
}

var tailnetSelf struct {
	mu     sync.Mutex
	at     time.Time
	addrs  []netip.Addr
	asking chan struct{}
}

// tailnetSelfAddrs is this node's tailnet addresses as Tailscale last gave
// them, asked again past tailnetSelfTTL. One request asks at a time; while it
// does, the others take the last answer, or, before there is one, wait for it
// (never longer than tailnetSelfTimeout). The lock is never held across the
// question.
func tailnetSelfAddrs() []netip.Addr {
	t := &tailnetSelf
	t.mu.Lock()
	if !t.at.IsZero() && time.Since(t.at) < tailnetSelfTTL {
		addrs := t.addrs
		t.mu.Unlock()
		return addrs
	}
	if wait := t.asking; wait != nil {
		addrs, answered := t.addrs, !t.at.IsZero()
		t.mu.Unlock()
		if answered {
			return addrs
		}
		<-wait
		t.mu.Lock()
		defer t.mu.Unlock()
		return t.addrs
	}
	asking := make(chan struct{})
	t.asking = asking
	t.mu.Unlock()

	var addrs []netip.Addr
	// Deferred, so a question that panics still lets the waiters go.
	defer func() {
		t.mu.Lock()
		t.addrs, t.at, t.asking = addrs, time.Now(), nil
		t.mu.Unlock()
		close(asking)
	}()
	ctx, cancel := context.WithTimeout(context.Background(), tailnetSelfTimeout)
	defer cancel()
	addrs = askTailscaleSelf(ctx)
	return addrs
}
