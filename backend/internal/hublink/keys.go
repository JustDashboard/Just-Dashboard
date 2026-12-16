package hublink

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// The heartbeat keys of protocol 2 (hub-link-protocol.md 7.8). Like the fleet
// fields they are the hub link's own top-level keys, sent through
// HeartbeatExtra and never added to accountlink.Snapshot, which also goes to
// just-dashboard.com. A key that could not be read is absent, which says "not
// known"; an empty list says "none". The body's protocol, and the
// X-JD-Link-Protocol header, stay 1: protocolVersions is how a dashboard says
// it speaks 2, and no reply gains a field.
//
// A feature that reports something adds one entry to keyRegistry, and its
// reader in a file of its own.

// ProtocolVersions are the hub link protocol versions this build speaks.
var ProtocolVersions = []int{1, 2}

// maxSharedBytes is what the keys that share the budget may take together,
// encoded (7.8): jobs, backupJobs, backupPeers and ssh.
const maxSharedBytes = 16 << 10

// HeartbeatKey is one top-level key of protocol 2's heartbeat.
type HeartbeatKey struct {
	Name string
	// Scope is the least scope that sends it.
	Scope accountlink.Scope
	// Capability, when set, must be on for it to be sent.
	Capability string
	// Read is its value now. ok false leaves it out ("not known"); an error
	// does too, and is logged, never failing the heartbeat.
	Read func(ctx context.Context, st accountlink.State) (v any, ok bool, err error)
	// Halve, when set, puts the key in the shared 16 KiB budget: it returns
	// the value with its less needed half cut, and how many entries went (0
	// when nothing more can go).
	Halve func(v any) (any, int)
	// More is the top-level key that counts what Halve cut, sent only when
	// something was: "backupJobsMore". Empty when the value counts it itself,
	// as ssh does with its own more.
	More string
	// Bound, when set beside Halve, cuts the value to its list's own bound
	// before the budget is measured, and says how many entries went: they
	// are counted in More with what the budget cuts.
	Bound func(v any) (any, int)
}

// keyRegistry is every key of protocol 2 this build sends, in the order the
// budget halves ties. One line per feature.
func (s *Service) keyRegistry(o Options) []HeartbeatKey {
	return []HeartbeatKey{
		{Name: "protocolVersions", Scope: accountlink.ScopeObserve, Read: func(context.Context, accountlink.State) (any, bool, error) {
			return ProtocolVersions, true, nil
		}},
		{Name: "capabilities", Scope: accountlink.ScopeObserve, Read: func(ctx context.Context, _ accountlink.State) (any, bool, error) {
			on, err := s.CapabilitiesOn(ctx)
			return on, err == nil, err
		}},
		{Name: "jobs", Scope: accountlink.ScopeObserve, Halve: halveJobs, More: "jobsMore",
			Read: func(ctx context.Context, st accountlink.State) (any, bool, error) {
				jobs, err := s.jobsFor(ctx, st.ServerID)
				return jobs, err == nil, err
			}},
		backupJobsKey(o.BackupJobs),
		logDrainKey(o.LogDrain),
		sshKey(o.SSH),
		backupPeersKey(o.BackupPeers),
		// apps (#668) has a bound of its own and is never in the budget.
		s.appsKey(),
		s.scriptsKey(),
	}
}

// protocol2Extra adds the keys of protocol 2 that apply at st's scope to out,
// fitting the shared ones into their budget.
func (s *Service) protocol2Extra(ctx context.Context, st accountlink.State, out map[string]json.RawMessage) error {
	type shared struct {
		key  HeartbeatKey
		v    any
		cut  int
		size int
	}
	var pool []*shared
	var jobs *shared
	var apps appsValue
	for _, k := range s.keys {
		if !st.Scope.Includes(k.Scope) {
			continue
		}
		if k.Capability != "" {
			if on, err := s.On(ctx, k.Capability); err != nil || !on {
				continue
			}
		}
		v, ok, err := k.Read(ctx, st)
		if err != nil {
			s.log.Debug("a heartbeat key could not be read", "key", k.Name, "err", err)
			continue
		}
		if !ok {
			continue
		}
		if k.Halve != nil {
			p := &shared{key: k, v: v}
			if k.Bound != nil {
				p.v, p.cut = k.Bound(v)
			}
			pool = append(pool, p)
			if k.Name == "jobs" {
				jobs = p
			}
			continue
		}
		raw, err := json.Marshal(v)
		if err != nil {
			return err
		}
		out[k.Name] = raw
		if k.Name == "apps" {
			apps = v.(appsValue)
		}
	}
	// Count deferred results as omitted so Hub cannot infer a lost job.
	if jobs != nil {
		all := jobs.v.([]wireJob)
		kept := slices.DeleteFunc(all, apps.deferDrill)
		jobs.v, jobs.cut = kept, jobs.cut+len(all)-len(kept)
	}
	measure := func() int {
		total := 0
		for _, p := range pool {
			raw, _ := json.Marshal(p.v)
			p.size = len(raw)
			total += p.size
		}
		return total
	}
	for measure() > maxSharedBytes {
		// The longest in bytes is halved; one that cannot be cut further
		// gives way to the next longest.
		order := slices.Clone(pool)
		slices.SortStableFunc(order, func(a, b *shared) int { return b.size - a.size })
		cut := false
		for _, p := range order {
			v, n := p.key.Halve(p.v)
			if n > 0 {
				p.v, p.cut, cut = v, p.cut+n, true
				break
			}
		}
		if !cut {
			break
		}
	}
	for _, p := range pool {
		raw, err := json.Marshal(p.v)
		if err != nil {
			return err
		}
		out[p.key.Name] = raw
		if p.cut > 0 && p.key.More != "" {
			out[p.key.More], _ = json.Marshal(p.cut)
		}
	}
	return nil
}

// halveList is the Halve of a list key whose entries are in the order of
// what matters most: the first half stays.
func halveList[T any](v any) (any, int) {
	l := v.([]T)
	if len(l) == 0 {
		return l, 0
	}
	keep := len(l) / 2
	return l[:keep:keep], len(l) - keep
}
