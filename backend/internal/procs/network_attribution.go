package procs

import (
	"bufio"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// netContext is what one scan learnt about the network: the socket reading
// it got, the host's namespace, and the interface rates of every other
// namespace a workload holds alone. Every row of the scan points at the same
// one; it is not changed after the scan.
type netContext struct {
	reading *netReading
	hostNS  string
	ifaces  map[string]ifaceRate
}

// netNewProcess is how long before a reading a process must have started for
// its row to be measured by it. A process's start time is the boot time,
// which the kernel gives in whole seconds, plus its start ticks, so it can
// read up to a second early; a process started after the reading, perhaps
// under a PID the reading saw another process hold, must not be handed that
// process's bytes or a measured zero.
const netNewProcess = time.Second

// apply sets a row's own rates. A row is measured only when the reading is,
// the process is in the namespace the reading covers, it existed when the
// reading was taken, and none of its sockets' counters went backwards.
func (c *netContext) apply(row *Process) {
	row.net = c
	row.NetRecvRate, row.NetSendRate, row.NetReady, row.NetNamespace = 0, 0, false, ""
	r := c.reading
	if row.State == "zombie" {
		// A zombie's descriptors were closed when it exited: it holds no
		// socket, and its namespace can no longer be read to say so.
		row.NetReady = r.measured()
		return
	}
	if row.netGone {
		c.applyGone(row)
		return
	}
	switch {
	case row.netNS == "" || c.hostNS == "":
		return
	case row.netNS != c.hostNS:
		row.NetNamespace = "separate"
		return
	}
	row.NetNamespace = "host"
	if !r.measured() || r.ns != row.netNS || row.CreateTime.IsZero() ||
		row.CreateTime.After(r.at.Add(-netNewProcess)) || r.unsure[row.PID] {
		return
	}
	b := r.byPID[row.PID]
	row.NetRecvRate, row.NetSendRate, row.NetReady = r.rate(b.recv), r.rate(b.send), true
}

// applyGone measures a process that exited during the scan, before its
// namespace was read. It holds no socket now. The reading is the one place
// its namespace shows: ss names only holders in the host's namespace, so a
// process the reading names as a holder (alone, sharing, or with a counter it
// could not difference) was there, and is a host row like any other, measured
// or not by the same rules. One the reading does not name may have been in
// the host's namespace with no connection open, or in a namespace of its own;
// which cannot be told, so its row is not measured, and its workload decides
// without it (netWorkloads) rather than becoming unmeasured as a whole.
func (c *netContext) applyGone(row *Process) {
	r := c.reading
	if !r.measured() || !r.names(row.PID) {
		return
	}
	row.NetNamespace = "host"
	if row.CreateTime.IsZero() || row.CreateTime.After(r.at.Add(-netNewProcess)) || r.unsure[row.PID] {
		return
	}
	b := r.byPID[row.PID]
	row.NetRecvRate, row.NetSendRate, row.NetReady = r.rate(b.recv), r.rate(b.send), true
}

// names reports that the reading saw pid hold a connection.
func (r *netReading) names(pid int32) bool {
	if _, held := r.byPID[pid]; held || r.unsure[pid] {
		return true
	}
	for _, s := range r.shared {
		if containsPID(s.pids, pid) {
			return true
		}
	}
	return false
}

// groupNet is one workload's network figure.
type groupNet struct {
	recv, send uint64
	ready      bool
	source     string
}

// netWorkloads sums the network of every workload and says what the
// reading covered.
//
// A workload's figure is its processes' own rates plus every connection
// held by several of its processes and by nothing outside it, which no row
// shows. So a workload can read more than the sum of its rows, and that is
// correct: forty PHP workers sharing a listener's accepted connections each
// read zero while the pool reads the traffic. A connection held by
// processes of different workloads is counted for nobody.
//
// A workload whose processes are all in one network namespace of their own
// (a container on its own network) is measured at that namespace's
// interfaces instead, all protocols included, when no other workload is in
// the namespace. A workload with processes in both, or in a namespace it
// shares, is not measured.
func netWorkloads(rows []Process) (map[string]groupNet, NetCoverage) {
	cov := NetCoverage{Status: netUnavailable, Protocols: []string{"tcp"}}
	var nc *netContext
	for i := range rows {
		if rows[i].net != nil {
			nc = rows[i].net
			break
		}
	}
	out := map[string]groupNet{}
	if nc == nil {
		cov.Reason = "The network was not read."
		return out, cov
	}
	r := nc.reading
	switch {
	case r == nil:
		cov.Status, cov.Reason = netPending, "The first socket reading has not finished."
	default:
		cov.Status, cov.Reason, cov.At, cov.Sockets = r.status, r.reason, r.at.UTC(), r.sockets
		cov.WindowSeconds = round2(r.window.Seconds())
		cov.ReadMillis = r.elapsed.Milliseconds()
		if r.status == netPending && cov.Reason == "" {
			cov.Reason = "One socket reading so far: a rate needs two."
		}
	}
	type acc struct {
		recv, send uint64
		host       int
		blocked    bool
		namespaces map[string]bool
	}
	accs := map[string]*acc{}
	keyOf := make(map[int32]string, len(rows))
	nsOf := make(map[int32]string, len(rows))
	nsKeys := map[string]map[string]bool{}
	for i := range rows {
		p := &rows[i]
		key := GroupKey(*p)
		keyOf[p.PID], nsOf[p.PID] = key, p.netNS
		if p.netGone && r != nil {
			// A shared connection's holders are the reading's, so one that
			// has exited since was in the namespace the reading covers.
			nsOf[p.PID] = r.ns
		}
		a := accs[key]
		if a == nil {
			a = &acc{namespaces: map[string]bool{}}
			accs[key] = a
		}
		switch {
		case p.State == "zombie":
		case p.netGone && p.NetNamespace != "host":
			// Exited before its namespace could be read, and not in the
			// reading: nothing to add, and no reason to give up on the rest
			// of its workload (applyGone).
		case p.NetNamespace == "host":
			a.host++
			if p.NetReady {
				a.recv += p.NetRecvRate
				a.send += p.NetSendRate
			} else {
				a.blocked = true
			}
		case p.NetNamespace == "separate":
			a.namespaces[p.netNS] = true
			if nsKeys[p.netNS] == nil {
				nsKeys[p.netNS] = map[string]bool{}
			}
			nsKeys[p.netNS][key] = true
		default:
			a.blocked = true
		}
	}
	if r.measured() {
		cov.Unattributed = r.overflow
		for _, s := range r.shared {
			key, whole := "", true
			for _, pid := range s.pids {
				k, found := keyOf[pid]
				if !found || nsOf[pid] != r.ns || (key != "" && k != key) {
					whole = false
					break
				}
				key = k
			}
			if !whole {
				cov.Unattributed++
				continue
			}
			cov.Shared++
			accs[key].recv += r.rate(s.counts.recv)
			accs[key].send += r.rate(s.counts.send)
		}
	}
	for key, a := range accs {
		g := groupNet{}
		switch {
		case a.blocked:
		case len(a.namespaces) == 0 && a.host > 0 && r.measured():
			g = groupNet{recv: a.recv, send: a.send, ready: true, source: "sockets"}
		case len(a.namespaces) == 1 && a.host == 0:
			for ns := range a.namespaces {
				if rate := nc.ifaces[ns]; rate.ok && len(nsKeys[ns]) == 1 {
					g = groupNet{recv: rate.recv, send: rate.send, ready: true, source: "interfaces"}
				}
			}
		}
		out[key] = g
	}
	return out, cov
}

// ifaceSampler measures the namespaces other than the host's at their
// interfaces: the counters Docker reports as a container's network, read
// from the kernel directly (/proc/<pid>/net/dev shows the namespace of the
// process it is read through) rather than by asking the daemon for every
// container on every poll. Loopback is left out, as Docker leaves it out.
type ifaceSampler struct {
	// maxWindow is netSampler's, for the same reason.
	maxWindow time.Duration
	mu        sync.Mutex
	now       func() time.Time
	prev      map[string]ifaceBase
	// devRead reads one process's view of /proc/net/dev; tests replace it.
	devRead func(pid int32) (recv, send uint64, ok bool)
}

type ifaceBase struct {
	recv, send uint64
	at         time.Time
	rate       ifaceRate
}

type ifaceRate struct {
	recv, send uint64
	ok         bool
}

func newIfaceSampler() *ifaceSampler {
	return &ifaceSampler{now: time.Now, maxWindow: netMaxWindow, prev: map[string]ifaceBase{}, devRead: readNetDev}
}

// measure reads each separate namespace once, through its oldest process.
// The key carries that process's PID and start time beside the namespace's
// inode: an inode is reused once a namespace is gone, and a restarted
// container's new namespace must start a new baseline rather than difference
// against the old one's counters.
func (s *ifaceSampler) measure(rows []Process, hostNS string) map[string]ifaceRate {
	leaders := map[string]*Process{}
	for i := range rows {
		p := &rows[i]
		if p.netNS == "" || hostNS == "" || p.netNS == hostNS || p.CreateTime.IsZero() {
			continue
		}
		if l := leaders[p.netNS]; l == nil || p.CreateTime.Before(l.CreateTime) ||
			(p.CreateTime.Equal(l.CreateTime) && p.PID < l.PID) {
			leaders[p.netNS] = p
		}
	}
	type read struct {
		key        string
		recv, send uint64
		ok         bool
	}
	reads := make(map[string]read, len(leaders))
	for ns, l := range leaders {
		recv, send, ok := s.devRead(l.PID)
		key := ns + "|" + strconv.Itoa(int(l.PID)) + "|" + strconv.FormatInt(l.CreateTime.UnixMilli(), 10)
		reads[ns] = read{key: key, recv: recv, send: send, ok: ok}
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]ifaceRate, len(reads))
	next := make(map[string]ifaceBase, len(reads))
	for ns, rd := range reads {
		if !rd.ok {
			continue
		}
		cur := ifaceBase{recv: rd.recv, send: rd.send, at: now}
		old, seen := s.prev[rd.key]
		elapsed := now.Sub(old.at)
		switch {
		case !seen || elapsed > s.maxWindow || rd.recv < old.recv || rd.send < old.send:
		case elapsed < minRateWindow:
			// Too soon to measure: say what the last full window measured
			// and keep its start, as the CPU and disk rates do.
			out[ns] = old.rate
			next[rd.key] = old
			continue
		default:
			cur.rate = ifaceRate{recv: counterRate(old.recv, rd.recv, elapsed), send: counterRate(old.send, rd.send, elapsed), ok: true}
		}
		out[ns] = cur.rate
		next[rd.key] = cur
	}
	s.prev = next
	return out
}

// readNetDev sums every interface but loopback in the namespace of pid.
func readNetDev(pid int32) (recv, send uint64, ok bool) {
	f, err := os.Open("/proc/" + strconv.Itoa(int(pid)) + "/net/dev")
	if err != nil {
		return 0, 0, false
	}
	defer f.Close()
	return parseNetDev(bufio.NewScanner(f))
}

func parseNetDev(sc *bufio.Scanner) (recv, send uint64, ok bool) {
	for sc.Scan() {
		name, rest, found := strings.Cut(sc.Text(), ":")
		if !found {
			continue
		}
		name = strings.TrimSpace(name)
		f := strings.Fields(rest)
		if name == "lo" || len(f) < 9 {
			continue
		}
		rx, err1 := strconv.ParseUint(f[0], 10, 64)
		tx, err2 := strconv.ParseUint(f[8], 10, 64)
		if err1 != nil || err2 != nil {
			return 0, 0, false
		}
		recv += rx
		send += tx
	}
	if sc.Err() != nil {
		return 0, 0, false
	}
	// A namespace with only loopback has no traffic leaving it: measured,
	// and zero.
	return recv, send, true
}
