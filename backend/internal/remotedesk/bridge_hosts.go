package remotedesk

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// The bridge keeps a host, with a client certificate the computer's Sunshine
// trusts, for each computer paired through it. A host no computer here names
// any more is taken off it: the dashboard forgets the ones it lets go of
// (forgetStream), and the dashboard's own bridge is also checked now and
// then for any host no computer names, which is how one forgotten just
// before a restart, or added by a pairing whose request failed after the
// bridge had answered it, is taken too.

// bridgeSweepEvery is how often the dashboard's own bridge is checked for
// hosts no computer names; the first check is at the first read after start.
const bridgeSweepEvery = 10 * time.Minute

// hostOwner is a bridge whose every host is the dashboard's: the container
// the dashboard runs (dockerEngine), never a bridge JD_REMOTE_DESKTOP_BRIDGE
// names, which the operator may use for computers of their own.
type hostOwner interface{ ownsHosts() bool }

func (d *dockerEngine) ownsHosts() bool { return d.spec.role == bridgeRole }

func (s *Service) ownBridge() bool {
	owner, ok := s.bridge.(hostOwner)
	return ok && owner.ownsHosts()
}

// sweepDue is whether the own bridge is due a check. It is called holding mu.
func (s *Service) sweepDue() bool {
	return s.ownBridge() && !s.now().Before(s.swept.Add(bridgeSweepEvery))
}

// addStreamHost adds a computer to the bridge and saves the host as its own.
// It counts as adding throughout, so a tidy-up that read the bridge's list
// meanwhile does not take a host no computer names yet.
func (s *Service) addStreamHost(ctx context.Context, api bridgeAPI, c Computer, target string) (int, error) {
	s.mu.Lock()
	s.adding++
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.adding--
		s.mu.Unlock()
	}()
	hostID, err := api.addHost(ctx, target, SunshinePort)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return 0, &StreamError{Message: fmt.Sprintf("Sunshine on %s did not answer the stream bridge within 15 seconds. Restart it on the computer.", c.Name)}
		}
		return 0, &StreamError{Message: "The stream bridge could not reach Sunshine: " + err.Error()}
	}
	if err := s.store.setStreamHost(ctx, c.ID, hostID); err != nil {
		return 0, err
	}
	s.pairings.invalidate()
	return hostID, nil
}

// tidyBridgeLater tidies the bridge in the background, after a read that
// found it answering, or the last stream closing. One tidy-up runs at a time.
func (s *Service) tidyBridgeLater(ctx context.Context) {
	s.mu.Lock()
	due := len(s.forgotten) > 0 || s.sweepDue()
	s.mu.Unlock()
	if !due || !s.tidying.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer s.tidying.Store(false)
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		s.flushForgotten(ctx)
	}()
}

// flushForgotten takes the forgotten hosts off the bridge, when it runs and
// carries no stream, and on the dashboard's own bridge, when it is due, every
// other host no computer names. A host a computer names is never taken: a
// bridge installed again numbers its hosts from the start, so a forgotten id
// may be another computer's by now.
//
// The bridge's list is read first, then whether a host is being added, then
// the computers: a host added before the list was read is either still
// being added, and nothing is taken, or already saved as a computer's.
func (s *Service) flushForgotten(ctx context.Context) {
	if s.bridge == nil || s.streamsOpen() > 0 {
		return
	}
	s.mu.Lock()
	ids := make([]int, 0, len(s.forgotten))
	for id := range s.forgotten {
		ids = append(ids, id)
	}
	sweep := s.sweepDue()
	s.mu.Unlock()
	if len(ids) == 0 && !sweep {
		return
	}
	st := s.bridge.Status(ctx)
	if st.State != EngineRunning || st.Address == "" {
		return
	}
	api := s.bridgeAPI(st.Address)
	hosts, err := api.hosts(ctx)
	if err != nil {
		return
	}
	s.mu.Lock()
	adding := s.adding
	s.mu.Unlock()
	if adding > 0 {
		return
	}
	computers, err := s.store.list(ctx)
	if err != nil {
		return
	}
	named := map[int]bool{}
	for _, c := range computers {
		named[c.StreamHostID] = true
	}
	take := map[int]bool{}
	for _, id := range ids {
		if _, listed := hosts[id]; listed && !named[id] {
			take[id] = true
			continue
		}
		s.mu.Lock()
		delete(s.forgotten, id)
		s.mu.Unlock()
	}
	if sweep {
		for id := range hosts {
			if !named[id] {
				take[id] = true
			}
		}
	}
	took, whole := false, true
	for id := range take {
		// A stream opened since would end with its host.
		if s.streamsOpen() > 0 {
			whole = false
			break
		}
		if err := api.deleteHost(ctx, id); err != nil {
			continue
		}
		took = true
		s.mu.Lock()
		delete(s.forgotten, id)
		s.mu.Unlock()
	}
	if sweep && whole {
		s.mu.Lock()
		s.swept = s.now()
		s.mu.Unlock()
	}
	if took {
		s.pairings.invalidate()
	}
}
