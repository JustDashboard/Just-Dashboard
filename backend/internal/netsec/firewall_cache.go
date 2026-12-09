package netsec

import (
	"context"
	"sync"
	"time"
)

// statusCacheTTL is how old a firewall read a polling page may be shown. A
// container page asks every ten seconds whether a rule names each of its
// published ports, and each answer shells out to ufw, iptables, nft or
// firewall-cmd; a few seconds of reuse makes a page left open cost one read
// between several tabs, and is shorter than the poll that would show a
// change made outside the dashboard anyway.
const statusCacheTTL = 5 * time.Second

// statusReadTimeout bounds the one read every waiting caller shares. It runs
// detached from the request that started it, so a closed tab does not fail
// the read for the callers that joined it.
const statusReadTimeout = 30 * time.Second

// statusCache is the last firewall read and the one in flight. gen moves on
// every change the dashboard makes, so a read begun before a change is never
// kept or handed to a caller who asked after it.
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
	gen   uint64
	done  chan struct{}
	value *FirewallStatus
	err   error
}

// RecentStatus is Status for a page that polls: a read at most a few seconds
// old, one read shared by every caller that asks while it runs, and dropped
// the moment the dashboard changes the firewall (firewallChanged), so the
// answer after a change is a new read. The Firewall page and every flow that
// changes a rule read Status itself, which is always fresh.
//
// The status is shared between callers and must not be changed by one.
func (s *Service) RecentStatus(ctx context.Context) (*FirewallStatus, error) {
	s.status.mu.Lock()
	if s.status.value != nil && time.Since(s.status.at) < statusCacheTTL {
		value := s.status.value
		s.status.mu.Unlock()
		return value, nil
	}
	flight := s.status.flight
	if flight == nil || flight.gen != s.status.gen {
		flight = &statusFlight{gen: s.status.gen, done: make(chan struct{})}
		s.status.flight = flight
		go s.readStatus(context.WithoutCancel(ctx), flight)
	}
	s.status.mu.Unlock()

	select {
	case <-flight.done:
		return flight.value, flight.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Service) readStatus(ctx context.Context, flight *statusFlight) {
	ctx, cancel := context.WithTimeout(ctx, statusReadTimeout)
	defer cancel()
	read := s.status.read
	if read == nil {
		read = s.Status
	}
	flight.value, flight.err = read(ctx)

	s.status.mu.Lock()
	if s.status.flight == flight {
		s.status.flight = nil
	}
	// A read that a change overtook answers the callers who asked before
	// the change, and is not kept for anyone after it.
	if flight.err == nil && flight.value != nil && flight.gen == s.status.gen {
		s.status.value, s.status.at = flight.value, time.Now()
	}
	s.status.mu.Unlock()
	close(flight.done)
}

// firewallChanged forgets the kept read. Every method that changes the
// firewall defers it, so it runs once the change is made, whether or not the
// change succeeded: a half-applied plan is still a change.
func (s *Service) firewallChanged() {
	s.status.mu.Lock()
	s.status.gen++
	s.status.value = nil
	s.status.mu.Unlock()
}
