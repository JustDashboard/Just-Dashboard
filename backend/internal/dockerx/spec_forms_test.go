package dockerx

import (
	"strings"
	"testing"

	"github.com/docker/go-connections/nat"
)

// Unlimited swap beside a memory limit (--memory-swap -1) is kept by a
// replacement, said by the run line and the compose file, and kept when a
// database's memory is changed; with no memory limit it is nothing.
func TestUnlimitedSwapIsCarried(t *testing.T) {
	e := &stateEngine{running: true, present: true}
	spec, err := e.client(t).SpecOf(t.Context(), "web")
	if err != nil {
		t.Fatal(err)
	}
	if spec.Limits.MemoryMB != 64 || spec.Limits.MemorySwapMB != NoLimit {
		t.Fatalf("read back %+v", spec.Limits)
	}
	_, hc, _, _, err := spec.toEngine()
	if err != nil || hc.Memory != 64<<20 || hc.MemorySwap != -1 {
		t.Fatalf("engine %d/%d, %v", hc.Memory, hc.MemorySwap, err)
	}
	if run := spec.RunCommand(); !strings.Contains(run, "--memory-swap -1") {
		t.Fatalf("run:\n%s", run)
	}
	if compose := spec.ComposeService("web"); !strings.Contains(compose, "    memswap_limit: -1\n") {
		t.Fatalf("compose:\n%s", compose)
	}
	raised := spec.Limits
	raised.SetMemory(128)
	if raised.MemoryMB != 128 || raised.MemorySwapMB != NoLimit {
		t.Fatalf("raised %+v", raised)
	}
	lifted := spec.Limits
	lifted.SetMemory(0)
	if lifted.MemorySwapMB != 0 {
		t.Fatalf("lifted %+v", lifted)
	}
	alone := ContainerSpec{Image: "app:2", Limits: ResourceLimits{MemorySwapMB: NoLimit}}
	_, hc, _, _, _ = alone.toEngine()
	if hc.MemorySwap != 0 || strings.Contains(alone.RunCommand(), "memory-swap") || strings.Contains(alone.ComposeService("web"), "memswap") {
		t.Fatalf("swap with no memory limit: %d", hc.MemorySwap)
	}
}

// What the run line and the compose file say is what the CLI and compose
// read (Docker CLI 29, Compose 5.6): a working directory with " #" is not cut
// at a comment, a key YAML would read as a mapping is quoted, a memory
// mount's size is kept, and an entrypoint of several words is one program
// (--entrypoint does not split) with its other words before the command.
func TestTheRenderSaysWhatTheCLIAndComposeRead(t *testing.T) {
	spec := ContainerSpec{
		Name: "web", Image: "postgres:17", Command: []string{"postgres"},
		Entrypoint: []string{"tini", "--", "docker-entrypoint.sh"},
		WorkingDir: "/app #1",
		Env:        []EnvVar{{Name: "PGDATA", Value: "/data"}, {Name: "D#1", Value: "x"}},
		Labels:     []LabelSpec{{Name: "com.example.role", Value: "db"}, {Name: "a: b", Value: "c"}},
		Mounts:     []MountSpec{{Type: "tmpfs", Target: "/scratch", SizeMB: 8}},
	}
	compose := spec.ComposeService("web")
	for _, want := range []string{
		"    working_dir: \"/app #1\"\n", "      PGDATA: /data\n", "      \"D#1\": x\n",
		"      com.example.role: db\n", "      \"a: b\": c\n", "    tmpfs:\n      - \"/scratch:size=8m\"\n",
		"    entrypoint: [\"tini\", \"--\", \"docker-entrypoint.sh\"]\n",
	} {
		if !strings.Contains(compose, want) {
			t.Errorf("compose lacks %q:\n%s", want, compose)
		}
	}
	run := spec.RunCommand()
	if !strings.Contains(run, "  --entrypoint tini \\\n") || !strings.HasSuffix(run, "  postgres:17 -- docker-entrypoint.sh postgres") {
		t.Errorf("run:\n%s", run)
	}
}

// A port published on two addresses Docker picks a host port for is one
// line among what a replacement drops.
func TestAPortDockerPicksForTwiceIsSaidOnce(t *testing.T) {
	got := unpinnedPublications(nat.PortMap{
		"8080/tcp": {{HostIP: "127.0.0.1"}, {HostIP: "::1"}},
		"9000/tcp": {{HostIP: "127.0.0.1", HostPort: "9000"}},
	})
	if len(got) != 1 || got[0] != "publishing port 8080/tcp on a host port Docker picks" {
		t.Fatalf("dropped %q", got)
	}
}
