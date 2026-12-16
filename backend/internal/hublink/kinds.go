package hublink

import (
	"context"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// The kinds of protocol 2 (hub-link-protocol.md 7.6): the hub link's own, which
// the account link never runs. Each feature brings its kinds in a file of its
// own, kind_<feature>.go, made from a host the api package implements and
// hands over in Options; registry below is the one place they are listed.
//
// A feature adds, and touches nothing else shared:
//   - kind_<feature>.go here: a func that returns its []Kind from its host, nil
//     when the host is nil;
//   - one field in Options for the host, and one line in registry;
//   - backend/internal/api/hub_<feature>.go: the host, and one line in
//     initHubLink that sets the field.
//
// Its capability's words are already in capabilityTable (capabilities.go): a
// capability is offered on Settings → Hub as soon as a registered kind names
// it, so the page needs nothing of the feature's own.

// Kind is one kind of protocol 2. The engine's part (name, scope, capability,
// the argument check, the work) is accountlink.Kind; the hub link adds what a
// long kind needs at start.
type Kind struct {
	accountlink.Kind
	// Resume settles a job of this kind that was still running when the
	// dashboard started (section 7.7): it re-attaches to work that goes on
	// (a detached package upgrade), or finishes the job (host.reboot's
	// coming back up is its success). Nil fails such a job with "the
	// dashboard restarted while this ran". It runs once per process, before
	// the first heartbeat, and must not block: work it waits on goes in a
	// goroutine of its own.
	Resume func(ctx context.Context, j *Job) error
	// Reconsider looks again, once per process before the first heartbeat,
	// at each job of this kind that ended failed and is still listed, and
	// may give it its real end (Job.SucceedAfterFailing): host.reboot's job
	// failed as still up whose host did go down after all. Nil leaves them.
	Reconsider func(ctx context.Context, j *Job) error
}

// registry assembles the kinds this build runs from the hosts o carries. One
// line per feature; a nil host adds nothing. It is a method because a long
// kind starts its job on s (StartJob).
func (s *Service) registry(o Options) []Kind {
	var out []Kind
	// Register each protocol 2 feature here. A missing host leaves its
	// kinds and their capability out of this build.
	out = append(out, sshKinds(o.SSH)...)
	out = append(out, siteCheckKinds(o.SiteCheck, o.Version)...)
	out = append(out, s.patchKinds(o.Patch)...)
	out = append(out, backupVerifyKinds(o.BackupVerify)...)
	out = append(out, s.logDrainKinds(o.LogDrain)...)
	out = append(out, backupPeerKinds(o.BackupPeers)...)
	out = append(out, s.appsKinds(o.Apps)...)
	out = append(out, s.scriptKinds()...)
	out = append(out, o.TestKinds...)
	return out
}

// engineKinds is what the engine is given of the kinds.
func engineKinds(kinds []Kind) []accountlink.Kind {
	out := make([]accountlink.Kind, 0, len(kinds))
	for _, k := range kinds {
		out = append(out, k.Kind)
	}
	return out
}

// kind is the registered kind of that name.
func (s *Service) kind(name string) (Kind, bool) {
	for _, k := range s.kinds {
		if k.Name == name {
			return k, true
		}
	}
	return Kind{}, false
}

// ResultSent reports whether the hub has accepted the result of commandID. A
// long kind that must not act before its result is in (host.reboot waits for
// it, protocol 7.9) asks it.
func (s *Service) ResultSent(ctx context.Context, commandID string) bool {
	return s.engine.ResultSent(ctx, commandID)
}

// BudgetSpent is what a kind returns when spending the destructive budget
// under its actor (CommandContext.Actor, "hub:<hub name>") failed: failed,
// with the reason budget (protocol 7.6). Nil stays nil.
func BudgetSpent(err error) error {
	if err == nil {
		return nil
	}
	return accountlink.FailWith(accountlink.ReasonBudget, "too many destructive actions; try again shortly")
}
