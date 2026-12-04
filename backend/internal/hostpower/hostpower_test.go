package hostpower

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// fakeCommands answers each argv with the exit status ok gives it, and
// records what was asked. Nothing reaches a real host.
type fakeCommands struct {
	asked [][]string
	ok    func(argv []string) bool
}

func (f *fakeCommands) command(ctx context.Context, name string, args ...string) *exec.Cmd {
	argv := append([]string{name}, args...)
	f.asked = append(f.asked, argv)
	if f.ok(argv) {
		return exec.CommandContext(ctx, "true")
	}
	return exec.CommandContext(ctx, "sh", "-c", "echo 'Failed to reboot: Access denied' >&2; exit 1")
}

func TestSupportedNeedsSystemdAsTheHostsInit(t *testing.T) {
	yes := &fakeCommands{ok: func([]string) bool { return true }}
	if err := (Host{Command: yes.command}).Supported(t.Context()); err != nil {
		t.Fatalf("systemd host: %v", err)
	}
	want := [][]string{{"test", "-d", "/run/systemd/system"}, {"systemctl", "--version"}}
	if !reflect.DeepEqual(yes.asked, want) {
		t.Fatalf("asked %v", yes.asked)
	}

	noSystemd := &fakeCommands{ok: func(argv []string) bool { return argv[0] != "test" }}
	if err := (Host{Command: noSystemd.command}).Supported(t.Context()); !errors.Is(err, ErrNotSupported) {
		t.Fatalf("no systemd = %v", err)
	}
	noSystemctl := &fakeCommands{ok: func(argv []string) bool { return argv[0] != "systemctl" }}
	if err := (Host{Command: noSystemctl.command}).Supported(t.Context()); !errors.Is(err, ErrNotSupported) {
		t.Fatalf("no systemctl = %v", err)
	}
}

func TestRebootAsksSystemdWithAnArgvAndSaysWhyItFailed(t *testing.T) {
	ok := &fakeCommands{ok: func([]string) bool { return true }}
	if err := (Host{Command: ok.command}).Reboot(t.Context()); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(ok.asked, [][]string{{"systemctl", "reboot"}}) {
		t.Fatalf("asked %v", ok.asked)
	}
	refused := &fakeCommands{ok: func([]string) bool { return false }}
	err := (Host{Command: refused.command}).Reboot(t.Context())
	if err == nil || !strings.Contains(err.Error(), "Access denied") {
		t.Fatalf("refused = %v", err)
	}
}

func TestBootTimeIsTheKernelsBtime(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "stat")
	if err := os.WriteFile(path, []byte("cpu  1 2 3 4\nintr 5\nbtime 1764850000\nprocesses 9\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := (Host{Stat: path}).BootTime()
	if err != nil || !got.Equal(time.Unix(1764850000, 0)) {
		t.Fatalf("boot time = %v %v", got, err)
	}
	for _, bad := range []string{"cpu 1\n", "btime soon\n", "btime 0\n"} {
		if _, err := parseBootTime([]byte(bad)); err == nil {
			t.Errorf("%q read as a boot time", bad)
		}
	}
	if _, err := (Host{Stat: filepath.Join(dir, "none")}).BootTime(); err == nil {
		t.Fatal("a missing file read as a boot time")
	}
}

func TestTheRealBootTimeReads(t *testing.T) {
	got, err := New().BootTime()
	if err != nil {
		t.Skip("no /proc/stat here:", err)
	}
	if got.After(time.Now()) || got.Before(time.Unix(1, 0)) {
		t.Fatalf("boot time %v", got)
	}
}
