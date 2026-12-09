package dockerx

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/docker/docker/client"
)

type closedConn struct{ closed bool }

func (c *closedConn) Read([]byte) (int, error)  { return 0, nil }
func (c *closedConn) Write([]byte) (int, error) { return 0, nil }
func (c *closedConn) Close() error              { c.closed = true; return nil }

// Closing the page's shell hangs up its terminal session, as closing a
// terminal window does: the shell and the jobs it started, and only processes
// the cgroup says are the container's, since a PID from the Engine is the
// dashboard's to signal only when it shares the host's process table. A
// process that left the session with setsid is not the shell's to end.
func TestClosingAShellHangsUpItsSession(t *testing.T) {
	owner, other := strings.Repeat("a", 64), strings.Repeat("b", 64)
	proc := t.TempDir()
	for pid, p := range map[int]struct{ cgroup, stat string }{
		4242: {"0::/system.slice/docker-" + owner + ".scope\n", "4242 (bash) S 4200 4242 4242 34816 4250 4194560 0 0"},
		4250: {"0::/system.slice/docker-" + owner + ".scope\n", "4250 (sleep) S 4242 4250 4242 34816 4250 4194304 0 0"},
		4251: {"0::/system.slice/docker-" + owner + ".scope\n", "4251 (my job) x) S 4242 4251 4242 34816 4250 4194304 0 0"},
		4260: {"0::/system.slice/docker-" + owner + ".scope\n", "4260 (daemon) S 1 4260 4260 0 -1 4194368 0 0"},
		4270: {"0::/system.slice/docker-" + other + ".scope\n", "4270 (sleep) S 4200 4270 4242 0 -1 4194304 0 0"},
		4343: {"0::/system.slice/docker-" + other + ".scope\n", "4343 (sh) S 4300 4343 4343 34817 4343 4194560 0 0"},
		4444: {"0::/user.slice/user-1000.slice/session-1.scope\n", "4444 (bash) S 1 4444 4444 34818 4444 4194560 0 0"},
	} {
		dir := filepath.Join(proc, fmt.Sprint(pid))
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
	execs := map[string]string{
		"live":     `{"ID":"live","Running":true,"Pid":4242,"ContainerID":"` + owner + `"}`,
		"exited":   `{"ID":"exited","Running":false,"Pid":4242,"ContainerID":"` + owner + `"}`,
		"elsewhen": `{"ID":"elsewhen","Running":true,"Pid":4444,"ContainerID":"` + owner + `"}`,
		"misnamed": `{"ID":"misnamed","Running":true,"Pid":4343,"ContainerID":"` + owner + `"}`,
		"gone":     `{"ID":"gone","Running":true,"Pid":4545,"ContainerID":"` + owner + `"}`,
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		for id, body := range execs {
			if strings.HasSuffix(r.URL.Path, "/exec/"+id+"/json") {
				fmt.Fprint(w, body)
				return
			}
		}
		w.WriteHeader(404)
		fmt.Fprint(w, `{"message":"No such exec instance"}`)
	}))
	defer server.Close()
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	defer api.Close()
	c := &Client{cli: api}

	signalled := []int{}
	root, signal := procRoot, signalHangUp
	procRoot, signalHangUp = proc, func(pid int) error { signalled = append(signalled, pid); return nil }
	t.Cleanup(func() { procRoot, signalHangUp = root, signal })

	for id, want := range map[string]string{"live": "[4250 4251 4242]", "exited": "[]", "elsewhen": "[]", "misnamed": "[]", "gone": "[]", "unknown": "[]"} {
		signalled = signalled[:0]
		conn := &closedConn{}
		if err := (&ExecSession{ID: id, Conn: conn, client: c}).Close(); err != nil {
			t.Fatal(err)
		}
		if !conn.closed {
			t.Fatalf("%s: the connection was left open", id)
		}
		if got := fmt.Sprint(signalled); got != want {
			t.Errorf("%s: signalled %s, want %s", id, got, want)
		}
	}
}
