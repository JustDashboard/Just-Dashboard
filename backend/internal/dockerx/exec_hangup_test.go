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

// fakeProcess is one process of a fake process table.
type fakeProcess struct{ cgroup, stat string }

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
		if err := os.WriteFile(filepath.Join(dir, "stat"), []byte(p.stat+"\n"), 0o644); err != nil {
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
}

func newHangUpHarness(t *testing.T) *hangUpHarness {
	h := &hangUpHarness{t: t, proc: t.TempDir(), execs: map[string][]string{}, calls: map[string]int{}, opened: map[int]int{}, shares: true}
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
	if err := (&ExecSession{ID: id, Conn: conn, client: h.client}).Close(); err != nil {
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

func shellTable() map[int]fakeProcess {
	owner := "0::/system.slice/docker-" + ownerID + ".scope\n"
	other := "0::/system.slice/docker-" + otherID + ".scope\n"
	return map[int]fakeProcess{
		4242: {owner, "4242 (bash) S 4200 4242 4242 34816 4250 4194560 0 0"},
		4250: {owner, "4250 (sleep) S 4242 4250 4242 34816 4250 4194304 0 0"},
		4251: {owner, "4251 (my job) x) S 4242 4251 4242 34816 4250 4194304 0 0"},
		4260: {owner, "4260 (daemon) S 1 4260 4260 0 -1 4194368 0 0"},
		4270: {other, "4270 (sleep) S 4200 4270 4242 0 -1 4194304 0 0"},
		4280: {owner, "4280 (sh) S 4200 4280 4242 34816 4280 4194560 0 0"},
		4343: {other, "4343 (sh) S 4300 4343 4343 34817 4343 4194560 0 0"},
		4444: {"0::/user.slice/user-1000.slice/session-1.scope\n", "4444 (bash) S 1 4444 4444 34818 4444 4194560 0 0"},
		// Leads no session of its own though the Engine names it.
		4500: {owner, "4500 (sh) S 4200 4500 4499 34816 4500 4194560 0 0"},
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

// A member is judged again once it is held: one whose number went to a
// process outside the session between the scan and the pidfd is left alone.
func TestAMemberIsJudgedOnceItIsHeld(t *testing.T) {
	h := newHangUpHarness(t)
	writeProcessTable(t, h.proc, shellTable())
	h.execs = map[string][]string{"live": {execAnswer("live", true, 4242, ownerID)}}
	h.onOpen = func(pid int) {
		if pid == 4251 {
			writeProcessTable(t, h.proc, map[int]fakeProcess{4251: {"0::/user.slice/user-1000.slice/session-2.scope\n", "4251 (vim) S 1 4251 4251 34819 4251 4194560 0 0"}})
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
