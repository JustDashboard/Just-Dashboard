package procs

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/shirou/gopsutil/v4/common"
	"github.com/shirou/gopsutil/v4/process"
)

// Reuse a real PID so a lookup in the wrong tree still finds a process.
func TestReaderAndTableUseTheSameProcRoot(t *testing.T) {
	pid := os.Getpid()
	tree := func(name string) string {
		t.Helper()
		root := t.TempDir()
		writeProcFile(t, root, pid, "stat", fmt.Sprintf("%d (%s) S 1 1 1 0 -1 0 1 0 0 0 0 0 0 0 20 0 1 0 1000 1 2 3\n", pid, name))
		writeProcFile(t, root, pid, "cmdline", name+"\x00--serve\x00")
		writeCgroup(t, root, pid, "0::/system.slice/"+name+".service\n")
		for _, id := range []int{1, pid} {
			dir := filepath.Join(root, fmt.Sprint(id), "ns")
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			put(t, filepath.Join(dir, "net"))
		}
		if err := os.Mkdir(filepath.Join(root, fmt.Sprint(pid), "net"), 0o755); err != nil {
			t.Fatal(err)
		}
		writeProcFile(t, root, pid, "net/dev", "eth0: 123 0 0 0 0 0 0 0 456\n")
		if err := os.Symlink("/opt/"+name, filepath.Join(root, fmt.Sprint(pid), "exe")); err != nil {
			t.Fatal(err)
		}
		return root
	}
	t.Setenv("HOST_PROC", tree("from-env"))
	table := NewTable()
	table.net.read = (&fakeSockets{}).read
	now := time.Now()
	table.now = func() time.Time { return now }
	check := func(ctx context.Context, name string) {
		t.Helper()
		reader := newReader(ctx)
		row, ok := reader.row(int32(pid))
		if !ok || row.Name != name || row.Cmdline != name+" --serve" || row.ManagerName != name+".service" {
			t.Errorf("reader got %q, %q, %q for %s", row.Name, row.Cmdline, row.ManagerName, name)
		}
		if rx, tx, ok := reader.readNetDev(int32(pid)); !ok || rx != 123 || tx != 456 {
			t.Errorf("interface counters for %s = %d, %d, %v", name, rx, tx, ok)
		}
		rows, err := table.Snapshot(ctx)
		if err != nil || len(rows) != 1 || rows[0].Name != name || rows[0].NetNamespace != "separate" || rows[0].CPUReady {
			t.Errorf("snapshot for %s = %+v, %v", name, rows, err)
		}
		now = now.Add(2 * time.Second)
		detail, err := table.Detail(ctx, int32(pid))
		if err != nil || detail.Name != name || detail.Exe != "/opt/"+name || detail.NetNamespace != "separate" || len(detail.History) != 1 {
			t.Errorf("detail for %s = %+v, %v", name, detail, err)
		}
	}
	check(t.Context(), "from-env")
	ctx := context.WithValue(t.Context(), common.EnvKey, common.EnvMap{common.HostProcEnvKey: tree("from-context")})
	check(ctx, "from-context")
}

// libraryRow is the row as gopsutil answers it, a field at a time.
func libraryRow(ctx context.Context, t *testing.T, pid int32) Process {
	t.Helper()
	p, err := process.NewProcessWithContext(ctx, pid)
	if err != nil {
		t.Fatal(err)
	}
	row := Process{PID: pid}
	row.Name, _ = p.NameWithContext(ctx)
	row.PPID, _ = p.PpidWithContext(ctx)
	row.Username, _ = p.UsernameWithContext(ctx)
	row.Cmdline, _ = p.CmdlineWithContext(ctx)
	status, _ := p.StatusWithContext(ctx)
	row.Status = strings.Join(status, ",")
	row.Threads, _ = p.NumThreadsWithContext(ctx)
	raw, _ := p.NiceWithContext(ctx)
	row.Nice = 20 - raw
	if at, err := p.CreateTimeWithContext(ctx); err == nil {
		row.CreateTime = time.UnixMilli(at).UTC()
	}
	if m, err := p.MemoryInfoExWithContext(ctx); err == nil {
		row.RSS, row.VMS, row.Shared, row.MemoryReady = m.RSS, m.VMS, m.Shared, true
	}
	return row
}

// Only compare mutable fields on children we control. PID 1 can wake or
// change its thread count between the two reads.
func TestAReadersRowIsWhatTheLibrarySays(t *testing.T) {
	sleep, err := exec.LookPath("sleep")
	if err != nil {
		t.Skip(err)
	}
	start := func(name string, args ...string) *exec.Cmd {
		path := filepath.Join(t.TempDir(), name)
		if err := os.Symlink(sleep, path); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(path, args...)
		// A coreutils in one binary answers by its own name only.
		if err := cmd.Start(); err != nil {
			t.Skip(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _, _ = cmd.Process.Wait() })
		return cmd
	}
	long := start("sleep", "60")
	stopped := start("sleep", "61")
	if err := stopped.Process.Signal(syscall.SIGSTOP); err != nil {
		t.Fatal(err)
	}
	named := exec.Command(sleep, "62")
	named.Args[0] = "/opt/a name of (more) than fifteen letters"
	if err := named.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = named.Process.Kill(); _, _ = named.Process.Wait() })
	zombie := exec.Command("true")
	if err := zombie.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = zombie.Wait() })
	pid := func(c *exec.Cmd) int32 { return int32(c.Process.Pid) }
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		a, _ := newReader(t.Context()).row(pid(stopped))
		b, _ := newReader(t.Context()).row(pid(zombie))
		c, _ := newReader(t.Context()).row(pid(long))
		if a.Status == process.Stop && b.Status == process.Zombie && c.Status == process.Sleep {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	for what, pid := range map[string]int32{
		"asleep": pid(long), "stopped": pid(stopped), "renamed": pid(named), "a zombie": pid(zombie),
	} {
		want := libraryRow(t.Context(), t, pid)
		got, ok := newReader(t.Context()).row(pid)
		if !ok {
			t.Errorf("%s: not read", what)
			continue
		}
		for _, field := range []struct {
			name      string
			got, want any
		}{
			{"name", got.Name, want.Name}, {"parent", got.PPID, want.PPID}, {"user", got.Username, want.Username},
			{"command", got.Cmdline, want.Cmdline}, {"status", got.Status, want.Status}, {"threads", got.Threads, want.Threads},
			{"nice", got.Nice, want.Nice}, {"started", got.CreateTime, want.CreateTime}, {"memory read", got.MemoryReady, want.MemoryReady},
		} {
			if field.got != field.want {
				t.Errorf("%s, %s: %v, the library says %v", what, field.name, field.got, field.want)
			}
		}
		if got.RSS != want.RSS || got.VMS != want.VMS || got.Shared != want.Shared {
			t.Errorf("%s, memory: %d %d %d, the library says %d %d %d", what, got.RSS, got.VMS, got.Shared, want.RSS, want.VMS, want.Shared)
		}
	}
	if _, ok := newReader(t.Context()).row(pid(long) + 1<<22); ok {
		t.Error("a process that is not there was read")
	}
}

func TestReaderReadsWhatAProcessSaysOfItself(t *testing.T) {
	root := t.TempDir()
	writeProcFile(t, root, 41, "stat", "41 (post) gres: (w) D 7 41 41 0 -1 4194560 1 0 0 0 250 150 9 9 20 -5 3 0 1000 1 2 3\n")
	writeProcFile(t, root, 41, "status", "Name:\tpost) gres: (w\nUid:\t4242424\t0\t0\t0\nVmSize:\t    2048 kB\nVmRSS:\t    1024 kB\nRssAnon:\t     512 kB\nRssFile:\t     500 kB\nRssShmem:\t      12 kB\nVmSwap:\t       8 kB\n")
	writeProcFile(t, root, 41, "cmdline", "postgres:\x00writer\x00\x00")
	writeProcFile(t, root, 41, "io", "rchar: 11\nwchar: 22\nsyscr: 1\nsyscw: 2\nread_bytes: 33\nwrite_bytes: 44\ncancelled_write_bytes: 0\n")
	writeCgroup(t, root, 41, "0::/system.slice/postgresql.service\n")
	r := &reader{root: root, boot: 100, total: 1 << 20, users: map[string]string{"4242424": "postgres"}, buf: make([]byte, 7)}
	row, ok := r.row(41)
	if !ok {
		t.Fatal("not read")
	}
	if row.Name != "post) gres: (w" || row.PPID != 7 || row.Status != process.Blocked || row.State != "blocked" || row.Nice != -5 || row.Threads != 3 {
		t.Errorf("%+v", row)
	}
	if row.cpuSeconds != 4 || !row.CreateTime.Equal(time.Unix(110, 0)) || row.Username != "postgres" || row.Cmdline != "postgres: writer" {
		t.Errorf("%+v", row)
	}
	if row.VMS != 2<<20 || row.RSS != 1<<20 || row.Shared != 512<<10 || row.Swap != 8<<10 || row.MemPercent != 100 || !row.MemoryReady {
		t.Errorf("memory: %+v", row)
	}
	if row.IORead != 11 || row.IOWrite != 22 || !row.ioCounterReady || row.Manager != "systemd" || row.ManagerName != "postgresql.service" {
		t.Errorf("%+v", row)
	}
	// Its own name for a user that has none, and an io file that is closed to
	// this account.
	writeProcFile(t, root, 42, "stat", "42 (x) R 1 42 42 0 -1 0 1 0 0 0 0 0 0 0 20 0 1 0 0 1 2 3\n")
	if row, ok := r.row(42); !ok || row.ioCounterReady || row.MemoryReady || row.Username != "" {
		t.Errorf("%+v", row)
	}
	writeProcFile(t, root, 43, "stat", "43 (cut")
	if _, ok := r.row(43); ok {
		t.Error("half a stat line was read as a process")
	}
}

func TestSnapshotHoldsThisProcess(t *testing.T) {
	rows, err := NewTable().Snapshot(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(rows, func(p Process) bool { return p.PID == int32(os.Getpid()) })
	if i < 0 || rows[i].RSS == 0 || rows[i].Username == "" || !rows[i].cpuCounterReady {
		t.Fatalf("this process among %d rows: %d", len(rows), i)
	}
}

func BenchmarkSnapshotRows(b *testing.B) {
	pids, err := process.PidsWithContext(b.Context())
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	for b.Loop() {
		r := newReader(b.Context())
		for _, pid := range pids {
			r.row(pid)
		}
	}
}
