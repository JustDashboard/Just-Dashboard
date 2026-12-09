package dockerx

import (
	"context"
	"os"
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
	cli, err := c.api()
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
