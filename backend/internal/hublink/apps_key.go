package hublink

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// The apps heartbeat key (hub-link-protocol.md 7.8.6): the projects of the
// Deploy page, what project.export of each would answer now, what each keeps
// and which backup jobs cover it, so a hub lists a server's apps and says
// which can be copied or moved without a command per server. Sent at operate
// while apps.transfer or apps.deploy is on, with the catalogue's hash while
// apps.deploy is.
//
// Like the ssh key it is read off the heartbeat's path: a heartbeat sends the
// last reading and starts the next once that is a minute old. A kind of hub
// 0.8 that can change what the key says, and AppsChanged (a deployment run
// ended, a project was made or archived), have it read again at once in the
// background, and a heartbeat asked for when that reading lands. One reading
// runs at a time: a change that arrives during one has exactly one more
// follow it.

// The bounds of the key (7.8.6).
const (
	maxAppsBytes   = 8 << 10
	maxApps        = 100
	maxAppEnvs     = 8
	maxAppJobs     = 8
	maxAppDomains  = 4
	maxDomainBytes = 253
	appsEvery      = time.Minute
)

// What project.export of an app's production environment would answer now.
const (
	CopyOK        = "ok"
	CopyNoRelease = "no_release"
	CopySource    = "source"
	CopySettings  = "settings"
	CopyTooLarge  = "too_large"
)

// What an app's production environment keeps.
const (
	DataNone    = "none"
	DataVolumes = "volumes"
	DataLinked  = "linked"
)

// An environment's kind and state.
const (
	EnvProduction = "production"
	EnvStaging    = "staging"
	EnvLive       = "live"
	EnvStopped    = "stopped"
	EnvNone       = "none"
)

// AppFact is one project as the api package reads it: its environments that
// are not previews, production first; what an export of production would
// answer; what production keeps; the backup jobs that each cover all of it
// (none with DataNone); and the domains production answers on.
type AppFact struct {
	Name         string
	Environments []AppEnvironment
	Copy, Data   string
	Jobs         []int64
	Domains      []string
	// Unread is a project that could not be read: never listed, counted in
	// more, so one project does not cost the hub the whole list.
	Unread bool
}

// AppEnvironment is one environment of an app.
type AppEnvironment struct {
	Name  string `json:"name"`
	Kind  string `json:"kind"`
	State string `json:"state"`
}

// appsValue is the key as it is sent.
type appsValue struct {
	List           []appEntry `json:"list"`
	More           int        `json:"more"`
	Catalogue      string     `json:"catalogue,omitempty"`
	ExactRecovery  bool       `json:"exactRecovery,omitempty"`
	AfterRestore   string     `json:"afterRestore,omitempty"`
	AfterInventory string     `json:"afterInventory,omitempty"`
	Incomplete     bool       `json:"incomplete,omitempty"`
}

type appEntry struct {
	Name         string           `json:"name"`
	Environments []AppEnvironment `json:"environments"`
	Copy         string           `json:"copy"`
	Data         string           `json:"data"`
	Jobs         []int64          `json:"jobs,omitempty"`
	Domains      []string         `json:"domains,omitempty"`
}

// appsReading is one reading: the apps and the catalogue's hash, which is
// sent only while apps.deploy is on.
type appsReading struct {
	value     appsValue
	catalogue string
}

// appsReport keeps the last reading of the key.
type appsReport struct {
	host  AppsHost
	now   func() time.Time
	spawn func(func())
	// kick asks the link for a heartbeat now.
	kick func()

	mu   sync.Mutex
	last *appsReading
	// marker identifies the barrier crossed before this or a later reading.
	marker appsMarkers
	at     time.Time
	failed bool
	// reading is true while a reading runs; again asks for one more after
	// it, and kickAfter for a heartbeat once that one lands. kicking is
	// whether the reading under way owes a heartbeat itself.
	reading, again, kickAfter, kicking bool
	// began is when the reading under way started, and turn which run of
	// readings it belongs to: one that has not come back long after its
	// time limit is given up, and whatever it answers later is dropped.
	began time.Time
	turn  uint64
}

// readGivenUp is how long a reading may be under way before another may
// start in its place: twice the time a reading is given, so only a call
// that does not heed its context is ever given up.
const readGivenUp = 2 * readTimeout

// begin marks a run of readings as started, unless one is under way that
// has not been given up. kick is whether the new run's first reading asks
// for a heartbeat: when the caller wants one, or when the reading it gives
// up owed one, for itself or for a change that was waiting on it. With a.mu
// held.
func (a *appsReport) begin(now time.Time, kick bool) (turn uint64, owed, ok bool) {
	if a.reading && now.Sub(a.began) < readGivenUp {
		return 0, false, false
	}
	owed = kick || (a.reading && (a.kicking || a.kickAfter))
	a.reading, a.again, a.kickAfter, a.kicking = true, false, false, owed
	a.began = now
	a.turn++
	return a.turn, owed, true
}

func newAppsReport(h AppsHost, kick func()) *appsReport {
	return &appsReport{host: h, now: time.Now, spawn: func(fn func()) { go fn() }, kick: kick}
}

// appsKey is the apps entry of keyRegistry (7.8.6): operate scope, while
// either app capability is on, never in the shared budget (it has its own).
func (s *Service) appsKey() HeartbeatKey {
	return HeartbeatKey{
		Name: "apps", Scope: accountlink.ScopeOperate,
		Read: func(ctx context.Context, st accountlink.State) (any, bool, error) {
			if s.apps == nil {
				return nil, false, nil
			}
			transfer, err := s.On(ctx, CapabilityAppsTransfer)
			if err != nil {
				return nil, false, err
			}
			deploys, err := s.On(ctx, CapabilityAppsDeploy)
			if err != nil {
				return nil, false, err
			}
			if !transfer && !deploys {
				return nil, false, nil
			}
			host, supports := s.apps.host.(exactAppsHost)
			exact := transfer && st.Scope.Includes(accountlink.ScopeMaintain) && supports && host.ExactRecoverySupported(ctx, st.ServerID)
			var marker appsMarkers
			if exact {
				if marker.restore, err = s.appsMarker(ctx, st.ServerID, afterRestoreKey); err != nil {
					return nil, false, err
				}
				if marker.inventory, err = s.appsMarker(ctx, st.ServerID, afterInventoryKey); err != nil {
					return nil, false, err
				}
				if marker != (appsMarkers{}) {
					// A pending request or a restart needs a new sample before
					// its marker may be returned on a signed heartbeat.
					if err := s.apps.ensureReading(ctx, marker); err != nil {
						return nil, false, err
					}
				}
			}
			r, ok := s.apps.get()
			if !ok {
				return nil, false, nil
			}
			v := r.value
			v.ExactRecovery = exact
			if !exact {
				v.Incomplete = false
			}
			if v.AfterRestore != marker.restore || v.AfterInventory != marker.inventory || v.More != 0 || v.Incomplete {
				v.AfterRestore, v.AfterInventory = "", ""
			}
			if deploys {
				v.Catalogue = r.catalogue
			}
			return v, true, nil
		},
	}
}

// AppsChanged has the apps key read again now and a heartbeat asked for once
// it has: a deployment run ended, or a project was made, stopped, started or
// removed. It returns at once.
func (s *Service) AppsChanged() {
	if s == nil || s.apps == nil {
		return
	}
	s.apps.changed()
}

// readsAgain are the kinds of hub 0.8 after which the key is read again: the
// ones that can change what it says (a project, its state, or a template the
// catalogue lists). blueprint.list, blueprint.get and project.export only
// read, and the two backup.key kinds touch no project.
var readsAgain = map[string]bool{
	"project.import": true, "project.stop": true, "project.start": true, "deploy.blueprint": true,
	"project.restore": true,
}

// refreshAfter runs a kind that can change the key, and then has it read
// again in the background, whatever the command answered: the result goes
// out at once, and the heartbeat asked for when the reading lands says what
// the command changed.
func (a *appsReport) refreshAfter(run func(context.Context, accountlink.CommandContext, any) (accountlink.Answer, error)) func(context.Context, accountlink.CommandContext, any) (accountlink.Answer, error) {
	return func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
		answer, err := run(ctx, c, v)
		a.changed()
		return answer, err
	}
}

// changed asks for a reading now, followed by a heartbeat. A reading already
// under way began before the change, so exactly one more follows it.
func (a *appsReport) changed() {
	a.mu.Lock()
	turn, _, start := a.begin(a.now(), true)
	if !start {
		a.again, a.kickAfter = true, true
		a.mu.Unlock()
		return
	}
	a.mu.Unlock()
	a.spawn(func() { a.readLoop(true, turn) })
}

// readLoop takes readings until no change arrived during the last one, and
// asks for a heartbeat after each one that was asked to say a change.
func (a *appsReport) readLoop(kick bool, turn uint64) {
	for {
		at := a.now()
		ctx, cancel := context.WithTimeout(context.Background(), readTimeout)
		r, err := a.read(ctx)
		cancel()
		a.mu.Lock()
		if a.turn != turn {
			// Given up for another run of readings, which is the one that
			// says what is true now.
			a.mu.Unlock()
			return
		}
		a.store(at, r, err)
		again := a.again
		next := a.kickAfter
		a.again, a.kickAfter = false, false
		if !again {
			a.reading, a.kicking = false, false
		} else {
			a.began, a.kicking = a.now(), next
		}
		a.mu.Unlock()
		if kick {
			a.kick()
		}
		if !again {
			return
		}
		kick = next
	}
}

func (a *appsReport) store(at time.Time, r *appsReading, err error) {
	a.at, a.failed = at, err != nil
	if err != nil {
		// What is not known now is not sent, rather than an older list that
		// reads as current.
		a.last = nil
		return
	}
	r.value.AfterRestore, r.value.AfterInventory = a.marker.restore, a.marker.inventory
	a.last = r
}

// get returns the last reading, and starts the next in the background when it
// is due and none is under way.
func (a *appsReport) get() (appsReading, bool) {
	now := a.now()
	a.mu.Lock()
	due := a.at.IsZero() || now.Before(a.at) || now.Sub(a.at) >= appsEvery ||
		(a.failed && now.Sub(a.at) >= readRetry)
	var turn uint64
	owed, start := false, false
	if due {
		turn, owed, start = a.begin(now, false)
	}
	a.mu.Unlock()
	if start {
		a.spawn(func() { a.readLoop(owed, turn) })
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.last == nil {
		return appsReading{}, false
	}
	return *a.last, true
}

// read takes one reading. A catalogue that cannot be read leaves only its
// hash out: the list is still known.
func (a *appsReport) read(ctx context.Context) (*appsReading, error) {
	var facts []AppFact
	err := safego.Try(nil, "hub link apps reading", func() error {
		var err error
		facts, err = a.host.Apps(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	r := &appsReading{value: keepApps(facts)}
	var list []BlueprintEntry
	if safego.Try(nil, "hub link catalogue reading", func() error {
		var err error
		list, err = a.host.Blueprints(ctx)
		return err
	}) == nil {
		r.catalogue, _ = catalogueHash(list)
	}
	return r, nil
}

// A DNS name, as the hub reads apps.list[].domains.
var appDomainPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$`)

// keepApps is the key's value from the facts: each list held to its rules
// and count, an app that would fail a rule left out and counted, and the
// list cut from the end until the whole key fits in 8 KiB.
func keepApps(facts []AppFact) appsValue {
	out := appsValue{List: []appEntry{}}
	for _, f := range facts {
		e, ok := keepApp(f)
		if !ok || len(out.List) >= maxApps {
			out.More++
			continue
		}
		if len(f.Environments) != len(e.Environments) {
			out.Incomplete = true
		}
		out.List = append(out.List, e)
	}
	// Allow for the optional fields added when a heartbeat is signed.
	room := maxAppsBytes - len(`,"catalogue":"0123456789abcdef","exactRecovery":true,"afterRestore":"01JBNP65KQMEA7NCZBKGXQXS33","afterInventory":"01JBNP65KQMEA7NCZBKGXQXS34"`)
	for len(out.List) > 0 {
		raw, _ := json.Marshal(out)
		if len(raw) <= room {
			break
		}
		cut := max(1, len(out.List)/8)
		out.List, out.More = out.List[:len(out.List)-cut], out.More+cut
	}
	return out
}

func keepApp(f AppFact) (appEntry, bool) {
	if f.Unread || !projectArgPattern.MatchString(f.Name) {
		return appEntry{}, false
	}
	switch f.Copy {
	case CopyOK, CopyNoRelease, CopySource, CopySettings, CopyTooLarge:
	default:
		return appEntry{}, false
	}
	switch f.Data {
	case DataNone, DataVolumes, DataLinked:
	default:
		return appEntry{}, false
	}
	e := appEntry{Name: f.Name, Environments: []AppEnvironment{}, Copy: f.Copy, Data: f.Data}
	for _, env := range f.Environments {
		if len(e.Environments) >= maxAppEnvs || !textRule(env.Name, 1, 64) ||
			(env.Kind != EnvProduction && env.Kind != EnvStaging) ||
			(env.State != EnvLive && env.State != EnvStopped && env.State != EnvNone) {
			continue
		}
		e.Environments = append(e.Environments, env)
	}
	if f.Data != DataNone {
		for _, id := range f.Jobs {
			if id >= 1 && id <= maxSafeInt && len(e.Jobs) < maxAppJobs {
				e.Jobs = append(e.Jobs, id)
			}
		}
	}
	for _, d := range f.Domains {
		d = strings.ToLower(d)
		if len(d) <= maxDomainBytes && appDomainPattern.MatchString(d) && len(e.Domains) < maxAppDomains {
			e.Domains = append(e.Domains, d)
		}
	}
	return e, true
}
