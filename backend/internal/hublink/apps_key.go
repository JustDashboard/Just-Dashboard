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
// last reading and starts the next once that is a minute old. Every kind of
// hub 0.8 reads it again before its result, and AppsChanged reads it at once
// and asks for a heartbeat when a project changes on the dashboard's side.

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
}

// AppEnvironment is one environment of an app.
type AppEnvironment struct {
	Name  string `json:"name"`
	Kind  string `json:"kind"`
	State string `json:"state"`
}

// appsValue is the key as it is sent.
type appsValue struct {
	List      []appEntry `json:"list"`
	More      int        `json:"more"`
	Catalogue string     `json:"catalogue,omitempty"`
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

	mu      sync.Mutex
	last    *appsReading
	at      time.Time
	failed  bool
	reading bool
	// gen counts readings taken out of turn; a background reading started
	// before one is older than it and is dropped.
	gen uint64
}

func newAppsReport(h AppsHost, kick func()) *appsReport {
	return &appsReport{host: h, now: time.Now, spawn: func(fn func()) { go fn() }, kick: kick}
}

// appsKey is the apps entry of keyRegistry (7.8.6): operate scope, while
// either app capability is on, never in the shared budget (it has its own).
func (s *Service) appsKey() HeartbeatKey {
	return HeartbeatKey{
		Name: "apps", Scope: accountlink.ScopeOperate,
		Read: func(ctx context.Context, _ accountlink.State) (any, bool, error) {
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
			r, ok := s.apps.get()
			if !ok {
				return nil, false, nil
			}
			v := r.value
			if deploys {
				v.Catalogue = r.catalogue
			}
			return v, true, nil
		},
	}
}

// AppsChanged reads the apps key again now and asks for a heartbeat once it
// has: a deployment run ended, or a project was made, stopped, started or
// removed. It returns at once.
func (s *Service) AppsChanged() {
	if s == nil || s.apps == nil {
		return
	}
	a := s.apps
	a.mu.Lock()
	a.gen++
	gen := a.gen
	a.mu.Unlock()
	a.spawn(func() {
		ctx, cancel := context.WithTimeout(context.Background(), readTimeout)
		defer cancel()
		r, err := a.read(ctx)
		a.mu.Lock()
		if a.gen != gen {
			a.mu.Unlock()
			return
		}
		a.store(a.now(), r, err)
		a.mu.Unlock()
		a.kick()
	})
}

// refreshAfter runs a kind and then reads the key again, whatever the
// command answered, so the heartbeat that follows its result carries it.
func (a *appsReport) refreshAfter(run func(context.Context, accountlink.CommandContext, any) (accountlink.Answer, error)) func(context.Context, accountlink.CommandContext, any) (accountlink.Answer, error) {
	return func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
		answer, err := run(ctx, c, v)
		a.refresh(ctx)
		return answer, err
	}
}

func (a *appsReport) refresh(ctx context.Context) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), readTimeout)
	defer cancel()
	r, err := a.read(ctx)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.gen++
	a.store(a.now(), r, err)
}

func (a *appsReport) store(at time.Time, r *appsReading, err error) {
	a.at, a.failed = at, err != nil
	if err != nil {
		// What is not known now is not sent, rather than an older list that
		// reads as current.
		a.last = nil
		return
	}
	a.last = r
}

// get returns the last reading, and starts the next in the background when it
// is due.
func (a *appsReport) get() (appsReading, bool) {
	now := a.now()
	a.mu.Lock()
	due := a.at.IsZero() || now.Before(a.at) || now.Sub(a.at) >= appsEvery ||
		(a.failed && now.Sub(a.at) >= readRetry)
	start := due && !a.reading
	if start {
		a.reading = true
	}
	gen := a.gen
	a.mu.Unlock()
	if start {
		a.spawn(func() {
			ctx, cancel := context.WithTimeout(context.Background(), readTimeout)
			defer cancel()
			r, err := a.read(ctx)
			a.mu.Lock()
			defer a.mu.Unlock()
			a.reading = false
			if a.gen != gen {
				return
			}
			a.store(now, r, err)
		})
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
		out.List = append(out.List, e)
	}
	// The catalogue's hash is 16 characters and goes in after this: leave
	// room for it whether or not it is sent.
	room := maxAppsBytes - len(`,"catalogue":"0123456789abcdef"`)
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
	if !projectArgPattern.MatchString(f.Name) {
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
