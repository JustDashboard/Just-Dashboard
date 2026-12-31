package netsec

import (
	"context"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// statusCacheTTL is how old a firewall read a polling page may be shown. A
// container page asks every ten seconds whether a rule names each of its
// published ports, and each answer shells out to ufw, iptables, nft or
// firewall-cmd; a few seconds of reuse makes a page left open cost one read
// between several tabs, and is shorter than the poll that would show a
// change made outside the dashboard anyway.
const statusCacheTTL = 5 * time.Second

// statusReadTimeout bounds the one read every waiting caller shares. It runs
// detached from the request that started it, and from that request's values,
// so a closed tab does not fail the read for the callers that joined it and
// no caller's context shapes the answer the others are given.
const statusReadTimeout = 30 * time.Second

// statusCache is the last firewall read and the one in flight. gen moves on
// every change the dashboard makes, so a read begun before a change is never
// kept or handed to a caller who asked after it. at is when the kept read
// began: what it says is older than that by at most the few seconds for which
// a command's answer is shared (hostexec.WithSharedReads).
type statusCache struct {
	mu     sync.Mutex
	gen    uint64
	at     time.Time
	value  *FirewallStatus
	flight *statusFlight
	// read is Status, or a test's stand-in for it.
	read func(context.Context) (*FirewallStatus, error)
}

type statusFlight struct {
	gen     uint64
	started time.Time
	done    chan struct{}
	value   *FirewallStatus
	err     error
}

// RecentStatus is Status for a page that polls: a read begun at most a few
// seconds ago, one read shared by every caller that asks while it runs, and
// dropped the moment the dashboard changes the firewall (FirewallChanged), so
// the answer after a change is a new read. A change made outside the
// dashboard (by hand, by the network module's recovery helper after a missed
// confirmation) shows once the kept read is that old. The Firewall page
// bypasses the kept read, and every change reads Status itself.
//
// The status is shared between callers and must not be changed by one.
func (s *Service) RecentStatus(ctx context.Context) (*FirewallStatus, error) {
	return s.sharedStatus(ctx, true)
}

// SharedStatus shares an in-progress host read between the overview, rule
// list and access checks. It never uses a completed status; the commands
// under it may be a moment old, and never from before a change the dashboard
// made (hostexec.ForgetReads). Access decisions still belong to the request,
// and changes always call Status directly.
func (s *Service) SharedStatus(ctx context.Context) (*FirewallStatus, error) {
	return s.sharedStatus(ctx, false)
}

func (s *Service) sharedStatus(ctx context.Context, reuse bool) (*FirewallStatus, error) {
	s.status.mu.Lock()
	if reuse && s.status.value != nil && time.Since(s.status.at) < statusCacheTTL {
		value := s.status.value
		s.status.mu.Unlock()
		return value, nil
	}
	flight := s.status.flight
	if flight == nil || flight.gen != s.status.gen {
		flight = &statusFlight{gen: s.status.gen, started: time.Now(), done: make(chan struct{})}
		s.status.flight = flight
		go s.readStatus(flight)
	}
	s.status.mu.Unlock()

	select {
	case <-flight.done:
		return flight.value, flight.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Service) readStatus(flight *statusFlight) {
	// It is a read for pages, so its commands may be ones another reader of
	// the same moment ran (the overview asks ufw whether it is active too).
	ctx, cancel := context.WithTimeout(hostexec.WithSharedReads(context.Background()), statusReadTimeout)
	defer cancel()
	read := s.status.read
	if read == nil {
		read = s.Status
	}
	flight.err = safego.Try(nil, "firewall status", func() error {
		var err error
		flight.value, err = read(ctx)
		return err
	})

	s.status.mu.Lock()
	if s.status.flight == flight {
		s.status.flight = nil
	}
	// A read that a change overtook answers the callers who asked before
	// the change, and is not kept for anyone after it. A kept read is as old
	// as its start: a slow read says what the firewall was when it began.
	if flight.err == nil && flight.value != nil && flight.gen == s.status.gen {
		s.status.value, s.status.at = flight.value, flight.started
	}
	s.status.mu.Unlock()
	close(flight.done)
}

// FirewallChanged forgets the kept read, for a module that changes the
// firewall without this one: the network module calls it after any change or
// recovery of its own (netx.Service.OnFirewallChange), the owned nftables
// table's included.
func (s *Service) FirewallChanged() { s.firewallChanged() }

// firewallChanged forgets the kept read, ufw's kept listings and what the
// host's tools were last heard to say. Every method that changes the firewall
// defers it, so it runs once the change is made, whether or not the change
// succeeded: a half-applied plan is still a change. The commands' answers go
// first, so a status read begun after this one is of the server after it, a
// recovery that ran outside any request included.
func (s *Service) firewallChanged() {
	hostexec.ForgetReads()
	listings.forget()
	s.status.mu.Lock()
	s.status.gen++
	s.status.value = nil
	s.status.mu.Unlock()
}
