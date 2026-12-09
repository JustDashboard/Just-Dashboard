package dockerx

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"

	"github.com/docker/docker/client"
)

type closedConn struct{ closed bool }

func (c *closedConn) Read([]byte) (int, error)  { return 0, nil }
func (c *closedConn) Write([]byte) (int, error) { return 0, nil }
func (c *closedConn) Close() error              { c.closed = true; return nil }

// fakeProcess is one process of a fake process table. stat is its stat line
// up to the flags and fault counts; start, in boot clock ticks, is written
// after them where the kernel puts it.
type fakeProcess struct {
	cgroup, stat string
	start        uint64
}

func writeProcessTable(t *testing.T, root string, table map[int]fakeProcess) {
	t.Helper()
	for pid, p := range table {
		dir := filepath.Join(root, fmt.Sprint(pid))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "cgroup"), []byte(p.cgroup), 0o644); err != nil {
			t.Fatal(err)
		}
		stat := fmt.Sprintf("%s 0 0 0 0 0 0 20 0 1 0 %d 0 0", p.stat, p.start)
		if err := os.WriteFile(filepath.Join(dir, "stat"), []byte(stat+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// hangUpHarness stands a fake Engine, process table, pidfds and namespace
// answer behind ExecSession.Close, and records what was signalled.
type hangUpHarness struct {
	t         *testing.T
	proc      string
	client    *Client
	mu        sync.Mutex
	execs     map[string][]string // each exec's inspect answers, one per call
	calls     map[string]int
	signalled []int
	opened    map[int]int // pidfd -> pid
	shares    bool
	openErr   error
	onOpen    func(pid int)
	// from and by bound when the closed sessions' shells began.
	from, by uint64
}

func newHangUpHarness(t *testing.T) *hangUpHarness {
	h := &hangUpHarness{t: t, proc: t.TempDir(), execs: map[string][]string{}, calls: map[string]int{}, opened: map[int]int{}, shares: true, from: shellOpened, by: shellOpened + 5}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		h.mu.Lock()
		defer h.mu.Unlock()
		for id, answers := range h.execs {
			if strings.HasSuffix(r.URL.Path, "/exec/"+id+"/json") {
				n := min(h.calls[id], len(answers)-1)
				h.calls[id]++
				fmt.Fprint(w, answers[n])
				return
			}
		}
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprint(w, `{"message":"No such exec instance"}`)
	}))
	t.Cleanup(server.Close)
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { api.Close() })
	h.client = &Client{cli: api}

	root, open, signal, closeFD, shares := procRoot, pidfdOpen, pidfdSignal, pidfdClose, engineSharesPIDs
	t.Cleanup(func() {
		procRoot, pidfdOpen, pidfdSignal, pidfdClose, engineSharesPIDs = root, open, signal, closeFD, shares
	})
	procRoot = h.proc
	next := 100
	pidfdOpen = func(pid int) (int, error) {
		if h.openErr != nil {
			return -1, h.openErr
		}
		if _, err := os.Stat(filepath.Join(h.proc, fmt.Sprint(pid))); err != nil {
			return -1, syscall.ESRCH
		}
		if h.onOpen != nil {
			h.onOpen(pid)
		}
		next++
		h.opened[next] = pid
		return next, nil
	}
	pidfdSignal = func(fd int) error {
		pid, ok := h.opened[fd]
		if !ok {
			t.Fatalf("signal through fd %d, which is not open", fd)
		}
		h.signalled = append(h.signalled, pid)
		return nil
	}
	pidfdClose = func(fd int) error {
		if _, ok := h.opened[fd]; !ok {
			t.Fatalf("close of fd %d, which is not open", fd)
		}
		delete(h.opened, fd)
		return nil
	}
	engineSharesPIDs = func(context.Context, string) bool { return h.shares }
	return h
}

// close closes the session id names and returns what was signalled.
func (h *hangUpHarness) close(id string) string {
	h.t.Helper()
	h.signalled = nil
	conn := &closedConn{}
	if err := (&ExecSession{ID: id, Conn: conn, client: h.client, startedFrom: h.from, startedBy: h.by}).Close(); err != nil {
		h.t.Fatal(err)
	}
	if !conn.closed {
		h.t.Fatalf("%s: the connection was left open", id)
	}
	if len(h.opened) != 0 {
		h.t.Fatalf("%s: pidfds left open: %v", id, h.opened)
	}
	return fmt.Sprint(h.signalled)
}

func execAnswer(id string, running bool, pid int, container string) string {
	return fmt.Sprintf(`{"ID":%q,"Running":%v,"Pid":%d,"ContainerID":%q}`, id, running, pid, container)
}

var (
	ownerID = strings.Repeat("a", 64)
	otherID = strings.Repeat("b", 64)
)

// shellOpened is when the harness's sessions were opened, in boot clock
// ticks; the shell 4242 began two ticks later.
const shellOpened = 500_000

func shellTable() map[int]fakeProcess {
	owner := "0::/system.slice/docker-" + ownerID + ".scope\n"
	other := "0::/system.slice/docker-" + otherID + ".scope\n"
	return map[int]fakeProcess{
		4242: {owner, "4242 (bash) S 4200 4242 4242 34816 4250 4194560 0 0", shellOpened + 2},
		4250: {owner, "4250 (sleep) S 4242 4250 4242 34816 4250 4194304 0 0", shellOpened + 2},
		4251: {owner, "4251 (my job) x) S 4242 4251 4242 34816 4250 4194304 0 0", shellOpened + 2},
		4260: {owner, "4260 (daemon) S 1 4260 4260 0 -1 4194368 0 0", shellOpened + 2},
		4270: {other, "4270 (sleep) S 4200 4270 4242 0 -1 4194304 0 0", shellOpened + 2},
		4280: {owner, "4280 (sh) S 4200 4280 4242 34816 4280 4194560 0 0", shellOpened + 2},
		4343: {other, "4343 (sh) S 4300 4343 4343 34817 4343 4194560 0 0", shellOpened + 2},
		4444: {"0::/user.slice/user-1000.slice/session-1.scope\n", "4444 (bash) S 1 4444 4444 34818 4444 4194560 0 0", shellOpened + 2},
		// Leads no session of its own though the Engine names it.
		4500: {owner, "4500 (sh) S 4200 4500 4499 34816 4500 4194560 0 0", shellOpened + 2},
	}
}

// Closing the page's shell hangs up its terminal session, as closing a
// terminal window does: the shell and the jobs it started, and only processes
// the cgroup says are the container's. A process that left the session with
// setsid is not the shell's to end.
func TestClosingAShellHangsUpItsSession(t *testing.T) {
	h := newHangUpHarness(t)
	writeProcessTable(t, h.proc, shellTable())
	h.execs = map[string][]string{
		"live":     {execAnswer("live", true, 4242, ownerID)},
		"exited":   {execAnswer("exited", false, 4242, ownerID)},
		"elsewhen": {execAnswer("elsewhen", true, 4444, ownerID)},
		"misnamed": {execAnswer("misnamed", true, 4343, ownerID)},
		"gone":     {execAnswer("gone", true, 4545, ownerID)},
		"follower": {execAnswer("follower", true, 4500, ownerID)},
		"shortid":  {execAnswer("shortid", true, 4242, ownerID[:12])},
	}
	for id, want := range map[string]string{
		"live": "[4250 4251 4280 4242]", "exited": "[]", "elsewhen": "[]", "misnamed": "[]",
		"gone": "[]", "follower": "[]", "shortid": "[]", "unknown": "[]",
	} {
		if got := h.close(id); got != want {
			t.Errorf("%s: signalled %s, want %s", id, got, want)
		}
	}
}

// Every cgroup driver and version spells the container's id into the path:
// cgroup v1's per-controller lines, v2's systemd scope and its cgroupfs
// directory, and either seen from inside a cgroup namespace of its own, which
// prints the path relative to that namespace's root.
func TestAShellIsHungUpWhateverItsCgroupIsCalled(t *testing.T) {
	for name, cgroup := range map[string]string{
		"v1 cgroupfs":         "12:pids:/docker/" + ownerID + "\n11:memory:/docker/" + ownerID + "\n0::/system.slice/containerd.service\n",
		"v1 systemd":          "4:cpu,cpuacct:/system.slice/docker-" + ownerID + ".scope\n1:name=systemd:/system.slice/docker-" + ownerID + ".scope\n",
		"v2 systemd":          "0::/system.slice/docker-" + ownerID + ".scope\n",
		"v2 cgroupfs":         "0::/docker/" + ownerID + "\n",
		"v2 from a namespace": "0::/../docker-" + ownerID + ".scope\n",
		"rootless, delegated": "0::/user.slice/user-1000.slice/user@1000.service/docker.service/docker-" + ownerID + ".scope\n",
	} {
		h := newHangUpHarness(t)
		writeProcessTable(t, h.proc, map[int]fakeProcess{
			4242: {cgroup, "4242 (bash) S 4200 4242 4242 34816 4242 4194560 0 0", shellOpened + 2},
		})
		h.execs = map[string][]string{"live": {execAnswer("live", true, 4242, ownerID)}}
		if got := h.close("live"); got != "[4242]" {
			t.Errorf("%s: signalled %s, want the shell", name, got)
		}
	}
	// Rootless without delegation keeps every container in the daemon's own
	// cgroup, which names none of them: nothing is certain, nothing is sent.
	h := newHangUpHarness(t)
	writeProcessTable(t, h.proc, map[int]fakeProcess{
		4242: {"0::/user.slice/user-1000.slice/user@1000.service/app.slice/docker.service\n", "4242 (bash) S 4200 4242 4242 34816 4242 4194560 0 0", shellOpened + 2},
	})
	h.execs = map[string][]string{"live": {execAnswer("live", true, 4242, ownerID)}}
	if got := h.close("live"); got != "[]" {
		t.Errorf("a cgroup that names no container: signalled %s", got)
	}
}

// A PID the Engine reports names the same process here only when this
// process shares the Engine's PID namespace. Without that, or without a
// pidfd to hold a process by, nothing is signalled, however well the process
// table seems to match.
func TestAShellIsNotHungUpWithoutCertainty(t *testing.T) {
	h := newHangUpHarness(t)
	writeProcessTable(t, h.proc, shellTable())
	h.execs = map[string][]string{"live": {execAnswer("live", true, 4242, ownerID)}}

	h.shares = false
	if got := h.close("live"); got != "[]" {
		t.Errorf("an Engine in another PID namespace: signalled %s", got)
	}
	h.shares, h.openErr = true, syscall.ENOSYS
	if got := h.close("live"); got != "[]" {
		t.Errorf("a kernel without pidfds: signalled %s", got)
	}
	h.openErr = nil

	// The exec ended, or was given another number, between the two reads:
	// the held process may not be the exec's.
	h.execs = map[string][]string{
		"ended":      {execAnswer("ended", true, 4242, ownerID), execAnswer("ended", false, 4242, ownerID)},
		"renumbered": {execAnswer("renumbered", true, 4242, ownerID), execAnswer("renumbered", true, 4280, ownerID)},
		"steady":     {execAnswer("steady", true, 4242, ownerID)},
	}
	h.calls = map[string]int{}
	for id, want := range map[string]string{"ended": "[]", "renumbered": "[]", "steady": "[4250 4251 4280 4242]"} {
		if got := h.close(id); got != want {
			t.Errorf("%s: signalled %s, want %s", id, got, want)
		}
	}
}

// The socket's other end can be a proxy in this namespace in front of an
// Engine in another, and then the exec's number is another process here. One
// in the same container that leads a session of its own passes every other
// check; it did not begin while the session was being opened, so nothing is
// signalled. Nor is anything when the opening was never seen to end.
func TestAShellIsHungUpOnlyWhenItsProcessBeganAsItOpened(t *testing.T) {
	for _, tc := range []struct {
		name     string
		start    uint64
		from, by uint64
		want     string
	}{
		{"began as it opened", shellOpened + 2, shellOpened, shellOpened + 5, "[4250 4251 4280 4242]"},
		{"began on the first tick", shellOpened, shellOpened, shellOpened + 5, "[4250 4251 4280 4242]"},
		{"began on the last tick", shellOpened + 5, shellOpened, shellOpened + 5, "[4250 4251 4280 4242]"},
		{"began before it opened", shellOpened - 1, shellOpened, shellOpened + 5, "[]"},
		{"began after it opened", shellOpened + 6, shellOpened, shellOpened + 5, "[]"},
		{"opening never seen to end", shellOpened + 2, shellOpened, 0, "[]"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newHangUpHarness(t)
			table := shellTable()
			leader := table[4242]
			leader.start = tc.start
			table[4242] = leader
			writeProcessTable(t, h.proc, table)
			h.from, h.by = tc.from, tc.by
			h.execs = map[string][]string{"live": {execAnswer("live", true, 4242, ownerID)}}
			if got := h.close("live"); got != tc.want {
				t.Errorf("signalled %s, want %s", got, tc.want)
			}
		})
	}
}

// A process's start is the twentieth field after its command name, whatever
// the name holds; a short or unreadable line has none.
func TestProcessStartIsReadFromTheStatLine(t *testing.T) {
	root := t.TempDir()
	writeProcessTable(t, root, map[int]fakeProcess{
		7: {"0::/\n", "7 (a) b) c) S 1 7 7 0 -1 4194560 0 0", 123456},
	})
	if got, ok := processStart(root, 7); !ok || got != 123456 {
		t.Fatalf("processStart = %d, %v", got, ok)
	}
	short := filepath.Join(root, "8")
	if err := os.MkdirAll(short, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(short, "stat"), []byte("8 (sh) S 1 8 8 0 -1 0 0 0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, pid := range []int{8, 9} {
		if got, ok := processStart(root, pid); ok {
			t.Errorf("pid %d: processStart = %d, want none", pid, got)
		}
	}
}

// The opening ends with the first answer that names the exec's PID: the
// Engine starts the process after it answers the attach, so an answer before
// that names none, and no answer at all leaves the end unknown.
func TestAShellsOpeningEndsWhenTheEngineNamesItsProcess(t *testing.T) {
	h := newHangUpHarness(t)
	h.execs = map[string][]string{
		"starting": {execAnswer("starting", false, 0, ownerID), execAnswer("starting", true, 4242, ownerID)},
		"ended":    {execAnswer("ended", false, 4242, ownerID)},
	}
	ticks := bootTicks
	t.Cleanup(func() { bootTicks = ticks })
	bootTicks = func() uint64 { return shellOpened + 3 }
	for id, want := range map[string]uint64{"starting": shellOpened + 3, "ended": shellOpened + 3, "unknown": 0} {
		if got := execStartedBy(t.Context(), h.client.cli, id); got != want {
			t.Errorf("%s: started by %d, want %d", id, got, want)
		}
	}
	if h.calls["starting"] != 2 {
		t.Errorf("the starting exec was read %d times, want until it named its process", h.calls["starting"])
	}
}

// The boot clock and a process's start are on one scale: this test's own
// process began before now, and not before the clock's first tick.
func TestBootTicksCountAsAProcessStartDoes(t *testing.T) {
	now := bootTicks()
	start, ok := processStart("/proc", os.Getpid())
	if !ok || now == 0 {
		t.Skip("no /proc or boot clock here")
	}
	if start > now || start == 0 {
		t.Fatalf("this process began at tick %d, now is %d", start, now)
	}
}

// A member is judged again once it is held: one whose number went to a
// process outside the session between the scan and the pidfd is left alone.
func TestAMemberIsJudgedOnceItIsHeld(t *testing.T) {
	h := newHangUpHarness(t)
	writeProcessTable(t, h.proc, shellTable())
	h.execs = map[string][]string{"live": {execAnswer("live", true, 4242, ownerID)}}
	h.onOpen = func(pid int) {
		if pid == 4251 {
			writeProcessTable(t, h.proc, map[int]fakeProcess{4251: {"0::/user.slice/user-1000.slice/session-2.scope\n", "4251 (vim) S 1 4251 4251 34819 4251 4194560 0 0", shellOpened + 2}})
		}
	}
	if got := h.close("live"); got != "[4250 4280 4242]" {
		t.Errorf("signalled %s, want the session without the renumbered process", got)
	}
}

// The Engine is local only through a unix socket whose other end is in this
// process's PID namespace: here the test's own listener, which is.
func TestTheEnginesNamespaceIsReadFromItsSocket(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "engine.sock")
	listener, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			conn.Close()
		}
	}()
	ctx := context.Background()
	if !engineInThisPIDNamespace(ctx, "unix://"+sock) {
		t.Error("a socket served by this process was not read as this namespace's")
	}
	for _, host := range []string{"tcp://127.0.0.1:2375", "ssh://user@host", "npipe:////./pipe/docker_engine", "unix://", "unix://" + sock + ".missing", "::"} {
		if engineInThisPIDNamespace(ctx, host) {
			t.Errorf("%q was read as this namespace's", host)
		}
	}
}

func TestFullContainerID(t *testing.T) {
	for id, want := range map[string]bool{ownerID: true, ownerID[:12]: false, strings.Repeat("A", 64): false, strings.Repeat("g", 64): false, ownerID + "a": false} {
		if got := fullContainerID(id); got != want {
			t.Errorf("fullContainerID(%q) = %v", id, got)
		}
	}
}
