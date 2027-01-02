package procs

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"
)

// A line as `ss -H -n -t -i -e -p -O` prints it, with the counters and
// holders a test chooses. Taken from a real capture and cut down: asked for
// TCP alone, ss prints no Netid column, so the line starts at the state.
func ssLine(local string, cookie string, acked, received uint64, owners ...string) string {
	users := ""
	if len(owners) > 0 {
		users = " users:(" + strings.Join(owners, ",") + ")"
	}
	counters := ""
	if acked > 0 {
		counters += fmt.Sprintf(" bytes_sent:%d bytes_acked:%d", acked, acked)
	}
	if received > 0 {
		counters += fmt.Sprintf(" bytes_received:%d", received)
	}
	return "ESTAB 0      0      " + local + "  203.0.113.9:443" + users +
		" timer:(keepalive,10sec,0) ino:" + inode(cookie) + " sk:" + cookie +
		" cgroup:/system.slice/app.service <-> ts sack cubic wscale:7,7 rto:203 rtt:2.091/2.023 mss:1448 cwnd:10" +
		counters + " segs_out:47 segs_in:39 lastsnd:19725\n"
}

// inode gives each test socket a decimal inode of its own.
func inode(cookie string) string {
	n, _ := strconv.ParseUint(cookie, 16, 64)
	return strconv.FormatUint(254800000+n, 10)
}

func owner(name string, pid, fd int) string {
	return fmt.Sprintf(`("%s",pid=%d,fd=%d)`, name, pid, fd)
}

type fakeSockets struct {
	out    string
	capped bool
	ns     string
	err    error
	block  chan struct{}
}

func (f *fakeSockets) read(ctx context.Context) (string, bool, string, error) {
	if f.block != nil {
		select {
		case <-f.block:
		case <-ctx.Done():
			return "", false, "", ctx.Err()
		}
	}
	return f.out, f.capped, f.ns, f.err
}

type clock struct{ at time.Time }

func (c *clock) now() time.Time { return c.at }

func testSampler(src *fakeSockets, c *clock) *netSampler {
	return &netSampler{read: src.read, now: c.now, maxWindow: netMaxWindow}
}

// reading takes one reading through the shared path and waits for it, as a
// scan whose walk took longer than the read would.
func reading(t *testing.T, s *netSampler) *netReading {
	t.Helper()
	p := s.start()
	if p.flight == nil {
		t.Fatal("expected a new reading to start")
	}
	select {
	case <-p.flight.done:
	case <-time.After(10 * time.Second):
		t.Fatal("the reading never ended")
	}
	return p.collect(context.Background())
}

// A fault in reading what ss printed costs that reading, not the dashboard:
// the reading ends and says so. It answers every reader through the pause,
// since the same output would most likely fault again, and still answers
// the scan that starts the next read. That one starts the rates over, as
// after a failed read, since the faulted one may already have replaced the
// baseline.
func TestAFaultInASocketReadingEndsOnlyThatReading(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	src := &fakeSockets{ns: "4:1", out: ssLine("10.0.0.1:5000", "a1", 1200, 3400, owner("app", 10, 3))}
	s := testSampler(src, c)
	// As the recorder's, whose two-minute window outlasts the pause: the
	// baseline from before the fault would still be in range.
	s.maxWindow = 2 * time.Minute
	if r := reading(t, s); r == nil || r.status != netPending {
		t.Fatalf("the first reading = %+v", r)
	}
	s.read = func(context.Context) (string, bool, string, error) { panic("an ss line nobody foresaw") }
	c.at = c.at.Add(netReuse + time.Second)
	faulted := reading(t, s)
	if faulted == nil || faulted.status != netUnavailable || !strings.Contains(faulted.reason, "fault in the dashboard") || !faulted.at.Equal(c.at) {
		t.Fatalf("the faulted reading = %+v", faulted)
	}
	// Past netStale and inside the pause, a scan gets the faulted reading
	// and starts no read.
	c.at = c.at.Add(netStale + time.Second)
	if p := s.start(); p.flight != nil || p.collect(context.Background()) != faulted {
		t.Fatalf("a scan during the pause = %+v", p)
	}
	// Past the pause a scan starts a read, and while it runs the faulted
	// reading still answers.
	s.read = src.read
	src.block = make(chan struct{})
	c.at = c.at.Add(netFaultPause - netStale)
	p := s.start()
	if p.flight == nil || p.collect(context.Background()) != faulted {
		t.Fatalf("the scan that starts the next read = %+v", p)
	}
	close(src.block)
	select {
	case <-p.flight.done:
	case <-time.After(10 * time.Second):
		t.Fatal("the reading never ended")
	}
	if r := p.flight.reading; r == nil || r.status != netPending || r.sockets != 1 {
		t.Fatalf("the reading after the fault = %+v, want the rates started over", r)
	}
}

// The pause after a fault ends before the recorder's next minute
// (metrics.WorkloadInterval, which procs cannot import), with room for a
// scan that began late, so the recorder reads again at every tick.
func TestTheFaultPauseEndsBeforeTheRecordersNextMinute(t *testing.T) {
	if netFaultPause > time.Minute-netStale {
		t.Fatalf("netFaultPause is %s: the recorder, which reads once a minute, would skip the minute after a fault", netFaultPause)
	}
}

// A fault while the baseline is swapped under the lock still lets the lock
// go: the reading ends as faulted, and the next scan is not left waiting.
func TestAFaultUnderTheSamplersLockLetsItGo(t *testing.T) {
	c := &clock{at: time.Unix(1_000_000, 0)}
	src := &fakeSockets{ns: "4:1", out: ssLine("10.0.0.1:5000", "a1", 1200, 3400, owner("app", 10, 3))}
	s := testSampler(src, c)
	s.swapping = func() { panic("a fault while the baseline is swapped") }
	if r := reading(t, s); r == nil || !r.faulted {
		t.Fatalf("the reading = %+v", r)
	}
	c.at = c.at.Add(netFaultPause)
	started := make(chan pendingNet, 1)
	go func() { started <- s.start() }()
	select {
	case <-started:
	case <-time.After(10 * time.Second):
		t.Fatal("the next scan waited on the sampler's lock")
	}
}

func TestParseSocketsReadsCountersHoldersAndIdentity(t *testing.T) {
	out := ssLine("10.0.0.1:5000", "a1", 1200, 3400, owner("app", 10, 3), owner("app", 10, 7)) +
		ssLine("10.0.0.1:5001", "a2", 0, 0, owner("app", 10, 4)) +
		// Draining after close: held by nobody.
		ssLine("10.0.0.1:5002", "a3", 10, 10) +
		"LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:((\"sshd\",pid=1,fd=3)) ino:8 sk:8\n" +
		"not a socket line\n"
	sockets, unread := parseSockets(out, "4:1")
	if unread != "" || len(sockets) != 2 {
		t.Fatalf("unread=%q sockets=%+v", unread, sockets)
	}
	first := sockets[0]
	if first.base != (socketBase{recv: 3400, send: 1200}) || len(first.owners) != 1 || first.owners[0] != 10 {
		t.Fatalf("first=%+v, want one holder for two descriptors of one process", first)
	}
	if !strings.HasPrefix(first.id, "4:1|a1|"+inode("a1")+"|10.0.0.1:5000|") {
		t.Fatalf("identity=%q", first.id)
	}
	// ss leaves a zero counter out; where it prints counters at all, absent
	// is zero.
	if sockets[1].base != (socketBase{}) {
		t.Fatalf("suppressed zero counters=%+v", sockets[1].base)
	}
	// An ss that prints TCP_INFO but no byte counters is too old to measure.
	old := "ESTAB 0 0 10.0.0.1:5000 203.0.113.9:443 users:((\"app\",pid=10,fd=3)) ino:1 sk:1 rtt:2/1 cwnd:10\n"
	if _, unread := parseSockets(old, "4:1"); unread == "" {
		t.Fatal("an ss without byte counters was taken as measuring")
	}
	if _, unread := parseSockets("", "4:1"); unread != "" {
		t.Fatal("a host with no connections measures zero, not unavailable")
	}
	// Lines in a form that reads as no socket at all (a Netid column where
	// none is printed, a changed layout) are not a host with no connections:
	// every process would read a measured zero.
	if _, unread := parseSockets("tcp "+ssLine("10.0.0.1:5000", "a1", 1, 1, owner("app", 10, 3)), "4:1"); unread == "" {
		t.Fatal("output that read as no socket was taken as a host with no connections")
	}
}

func hostRow(pid int32, name string, manager, managerName string, started time.Time) Process {
	return Process{PID: pid, Name: name, Manager: manager, ManagerName: managerName, State: "sleeping", CreateTime: started, netNS: "4:1"}
}

func TestNetworkRatesFromTwoReadings(t *testing.T) {
	c := &clock{at: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	src := &fakeSockets{ns: "4:1"}
	s := testSampler(src, c)
	web := owner("nginx", 20, 5)
	worker := owner("nginx", 21, 5)
	src.out = ssLine("10.0.0.1:5000", "a1", 1000, 5000, owner("app", 10, 3)) +
		ssLine("10.0.0.1:443", "b1", 100, 100, web, worker) +
		ssLine("10.0.0.1:6000", "c1", 50, 50, owner("app", 10, 9), owner("cron", 30, 4)) +
		ssLine("10.0.0.1:7000", "d1", 900, 900, owner("db", 40, 6))
	first := reading(t, s)
	if first.status != netPending {
		t.Fatalf("first reading status=%q, want pending", first.status)
	}
	long := c.at.Add(-time.Hour)
	rows := []Process{
		hostRow(10, "app", "systemd", "app.service", long),
		hostRow(20, "nginx", "systemd", "nginx.service", long),
		hostRow(21, "nginx", "systemd", "nginx.service", long),
		hostRow(30, "cron", "systemd", "cron.service", long),
		hostRow(40, "db", "systemd", "db.service", long),
	}
	nc := &netContext{reading: first, hostNS: "4:1"}
	for i := range rows {
		nc.apply(&rows[i])
	}
	for _, row := range rows {
		b, _ := json.Marshal(row)
		if row.NetReady || strings.Contains(string(b), "netRecvRate") || !strings.Contains(string(b), `"netReady":false`) {
			t.Fatalf("pending reading serialised as measured: %s", b)
		}
	}

	c.at = c.at.Add(4 * time.Second)
	src.out = ssLine("10.0.0.1:5000", "a1", 5000, 13000, owner("app", 10, 3)) +
		// New since the last complete reading: counted from zero.
		ssLine("10.0.0.1:5003", "a4", 400, 800, owner("app", 10, 8)) +
		ssLine("10.0.0.1:443", "b1", 4100, 8100, web, worker) +
		ssLine("10.0.0.1:6000", "c1", 450, 450, owner("app", 10, 9), owner("cron", 30, 4)) +
		// Went backwards: its holder is not measured, rather than zero.
		ssLine("10.0.0.1:7000", "d1", 100, 100, owner("db", 40, 6))
	second := reading(t, s)
	if second.status != netMeasured || second.window != 4*time.Second || second.sockets != 5 {
		t.Fatalf("second=%+v", second)
	}
	nc = &netContext{reading: second, hostNS: "4:1"}
	nc.ifaces = map[string]ifaceRate{}
	for i := range rows {
		nc.apply(&rows[i])
	}
	app := rows[0]
	if !app.NetReady || app.NetRecvRate != (8000+800)/4 || app.NetSendRate != (4000+400)/4 {
		t.Fatalf("app=%+v", app)
	}
	if !rows[1].NetReady || rows[1].NetRecvRate != 0 || rows[2].NetRecvRate != 0 {
		t.Fatalf("a connection shared by two processes landed on a row: %+v %+v", rows[1], rows[2])
	}
	if rows[4].NetReady {
		t.Fatalf("a counter that went backwards read as measured: %+v", rows[4])
	}
	b, _ := json.Marshal(rows[4])
	if strings.Contains(string(b), "netRecvRate") || !strings.Contains(string(b), `"netReady":false`) {
		t.Fatalf("unmeasured row serialised as a measured zero: %s", b)
	}

	list := Select(rows, ListOptions{Order: ByNetwork})
	if list.Processes[0].PID != 10 {
		t.Fatalf("network order put %d first", list.Processes[0].PID)
	}
	byKey := map[string]ProcessGroup{}
	for _, g := range list.Groups {
		byKey[g.Key] = g
	}
	nginx := byKey["systemd:nginx.service"]
	// The workload carries the connection both workers hold, which neither
	// row shows: more than the sum of its rows.
	if !nginx.NetReady || nginx.NetSource != "sockets" || nginx.NetRecvRate != 8000/4 || nginx.NetSendRate != 4000/4 {
		t.Fatalf("nginx=%+v", nginx)
	}
	if g := byKey["systemd:app.service"]; g.NetRecvRate != app.NetRecvRate {
		t.Fatalf("app group=%+v counted the connection it shares with cron", g)
	}
	if g := byKey["systemd:db.service"]; g.NetReady {
		t.Fatalf("db group=%+v measured with an unmeasured member", g)
	}
	// Totals sum the measured workloads, as the recorder's rest does.
	if tot := list.Totals; !tot.NetReady || tot.NetRecvRate != app.NetRecvRate+nginx.NetRecvRate {
		t.Fatalf("totals=%+v", tot)
	}
	cov := list.NetCoverage
	if cov.Status != netMeasured || cov.Shared != 1 || cov.Unattributed != 1 || cov.WindowSeconds != 4 || len(cov.Protocols) != 1 || cov.Protocols[0] != "tcp" {
		t.Fatalf("coverage=%+v", cov)
	}
}

func TestNetworkRowStartedAfterTheReadingIsNotMeasured(t *testing.T) {
	at := time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	r := &netReading{at: at, window: 4 * time.Second, status: netMeasured, ns: "4:1",
		byPID: map[int32]byteCounts{10: {recv: 4000, send: 4000}}, unsure: map[int32]bool{}}
	nc := &netContext{reading: r, hostNS: "4:1"}
	// PID 10 was reused after the reading: the new process must neither take
	// the old one's bytes nor read as idle.
	reused := hostRow(10, "other", "", "", at.Add(-200*time.Millisecond))
	nc.apply(&reused)
	if reused.NetReady || reused.NetRecvRate != 0 {
		t.Fatalf("reused PID=%+v", reused)
	}
	old := hostRow(10, "app", "", "", at.Add(-time.Minute))
	nc.apply(&old)
	if !old.NetReady || old.NetRecvRate != 1000 {
		t.Fatalf("original=%+v", old)
	}
}

func TestNetworkSocketIdentitySurvivesPIDReuse(t *testing.T) {
	c := &clock{at: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	src := &fakeSockets{ns: "4:1", out: ssLine("10.0.0.1:5000", "a1", 1000, 1000, owner("old", 10, 3))}
	s := testSampler(src, c)
	reading(t, s)
	c.at = c.at.Add(4 * time.Second)
	// PID 10 is a new process with a new connection on the same port: a new
	// cookie is a new socket, counted from zero, not differenced against
	// the old one's counters.
	src.out = ssLine("10.0.0.1:5000", "b7", 300, 600, owner("new", 10, 3))
	r := reading(t, s)
	if got := r.byPID[10]; r.status != netMeasured || got != (byteCounts{recv: 600, send: 300}) {
		t.Fatalf("pid 10=%+v", got)
	}
}

func TestNetworkReadFailuresAreUnavailableAndResetTheBaseline(t *testing.T) {
	c := &clock{at: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	src := &fakeSockets{ns: "4:1", out: ssLine("10.0.0.1:5000", "a1", 1000, 1000, owner("app", 10, 3))}
	s := testSampler(src, c)
	reading(t, s)

	c.at = c.at.Add(4 * time.Second)
	src.err = errors.New(`exec: "ss": executable file not found in $PATH`)
	failed := reading(t, s)
	if failed.status != netUnavailable || !strings.Contains(failed.reason, "executable file not found") {
		t.Fatalf("failed=%+v", failed)
	}
	// After a gap the next reading cannot say which sockets are new, so it
	// starts again rather than counting every connection from zero.
	c.at = c.at.Add(4 * time.Second)
	src.err = nil
	src.out = ssLine("10.0.0.1:5000", "a1", 9000, 9000, owner("app", 10, 3))
	if r := reading(t, s); r.status != netPending {
		t.Fatalf("after a failure=%+v", r)
	}

	c.at = c.at.Add(4 * time.Second)
	src.capped = true
	if r := reading(t, s); r.status != netUnavailable || !strings.Contains(r.reason, "more connections") {
		t.Fatalf("capped=%+v", r)
	}

	c.at = c.at.Add(4 * time.Second)
	src.capped, src.ns, src.err = false, "", errNamespaceUnreadable
	if r := reading(t, s); r.status != netUnavailable || !strings.Contains(r.reason, "namespace") {
		t.Fatalf("namespace=%+v", r)
	}

	rows := []Process{hostRow(10, "app", "", "", c.at.Add(-time.Hour))}
	nc := &netContext{reading: s.last, hostNS: "4:1"}
	nc.apply(&rows[0])
	list := Select(rows, ListOptions{})
	if rows[0].NetReady || list.NetCoverage.Status != netUnavailable || list.NetCoverage.Reason == "" {
		t.Fatalf("row=%+v coverage=%+v", rows[0], list.NetCoverage)
	}
}

func TestNetworkSlowReadNeverHoldsTheTableAndIsShared(t *testing.T) {
	c := &clock{at: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	src := &fakeSockets{ns: "4:1", block: make(chan struct{})}
	s := testSampler(src, c)
	first := s.start()
	second := s.start()
	if first.flight == nil || first.flight != second.flight {
		t.Fatal("concurrent readers did not share one reading")
	}
	done := make(chan *netReading)
	go func() { done <- first.collect(context.Background()) }()
	select {
	case r := <-done:
		if r != nil {
			t.Fatalf("a read still running reported %+v", r)
		}
	case <-time.After(time.Second):
		t.Fatal("collect waited for the socket read")
	}
	close(src.block)
	<-first.flight.done
	// Inside the reuse window every reader gets the same reading.
	c.at = c.at.Add(time.Second)
	if again := s.start(); again.flight != nil || again.last == nil {
		t.Fatalf("a fresh reading was not reused: %+v", again)
	}
	// Past it, a reader starts another and meanwhile gets the last one.
	c.at = c.at.Add(netReuse)
	src.block = make(chan struct{})
	later := s.start()
	if later.flight == nil || later.collect(context.Background()) == nil {
		t.Fatal("expected a new read with the recent one standing in")
	}
	close(src.block)
	<-later.flight.done
}

func TestContainerWorkloadIsMeasuredAtItsInterfaces(t *testing.T) {
	at := time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	c := &clock{at: at}
	counters := map[int32][2]uint64{50: {1000, 2000}, 60: {0, 0}}
	ifs := &ifaceSampler{now: c.now, maxWindow: netMaxWindow, prev: map[string]ifaceBase{}}
	devRead := func(pid int32) (uint64, uint64, bool) {
		v, ok := counters[pid]
		return v[0], v[1], ok
	}
	started := at.Add(-time.Hour)
	rows := []Process{
		{PID: 50, Name: "node", Manager: "container", ManagerName: "aaaaaaaaaaaa", State: "sleeping", CreateTime: started, netNS: "4:50"},
		{PID: 51, Name: "node", Manager: "container", ManagerName: "aaaaaaaaaaaa", State: "sleeping", CreateTime: started.Add(time.Second), netNS: "4:50"},
		// Two workloads in one namespace: whose bytes they are is unknown.
		{PID: 60, Name: "app", Manager: "container", ManagerName: "bbbbbbbbbbbb", State: "sleeping", CreateTime: started, netNS: "4:60"},
		{PID: 61, Name: "sidecar", Manager: "container", ManagerName: "cccccccccccc", State: "sleeping", CreateTime: started, netNS: "4:60"},
		hostRow(10, "app", "", "", started),
	}
	scan := func() ProcessList {
		r := &netReading{at: c.at, window: 4 * time.Second, status: netMeasured, ns: "4:1", byPID: map[int32]byteCounts{}, unsure: map[int32]bool{}}
		nc := &netContext{reading: r, hostNS: "4:1", ifaces: ifs.measure(rows, "4:1", devRead)}
		for i := range rows {
			nc.apply(&rows[i])
		}
		return Select(rows, ListOptions{})
	}
	scan()
	c.at = c.at.Add(4 * time.Second)
	counters[50] = [2]uint64{5000, 4000}
	list := scan()
	byKey := map[string]ProcessGroup{}
	for _, g := range list.Groups {
		byKey[g.Key] = g
	}
	if rows[0].NetReady || rows[0].NetNamespace != "separate" {
		t.Fatalf("container process row=%+v", rows[0])
	}
	g := byKey["container:aaaaaaaaaaaa"]
	if !g.NetReady || g.NetSource != "interfaces" || g.NetRecvRate != 1000 || g.NetSendRate != 500 {
		t.Fatalf("container group=%+v", g)
	}
	if byKey["container:bbbbbbbbbbbb"].NetReady || byKey["container:cccccccccccc"].NetReady {
		t.Fatal("a namespace two workloads share was given to one of them")
	}
	// A restarted container is a new leader: a new baseline, not a delta
	// against the old namespace's counters.
	rows[0].CreateTime, rows[1].CreateTime = c.at, c.at
	c.at = c.at.Add(4 * time.Second)
	counters[50] = [2]uint64{10, 10}
	list = scan()
	for _, g := range list.Groups {
		if g.Key == "container:aaaaaaaaaaaa" && g.NetReady {
			t.Fatalf("restarted container measured against the old baseline: %+v", g)
		}
	}
}

func TestParseNetDevLeavesLoopbackOut(t *testing.T) {
	dev := `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 670995554353 398630252    0    0    0     0          0         0 670995554353 398630252    0    0    0     0       0          0
  eth0: 1000 10    0    0    0     0          0         0 2000 20    0    0    0     0       0          0
  eth1: 5 1    0    0    0     0          0         0 7 1    0    0    0     0       0          0
`
	recv, send, ok := parseNetDev(bufio.NewScanner(strings.NewReader(dev)))
	if !ok || recv != 1005 || send != 2007 {
		t.Fatalf("recv=%d send=%d ok=%v", recv, send, ok)
	}
}

func TestHistoryCarriesNetworkOnlyWhenMeasured(t *testing.T) {
	start := time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	row := Process{PID: 7, CreateTime: start.Add(-time.Hour), cpuCounterReady: true, cpuSeconds: 1}
	sample := applyProcessRates(&row, ioSample{}, start)
	row = Process{PID: 7, CreateTime: start.Add(-time.Hour), cpuCounterReady: true, cpuSeconds: 2, NetReady: true, NetRecvRate: 300, NetSendRate: 100}
	sample = applyProcessRates(&row, sample, start.Add(2*time.Second))
	row = Process{PID: 7, CreateTime: start.Add(-time.Hour), cpuCounterReady: true, cpuSeconds: 3}
	sample = applyProcessRates(&row, sample, start.Add(4*time.Second))
	if len(sample.history) != 2 {
		t.Fatalf("history=%+v", sample.history)
	}
	if h := sample.history[0]; !h.NetReady || h.NetRecv != 300 || h.NetSend != 100 {
		t.Fatalf("measured point=%+v", h)
	}
	b, _ := json.Marshal(sample.history[1])
	if strings.Contains(string(b), "net") {
		t.Fatalf("unmeasured point carries network: %s", b)
	}
}

// The recorder scans once a minute and asks what moved in it: its table
// waits for its own reading and differences readings a minute apart, which
// a page's table refuses as too old to call now.
func TestRecorderTableMeasuresOverItsOwnInterval(t *testing.T) {
	c := &clock{at: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	src := &fakeSockets{ns: "4:1", out: ssLine("10.0.0.1:5000", "a1", 1000, 1000, owner("app", 10, 3))}
	pages := testSampler(src, c)
	recorder := testSampler(src, c)
	recorder.maxWindow, recorder.wait = 2*time.Minute, true
	reading(t, pages)
	if r := recorder.start().collect(t.Context()); r == nil || r.status != netPending {
		t.Fatalf("the recorder did not wait for its first reading: %+v", r)
	}
	c.at = c.at.Add(time.Minute)
	src.out = ssLine("10.0.0.1:5000", "a1", 7000, 13000, owner("app", 10, 3)) +
		ssLine("10.0.0.1:5001", "a2", 600, 600, owner("app", 10, 4))
	if r := reading(t, pages); r.status != netPending {
		t.Fatalf("a page's table measured a minute-old baseline: %+v", r)
	}
	r := recorder.start().collect(t.Context())
	if r == nil || r.status != netMeasured || r.window != time.Minute {
		t.Fatalf("recorder reading=%+v", r)
	}
	if got := r.byPID[10]; got != (byteCounts{recv: 12600, send: 6600}) {
		t.Fatalf("recorded bytes=%+v, want the minute's including a connection opened in it", got)
	}
	// Waiting ends with the caller.
	slow := testSampler(&fakeSockets{ns: "4:1", block: make(chan struct{})}, c)
	slow.wait = true
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if r := slow.start().collect(ctx); r != nil {
		t.Fatalf("a cancelled wait returned %+v", r)
	}
}

// A process that exits between its row being read and its namespace being
// read has no namespace left to read. Its own share is what the reading
// credited it with, and its workload is measured without waiting on it,
// rather than becoming unmeasured as a whole for one race.
func TestProcessGoneMidScanCostsOnlyItsOwnShare(t *testing.T) {
	at := time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	long := at.Add(-time.Hour)
	r := &netReading{at: at, window: 4 * time.Second, status: netMeasured, ns: "4:1",
		byPID: map[int32]byteCounts{10: {recv: 4000, send: 400}, 11: {recv: 800, send: 80}},
		// Held by the gone worker and its sibling: still the pool's.
		shared: []sharedSocket{{pids: []int32{11, 12}, counts: byteCounts{recv: 1200, send: 120}}},
		unsure: map[int32]bool{}}
	nc := &netContext{reading: r, hostNS: "4:1", ifaces: map[string]ifaceRate{}}
	gone := func(p Process) Process { p.netNS, p.netGone = "", true; return p }
	rows := []Process{
		hostRow(10, "php-fpm", "systemd", "php.service", long),
		// Exited mid-scan, after the reading credited it with a connection.
		gone(hostRow(11, "php-fpm", "systemd", "php.service", long)),
		hostRow(12, "php-fpm", "systemd", "php.service", long),
		// Exited mid-scan holding nothing the reading saw.
		gone(hostRow(13, "php-fpm", "systemd", "php.service", long)),
		// A container's process that exited the same way does not stop its
		// container being measured at its interfaces.
		{PID: 50, Name: "node", Manager: "container", ManagerName: "aaaaaaaaaaaa", State: "sleeping", CreateTime: long, netNS: "4:50"},
		gone(Process{PID: 51, Name: "node", Manager: "container", ManagerName: "aaaaaaaaaaaa", State: "sleeping", CreateTime: long}),
	}
	nc.ifaces["4:50"] = ifaceRate{recv: 70, send: 7, ok: true}
	for i := range rows {
		nc.apply(&rows[i])
	}
	if !rows[1].NetReady || rows[1].NetRecvRate != 200 {
		t.Fatalf("gone worker the reading saw=%+v", rows[1])
	}
	if rows[3].NetReady {
		t.Fatalf("gone worker the reading never saw read as measured: %+v", rows[3])
	}
	byKey := map[string]ProcessGroup{}
	for _, g := range Select(rows, ListOptions{}).Groups {
		byKey[g.Key] = g
	}
	pool := byKey["systemd:php.service"]
	if !pool.NetReady || pool.NetRecvRate != (4000+800+1200)/4 {
		t.Fatalf("pool=%+v, want its rows and the connection two of them shared", pool)
	}
	if c := byKey["container:aaaaaaaaaaaa"]; !c.NetReady || c.NetSource != "interfaces" || c.NetRecvRate != 70 {
		t.Fatalf("container=%+v", c)
	}
}

// A counter ss printed but that does not read is not the zero ss leaves out:
// its holder is not measured in that reading, nor in the next, which has
// nothing to difference against, rather than handed the whole counter as a
// connection opened in the window.
func TestUnreadableCounterLeavesItsHolderUnmeasured(t *testing.T) {
	c := &clock{at: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	src := &fakeSockets{ns: "4:1"}
	s := testSampler(src, c)
	good := ssLine("10.0.0.1:5000", "a1", 100, 100, owner("app", 10, 3))
	broken := strings.Replace(ssLine("10.0.0.1:6000", "b1", 100, 100, owner("db", 20, 3)),
		"bytes_received:100", "bytes_received:9x", 1)
	// A connection opened in the window, whose counter cannot go backwards
	// against one from before: only the unreadable mark keeps it unmeasured.
	opened := func(received string) string {
		return strings.Replace(ssLine("10.0.0.1:7000", "c1", 100, 100, owner("worker", 30, 3)),
			"bytes_received:100", "bytes_received:"+received, 1)
	}
	src.out = good + ssLine("10.0.0.1:6000", "b1", 100, 100, owner("db", 20, 3))
	reading(t, s)
	long := c.at.Add(-time.Hour)
	rowsAt := func(r *netReading) []Process {
		rows := []Process{
			hostRow(10, "app", "systemd", "app.service", long),
			hostRow(20, "db", "systemd", "db.service", long),
			hostRow(30, "worker", "systemd", "worker.service", long),
		}
		nc := &netContext{reading: r, hostNS: "4:1", ifaces: map[string]ifaceRate{}}
		for i := range rows {
			nc.apply(&rows[i])
		}
		return rows
	}
	for step, out := range []string{
		good + broken + opened("x"),
		// The next reading reads it again: its counter from before is not known.
		good + ssLine("10.0.0.1:6000", "b1", 50_000, 50_000, owner("db", 20, 3)) + opened("50000"),
	} {
		c.at = c.at.Add(4 * time.Second)
		src.out = out
		r := reading(t, s)
		rows := rowsAt(r)
		if r.status != netMeasured || !rows[0].NetReady {
			t.Fatalf("step %d: reading=%+v app=%+v", step, r, rows[0])
		}
		if rows[1].NetReady || rows[2].NetReady {
			t.Fatalf("step %d: the holder of an unreadable counter read as measured: %+v %+v", step, rows[1], rows[2])
		}
	}
	c.at = c.at.Add(4 * time.Second)
	src.out = good + ssLine("10.0.0.1:6000", "b1", 50_400, 50_400, owner("db", 20, 3))
	if rows := rowsAt(reading(t, s)); !rows[1].NetReady || rows[1].NetRecvRate != 100 {
		t.Fatalf("once readable twice the holder is measured again: %+v", rows[1])
	}
}

// A process that exits mid-scan and that the reading names as a holder was in
// the host's namespace: it is a host row by the same rules as any other, so a
// counter it could not difference keeps its workload unmeasured, and one that
// held only a connection it shared reads zero on its row.
func TestProcessGoneMidScanIsAHostRowWhereTheReadingNamesIt(t *testing.T) {
	at := time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	long := at.Add(-time.Hour)
	r := &netReading{at: at, window: 4 * time.Second, status: netMeasured, ns: "4:1",
		byPID:  map[int32]byteCounts{10: {recv: 4000, send: 400}},
		shared: []sharedSocket{{pids: []int32{11, 12}, counts: byteCounts{recv: 1200, send: 120}}},
		unsure: map[int32]bool{21: true}}
	nc := &netContext{reading: r, hostNS: "4:1", ifaces: map[string]ifaceRate{}}
	gone := func(p Process) Process { p.netNS, p.netGone = "", true; return p }
	rows := []Process{
		hostRow(10, "php-fpm", "systemd", "php.service", long),
		gone(hostRow(11, "php-fpm", "systemd", "php.service", long)),
		hostRow(12, "php-fpm", "systemd", "php.service", long),
		hostRow(20, "db", "systemd", "db.service", long),
		gone(hostRow(21, "db", "systemd", "db.service", long)),
	}
	for i := range rows {
		nc.apply(&rows[i])
	}
	if !rows[1].NetReady || rows[1].NetRecvRate != 0 || rows[1].NetNamespace != "host" {
		t.Fatalf("gone worker holding only a shared connection=%+v", rows[1])
	}
	if rows[4].NetReady || rows[4].NetNamespace != "host" {
		t.Fatalf("gone process with a counter it could not difference=%+v", rows[4])
	}
	byKey := map[string]ProcessGroup{}
	for _, g := range Select(rows, ListOptions{}).Groups {
		byKey[g.Key] = g
	}
	if pool := byKey["systemd:php.service"]; !pool.NetReady || pool.NetRecvRate != (4000+1200)/4 {
		t.Fatalf("pool=%+v", pool)
	}
	if db := byKey["systemd:db.service"]; db.NetReady {
		t.Fatalf("a workload with a gone process's unknown counter read as measured: %+v", db)
	}
}

// A process may put a newline in its name, and ss prints it as it is, which
// cuts its connection's line in two. The row is read joined, so the process
// is measured with its connection rather than read as a measured zero.
func TestNewlineInANameDoesNotHideItsConnection(t *testing.T) {
	c := &clock{at: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	src := &fakeSockets{ns: "4:1"}
	s := testSampler(src, c)
	src.out = ssLine("10.0.0.1:5000", "a1", 100, 100, owner("x\ny", 10, 3))
	reading(t, s)
	c.at = c.at.Add(4 * time.Second)
	src.out = ssLine("10.0.0.1:5000", "a1", 100, 4100, owner("x\ny", 10, 3))
	r := reading(t, s)
	row := hostRow(10, "x", "systemd", "x.service", c.at.Add(-time.Hour))
	(&netContext{reading: r, hostNS: "4:1", ifaces: map[string]ifaceRate{}}).apply(&row)
	if r.status != netMeasured || r.sockets != 1 || !row.NetReady || row.NetRecvRate != 1000 {
		t.Fatalf("reading=%+v row=%+v", r, row)
	}
}
