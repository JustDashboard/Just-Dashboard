package procs

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/Wayy01/Just-Dashboard/backend/internal/sockstat"
)

// Network rates per process.
//
// Linux keeps no per-process byte counter. It keeps one per TCP socket
// (TCP_INFO's bytes_acked and bytes_received), and `ss -p` names the processes
// holding a descriptor to each socket. A process's rate is the change in the
// counters of the sockets it holds between two readings, over the time
// between them. What that covers and what it misses, stated once here and
// carried to the page through NetCoverage:
//
//   - TCP only. UDP and QUIC sockets keep no byte counter, so a process
//     moving its traffic over UDP reads as sending nothing over TCP.
//   - A connection that opens and closes between two readings is never seen,
//     and the bytes a connection moves after the last reading before it
//     closes are lost. A server of many short connections reads low.
//   - Loopback connections count at both ends: a client and the database it
//     talks to on 127.0.0.1 each show the traffic between them.
//   - Only the host's network namespace is read. A process in a container's
//     own namespace is not measured on its row; the container's workload is
//     measured at its interfaces instead (see ifaceSampler).
//
// One reading is shared by every concurrent reader and reused for netReuse,
// so the table, an open sheet and a second tab cost one `ss` between them. A
// reading that fails, is slow or is capped leaves network not measured; it
// never delays or fails the process table. One a fault stopped is kept for
// most of a minute (netFaultPause).

const (
	// netReuse is how long one socket reading answers every reader. `ss -p`
	// walks every process's descriptors, about 150ms of one core on a host of
	// five hundred processes, so the table's two-second poll takes a new one
	// every other poll and the rate is measured over about four seconds.
	netReuse = 3 * time.Second
	// netStale is how old a completed reading may be and still answer a
	// reader whose own read has not finished: it is still a measured window,
	// only an older one, and the coverage says when it ended.
	netStale = 10 * time.Second
	// netMaxWindow bounds the interval two readings are differenced over,
	// for a table the pages poll. Past it nobody was polling, and a socket
	// opened in that time would be counted from zero over minutes and called
	// the rate now. A table that scans on a cadence of its own sets its own
	// bound (MeasureNetworkOver).
	netMaxWindow   = 30 * time.Second
	netReadTimeout = 2 * time.Second
	// netFaultPause is how long a reading a fault stopped answers every
	// reader before a new read, in place of netReuse: the same output would
	// most likely stop the next read too, and each fault logs a stack trace.
	// It is short of the recorder's minute, so the recorder reads again at
	// its next tick, while the pages' two-second poll is held off for most
	// of a minute.
	netFaultPause = 50 * time.Second
	// netMaxOutput keeps about nine thousand sockets. A host with more is
	// reported unavailable rather than read in part, since a partial read
	// would show every process it cut off as idle.
	netMaxOutput = 8 << 20
)

// NetCoverage says what the network figures on a list cover, so the page
// can say it rather than present a number without its limits.
type NetCoverage struct {
	// Status is "measured", "pending" (one reading so far, no interval yet)
	// or "unavailable" (Reason says why).
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	// Protocols is what a measured figure counts: TCP only.
	Protocols []string `json:"protocols"`
	// At is when the reading ended and WindowSeconds how long it measured.
	At            time.Time `json:"at,omitzero"`
	WindowSeconds float64   `json:"windowSeconds,omitempty"`
	// Sockets is the TCP connections the reading counted.
	Sockets int `json:"sockets"`
	// Shared is connections held by several processes of one workload,
	// counted for the workload and on no process's row; Unattributed is
	// connections held by processes of different workloads, counted for
	// nobody.
	Shared       int   `json:"shared"`
	Unattributed int   `json:"unattributed"`
	ReadMillis   int64 `json:"readMillis,omitempty"`
}

const (
	netMeasured    = "measured"
	netPending     = "pending"
	netUnavailable = "unavailable"
)

// byteCounts is bytes received and sent over one reading's window.
type byteCounts struct{ recv, send uint64 }

type sharedSocket struct {
	pids   []int32
	counts byteCounts
}

// netReading is one completed socket reading and the rates it measured
// against the one before it. It is immutable once published, so every row of
// a scan can point at it.
type netReading struct {
	at       time.Time
	window   time.Duration
	status   string
	reason   string
	ns       string
	sockets  int
	elapsed  time.Duration
	byPID    map[int32]byteCounts
	shared   []sharedSocket
	unsure   map[int32]bool
	overflow int
	// faulted is a reading a fault in the dashboard stopped (takeOrFault).
	faulted bool
}

// rate turns bytes over the window into bytes per second.
func (r *netReading) rate(b uint64) uint64 {
	if r.window <= 0 {
		return 0
	}
	return uint64(float64(b) / r.window.Seconds())
}

func (r *netReading) measured() bool { return r != nil && r.status == netMeasured }

// socketBase is one connection's counters in a reading. unknown says ss
// printed one it reads by but not as a number: neither this reading nor the
// next can difference it, so its holders are not measured across it rather
// than handed its whole counter as new.
type socketBase struct {
	recv, send uint64
	unknown    bool
}

type netFlight struct {
	done    chan struct{}
	reading *netReading
}

// socketRead runs `ss` and names the network namespace it read.
type socketRead func(ctx context.Context) (out string, capped bool, ns string, err error)

type netSampler struct {
	read socketRead
	now  func() time.Time
	// maxWindow is the longest interval two readings are differenced over,
	// and wait makes a scan wait for its own reading (bounded by the read's
	// deadline) rather than take the last one.
	maxWindow time.Duration
	wait      bool

	mu     sync.Mutex
	last   *netReading
	flight *netFlight
	// The previous complete reading's counters by socket identity. A
	// failed or capped reading clears it: a socket missing from it would
	// otherwise look new at the next one and be counted from zero.
	prev   map[string]socketBase
	prevAt time.Time
	prevNS string
	// swapping, when set, runs while swapBaseline holds the lock. Tests only.
	swapping func()
}

func newNetSampler() *netSampler {
	return &netSampler{read: readHostSockets, now: time.Now, maxWindow: netMaxWindow}
}

// pending is a reading a scan started and will collect when its own walk
// is done.
type pendingNet struct {
	s      *netSampler
	flight *netFlight
	last   *netReading
}

// start hands back the current reading if it is fresh enough, or starts one
// (or joins the one already running) without waiting for it.
func (s *netSampler) start() pendingNet {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.last != nil && s.now().Sub(s.last.at) < s.last.reuse() {
		return pendingNet{s: s, last: s.last}
	}
	if s.flight == nil {
		flight := &netFlight{done: make(chan struct{})}
		s.flight = flight
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), netReadTimeout)
			defer cancel()
			reading := s.takeOrFault(ctx)
			s.mu.Lock()
			s.last = reading
			if s.flight == flight {
				s.flight = nil
			}
			flight.reading = reading
			close(flight.done)
			s.mu.Unlock()
		}()
	}
	return pendingNet{s: s, flight: s.flight, last: s.last}
}

// takeOrFault is take, with a fault in reading what ss printed (the host's
// text, which no parser foresees all of) costing this reading only.
// Unrecovered, a panic here would end the dashboard; recovered by ending the
// goroutine, the flight would never close and every later scan would join a
// reading that never ends. The baseline is dropped, as a failed read drops
// it: the faulted reading may already have replaced it.
func (s *netSampler) takeOrFault(ctx context.Context) *netReading {
	var reading *netReading
	if err := safego.Try(nil, "process network reading", func() error {
		reading = s.take(ctx)
		return nil
	}); err != nil {
		s.dropBaseline()
		reading = &netReading{at: s.now(), status: netUnavailable, faulted: true,
			reason: "The socket read was stopped by a fault in the dashboard itself; the backend's log has the stack trace."}
	}
	return reading
}

// dropBaseline forgets the counters the next reading would be differenced
// against. The lock is let go by defer, here and in swapBaseline, so that a
// fault while it is held cannot leave takeOrFault, and every scan after it,
// waiting on it.
func (s *netSampler) dropBaseline() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.prev, s.prevAt, s.prevNS = nil, time.Time{}, ""
}

// swapBaseline keeps sockets as the baseline and answers the one before.
func (s *netSampler) swapBaseline(sockets []socketSample, at time.Time, ns string) (map[string]socketBase, time.Time, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	prev, prevAt, prevNS := s.prev, s.prevAt, s.prevNS
	s.prev, s.prevAt, s.prevNS = make(map[string]socketBase, len(sockets)), at, ns
	for _, sk := range sockets {
		s.prev[sk.id] = sk.base
	}
	if s.swapping != nil {
		s.swapping()
	}
	return prev, prevAt, prevNS
}

// collect is the reading to report now. For the pages it never waits: a
// read still running leaves the scan with the last one, if that is recent,
// and the running one answers the next scan. A sampler that waits (the
// recorder's) takes its own reading, or none if ctx ends first.
func (p pendingNet) collect(ctx context.Context) *netReading {
	if p.flight != nil && p.s.wait {
		select {
		case <-p.flight.done:
			return p.flight.reading
		case <-ctx.Done():
			return nil
		}
	}
	if p.flight != nil {
		select {
		case <-p.flight.done:
			return p.flight.reading
		default:
		}
	}
	if p.last != nil && p.s.now().Sub(p.last.at) <= p.last.stale() {
		return p.last
	}
	return nil
}

// reuse is how long the reading answers every reader before a new read.
func (r *netReading) reuse() time.Duration {
	if r.faulted {
		return netFaultPause
	}
	return netReuse
}

// stale is how old the reading may be and still answer a reader whose own
// read has not finished: past its reuse, by as much for a faulted one as for
// any, so the scan that starts the next read still has it.
func (r *netReading) stale() time.Duration {
	if r.faulted {
		return netFaultPause + netStale
	}
	return netStale
}

// take reads the sockets and measures them against the previous reading.
func (s *netSampler) take(ctx context.Context) *netReading {
	started := s.now()
	out, capped, ns, err := s.read(ctx)
	at := s.now()
	r := &netReading{at: at, ns: ns, elapsed: at.Sub(started), status: netUnavailable}
	switch {
	case err != nil:
		r.reason = readFailure(ctx, err)
	case capped:
		r.reason = "The server holds more connections than one socket read keeps, so no process's figure would be whole."
	case ns == "":
		r.reason = "The host's network namespace could not be identified."
	}
	if r.reason != "" {
		s.dropBaseline()
		return r
	}
	sockets, unread := parseSockets(out, ns)
	if unread != "" {
		r.reason = unread
		s.dropBaseline()
		return r
	}
	prev, prevAt, prevNS := s.swapBaseline(sockets, at, ns)
	r.sockets = len(sockets)
	window := at.Sub(prevAt)
	if prev == nil || prevNS != ns || window < minRateWindow || window > s.maxWindow {
		r.status = netPending
		return r
	}
	r.status, r.window = netMeasured, window
	measureSockets(r, sockets, prev)
	return r
}

func readFailure(ctx context.Context, err error) string {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return fmt.Sprintf("The socket read took longer than %s.", netReadTimeout)
	}
	if errors.Is(err, errNamespaceUnreadable) {
		return "The host's network namespace could not be opened."
	}
	return "The socket read failed: " + clipText(err.Error(), 200)
}

type socketSample struct {
	id     string
	base   socketBase
	owners []int32
	// more says ss named more holders than it keeps, so the holders are
	// not all known.
	more bool
}

// parseSockets keeps the TCP connections that carry counters and identity.
// unread says why the output cannot be measured: TCP connections are present
// but none carries a byte counter, which is an ss too old to print them, or
// lines are present and none reads as a socket, which is output in a form
// this does not read and must not pass for a host with no connections. ss
// also leaves a counter out when it is zero, so where this ss prints them,
// an absent one is zero.
func parseSockets(out, ns string) (sockets []socketSample, unread string) {
	withInfo, lines, rows := 0, 0, 0
	counted := false
	for _, line := range sockstat.TCPRows(out) {
		r, kind := sockstat.ParseTCPLine(line)
		if kind != sockstat.Blank {
			lines++
		}
		if kind == sockstat.Socket || kind == sockstat.Listening {
			rows++
		}
		if kind != sockstat.Socket || r.Protocol != "tcp" || !r.TCPInfo {
			continue
		}
		withInfo++
		if r.Acked != nil || r.Received != nil || r.AckedBad || r.ReceivedBad {
			counted = true
		}
		// No holder is a socket its process already closed, draining in
		// FIN-WAIT; nobody is using it. No cookie or inode is a socket the
		// readings cannot tell from the one that reused its inode.
		if len(r.Owners) == 0 || r.Cookie == "" || r.Inode == "" {
			continue
		}
		sk := socketSample{
			id:   ns + "|" + r.Cookie + "|" + r.Inode + "|" + r.LocalEndpoint + "|" + r.RemoteEndpoint,
			more: r.MoreOwners,
		}
		sk.base.unknown = r.AckedBad || r.ReceivedBad
		if r.Received != nil {
			sk.base.recv = *r.Received
		}
		// Acknowledged rather than sent: bytes_sent counts a retransmitted
		// segment each time it goes out, and a lossy link would read as a
		// busy one.
		if r.Acked != nil {
			sk.base.send = *r.Acked
		}
		for _, o := range r.Owners {
			pid := int32(o.PID)
			if !containsPID(sk.owners, pid) {
				sk.owners = append(sk.owners, pid)
			}
		}
		sockets = append(sockets, sk)
	}
	switch {
	case lines > 0 && rows == 0:
		return nil, "This server's ss prints its sockets in a form the dashboard does not read."
	case withInfo > 0 && !counted:
		return nil, "This server's ss does not print TCP byte counters (iproute2 4.1 or newer does)."
	}
	return sockets, ""
}

// measureSockets differences each socket against the previous reading and
// attributes the bytes.
//
// A socket absent from the previous reading was opened during the window:
// that reading was complete and listed every connection the namespace held
// (ss lists all but listeners, closed and TIME-WAIT sockets, none of which
// becomes a connection), so its whole counter belongs to this window. A
// counter that went backwards cannot happen to one socket and is reported as
// not measured for its holders rather than as zero, and so is one ss printed
// unreadably, in this reading or the one before (socketBase.unknown).
//
// A socket held by one process counts for that process. One held by several
// (a listener's forked children, a descriptor inherited across exec) counts
// for no row, and for their workload when they all belong to one; that is
// decided at Select, where the workloads are final.
func measureSockets(r *netReading, sockets []socketSample, prev map[string]socketBase) {
	r.byPID = map[int32]byteCounts{}
	r.unsure = map[int32]bool{}
	for _, sk := range sockets {
		var counts byteCounts
		old, seen := prev[sk.id]
		if sk.base.unknown || (seen && (old.unknown || sk.base.recv < old.recv || sk.base.send < old.send)) {
			for _, pid := range sk.owners {
				r.unsure[pid] = true
			}
			continue
		}
		counts.recv, counts.send = sk.base.recv-old.recv, sk.base.send-old.send
		switch {
		case sk.more:
			r.overflow++
		case len(sk.owners) == 1:
			c := r.byPID[sk.owners[0]]
			c.recv += counts.recv
			c.send += counts.send
			r.byPID[sk.owners[0]] = c
		default:
			r.shared = append(r.shared, sharedSocket{pids: sk.owners, counts: counts})
		}
	}
}

func containsPID(pids []int32, pid int32) bool {
	for _, p := range pids {
		if p == pid {
			return true
		}
	}
	return false
}

var errNamespaceUnreadable = errors.New("the host network namespace is unreadable")

// readHostSockets pins the host's network namespace by descriptor and runs
// ss inside it, the way netflows does: a fixed argv through hostexec, never a
// shell, with an output cap and the caller's deadline.
func readHostSockets(ctx context.Context) (string, bool, string, error) {
	host, err := os.Open(hostexec.HostPath("/proc/1/ns/net"))
	if err != nil {
		return "", false, "", errNamespaceUnreadable
	}
	defer host.Close()
	ns := fileNamespace(host)
	args := append([]string{"--net=/proc/self/fd/3", "--", "ss"}, sockstat.Args...)
	cmd := hostexec.CommandOnHost(ctx, "nsenter", args...)
	cmd.ExtraFiles = []*os.File{host}
	out, capped, err := sockstat.ReadCommand(ctx, cmd, netMaxOutput)
	return out, capped, ns, err
}

func fileNamespace(f *os.File) string {
	info, err := f.Stat()
	if err != nil {
		return ""
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return fmt.Sprintf("%d:%d", st.Dev, st.Ino)
	}
	return ""
}

// processNamespace is the network namespace a process is in, in the same
// device:inode form as the reading's.
func processNamespace(pid int32) string {
	info, err := os.Stat("/proc/" + strconv.Itoa(int(pid)) + "/ns/net")
	if err != nil {
		return ""
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return fmt.Sprintf("%d:%d", st.Dev, st.Ino)
	}
	return ""
}

// processGone reports that pid has no /proc entry any more: it exited and was
// reaped. A zombie keeps its entry, and so does a process whose namespace
// this account may not read.
func processGone(pid int32) bool {
	_, err := os.Stat("/proc/" + strconv.Itoa(int(pid)))
	return errors.Is(err, fs.ErrNotExist)
}

func clipText(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n]
	}
	return s
}
