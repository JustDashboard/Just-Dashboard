package accountlink

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"net/url"
	"regexp"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

var (
	ErrDisabled      = errors.New("linking to a just-dashboard.com account is switched off by JD_ACCOUNT_LINK=false")
	ErrAlreadyLinked = errors.New("this server is already linked to a just-dashboard.com account")
	ErrLinkPending   = errors.New("a link request is already waiting for approval")
	ErrNotLinked     = errors.New("this server is not linked to a just-dashboard.com account")
	ErrBadScope      = errors.New("scope must be observe, operate or maintain")
	ErrNoHost        = errors.New("this process cannot read the server's state")
	// ErrSiteChanged is a link made to one site while JD_ACCOUNT_URL now names
	// another. The link's keys and its server id mean something only to the
	// site it was made with, so nothing is sent to the new one on its account.
	ErrSiteChanged = errors.New("this server is linked to a different site than JD_ACCOUNT_URL now names; set it back or unlink")
	// ErrIdle is a link the instance stopped using (SetIdle); it stays so
	// until a person unlinks.
	ErrIdle = errors.New("this link is idle; unlink, then link again")
)

// Options are what a Service is made from. Everything but the store and the
// sealer has a default, which is what the terminal commands use: they link and
// unlink and never run the connector, so they need no Host.
type Options struct {
	Store  *store.Store
	Sealer *auth.Sealer
	Audit  *audit.Logger
	Log    *slog.Logger
	// SiteURL is JD_ACCOUNT_URL after ParseSiteURL.
	SiteURL string
	// Enabled is JD_ACCOUNT_LINK. Off, nothing is ever sent and linking is
	// refused; an existing link is left in place but idle.
	Enabled bool
	Host    Host
	Version string
	// Describe names this server to the site when a link is requested.
	Describe func(context.Context) ServerDescription
	// HTTP and Now are for tests.
	HTTP *http.Client
	Now  func() time.Time
	// Location is the clock the update window is read on; the server's own
	// time zone by default.
	Location *time.Location
	// Profile makes this instance one link rather than another; nil is the
	// account link.
	Profile *Profile
	// Hooks are what the instance adds of its own.
	Hooks Hooks
	// Kinds are the command kinds this instance runs beside the nine of
	// protocol 1 (kinds.go). The account link is given none.
	Kinds []Kind
	// Capabilities says whether a kind's capability is on (step 11a). Nil
	// refuses every kind that names one.
	Capabilities CapabilitySource
}

// ServerDescription is what a link request tells the site about this machine.
type ServerDescription struct {
	Name, Hostname, OS, Arch string
}

// Service is the connector: the link flow, the heartbeat, the command loop and
// the update policy. Its state is in the dashboard's store, so a link begun at
// the terminal is picked up by the running dashboard without a restart.
type Service struct {
	p       Profile
	hooks   Hooks
	st      *store.Store
	sealer  *auth.Sealer
	audit   *audit.Logger
	log     *slog.Logger
	kv      kv
	siteURL string
	enabled bool
	host    Host
	version string
	desc    func(context.Context) ServerDescription
	// kinds are the instance's own kinds by name, and capabilities where
	// theirs are read.
	kinds        map[string]Kind
	capabilities CapabilitySource
	http         *http.Client
	now          func() time.Time
	loc          *time.Location

	// How often the loops look at the stored state while nothing is linked,
	// and how often a running link checks that it still is one. Tests shorten
	// them.
	idle  time.Duration
	watch time.Duration
	// pollEvery overrides the interval the site asked a pending request be
	// polled at; zero means use the site's.
	pollEvery time.Duration
	// waitRenew is how often a terminal command waiting on its request says
	// it still is (Request.WaitingAt).
	waitRenew time.Duration
	// pollHeld is how long a command poll may go unanswered before it counts
	// as working: a peer answers an error at once, and holds only a poll it
	// took.
	pollHeld time.Duration
	// The bounds of the wait after a failed exchange.
	backoffMin, backoffMax time.Duration
	// First and later evaluations of the update policy. Once a minute, because
	// a window can be shorter than any longer cadence: one that is checked
	// hourly at a fixed minute can miss a half-hour window every day.
	policyFirst, policyEvery time.Duration

	wake chan struct{}
	kick chan struct{}
	// outboxKick wakes the outbox loop, and outboxMu lets one sender at a
	// time walk what is owed, so a result is never sent twice at once.
	outboxKick chan struct{}
	outboxMu   sync.Mutex

	// pollMu lets one PollLink at a time ask the site. The site hands an
	// approval over once; a second poll racing the first is told it is
	// consumed before the first has stored it, and would call the link lost.
	pollMu sync.Mutex

	hbMu    sync.Mutex
	hbTimes []time.Time
	// hbPerMinute is the site's limit on heartbeats for one server.
	hbPerMinute int

	mu           sync.Mutex
	lastSnapshot []byte
	// keysIgnoredFor is the link whose announced keys were last logged as
	// ignored, so the warning is said once per link.
	keysIgnoredFor string
	linkedCancel   context.CancelFunc
	cancel         context.CancelFunc
	done           chan struct{}
	interrupted    sync.Once
}

func New(o Options) *Service {
	p := AccountProfile
	if o.Profile != nil {
		p = *o.Profile
	}
	s := &Service{
		p: p, hooks: o.Hooks,
		st: o.Store, sealer: o.Sealer, audit: o.Audit, log: o.Log, kv: kv{st: o.Store, prefix: p.KeyPrefix},
		siteURL: o.SiteURL, enabled: o.Enabled, host: o.Host, version: o.Version,
		desc: o.Describe, http: o.HTTP, now: o.Now, loc: o.Location,
		idle: 15 * time.Second, watch: 5 * time.Second, waitRenew: waitRenewEvery, pollHeld: 2 * time.Second,
		backoffMin: time.Second, backoffMax: 5 * time.Minute,
		policyFirst: time.Minute, policyEvery: time.Minute,
		wake: make(chan struct{}, 1), kick: make(chan struct{}, 1), outboxKick: make(chan struct{}, 1),
		hbPerMinute: p.HeartbeatsPerMinute,
		kinds:       indexKinds(o.Kinds), capabilities: o.Capabilities,
	}
	if s.siteURL == "" && !p.OriginPerLink {
		s.siteURL = DefaultSiteURL
	}
	if s.hbPerMinute <= 0 {
		s.hbPerMinute = maxHeartbeatsPerMinute
	}
	if s.log == nil {
		s.log = slog.New(slog.DiscardHandler)
	}
	if s.http == nil {
		s.http = NewHTTPClient()
	}
	if s.now == nil {
		s.now = func() time.Time { return time.Now().UTC() }
	}
	if p.ClockSequence {
		s.kv.clock = s.now
	}
	if s.loc == nil {
		s.loc = time.Local
	}
	if s.desc == nil {
		s.desc = describeHost
	}
	if s.version == "" {
		s.version = "unknown"
	}
	return s
}

// Enabled reports JD_ACCOUNT_LINK.
func (s *Service) Enabled() bool { return s != nil && s.enabled }

// SiteURL is the origin this service talks to.
func (s *Service) SiteURL() string { return s.siteURL }

func (s *Service) newClientAt(origin string, id *Identity) *Client {
	return &Client{
		origin: origin, http: s.http, id: id, next: s.kv.nextSequence,
		now: s.now, version: s.version, base: s.p.BasePath, agent: s.p.Agent, peer: s.p.Peer,
		speaker: s.speaker(origin, ""),
	}
}

// linkClient talks to the peer of the stored link st, which quotes the peer
// under its own name.
func (s *Service) linkClient(st State, id *Identity) *Client {
	c := s.newClientAt(s.originFor(st.URL), id)
	c.speaker = s.speaker(st.URL, st.Owner)
	return c
}

// speaker is how the peer's words are attributed: by the owner label once
// the link names one, else by the host it was asked at.
func (s *Service) speaker(origin, owner string) string {
	if s.p.Speaker == "" {
		return ""
	}
	name := owner
	if name == "" {
		if u, err := url.Parse(origin); err == nil && u.Host != "" {
			name = u.Host
		} else {
			name = s.p.Peer
		}
	}
	return s.p.Speaker + " (" + clip(plainText(name), 64) + ")"
}

// originFor is where a stored request or link is reached: where it was made,
// for a profile that chooses that per link, or the configured site.
func (s *Service) originFor(stored string) string {
	if s.p.OriginPerLink {
		return stored
	}
	return s.siteURL
}

// refusedLink reports whether an admit error is the link itself refused (idle,
// or made with another site) rather than a check that failed this time.
func refusedLink(err error) bool {
	return errors.Is(err, ErrIdle) || errors.Is(err, ErrSiteChanged)
}

// admit says whether a stored link may run now. Without a hook, a link runs
// only while it is to the configured site: its keys and its server id mean
// something only to the site it was made with.
func (s *Service) admit(ctx context.Context, st State) error {
	if s.hooks.Admit != nil {
		return s.hooks.Admit(ctx, st)
	}
	if st.Idle != nil {
		return fmt.Errorf("%w: %s", ErrIdle, st.Idle.Reason)
	}
	if st.URL != s.siteURL {
		return ErrSiteChanged
	}
	return nil
}

// ---------------------------------------------------------------- lifecycle --

// Start runs the connector in the background until ctx ends or Stop is called.
// With linking switched off it runs nothing at all and opens no connection.
func (s *Service) Start(ctx context.Context) {
	if s == nil || !s.enabled || s.host == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancel != nil {
		return
	}
	ctx, s.cancel = context.WithCancel(ctx)
	// The goroutine closes its own channel: a Stop right after this returns
	// clears s.done before the goroutine may have read it.
	done := make(chan struct{})
	s.done = done
	safego.Go(ctx, s.log, s.p.Name+" connector", s.run, safego.Close(done))
}

// Stop ends the connector and waits for it.
func (s *Service) Stop() {
	if s == nil {
		return
	}
	s.mu.Lock()
	cancel, done := s.cancel, s.done
	s.cancel, s.done = nil, nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

func (s *Service) nudge() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// HeartbeatSoon asks the linked loop for a heartbeat now, without waiting for
// it: hub sign-in tells the hub at once when a grant changes.
func (s *Service) HeartbeatSoon() {
	if s != nil {
		s.kickHeartbeat()
	}
}

func (s *Service) kickHeartbeat() {
	select {
	case s.kick <- struct{}{}:
	default:
	}
}

// pause waits for d, for a nudge, or for the context.
func (s *Service) pause(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	case <-s.wake:
	}
}

// sleep waits for d or for the context, and nothing else.
func sleep(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

// run is the top loop. It looks at the stored state each time round, which is
// how a link made by the terminal command starts the heartbeat and an unlink
// stops it, without anything being restarted.
func (s *Service) run(ctx context.Context) {
	for ctx.Err() == nil {
		st, linked, err := s.kv.state(ctx)
		var refused error
		if err == nil && linked {
			refused = s.admit(ctx, st)
		}
		switch {
		case err != nil:
			s.log.Warn(s.p.Name+" state is unreadable", "err", err)
			s.pause(ctx, s.idle)
		case refused != nil:
			msg := refused.Error()
			if s.hooks.Admit == nil && errors.Is(refused, ErrSiteChanged) {
				msg = fmt.Sprintf("this server is linked to %s but JD_ACCOUNT_URL is now %s; set it back or unlink", st.URL, s.siteURL)
			}
			s.setHeartbeatError(ctx, st.ServerID, msg)
			s.pause(ctx, s.idle)
		case linked:
			s.runLinked(ctx, st)
		default:
			s.runUnlinked(ctx)
		}
	}
}

// runUnlinked polls a link request this process owns, and otherwise waits for
// something to change.
func (s *Service) runUnlinked(ctx context.Context) {
	req, ok, err := s.kv.request(ctx)
	if err != nil || !ok {
		s.pause(ctx, s.idle)
		return
	}
	if !s.now().Before(req.ExpiresAt) {
		s.endRequest(ctx, outcomeExpired, "the request was not approved in time")
		return
	}
	if req.Driver != driverDashboard {
		s.pause(ctx, s.idle)
		return
	}
	res, err := s.PollLink(ctx)
	if err != nil {
		s.log.Debug("link request poll failed", "err", err)
	}
	if err == nil && res.State != PollPending {
		return
	}
	wait := time.Duration(clampInt(req.PollSeconds, 2, 30)) * time.Second
	if s.pollEvery > 0 {
		wait = s.pollEvery
	}
	s.pause(ctx, wait)
}

func (s *Service) runLinked(ctx context.Context, st State) {
	ctx, cancel := context.WithCancel(ctx)
	s.mu.Lock()
	s.linkedCancel = cancel
	s.mu.Unlock()
	defer func() {
		cancel()
		s.mu.Lock()
		s.linkedCancel = nil
		s.mu.Unlock()
	}()

	var wg sync.WaitGroup
	for _, loop := range []func(context.Context, State){s.heartbeatLoop, s.commandLoop, s.policyLoop, s.watchLoop, s.outboxLoop} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			// A loop that returns on its own means the link is over or has
			// changed; the others have no reason to go on. One that panics
			// ends the same way, and the connector links again.
			defer cancel()
			defer safego.Recover(s.log, s.p.Name+" loop")
			loop(ctx, st)
		}()
	}
	wg.Wait()
}

// watchLoop ends a running link when the stored state stops being it: an unlink
// from the terminal, a re-link, or the site removing the server.
func (s *Service) watchLoop(ctx context.Context, st State) {
	for {
		sleep(ctx, s.watch)
		if ctx.Err() != nil {
			return
		}
		if _, ok := s.currentLink(ctx, st); !ok {
			return
		}
	}
}

// currentLink is the stored state if it is still the link st describes.
func (s *Service) currentLink(ctx context.Context, st State) (State, bool) {
	cur, ok, err := s.kv.state(ctx)
	if err != nil {
		// A read that failed says nothing about the link; keep going.
		return st, true
	}
	if !ok || cur.ServerID != st.ServerID || cur.URL != st.URL {
		return State{}, false
	}
	return cur, true
}

// cancelLinked stops the loops of a running link from inside this process.
func (s *Service) cancelLinked() {
	s.mu.Lock()
	cancel := s.linkedCancel
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// --------------------------------------------------------------- the loops --

type backoff struct {
	min, max, cur time.Duration
}

func (b *backoff) next() time.Duration {
	if b.cur == 0 {
		b.cur = b.min
	} else {
		b.cur = min(b.cur*2, b.max)
	}
	return jitter(b.cur)
}

func (b *backoff) reset() { b.cur = 0 }

func jitter(d time.Duration) time.Duration {
	return time.Duration(float64(d) * (0.8 + 0.4*rand.Float64()))
}

func (s *Service) heartbeatLoop(ctx context.Context, st State) {
	bo := backoff{min: s.backoffMin, max: s.backoffMax}
	for ctx.Err() == nil {
		cur, ok := s.currentLink(ctx, st)
		if !ok {
			return
		}
		wait := time.Duration(clampInt(cur.HeartbeatSeconds, 10, 600)) * time.Second
		if err := s.sendHeartbeat(ctx, cur, true); err != nil {
			if s.linkEnded(ctx, cur, err) {
				return
			}
			wait = bo.next()
		} else {
			bo.reset()
		}
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
		case <-t.C:
		case <-s.kick:
		}
		t.Stop()
	}
}

func (s *Service) commandLoop(ctx context.Context, st State) {
	s.interrupted.Do(func() { s.closeInterrupted(ctx, st) })
	bo := backoff{min: s.backoffMin, max: s.backoffMax}
	for ctx.Err() == nil {
		cur, ok := s.currentLink(ctx, st)
		if !ok {
			return
		}
		began := time.Now()
		answered := s.clearPollErrorOnceHeld(ctx, cur.ServerID)
		resp, err := s.pollCommands(ctx, cur)
		answered()
		if err != nil {
			if ctx.Err() != nil || s.linkEnded(ctx, cur, err) {
				return
			}
			s.setPollError(ctx, cur.ServerID, s.describeError(err))
			sleep(ctx, bo.next())
			continue
		}
		bo.reset()
		s.setPollError(ctx, cur.ServerID, "")
		for _, cmd := range resp.Commands {
			if ctx.Err() != nil {
				return
			}
			// Run against the state as it is now: a scope narrowed since the
			// poll began applies to this command.
			now, ok := s.currentLink(ctx, st)
			if !ok {
				return
			}
			s.process(ctx, now, cmd)
		}
		// A site that answers an empty poll at once would otherwise be asked
		// again as fast as the network allows.
		if len(resp.Commands) == 0 && time.Since(began) < time.Second {
			sleep(ctx, time.Second)
		}
	}
}

// clearPollErrorOnceHeld clears the poll error the status still shows once the
// poll about to be sent has gone pollHeld without an answer. A peer answers a
// failure at once and holds only a poll it took, which then returns only when
// a command comes or the long-poll's wait ends; until then a failure from
// before the peer came back would sit beside heartbeats that succeed, and say
// so across a restart. The func it returns is called once the poll is
// answered, and returns once no clearing can follow, so a clear never lands
// after the poll's own outcome.
func (s *Service) clearPollErrorOnceHeld(ctx context.Context, serverID string) (answered func()) {
	if s.kv.status(ctx).PollError == "" {
		return func() {}
	}
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTimer(s.pollHeld)
		defer t.Stop()
		select {
		case <-stop:
		case <-ctx.Done():
		case <-t.C:
			s.setPollError(ctx, serverID, "")
		}
	}()
	return func() {
		close(stop)
		<-done
	}
}

func (s *Service) pollCommands(ctx context.Context, st State) (commandsResponse, error) {
	// The same check as before a heartbeat: nothing is sent on a link the
	// instance refuses now.
	if err := s.admit(ctx, st); err != nil {
		return commandsResponse{}, err
	}
	id, _, err := loadIdentity(ctx, s.kv, s.sealer)
	if err != nil || id == nil {
		return commandsResponse{}, fmt.Errorf("link identity: %w", firstErr(err, ErrIdentityUnreadable))
	}
	return s.linkClient(st, id).commands(ctx, st.ServerID, clampInt(st.PollWaitSeconds, 1, 25))
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

// closeInterrupted settles the commands a previous process was running when it
// stopped, which will never finish: each is failed, with its result stored as
// any other's, and the outbox sends it (7.3.3).
func (s *Service) closeInterrupted(ctx context.Context, st State) {
	rows, err := s.st.DB.QueryContext(ctx, `SELECT id FROM `+s.p.CommandsTable+` WHERE status = 'running'`)
	if err != nil {
		return
	}
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	if len(ids) == 0 {
		return
	}
	const why = "the dashboard restarted before this command's result was sent; its effect, if any, shows in the next snapshot"
	now := s.now()
	for _, id := range ids {
		// A record a release before the outbox wrote names no link: it was
		// running under the link that is stored, as it was then.
		_, _ = s.st.DB.ExecContext(ctx, `UPDATE `+s.p.CommandsTable+` SET server_id = ? WHERE id = ? AND server_id = ''`, st.ServerID, id)
		res := CommandResult{Status: resultFailed, StartedAt: now.Unix(), FinishedAt: now.Unix(), Error: why}
		if !s.finishWithResult(ctx, id, res) {
			// Not stored, so not the outbox's to send: told once now, as
			// before the outbox, and settled again at the next start.
			s.report(ctx, st, id, res)
		}
	}
	if err := s.flushResults(ctx, st); err != nil {
		s.kickOutbox()
	}
}

func (s *Service) policyLoop(ctx context.Context, st State) {
	wait := s.policyFirst
	for {
		sleep(ctx, wait)
		if ctx.Err() != nil {
			return
		}
		wait = s.policyEvery
		if cur, ok := s.currentLink(ctx, st); ok {
			s.evaluatePolicy(ctx, cur)
		}
	}
}

// evaluatePolicy installs an update when the policy says one is due. A version
// is tried once: an install that failed is not started again every hour, and a
// new policy or a newer version is what lets it try again.
func (s *Service) evaluatePolicy(ctx context.Context, st State) {
	p, ok := s.policy(ctx)
	if !ok || p.Auto == AutoOff || !st.Scope.Includes(ScopeMaintain) {
		return
	}
	// Outside the window there is nothing to decide, and this runs every
	// minute: the machine is not asked anything until the window is open.
	if !p.Window.contains(s.now().In(s.loc)) {
		return
	}
	status, err := s.host.UpdateStatus(ctx)
	if err != nil {
		s.log.Debug("update policy could not read the update state", "err", err)
		return
	}
	version, due := updateDue(p, status, s.now().In(s.loc))
	if !due {
		return
	}
	var tried string
	_, _ = s.kv.get(ctx, keyAttempt, &tried)
	if tried == version {
		return
	}
	if err := s.kv.put(ctx, keyAttempt, version); err != nil {
		return
	}
	actor := s.p.ActorPrefix + st.Owner + " (update policy)"
	_, err = s.host.InstallUpdate(ctx, actor, version)
	if s.audit != nil {
		detail := map[string]any{"from": status.Version, "to": version, "policy": p.Auto}
		if err != nil {
			detail["error"] = clip(err.Error(), 300)
		}
		s.audit.Record(ctx, audit.Entry{
			Username: s.p.ActorPrefix + st.Owner, Actor: "system", Action: s.p.AuditPrefix + ".update.auto", Target: version,
			Method: "LINK", Status: map[bool]int{true: 200, false: 500}[err == nil], Success: err == nil,
			Detail: audit.Detail(detail),
		})
	}
	if err != nil {
		s.log.Warn("automatic update did not start", "version", version, "err", err)
	}
}

// ------------------------------------------------------------ the heartbeat --

// maxHeartbeatsPerMinute is the site's limit for one server.
const maxHeartbeatsPerMinute = 4

// ErrTooSoon is a heartbeat refused locally because the site would refuse it.
var ErrTooSoon = errors.New("heartbeats are limited to four a minute; try again shortly")

// sendHeartbeat reads the machine, redacts it to the scope, sends it and acts
// on the answer. patient waits for the rate window; an impatient caller (a
// button in a browser) gives up instead.
func (s *Service) sendHeartbeat(ctx context.Context, st State, patient bool) error {
	if s.host == nil {
		return ErrNoHost
	}
	if err := s.admit(ctx, st); err != nil {
		// Nothing is sent, and the page says why: the link idle, or the
		// instance's check of the peer failing this time.
		s.setHeartbeatError(ctx, st.ServerID, s.describeError(err))
		return err
	}
	if patient {
		s.hbMu.Lock()
	} else if !s.hbMu.TryLock() {
		return nil
	}
	defer s.hbMu.Unlock()

	if wait := s.heartbeatWait(); wait > 0 {
		if !patient {
			return ErrTooSoon
		}
		sleep(ctx, wait)
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	id, _, err := loadIdentity(ctx, s.kv, s.sealer)
	if err != nil || id == nil {
		err = fmt.Errorf("link identity: %w", firstErr(err, ErrIdentityUnreadable))
		s.setHeartbeatError(ctx, st.ServerID, s.describeError(err))
		return err
	}
	var snap Snapshot
	// Capture the same link identity used for command verification. The
	// currentLink check below rejects relinking while collection was running.
	if h, ok := s.host.(interface {
		CollectForHub(context.Context, string) (Snapshot, error)
	}); ok && s.p.ActorPrefix == "hub:" {
		snap, err = h.CollectForHub(ctx, st.ServerID)
	} else {
		snap, err = s.host.Collect(ctx)
	}
	if err != nil {
		s.log.Debug("snapshot is incomplete", "err", err)
	}
	// The scope may have been narrowed while this waited for the rate window or
	// read the machine, which can take most of a minute. What is sent is cut
	// to the scope as it is now, and says so.
	cur, still := s.currentLink(ctx, st)
	if !still {
		return ErrNotLinked
	}
	st = cur
	snap.Protocol = ProtocolVersion
	snap.Server.Scope = st.Scope
	if p, ok := s.policy(ctx); ok && p.Auto != AutoOff {
		snap.Server.UpdatePolicy = &p
	}
	var extra map[string]json.RawMessage
	if s.hooks.HeartbeatExtra != nil {
		if extra, err = s.hooks.HeartbeatExtra(ctx, st); err != nil {
			s.setHeartbeatError(ctx, st.ServerID, s.describeError(err))
			return err
		}
	}
	// A long job can finish while the heartbeat keys are being collected.
	// Its completion must not appear to be later than this report.
	snap.SentAt = s.now().Unix()
	body, err := snap.Redact(st.Scope).encodeWith(extra)
	if err != nil {
		return err
	}
	s.hbTimes = append(s.hbTimes, time.Now())
	c := s.linkClient(st, id)
	var resp heartbeatResponse
	var write ReplyWrite
	if s.p.ReplyView {
		var full viewHeartbeatResponse
		full, err = c.heartbeatView(ctx, st.ServerID, body)
		if err == nil && s.hooks.OnReply != nil {
			write, err = s.hooks.OnReply(ctx, st, Reply{Fleet: full.Fleet, Notices: full.Notices, SignIn: full.SignIn, At: s.now()})
		}
		resp = full.base()
	} else {
		resp, err = c.heartbeat(ctx, st.ServerID, body)
	}
	if err != nil {
		s.setHeartbeatError(ctx, st.ServerID, s.describeError(err))
		return err
	}
	s.mu.Lock()
	s.lastSnapshot = body
	s.mu.Unlock()
	s.noteHeartbeat(ctx, st, resp, write)
	return nil
}

// heartbeatWait is how long to hold off to stay inside the site's rate limit.
// It is pacing, so it runs on the real clock rather than the protocol's.
func (s *Service) heartbeatWait() time.Duration {
	now := time.Now()
	cutoff := now.Add(-61 * time.Second)
	kept := s.hbTimes[:0]
	for _, t := range s.hbTimes {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	s.hbTimes = kept
	if len(kept) < s.hbPerMinute {
		return 0
	}
	return kept[len(kept)-s.hbPerMinute].Add(61 * time.Second).Sub(now)
}

// noteHeartbeat records a good exchange and takes what the site announced in
// it: a successor key, and how often it wants to hear from this server. write,
// when set, is what the instance keeps from the reply, written in the same
// transaction.
func (s *Service) noteHeartbeat(ctx context.Context, st State, resp heartbeatResponse, write ReplyWrite) {
	now := s.now()
	ctx = context.WithoutCancel(ctx)
	var after func()
	// Read and written back inside one transaction, and only if the link is
	// still this one: a link ended while this was in flight has nothing left
	// to record on, a scope changed meanwhile must not be put back, and what
	// an old link's peer said must not reappear as a new link's.
	_, current, err := s.kv.updateStateTx(ctx, st.ServerID, func(tx *sql.Tx, cur *State) (bool, error) {
		changed := false
		if hb := clampInt(resp.HeartbeatSeconds, 10, 600); resp.HeartbeatSeconds != 0 && hb != cur.HeartbeatSeconds {
			cur.HeartbeatSeconds, changed = hb, true
		}
		if write != nil {
			var err error
			if after, err = write(ctx, tx); err != nil {
				return false, err
			}
		}
		if s.p.IgnoreAnnouncedKeys {
			return changed, nil
		}
		if keys, rotated := mergeSiteKeysMatching(cur.SiteKeys, resp.SiteKeys, now, s.p.RotationKidPattern); rotated {
			cur.SiteKeys, changed = keys, true
		}
		return changed, nil
	})
	if err == nil && current {
		runAfter(after)
	}
	if s.p.IgnoreAnnouncedKeys && len(resp.SiteKeys) > 0 {
		s.mu.Lock()
		first := s.keysIgnoredFor != st.ServerID
		s.keysIgnoredFor = st.ServerID
		s.mu.Unlock()
		if first {
			s.log.Warn("the "+s.p.Peer+" announced signing keys in a heartbeat; they are ignored, and a new key needs a new link",
				"server", st.ServerID)
		}
	}
	if err != nil {
		s.log.Warn("could not store what the "+s.p.Peer+" announced in a heartbeat", "err", err)
	}
	if current {
		s.setStatus(ctx, st.ServerID, func(rs *runtimeStatus) { rs.LastHeartbeatAt, rs.HeartbeatError = &now, "" })
	}
}

func runAfter(after func()) {
	if after != nil {
		after()
	}
}

// mergeSiteKeysMatching applies a rotation announcement. A key the site lists
// is added or has its end date updated, and a pinned key past its end date is
// dropped. It never leaves the set empty: a dashboard with no key could not
// verify anything, and the link would have to be made again. kid, when the
// profile has one, is a stricter rule for a key id.
func mergeSiteKeysMatching(pinned []SiteKey, announced []wireSiteKey, now time.Time, kid *regexp.Regexp) ([]SiteKey, bool) {
	out := append([]SiteKey(nil), pinned...)
	changed := false
	for _, a := range announced {
		k := SiteKey{Kid: a.Kid, PublicKey: a.PublicKey}
		if a.NotAfter != nil {
			k.NotAfter = *a.NotAfter
		}
		if _, err := k.key(); err != nil || k.Kid == "" || len(k.Kid) > 64 {
			continue
		}
		if kid != nil && !kid.MatchString(k.Kid) {
			continue
		}
		found := false
		for i := range out {
			if out[i].Kid != k.Kid {
				continue
			}
			found = true
			// A pinned key's material never changes; only its end date may.
			if out[i].PublicKey == k.PublicKey && out[i].NotAfter != k.NotAfter {
				out[i].NotAfter, changed = k.NotAfter, true
			}
		}
		if !found {
			out, changed = append(out, k), true
		}
	}
	live := out[:0:0]
	for _, k := range out {
		if k.usable(now) {
			live = append(live, k)
		}
	}
	if len(live) > 0 && len(live) != len(out) {
		return live, true
	}
	return out, changed
}

// linkEnded handles the site saying the server was removed there: this
// dashboard forgets its link and everything stops. It reports whether that is
// what happened.
func (s *Service) linkEnded(ctx context.Context, st State, err error) bool {
	if !isCode(err, http.StatusGone, "") {
		return false
	}
	s.clearLink(ctx, st, "the server was removed "+s.p.PeerAt)
	return true
}

// clearLink forgets a link that is over. It forgets the link and what the site
// set (the update policy), and keeps the identity, so linking again shows the
// same fingerprint. A profile with RemovalOutcome also keeps why, as the
// outcome the Settings page says once, in the same transaction.
func (s *Service) clearLink(ctx context.Context, st State, why string) {
	ctx = context.WithoutCancel(ctx)
	// Two loops can hear the same 410 together, and an unlink in another
	// process can end the link while this one hears it. The transaction that
	// still finds this link stored, and not a newer one, is the only one that
	// clears it and says so.
	cleared := false
	var after func()
	if err := s.kv.tx(ctx, func(tx *sql.Tx) error {
		cur, ok, err := s.kv.stateTx(ctx, tx)
		if err != nil || !ok || cur.ServerID != st.ServerID {
			return err
		}
		if err := s.kv.delTx(ctx, tx, keyState, keyRequest, keyStatus, keyPolicy, keyAttempt); err != nil {
			return err
		}
		if s.p.RemovalOutcome {
			if err := s.kv.putTx(ctx, tx, keyOutcome, Outcome{Result: OutcomeRemoved, At: s.now(), Message: why}); err != nil {
				return err
			}
		}
		cleared = true
		return s.onClear(ctx, tx, &after)
	}); err != nil {
		s.log.Warn("could not clear the "+s.p.Name, "err", err)
		return
	}
	if !cleared {
		return
	}
	runAfter(after)
	s.cancelLinked()
	s.log.Info(s.p.Name+" cleared", "reason", why)
	if s.audit != nil {
		s.audit.Record(ctx, audit.Entry{
			Username: "system", Actor: "system", Action: s.p.AuditPrefix + ".unlink", Target: st.Owner,
			Method: "LINK", Status: 200, Success: true,
			Detail: audit.Detail(map[string]any{"reason": why, "serverId": st.ServerID}),
		})
	}
}

// onClear deletes what the instance keeps beside the engine's own keys, in the
// transaction that ends or replaces a link. *after collects what the hook
// asks to run once that transaction has committed; runAfter runs it.
func (s *Service) onClear(ctx context.Context, tx *sql.Tx, after *func()) error {
	if s.hooks.OnClear == nil {
		return nil
	}
	fn, err := s.hooks.OnClear(ctx, tx)
	if err == nil {
		*after = fn
	}
	return err
}

// ------------------------------------------------------------------ status --

// setStatus changes the small record of how the last exchanges with the link
// serverID went, and writes it only when it changed. The write is skipped when
// that link is gone or another is stored: an exchange that ends after a
// disconnect has nothing to report on, and must not leave its error on the
// next link's page.
func (s *Service) setStatus(ctx context.Context, serverID string, change func(*runtimeStatus)) {
	ctx = context.WithoutCancel(ctx)
	before := s.kv.status(ctx)
	after := before
	change(&after)
	if sameStatus(before, after) {
		return
	}
	err := s.kv.tx(ctx, func(tx *sql.Tx) error {
		cur, linked, err := s.kv.stateTx(ctx, tx)
		if err != nil || !linked || cur.ServerID != serverID {
			return err
		}
		now := s.kv.statusTx(ctx, tx)
		next := now
		change(&next)
		if sameStatus(now, next) {
			return nil
		}
		return s.kv.putTx(ctx, tx, keyStatus, next)
	})
	if err != nil {
		s.log.Debug("could not store the "+s.p.Name+" status", "err", err)
	}
}

func sameStatus(a, b runtimeStatus) bool {
	b1, _ := json.Marshal(a)
	b2, _ := json.Marshal(b)
	return string(b1) == string(b2)
}

// An exchange cut short because the connector is stopping, or the link is being
// ended, failed for no reason the page should report.
func (s *Service) setHeartbeatError(ctx context.Context, serverID, msg string) {
	if msg != "" && ctx.Err() != nil {
		return
	}
	s.setStatus(ctx, serverID, func(rs *runtimeStatus) { rs.HeartbeatError = msg })
}

func (s *Service) setPollError(ctx context.Context, serverID, msg string) {
	if msg != "" && ctx.Err() != nil {
		return
	}
	s.setStatus(ctx, serverID, func(rs *runtimeStatus) { rs.PollError = msg })
}

// describeError says in a sentence why an exchange failed, for the person
// reading the Settings page.
func (s *Service) describeError(err error) string { return describeErrorFor(s.p, err) }

func describeErrorFor(p Profile, err error) string {
	var api *APIError
	if errors.As(err, &api) {
		switch api.Code {
		case "stale_time":
			return "This server's clock and the " + p.Peer + "'s differ by more than 60 seconds; correct the time on this server."
		case "bad_signature", "unknown_server":
			if p.Peer == AccountProfile.Peer {
				return "The site does not accept this server's signature. If the server was removed from the account, unlink and link it again."
			}
			return "The " + p.Peer + " does not accept this server's signature. If the server was removed " + p.PeerAt + ", disconnect and connect again."
		case "rate_limited", "poll_in_flight":
			return "The " + p.Peer + " is limiting how often this server may call it; it will try again."
		}
		return api.Error()
	}
	return clip(err.Error(), 300)
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
