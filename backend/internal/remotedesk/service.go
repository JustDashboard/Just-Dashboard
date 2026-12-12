// Package remotedesk opens remote desktop sessions to the operator's own
// computers from the browser. guacd, run by the dashboard in its own
// container, speaks RDP and VNC to the computer; the backend speaks the
// Guacamole protocol to guacd and relays it to the page. Computers are
// usually reached over the tailnet, so neither RDP nor VNC is ever exposed.
// Stream mode is the other way to a screen: Sunshine on the computer and a
// Moonlight Web bridge the dashboard runs or is pointed at (stream.go,
// remote_bridge.go).
package remotedesk

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Peer is a device on the tailnet, as the overview needs it.
type Peer struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	DNSName  string `json:"dnsName"`
	OS       string `json:"os"`
	Address  string `json:"address"`
	Online   bool   `json:"online"`
	Direct   bool   `json:"direct"`
	Relay    string `json:"relay"`
	LastSeen int64  `json:"lastSeen"`
}

// Tailnet is this server's view of its tailnet. Running is whether
// tailscaled is up and logged in: installed and stopped, it knows no device
// and reaches none, which the page says rather than "over Tailscale".
type Tailnet struct {
	Installed bool   `json:"installed"`
	Running   bool   `json:"running"`
	Self      *Peer  `json:"self,omitempty"`
	Peers     []Peer `json:"peers"`
	Error     string `json:"error,omitempty"`
}

type Options struct {
	DB     *sql.DB
	Seal   func(string) (string, error)
	Open   func(string) (string, error)
	Engine Engine
	// Bridge is the stream bridge's container, beside the engine.
	Bridge  Engine
	Tailnet func(ctx context.Context) (Tailnet, error)
	// Dial reaches guacd and probes computers; tests swap it.
	Dial func(ctx context.Context, network, address string) (net.Conn, error)
	// Lookup resolves a computer's name the way this server does; tests swap it.
	Lookup func(ctx context.Context, host string) ([]net.IPAddr, error)
	// Warm, when set, asks the tailnet to find its direct path to a peer
	// before a session needs it. None is fine: paths are found on traffic
	// too, only later.
	Warm func(ctx context.Context, address string)
	Now  func() time.Time
}

type Service struct {
	store   *store
	engine  Engine
	bridge  Engine
	tailnet func(ctx context.Context) (Tailnet, error)
	dial    func(ctx context.Context, network, address string) (net.Conn, error)
	lookup  func(ctx context.Context, host string) ([]net.IPAddr, error)
	warm    func(ctx context.Context, address string)
	now     func() time.Time

	mu   sync.Mutex
	live map[string]int
	// opening counts the sessions past their first read of the computer and
	// not yet live, and removing the computers being removed: a session that
	// started while a removal was under way opened to a computer that was
	// then gone, and made its drive folder again.
	opening  map[string]int
	removing map[string]bool
	// forgotten are the bridge's hosts this dashboard let go of, still to be
	// taken off the bridge: it was stopped or did not answer, or a stream
	// was open, which taking a host away from under would end.
	forgotten map[int]bool
	// pairings is the bridge's last list of hosts, which every overview and
	// computer read asks for: see streamPairings.
	pairings    pairingsRead
	pairs       map[string]*pairing
	streams     int
	bridgeAt    string
	bridgeUntil time.Time
	// warmed is when each peer's path was last asked for, so the session
	// page's polling asks once a minute rather than every few seconds.
	warmed map[string]time.Time
}

func New(o Options) *Service {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Dial == nil {
		var d net.Dialer
		o.Dial = d.DialContext
	}
	if o.Lookup == nil {
		o.Lookup = net.DefaultResolver.LookupIPAddr
	}
	if o.Tailnet == nil {
		o.Tailnet = func(context.Context) (Tailnet, error) { return Tailnet{Peers: []Peer{}}, nil }
	}
	return &Service{
		store:     &store{db: o.DB, seal: o.Seal, open: o.Open, now: o.Now},
		engine:    o.Engine,
		bridge:    o.Bridge,
		tailnet:   o.Tailnet,
		dial:      o.Dial,
		lookup:    o.Lookup,
		warm:      o.Warm,
		now:       o.Now,
		live:      map[string]int{},
		opening:   map[string]int{},
		removing:  map[string]bool{},
		forgotten: map[int]bool{},
		pairs:     map[string]*pairing{},
		warmed:    map[string]time.Time{},
	}
}

// warmInterval is how long one warm-up is trusted for. Tailscale lets a
// direct path lapse after a few minutes without traffic.
const warmInterval = time.Minute

// warmPath asks the tailnet, in the background, to find its direct path to
// the peer the computer is, so a session that starts in the next moments
// starts on it rather than on a relay. A path is only looked for on traffic,
// and the first seconds of a session are what suffer when it is still being
// found: the picture arrives through the nearest relay, at twice the round
// trip, until it is.
func (s *Service) warmPath(ctx context.Context, view ComputerView) {
	if s.warm == nil || view.Peer == nil || !view.Peer.Online || view.Peer.Direct || view.Peer.Address == "" {
		return
	}
	s.mu.Lock()
	last, seen := s.warmed[view.Peer.Address]
	if seen && s.now().Sub(last) < warmInterval {
		s.mu.Unlock()
		return
	}
	s.warmed[view.Peer.Address] = s.now()
	s.mu.Unlock()
	address := view.Peer.Address
	go func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		s.warm(ctx, address)
	}()
}

// Reconcile closes the history of sessions a restart cut off.
func (s *Service) Reconcile(ctx context.Context) error { return s.store.interruptSessions(ctx) }

func (s *Service) Close() error {
	var errs []error
	for _, e := range []Engine{s.engine, s.bridge} {
		if e != nil {
			errs = append(errs, e.Close())
		}
	}
	return errors.Join(errs...)
}

func (s *Service) Engine(ctx context.Context) EngineStatus { return s.engine.Status(ctx) }

func (s *Service) InstallEngine(ctx context.Context, progress func(string)) error {
	return s.engine.Install(ctx, progress)
}

// UpgradeEngine makes a running engine again when an older dashboard made it
// with another configuration; its volume, and the files on it, stay. Install
// is a no-op for one that is current. Nothing is open at start, which is
// when it runs.
//
// It is also when the drive folders of computers removed while the engine
// was stopped, or did not answer, are swept (SweepDrives).
func (s *Service) UpgradeEngine(ctx context.Context, progress func(string)) error {
	if s.engine.Status(ctx).State != EngineRunning {
		return nil
	}
	if err := s.engine.Install(ctx, progress); err != nil {
		return err
	}
	if n, err := s.SweepDrives(ctx); err != nil {
		progress("The drive folders of removed computers could not be swept: " + err.Error())
	} else if n > 0 {
		progress(fmt.Sprintf("Removed the drive folders of %d removed computers", n))
	}
	return nil
}

// SweepDrives takes away the drive folders whose computer is gone, and says
// how many. The folders are listed before the computers are, so a folder
// made in between belongs to a computer the list already has; one with a
// session opening or open is kept.
func (s *Service) SweepDrives(ctx context.Context) (int, error) {
	drives, ok := s.engine.(DriveFolders)
	if !ok || s.engine.Status(ctx).State != EngineRunning {
		return 0, nil
	}
	folders, err := drives.DriveFolders(ctx)
	if err != nil {
		return 0, err
	}
	computers, err := s.store.list(ctx)
	if err != nil {
		return 0, err
	}
	known := make(map[string]bool, len(computers))
	for _, c := range computers {
		known[c.ID] = true
	}
	removed := 0
	var errs []error
	for _, id := range folders {
		if known[id] || s.busy(id) > 0 {
			continue
		}
		if err := drives.RemoveDriveFolder(ctx, id); err != nil {
			errs = append(errs, err)
			continue
		}
		removed++
	}
	return removed, errors.Join(errs...)
}

func (s *Service) RemoveEngine(ctx context.Context) error {
	if n := s.liveTotal(); n > 0 {
		return &BusyError{Live: n, Of: "the engine"}
	}
	return s.engine.Remove(ctx)
}

// BusyError refuses to pull something out from under open sessions: the
// engine, the stream bridge, or the computer they are open to. Of names it
// as the end of the sentence, "the engine" unless said.
type BusyError struct {
	Live int
	Of   string
}

func (e *BusyError) Error() string {
	of := e.Of
	if of == "" {
		of = "the engine"
	}
	if e.Live == 1 {
		return "a remote session is open; end it before removing " + of
	}
	return strconv.Itoa(e.Live) + " remote sessions are open; end them before removing " + of
}

// Reach is whether the computer's remote desktop port answered just now.
type Reach struct {
	State     string  `json:"state"`
	LatencyMs float64 `json:"latencyMs,omitempty"`
	Error     string  `json:"error,omitempty"`
	CheckedAt int64   `json:"checkedAt"`
}

const (
	ReachOpen    = "open"
	ReachClosed  = "closed"
	ReachOffline = "offline"
)

const probeTimeout = 1500 * time.Millisecond

// Probe connects to the port and hangs up. The connect time is one round
// trip, which is what the overview shows as the computer's distance.
func (s *Service) Probe(ctx context.Context, host string, port int) Reach {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	started := s.now()
	conn, err := s.dial(ctx, "tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	r := Reach{CheckedAt: s.now().Unix()}
	if err != nil {
		r.State, r.Error = ReachClosed, reachError(err)
		return r
	}
	conn.Close()
	r.State = ReachOpen
	r.LatencyMs = float64(s.now().Sub(started).Microseconds()) / 1000
	return r
}

func reachError(err error) string {
	msg := err.Error()
	switch {
	case errors.Is(err, context.DeadlineExceeded) || strings.Contains(msg, "i/o timeout"):
		return "no answer"
	case strings.Contains(msg, "connection refused"):
		return "refused"
	case strings.Contains(msg, "no route to host"), strings.Contains(msg, "network is unreachable"):
		return "no route"
	case strings.Contains(msg, "no such host"):
		return "unknown host"
	}
	return msg
}

// ComputerView is a saved computer with what is known about it right now.
//
// StreamPaired is whether the stream bridge holds a finished pairing with
// the computer's Sunshine. StreamHostID alone does not say it: the bridge's
// id is saved when pairing starts, so a PIN never typed, or refused, left a
// computer that offered Stream and opened on the pairing step.
type ComputerView struct {
	Computer
	Peer         *Peer `json:"peer,omitempty"`
	Reach        Reach `json:"reach"`
	Live         int   `json:"live"`
	StreamPaired bool  `json:"streamPaired"`
}

type Overview struct {
	Engine    EngineStatus    `json:"engine"`
	Stream    EngineStatus    `json:"stream"`
	Tailnet   Tailnet         `json:"tailnet"`
	Computers []ComputerView  `json:"computers"`
	Sessions  []SessionRecord `json:"sessions"`
	Layouts   []string        `json:"layouts"`
}

// historyWindow is how far back the overview's session history reaches.
const historyWindow = 14 * 24 * time.Hour

func (s *Service) Overview(ctx context.Context) (Overview, error) {
	computers, err := s.store.list(ctx)
	if err != nil {
		return Overview{}, err
	}
	o := Overview{Layouts: Layouts}
	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		o.Engine = s.engine.Status(ctx)
	}()
	go func() {
		defer wg.Done()
		o.Stream = s.bridge.Status(ctx)
	}()
	go func() {
		defer wg.Done()
		o.Tailnet = s.readTailnet(ctx)
	}()
	wg.Wait()
	o.Computers = s.pairedViews(ctx, computers, o.Tailnet, o.Stream)
	if o.Sessions, err = s.store.sessions(ctx, s.now().Add(-historyWindow).Unix(), 200); err != nil {
		return Overview{}, err
	}
	return o, nil
}

func (s *Service) readTailnet(ctx context.Context) Tailnet {
	t, err := s.tailnet(ctx)
	if t.Peers == nil {
		t.Peers = []Peer{}
	}
	if err != nil {
		t.Error = err.Error()
	}
	return t
}

func (s *Service) views(ctx context.Context, computers []Computer, t Tailnet) []ComputerView {
	out := make([]ComputerView, len(computers))
	var wg sync.WaitGroup
	for i, c := range computers {
		out[i] = ComputerView{Computer: c, Peer: matchPeer(c, t.Peers), Live: s.liveFor(c.ID)}
		if out[i].Peer != nil && !out[i].Peer.Online {
			out[i].Reach = Reach{State: ReachOffline, CheckedAt: s.now().Unix()}
			continue
		}
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			out[i].Reach = s.Probe(ctx, out[i].Host, out[i].Port)
		}(i)
	}
	wg.Wait()
	return out
}

// pairedViews is views with each computer's pairing read off the bridge, in
// one request beside the probes rather than one per computer.
func (s *Service) pairedViews(ctx context.Context, computers []Computer, t Tailnet, bridge EngineStatus) []ComputerView {
	var paired map[int]bool
	done := make(chan struct{})
	go func() {
		defer close(done)
		paired = s.streamPairings(ctx, bridge, computers)
	}()
	out := s.views(ctx, computers, t)
	<-done
	for i := range out {
		out[i].StreamPaired = out[i].StreamHostID > 0 && paired[out[i].StreamHostID]
	}
	return out
}

// pairingsWait is how long a read of the computers waits on the bridge's
// list of hosts. The bridge is on loopback and answers in milliseconds; one
// that does not answer in this long is not one a stream would get through.
var pairingsWait = 2 * time.Second

// pairingsFresh is how long one list of hosts is used for, and pairingsQuiet
// how long a bridge that did not answer is left alone. The overview is
// polled every ten seconds by every page open on it, and the computer's own
// page every fifteen: a bridge that hangs cost each of those reads the whole
// wait, and now costs one read in pairingsQuiet.
const (
	pairingsFresh = 5 * time.Second
	pairingsQuiet = 30 * time.Second
)

// pairingsRead is the bridge's last list of hosts, shared by the reads that
// ask for it at once: the first asks the bridge and the rest wait on its
// answer rather than each asking.
type pairingsRead struct {
	mu      sync.Mutex
	hosts   map[int]bool
	address string
	until   time.Time
	asking  chan struct{}
}

// invalidate drops the list, after something this dashboard did changed it.
func (p *pairingsRead) invalidate() {
	p.mu.Lock()
	p.until = time.Time{}
	p.mu.Unlock()
}

// streamPairings is which of the bridge's hosts are paired. The bridge is
// asked only when it runs and a computer has a host on it; a bridge that
// does not answer pairs nothing, which is what a stream would meet.
func (s *Service) streamPairings(ctx context.Context, bridge EngineStatus, computers []Computer) map[int]bool {
	if s.bridge == nil || bridge.State != EngineRunning || bridge.Address == "" {
		return nil
	}
	hosted := false
	for _, c := range computers {
		hosted = hosted || c.StreamHostID > 0
	}
	if !hosted {
		return nil
	}
	p := &s.pairings
	for {
		p.mu.Lock()
		if p.address == bridge.Address && s.now().Before(p.until) {
			hosts := p.hosts
			p.mu.Unlock()
			return hosts
		}
		if p.asking == nil {
			break
		}
		asking := p.asking
		p.mu.Unlock()
		select {
		case <-asking:
		case <-ctx.Done():
			return nil
		}
	}
	asking := make(chan struct{})
	p.asking = asking
	p.mu.Unlock()

	// The answer is shared, so one reader leaving does not cut it short.
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), pairingsWait)
	hosts, err := s.bridgeAPI(bridge.Address).hosts(readCtx)
	cancel()
	p.mu.Lock()
	p.asking = nil
	p.address = bridge.Address
	if err != nil {
		p.hosts, p.until = nil, s.now().Add(pairingsQuiet)
	} else {
		p.hosts, p.until = hosts, s.now().Add(pairingsFresh)
	}
	close(asking)
	p.mu.Unlock()
	if err == nil {
		s.mu.Lock()
		pending := len(s.forgotten) > 0
		s.mu.Unlock()
		if pending {
			go func() {
				ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
				defer cancel()
				s.flushForgotten(ctx)
			}()
		}
	}
	return hosts
}

// matchPeer is the tailnet device a computer is. A computer added from the
// tailnet names its device; otherwise its address is matched by how surely
// it names one: a tailnet address or full MagicDNS name, then a MagicDNS
// short name, which the tailnet keeps unique by numbering ("desktop-1"),
// then a device's own host name, which it does not. Two devices that share
// a host name name neither: the first of them was another device's half
// the time, and the page then said it was online and reached the other.
func matchPeer(c Computer, peers []Peer) *Peer {
	for i := range peers {
		if c.PeerID != "" && peers[i].ID == c.PeerID {
			return &peers[i]
		}
	}
	host := strings.TrimSuffix(strings.ToLower(c.Host), ".")
	if host == "" {
		return nil
	}
	ways := []func(p *Peer) bool{
		func(p *Peer) bool { return host == p.Address || host == bareDNS(p.DNSName) },
		func(p *Peer) bool {
			short, _, _ := strings.Cut(bareDNS(p.DNSName), ".")
			return host == short
		},
		func(p *Peer) bool { return host == strings.ToLower(p.Name) },
	}
	for _, way := range ways {
		var found *Peer
		for i := range peers {
			if !way(&peers[i]) {
				continue
			}
			if found != nil {
				return nil
			}
			found = &peers[i]
		}
		if found != nil {
			return found
		}
	}
	return nil
}

// bareDNS is a MagicDNS name as names compare: lower case, without DNS's
// trailing dot.
func bareDNS(name string) string { return strings.TrimSuffix(strings.ToLower(name), ".") }

func (s *Service) Computer(ctx context.Context, id string) (Computer, error) {
	return s.store.get(ctx, id)
}

// ProbeTarget checks an address before it is saved, for the add flow's
// "is Remote Desktop on yet" step.
func (s *Service) ProbeTarget(ctx context.Context, host string, port int) (Reach, error) {
	host = strings.TrimSpace(host)
	if !validHost(host) {
		return Reach{}, invalid("host must be an IP address or a host name")
	}
	if port < 1 || port > 65535 {
		return Reach{}, invalid("port must be between 1 and 65535")
	}
	return s.Probe(ctx, host, port), nil
}

// View is one computer as the session page reads it. The page reads it
// before it connects, which is when the path to the computer is warmed.
func (s *Service) View(ctx context.Context, id string) (ComputerView, error) {
	c, err := s.store.get(ctx, id)
	if err != nil {
		return ComputerView{}, err
	}
	views := s.pairedViews(ctx, []Computer{c}, s.readTailnet(ctx), s.bridge.Status(ctx))
	s.warmPath(ctx, views[0])
	return views[0], nil
}

func (s *Service) Add(ctx context.Context, in ComputerInput) (Computer, error) {
	return s.store.create(ctx, in)
}

// Update saves the computer. One moved to another address is paired with
// Sunshine again from the start (the store clears its host), so the bridge
// is told to forget the host it had, and a PIN still waiting for the old
// address is dropped.
func (s *Service) Update(ctx context.Context, id string, in ComputerInput) (Computer, error) {
	before, err := s.store.get(ctx, id)
	if err != nil {
		return Computer{}, err
	}
	after, err := s.store.update(ctx, id, in)
	if err != nil {
		return Computer{}, err
	}
	if before.StreamHostID > 0 && after.StreamHostID == 0 {
		s.forgetStream(ctx, id, before.StreamHostID)
	}
	return after, nil
}

// Delete forgets the computer, its sign-in, its history and its drive
// folder in the engine, and the host the stream bridge keeps for it with its
// pairing: left there, the bridge went on holding a client certificate the
// computer trusts for a computer the dashboard no longer has.
//
// A computer with a session open, or opening, is not removed; and while it
// is being removed no session opens to it (see Connect).
func (s *Service) Delete(ctx context.Context, id string) error {
	s.mu.Lock()
	if n := s.live[id] + s.opening[id]; n > 0 {
		s.mu.Unlock()
		return &BusyError{Live: n, Of: "this computer"}
	}
	s.removing[id] = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.removing, id)
		s.mu.Unlock()
	}()
	c, err := s.store.get(ctx, id)
	if err != nil {
		return err
	}
	if err := s.store.delete(ctx, id); err != nil {
		return err
	}
	s.forgetStream(ctx, id, c.StreamHostID)
	s.forgetDrive(ctx, id)
	return nil
}

// busy is the sessions open or opening to a computer.
func (s *Service) busy(id string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.live[id] + s.opening[id]
}

// forgetDrive takes away a removed computer's drive folder. An engine that
// is stopped, or does not answer, keeps it until the sweep at the next start.
func (s *Service) forgetDrive(ctx context.Context, id string) {
	drives, ok := s.engine.(DriveFolders)
	if !ok || s.engine.Status(ctx).State != EngineRunning {
		return
	}
	_ = drives.RemoveDriveFolder(context.WithoutCancel(ctx), id)
}

// forgetStream drops a computer's waiting pairing and asks the bridge to
// forget its host. It is a tidy-up after the record has changed, not a
// condition of it. The host is kept on a list until the bridge has taken
// it away: a bridge that is stopped or does not answer is asked again when
// it next answers, and one carrying a stream when the last stream ends,
// since a host taken from under a stream ends it.
func (s *Service) forgetStream(ctx context.Context, id string, hostID int) {
	s.mu.Lock()
	delete(s.pairs, id)
	if hostID > 0 {
		s.forgotten[hostID] = true
	}
	s.mu.Unlock()
	s.pairings.invalidate()
	s.flushForgotten(ctx)
}

// flushForgotten takes the forgotten hosts off the bridge, when it runs and
// carries no stream. A host a computer names again is not taken: a bridge
// installed again numbers its hosts from the start, so the id may be
// another computer's by now.
func (s *Service) flushForgotten(ctx context.Context) {
	if s.bridge == nil || s.streamsOpen() > 0 {
		return
	}
	s.mu.Lock()
	ids := make([]int, 0, len(s.forgotten))
	for id := range s.forgotten {
		ids = append(ids, id)
	}
	s.mu.Unlock()
	if len(ids) == 0 {
		return
	}
	st := s.bridge.Status(ctx)
	if st.State != EngineRunning || st.Address == "" {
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
	api := s.bridgeAPI(st.Address)
	hosts, err := api.hosts(ctx)
	if err != nil {
		return
	}
	for _, hostID := range ids {
		if _, listed := hosts[hostID]; listed && !named[hostID] {
			if err := api.deleteHost(ctx, hostID); err != nil {
				continue
			}
		}
		s.mu.Lock()
		delete(s.forgotten, hostID)
		s.mu.Unlock()
	}
	s.pairings.invalidate()
}

// Connect opens a session through guacd. The returned session is already
// past the handshake; the caller relays it and then calls Finish.
func (s *Service) Connect(ctx context.Context, id string, d Display, actor string) (*Session, error) {
	// The session counts against a removal from before its first read of
	// the computer: either the removal sees it and waits, or it sees the
	// removal, or the computer is already gone when it reads.
	s.mu.Lock()
	if s.removing[id] {
		s.mu.Unlock()
		return nil, ErrNotFound
	}
	s.opening[id]++
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		if s.opening[id]--; s.opening[id] <= 0 {
			delete(s.opening, id)
		}
		s.mu.Unlock()
	}()
	c, err := s.store.get(ctx, id)
	if err != nil {
		return nil, err
	}
	password, err := s.store.password(ctx, id)
	if err != nil {
		return nil, err
	}
	st := s.engine.Status(ctx)
	if st.State != EngineRunning || st.Address == "" {
		return nil, &GuacError{Message: "Remote Desktop's engine is not running on this server", Code: statusServerError}
	}
	dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	conn, err := s.dial(dialCtx, "tcp", st.Address)
	cancel()
	if err != nil {
		return nil, &GuacError{Message: "Remote Desktop's engine is not answering: " + reachError(err), Code: statusServerError}
	}
	target, err := s.resolve(ctx, c.Host)
	if err != nil {
		conn.Close()
		return nil, &GuacError{Message: c.Host + " does not resolve from this server", Code: statusUpstreamNotFound}
	}
	params := connectParams(c, password, d)
	params["hostname"] = target
	d = d.normalized()
	rd := NewReader(conn)
	if err := handshake(conn, rd, c.Protocol, params, d, actor); err != nil {
		conn.Close()
		var guac *GuacError
		if errors.As(err, &guac) {
			return nil, guac
		}
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return nil, &GuacError{Message: c.Name + " did not answer in time", Code: statusUpstreamTimeout}
		}
		return nil, &GuacError{Message: "The session could not start: " + err.Error(), Code: statusUpstreamError}
	}
	record, err := s.store.openSession(ctx, c.ID, actor)
	if err != nil {
		conn.Close()
		return nil, err
	}
	s.mu.Lock()
	s.live[c.ID]++
	s.mu.Unlock()
	return &Session{conn: conn, rd: rd, computer: c.ID, record: record}, nil
}

// resolve turns a computer's name into an address here, where the probe
// resolves it too. guacd's container resolves with musl and Docker's DNS,
// which never try the tailnet's search domain, so a MagicDNS short name like
// "office-pc" answered the probe and then failed inside guacd.
func (s *Service) resolve(ctx context.Context, host string) (string, error) {
	if net.ParseIP(host) != nil {
		return host, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	addrs, err := s.lookup(ctx, host)
	if err != nil {
		return "", err
	}
	for _, addr := range addrs {
		if addr.IP.To4() != nil {
			return addr.IP.String(), nil
		}
	}
	if len(addrs) == 0 {
		return "", errors.New("no address")
	}
	return addrs[0].IP.String(), nil
}

// Finish closes the session and writes how it ended into the history.
func (s *Service) Finish(ctx context.Context, sess *Session, err error) {
	sess.Close()
	s.mu.Lock()
	if s.live[sess.computer]--; s.live[sess.computer] <= 0 {
		delete(s.live, sess.computer)
	}
	s.mu.Unlock()
	outcome := "closed"
	if err != nil {
		outcome = "error"
	}
	s.store.closeSession(context.WithoutCancel(ctx), sess.record, outcome)
}

func (s *Service) liveFor(id string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.live[id]
}

func (s *Service) liveTotal() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, v := range s.live {
		n += v
	}
	return n
}

func connectParams(c Computer, password string, d Display) map[string]string {
	p := map[string]string{
		"hostname": c.Host,
		"port":     strconv.Itoa(c.Port),
		"username": c.Username,
		"password": password,
	}
	if c.Protocol == ProtocolVNC {
		return p
	}
	p["domain"] = c.Domain
	p["security"] = c.Security
	if p["security"] == "" {
		p["security"] = "any"
	}
	// The tailnet already authenticates and encrypts the path; a Windows
	// PC's self-signed RDP certificate has nothing to be checked against.
	p["ignore-cert"] = "true"
	p["resize-method"] = "display-update"
	p["enable-font-smoothing"] = "true"
	// guacd 1.6 turns RDP's Graphics Pipeline on by default, and with it
	// loses the server's frame marks: frames are cut on a timer, between
	// ten and a hundred milliseconds, and carry two to three times the data.
	// The classic path draws on the marks, at 16-bit colour. A computer
	// whose server insists on the pipeline asks for it.
	if !c.Gfx {
		p["disable-gfx"] = "true"
	}
	p["client-name"] = "Just Dashboard"
	p["server-layout"] = c.Layout
	p["timezone"] = d.Timezone
	p["enable-drive"] = "true"
	p["drive-name"] = "Just Dashboard"
	// guacd creates only the last folder of the path, so each computer's
	// folder sits directly in the engine's home, which the volume holds.
	p["drive-path"] = engineHome + "/" + c.ID
	p["create-drive-path"] = "true"
	return p
}
