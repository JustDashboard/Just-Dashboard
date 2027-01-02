package procs

import (
	"bytes"
	"cmp"
	"context"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/shirou/gopsutil/v4/common"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/process"
	"golang.org/x/sys/unix"
)

// reader reads rows of the process table, each of a process's files once.
//
// gopsutil answers one field at a time and opens the file it is in again for
// each: a row cost four reads of stat, two of status and, with every read of
// stat, one of the whole system's /proc/stat for the time the machine booted.
// On a server of eight hundred processes that was ten thousand files for one
// look at the table. What is the same for every row is read once per reader,
// so a reader is made for one look and not kept.
type reader struct {
	root  string
	boot  uint64
	total uint64
	users map[string]string
	buf   []byte
}

// Match gopsutil's PID enumeration and detail lookups. The same PID can
// name an unrelated process in the dashboard's own /proc.
func procRoot(ctx context.Context) string {
	env, _ := ctx.Value(common.EnvKey).(common.EnvMap)
	return cmp.Or(env[common.HostProcEnvKey], os.Getenv(string(common.HostProcEnvKey)), "/proc")
}

func newReader(ctx context.Context) *reader {
	boot, _ := host.BootTimeWithContext(ctx)
	return &reader{root: procRoot(ctx), boot: boot, total: hostMemoryTotal(ctx), users: map[string]string{}, buf: make([]byte, 16<<10)}
}

func (r *reader) pidDir(pid int32) string {
	return r.root + "/" + strconv.Itoa(int(pid))
}

// file reads one of a process's files into the reader's buffer, which the
// next read overwrites.
func (r *reader) file(pid int32, name string) ([]byte, error) {
	path := r.pidDir(pid) + "/" + name
	fd, err := openRetrying(path)
	if err != nil {
		return nil, &fs.PathError{Op: "open", Path: path, Err: err}
	}
	defer unix.Close(fd)
	n := 0
	for {
		if n == len(r.buf) {
			r.buf = append(r.buf, make([]byte, len(r.buf))...)
		}
		got, err := unix.Read(fd, r.buf[n:])
		if err == unix.EINTR {
			continue
		}
		if err != nil {
			return nil, &fs.PathError{Op: "read", Path: path, Err: err}
		}
		if got == 0 {
			return r.buf[:n], nil
		}
		n += got
	}
}

func openRetrying(path string) (int, error) {
	for {
		fd, err := unix.Open(path, unix.O_RDONLY|unix.O_CLOEXEC, 0)
		if err != unix.EINTR {
			return fd, err
		}
	}
}

// row reads everything a row of the table says about a process, except what
// the network readings add. ok is false for one that is gone.
func (r *reader) row(pid int32) (row Process, ok bool) {
	raw, err := r.file(pid, "stat")
	if err != nil {
		return row, false
	}
	stat, ok := parseStat(raw)
	if !ok {
		return row, false
	}
	row = Process{
		PID: pid, PPID: stat.ppid, Name: stat.comm, Status: statusWord(stat.state),
		Threads: stat.threads, Nice: stat.nice,
		cpuSeconds:      float64(stat.user)/clockTicks + float64(stat.system)/clockTicks,
		cpuCounterReady: true,
		CreateTime:      time.UnixMilli(int64(stat.started*1000/clockTicks + r.boot*1000)).UTC(),
	}
	row.State = processState(row.Status)
	if raw, err := r.file(pid, "status"); err == nil {
		r.status(raw, &row)
	}
	if raw, err := r.file(pid, "cmdline"); err == nil {
		args := bytes.FieldsFunc(raw, func(c rune) bool { return c == 0 })
		row.Cmdline = string(bytes.Join(args, []byte(" ")))
		// The kernel cuts a name to fifteen characters; the command it was
		// started as has the rest.
		if len(stat.comm) >= 15 && len(args) > 0 {
			if whole := filepath.Base(string(args[0])); strings.HasPrefix(whole, stat.comm) {
				row.Name = whole
			}
		}
	}
	if raw, err := r.file(pid, "io"); err == nil {
		row.ioCounterReady = true
		for line := range bytes.Lines(raw) {
			if value, ok := bytes.CutPrefix(line, []byte("rchar: ")); ok {
				row.IORead = number(value)
			} else if value, ok := bytes.CutPrefix(line, []byte("wchar: ")); ok {
				row.IOWrite = number(value)
			}
		}
	}
	cgroup, _ := r.file(pid, "cgroup")
	row.Manager, row.ManagerName = managerOf(string(cgroup), row.Cmdline, func() bool { return stat.flags&pfKthread != 0 })
	return row, true
}

// status takes the owner and the memory from /proc/<pid>/status. The memory
// is the counters statm prints, and like statm it is all zero, which is still
// a reading, for a kernel thread and for a process that has let go of its own.
func (r *reader) status(raw []byte, row *Process) {
	row.MemoryReady = true
	split := false
	for line := range bytes.Lines(raw) {
		key, value, _ := bytes.Cut(line, []byte(":"))
		switch string(key) {
		case "Uid":
			if fields := bytes.Fields(value); len(fields) > 0 {
				row.Username = r.user(string(fields[0]))
			}
		case "VmSize":
			row.VMS = number(value) * 1024
		case "VmRSS":
			row.RSS = number(value) * 1024
		case "RssFile", "RssShmem":
			split = true
			row.Shared += number(value) * 1024
		case "VmSwap":
			row.Swap = number(value) * 1024
		}
	}
	if row.RSS > 0 && !split {
		// Before Linux 4.5 only statm says what is shared.
		if raw, err := r.file(row.PID, "statm"); err == nil {
			if fields := bytes.Fields(raw); len(fields) > 2 {
				row.Shared = number(fields[2]) * uint64(unix.Getpagesize())
			}
		}
	}
	if r.total > 0 {
		row.MemPercent = round2(float64(row.RSS) / float64(r.total) * 100)
	}
}

// user names an account, "" for a number no account has.
func (r *reader) user(uid string) string {
	name, known := r.users[uid]
	if !known {
		if account, err := user.LookupId(uid); err == nil {
			name = account.Username
		}
		r.users[uid] = name
	}
	return name
}

type procStat struct {
	comm                  string
	state                 byte
	ppid, threads, nice   int32
	flags                 uint64
	user, system, started uint64
}

// parseStat reads /proc/<pid>/stat. The name in it is parenthesised and may
// itself hold spaces and parentheses, so the fields are counted from the last
// closing one.
func parseStat(raw []byte) (procStat, bool) {
	open, end := bytes.IndexByte(raw, '('), bytes.LastIndexByte(raw, ')')
	if open < 0 || end < open {
		return procStat{}, false
	}
	// fields[0] is the third field of proc_pid_stat(5), the state.
	fields := bytes.Fields(raw[end+1:])
	if len(fields) < 20 {
		return procStat{}, false
	}
	signed := func(i int) int32 {
		n, _ := strconv.ParseInt(string(fields[i]), 10, 32)
		return int32(n)
	}
	return procStat{
		comm: string(raw[open+1 : end]), state: fields[0][0],
		ppid: signed(1), threads: signed(17), nice: signed(16),
		flags: number(fields[6]), user: number(fields[11]), system: number(fields[12]), started: number(fields[19]),
	}, true
}

// number reads the first number of a value, 0 when there is none.
func number(value []byte) uint64 {
	value = bytes.TrimLeft(value, " \t")
	var n uint64
	for _, c := range value {
		if c < '0' || c > '9' {
			break
		}
		n = n*10 + uint64(c-'0')
	}
	return n
}

// statusWord is the kernel's state letter as gopsutil words it, which is what
// a row has always said.
func statusWord(letter byte) string {
	switch letter {
	case 'D':
		return process.Blocked
	case 'I':
		return process.Idle
	case 'R':
		return process.Running
	case 'S':
		return process.Sleep
	case 'T', 't':
		return process.Stop
	case 'W':
		return process.Wait
	case 'Z':
		return process.Zombie
	}
	return process.UnknownState
}
