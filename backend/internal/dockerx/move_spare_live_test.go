package dockerx

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/errdefs"
)

// Run on a local Linux Docker engine with JD_MOVE_SPARE_DOCKER_LIVE=1.
// A small static executable is the entire filesystem. No pull, build network,
// host configuration, existing volume, or other container is needed.
func TestLiveMoveSpare(t *testing.T) {
	if os.Getenv("JD_MOVE_SPARE_DOCKER_LIVE") != "1" {
		t.Skip("set JD_MOVE_SPARE_DOCKER_LIVE=1 for a local, disposable Docker fixture")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	c := New("unix:///var/run/docker.sock")
	t.Cleanup(func() { c.Close() })
	cli, err := c.api(ctx)
	if err != nil {
		t.Fatal(err)
	}
	owner := strings.ToLower(rand.Text())
	prefix := "jd-spare-proof-" + owner
	tag := prefix + ":fixture"
	root := t.TempDir()
	archive := moveSpareProbeArchive(t, ctx, root)
	title := "org.opencontainers.image.title"
	t.Cleanup(func() {
		stop, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		found, err := cli.ImageInspect(stop, tag)
		if errdefs.IsNotFound(err) {
			return
		}
		if err != nil || found.Config == nil || found.Config.Labels[title] != prefix {
			t.Errorf("cannot verify ownership of fixture %s: %v", tag, err)
			return
		}
		if _, err := cli.ImageRemove(stop, tag, image.RemoveOptions{}); err != nil {
			t.Errorf("remove fixture %s: %v", tag, err)
		}
	})
	stream, err := cli.ImageImport(ctx, image.ImportSource{SourceName: "-", Source: archive}, tag, image.ImportOptions{Changes: []string{
		"LABEL " + title + "=" + prefix,
		fmt.Sprintf("USER %d:%d", os.Getuid(), os.Getgid()),
		`CMD ["/probe","run"]`,
		`HEALTHCHECK --interval=1s --timeout=2s --retries=2 CMD ["/probe","health"]`,
	}})
	if err != nil {
		t.Fatal(err)
	}
	result, err := io.ReadAll(io.LimitReader(stream, 16<<10))
	stream.Close()
	if err != nil {
		t.Fatal(err)
	}
	im, err := cli.ImageInspect(ctx, tag)
	if err != nil || im.Config == nil || im.Config.Labels[title] != prefix {
		t.Fatalf("import owned scratch image: %v, %s", err, result)
	}
	for _, mode := range []string{"check", "bad", "run"} {
		t.Run(mode, func(t *testing.T) {
			data := t.TempDir()
			if err := os.WriteFile(filepath.Join(data, "backup"), []byte("fixture"), 0600); err != nil {
				t.Fatal(err)
			}
			spec := moveSpareProbeSpec(prefix, owner, im.ID, data, mode)
			checker := mode == "check"
			// Even a refused post-create inspection can leave an unstarted
			// container. Only remove this run's labelled object, by ID.
			t.Cleanup(func() {
				stop, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				a, err := cli.ContainerInspect(stop, spec.Name)
				if errdefs.IsNotFound(err) {
					return
				}
				if err != nil || a.ContainerJSONBase == nil || a.Config == nil || a.Image != im.ID || a.Config.Labels["io.just-dashboard.restore-owner"] != owner {
					t.Errorf("cannot verify ownership of %s: %v", spec.Name, err)
					return
				}
				if err := cli.ContainerRemove(stop, a.ID, container.RemoveOptions{Force: true}); err != nil {
					t.Errorf("remove %s: %v", spec.Name, err)
				}
			})
			wait, cancel := context.WithTimeout(ctx, 30*time.Second)
			defer cancel()
			id, err := c.StartMoveSpare(wait, spec, checker)
			if err != nil {
				t.Fatal(err)
			}
			if checker {
				out, err := c.CompletedCommandOutput(wait, id)
				if err != nil || strings.TrimSpace(string(out)) != "checked" {
					t.Fatalf("read-only checker: %q, %v", out, err)
				}
				if _, err := os.Stat(filepath.Join(data, "forbidden")); !os.IsNotExist(err) {
					t.Fatalf("unexpected checker write: %v", err)
				}
				return
			}
			ready, healthErr := c.WaitMoveHealth(wait, id)
			a, err := cli.ContainerInspect(wait, id)
			if err != nil || a.ContainerJSONBase == nil || a.State == nil || !a.State.Running || a.State.Health == nil {
				t.Fatalf("spare did not stay up: %v, %v", healthErr, err)
			}
			if mode == "bad" {
				if healthErr == nil || !ready.IsZero() || a.State.Health.Status != "unhealthy" {
					t.Fatalf("accepted a running, unhealthy spare: %v, %s", healthErr, a.State.Health.Status)
				}
				return
			}
			if healthErr != nil || ready.IsZero() || a.State.Health.Status != "healthy" {
				t.Fatalf("healthy spare: %v, %s", healthErr, a.State.Health.Status)
			}
			if b, err := os.ReadFile(filepath.Join(data, "restored")); err != nil || string(b) != "fixture" {
				t.Fatalf("write to private copy: %q, %v", b, err)
			}
		})
	}
}

func moveSpareProbeSpec(prefix, owner, imageID, data, mode string) ContainerSpec {
	spec := ContainerSpec{
		Name: prefix + "-" + mode, Image: imageID, Command: []string{"/probe", mode},
		NetworkMode: "none", RestartPolicy: "no", CapDrop: []string{"ALL"}, NoNewPrivileges: true,
		Labels:  []LabelSpec{{Name: "io.just-dashboard.restore-check", Value: "977313"}, {Name: "io.just-dashboard.restore-owner", Value: owner}},
		Mounts:  []MountSpec{{Type: "bind", Source: data, Target: "/data"}},
		Limits:  ResourceLimits{MemoryMB: 512, MemorySwapMB: 512, CPUs: 1, PidsLimit: 128},
		Logging: LogConfig{Driver: "none"},
	}
	if mode == "check" {
		spec.Entrypoint = []string{"/probe"}
		spec.Command = []string{"check"}
		spec.ReadOnly = true
		spec.Health = &HealthSpec{Disable: true}
		spec.Logging = CappedLogging()
		spec.Mounts[0].Target = "/restore"
		spec.Mounts[0].ReadOnly = true
		spec.Env = []EnvVar{{Name: "JD_RESTORE_ROOT", Value: "/restore"}, {Name: "JD_RESTORE_SCHEMA_VERSION", Value: "1"}}
	}
	return spec
}

func moveSpareProbeArchive(t *testing.T, ctx context.Context, root string) *bytes.Reader {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, "probe.go"), []byte(moveSpareProbeSource), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, "go", "build", "-p", "2", "-trimpath", "-o", "probe", "probe.go")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "GO111MODULE=off", "GOWORK=off", "GOTOOLCHAIN=local", "CGO_ENABLED=0", "GOMAXPROCS=2")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build scratch probe: %v, %s", err, out)
	}
	probe, err := os.ReadFile(filepath.Join(root, "probe"))
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	if err := tw.WriteHeader(&tar.Header{Name: "probe", Mode: 0555, Size: int64(len(probe))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(probe); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(buf.Bytes())
}

const moveSpareProbeSource = `
package main

import (
	"fmt"
	"os"
	"time"
)

func require(ok bool) {
	if !ok {
		os.Exit(1)
	}
}

func main() {
	require(len(os.Args) == 2)
	if os.Args[1] == "health" {
		b, err := os.ReadFile("/data/restored")
		require(err == nil && string(b) == "fixture")
		return
	}
	if os.Args[1] == "check" {
		b, err := os.ReadFile("/restore/backup")
		require(err == nil && string(b) == "fixture")
		require(os.WriteFile("/restore/forbidden", b, 0600) != nil)
		fmt.Println("checked")
		return
	}
	b, err := os.ReadFile("/data/backup")
	require(err == nil && string(b) == "fixture")
	if os.Args[1] == "run" {
		require(os.WriteFile("/data/restored", b, 0600) == nil)
	}
	time.Sleep(60 * time.Second)
}
`
