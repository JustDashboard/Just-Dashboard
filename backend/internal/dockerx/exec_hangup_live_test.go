package dockerx

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"
)

// TestLiveClosingAShellHangsUpOnlyWhatItStarted closes a real shell in a
// throwaway container and reads what is left running in it. Where this
// process shares the Engine's PID namespace (root on the host, or a container
// run with --pid=host as docker-compose.yml runs the dashboard), the shell,
// its foreground program and its background job end, and a nohup job and a
// setsid one keep running. Anywhere else everything keeps running, since a
// number the Engine reports would be another process here.
//
// Opt-in: JD_HANGUP_DOCKER_LIVE=1, with alpine:3.20 available locally.
// JD_HANGUP_CONTAINER names the throwaway container (Docker picks a name
// otherwise); it is removed at the end either way.
func TestLiveClosingAShellHangsUpOnlyWhatItStarted(t *testing.T) {
	if os.Getenv("JD_HANGUP_DOCKER_LIVE") != "1" {
		t.Skip("set JD_HANGUP_DOCKER_LIVE=1; requires locally available alpine:3.20")
	}
	host := os.Getenv("DOCKER_HOST")
	if host == "" {
		host = "unix:///var/run/docker.sock"
	}
	c := New(host)
	cli, err := c.api(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	created, err := cli.ContainerCreate(ctx, &container.Config{Image: "alpine:3.20", Cmd: []string{"sleep", "600"}, NetworkDisabled: true, Labels: map[string]string{"jd.test": "exec-hangup"}},
		&container.HostConfig{}, nil, nil, os.Getenv("JD_HANGUP_CONTAINER"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanup, stop := context.WithTimeout(context.Background(), 20*time.Second)
		defer stop()
		if err := cli.ContainerRemove(cleanup, created.ID, container.RemoveOptions{Force: true}); err != nil {
			t.Error(err)
		}
	})
	if err := cli.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
		t.Fatal(err)
	}

	shares := engineInThisPIDNamespace(ctx, cli.DaemonHost())
	t.Logf("the Engine shares this process's PID namespace: %v", shares)

	sess, err := c.Exec(ctx, created.ID, []string{"sh"}, "", 24, 80)
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		buf := make([]byte, 4096)
		for {
			if _, err := sess.Conn.Read(buf); err != nil {
				return
			}
		}
	}()
	if _, err := sess.Conn.Write([]byte("sleep 7771 &\nnohup sleep 7772 >/dev/null 2>&1 &\nsetsid sleep 7773 &\nsleep 7774\n")); err != nil {
		t.Fatal(err)
	}
	running := func() string {
		_, out, _ := c.ExecCheck(ctx, created.ID, []string{"ps", "-o", "args"}, 10*time.Second)
		var left []string
		for _, line := range strings.Split(string(out), "\n") {
			if strings.HasPrefix(strings.TrimSpace(line), "sleep 777") {
				left = append(left, strings.TrimPrefix(strings.TrimSpace(line), "sleep "))
			}
		}
		sort.Strings(left)
		return strings.Join(left, " ")
	}
	waitFor := func(want string) string {
		deadline := time.Now().Add(10 * time.Second)
		got := running()
		for got != want && time.Now().Before(deadline) {
			time.Sleep(100 * time.Millisecond)
			got = running()
		}
		return got
	}
	if got := waitFor("7771 7772 7773 7774"); got != "7771 7772 7773 7774" {
		t.Fatalf("the shell's jobs did not all start: %q", got)
	}
	if err := sess.Close(); err != nil {
		t.Fatal(err)
	}

	want := "7771 7772 7773 7774"
	if shares {
		want = "7772 7773"
	}
	if got := waitFor(want); got != want {
		t.Fatalf("after the shell closed %q is running, want %q", got, want)
	}
	// Give a signal sent late the time to land before the answer stands.
	time.Sleep(time.Second)
	if got := running(); got != want {
		t.Fatalf("a second after the shell closed %q is running, want %q", got, want)
	}
	insp, err := cli.ContainerExecInspect(ctx, sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	if insp.Running == shares {
		t.Fatalf("the shell is running=%v, want %v", insp.Running, !shares)
	}
}

// TestLiveAProxiedEngineHangsUpNothingElse is the case the socket's peer
// cannot tell apart: this process in a container without the host's PID
// namespace, reaching the host's Engine through a unix-socket proxy of its
// own, so the socket's other end is in this namespace while the Engine is
// not. A shell is opened into this very container, and a decoy that leads a
// session of its own is given the shell's host PID as its number here (with
// ns_last_pid). The decoy passes the namespace, session, cgroup and re-read
// checks; it did not begin while the shell was being opened, so it keeps
// running.
//
// Opt-in: JD_HANGUP_PROXY_LIVE=1, run in a privileged container whose cgroup
// paths name its id (cgroup v1, or --cgroupns=host) without --pid=host, with
// the host's socket at /var/run/host-docker.sock:
//
//	docker run --rm --privileged --cgroupns=host \
//	  -v /var/run/docker.sock:/var/run/host-docker.sock \
//	  -v "$PWD/dockerx.test:/dockerx.test:ro" -e JD_HANGUP_PROXY_LIVE=1 \
//	  alpine:3.20 /dockerx.test -test.run TestLiveAProxiedEngineHangsUpNothingElse -test.v
func TestLiveAProxiedEngineHangsUpNothingElse(t *testing.T) {
	if os.Getenv("JD_HANGUP_PROXY_LIVE") != "1" {
		t.Skip("set JD_HANGUP_PROXY_LIVE=1 inside the container described above")
	}
	proxy := filepath.Join(t.TempDir(), "engine.sock")
	listener, err := net.Listen("unix", proxy)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			in, err := listener.Accept()
			if err != nil {
				return
			}
			out, err := net.Dial("unix", "/var/run/host-docker.sock")
			if err != nil {
				in.Close()
				continue
			}
			go func() { _, _ = io.Copy(out, in); out.Close() }()
			go func() { _, _ = io.Copy(in, out); in.Close() }()
		}
	}()

	c := New("unix://" + proxy)
	cli, err := c.api(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	if !engineInThisPIDNamespace(ctx, cli.DaemonHost()) {
		t.Fatal("the proxy in this namespace was not taken for the Engine: nothing here to prove")
	}
	hostname, err := os.Hostname()
	if err != nil {
		t.Fatal(err)
	}
	self, err := cli.ContainerInspect(ctx, hostname)
	if err != nil {
		t.Fatal(err)
	}
	cgroup, _ := os.ReadFile("/proc/self/cgroup")
	if !strings.Contains(string(cgroup), self.ID) {
		t.Skipf("this container's cgroup path does not name it (%q): run it with --cgroupns=host", strings.TrimSpace(string(cgroup)))
	}

	// The decoy is forked by a shell straight after it sets the number, so
	// that no thread of this process takes the number first; a try that
	// misses opens another shell and tries again.
	for try := 1; ; try++ {
		sess, err := c.Exec(ctx, self.ID, []string{"sh"}, "", 24, 80)
		if err != nil {
			t.Fatal(err)
		}
		go func() { _, _ = io.Copy(io.Discard, sess.Conn) }()
		insp, err := cli.ContainerExecInspect(ctx, sess.ID)
		if err != nil || insp.Pid <= 1 {
			t.Fatalf("the shell's PID: %d, %v", insp.Pid, err)
		}
		// A start is read in ticks of ten milliseconds: a decoy forked in the
		// tick the shell's opening ended in would be taken for the shell.
		time.Sleep(100 * time.Millisecond)
		place := fmt.Sprintf("echo %d > /proc/sys/kernel/ns_last_pid; setsid sleep 7781 & wait", insp.Pid-1)
		if err := exec.Command("sh", "-c", place).Start(); err != nil {
			t.Fatal(err)
		}
		decoy := func() bool {
			stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", insp.Pid))
			return err == nil && strings.Contains(string(stat), "(sleep)") && sessionOf("/proc", insp.Pid) == insp.Pid
		}
		deadline := time.Now().Add(2 * time.Second)
		for !decoy() && time.Now().Before(deadline) {
			time.Sleep(20 * time.Millisecond)
		}
		if !decoy() {
			_ = sess.Close()
			if try == 5 {
				t.Skip("no decoy could be given a shell's number")
			}
			continue
		}
		if err := sess.Close(); err != nil {
			t.Fatal(err)
		}
		for range 20 {
			time.Sleep(100 * time.Millisecond)
			if !decoy() {
				t.Fatalf("closing the shell ended the decoy holding its number %d", insp.Pid)
			}
		}
		t.Logf("the decoy at %d, a session leader in this container, is still running", insp.Pid)
		return
	}
}
