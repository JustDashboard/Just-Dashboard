package dockerx

import (
	"context"
	"errors"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/docker/docker/client"
	"golang.org/x/sys/unix"
)

// Closing a container's shell hangs up its terminal session.
//
// Docker leaves an exec'd process running when its connection closes, and has
// no call to signal one, so a closed tab left its shell, and whatever was
// running in it, in the container for good (seen on Engine 29). Closing a
// terminal window sends SIGHUP to its session, and so does this: the shell,
// the program in the foreground and the jobs left in the background end,
// while a job started with nohup ignores the signal and one that called
// setsid is in a session of its own, and both keep running.
//
// The signal goes to processes on the host, named by numbers the Engine
// reports. Those numbers are the Engine's PID namespace's, and they name the
// same processes here only when this process shares it — as the dashboard
// does under docker-compose.yml's `pid: host`, or installed on the host
// itself. Anywhere else (a container without `pid: host`, a rootless Engine
// in a namespace of its own, an Engine reached over TCP or SSH, Docker in
// Docker) the same number is a different process, so nothing is signalled
// unless every check below holds, and any doubt leaves the shell running as
// Docker would:
//
//   - the Engine is reached through a local socket whose other end (the
//     daemon, or the init that opened the socket for it) is in this process's
//     PID namespace;
//   - the exec is running, and its process leads its own session and has a
//     cgroup that names the container's full id;
//   - that process began while this session was being opened: after the
//     request that created the exec and before the first answer that named
//     its PID. The socket's other end may be a proxy in this namespace in
//     front of an Engine in another one (socat, an SSH forward, a VM's
//     socket), and then the number is another process's here; one in the
//     same container, leading a session of its own, would pass every other
//     check, but not this one;
//   - each process is held by a pidfd before it is checked, and signalled
//     through it, so a number given to another process meanwhile is never
//     the one signalled; and the exec is read again once the leader is held,
//     to be sure the number is still its process's.
//
// A kernel without pidfds (before 5.3) leaves the shell running.

// procRoot and the pidfd calls are variables so a test can stand a process
// table and its signals behind them; engineSharesPIDs, so a test can say
// where the Engine is.
var (
	procRoot    = "/proc"
	pidfdOpen   = func(pid int) (int, error) { return unix.PidfdOpen(pid, 0) }
	pidfdSignal = func(fd int) error { return unix.PidfdSendSignal(fd, unix.SIGHUP, nil, 0) }
	pidfdClose  = unix.Close

	engineSharesPIDs = engineInThisPIDNamespace
)

// hangUp sends SIGHUP to the exec's terminal session, members first and its
// leader, the shell, last, when it can be sure which processes those are.
func (s *ExecSession) hangUp() {
	if s.client == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cli, err := s.client.api(ctx)
	if err != nil {
		return
	}
	insp, err := cli.ContainerExecInspect(ctx, s.ID)
	if err != nil || !insp.Running || insp.Pid <= 0 || !fullContainerID(insp.ContainerID) {
		return
	}
	if !engineSharesPIDs(ctx, cli.DaemonHost()) {
		return
	}
	leader, ok := holdSessionProcess(procRoot, insp.Pid, insp.Pid, insp.ContainerID)
	if !ok {
		return
	}
	defer pidfdClose(leader)
	// Read once the process is held: if the number went to another process
	// before the pidfd was opened, this judges that one, and if the held
	// process ends meanwhile, a signal through its pidfd reaches nothing.
	if !s.startedWhileOpening(procRoot, insp.Pid) {
		return
	}
	// A process is held now, and a number is not handed out again while its
	// process lives: if the exec still runs under the same number, the held
	// process is the exec's.
	again, err := cli.ContainerExecInspect(ctx, s.ID)
	if err != nil || !again.Running || again.Pid != insp.Pid || again.ContainerID != insp.ContainerID {
		return
	}
	for _, pid := range sessionMembers(procRoot, insp.Pid, insp.ContainerID) {
		if fd, ok := holdSessionProcess(procRoot, pid, insp.Pid, insp.ContainerID); ok {
			_ = pidfdSignal(fd)
			_ = pidfdClose(fd)
		}
	}
	_ = pidfdSignal(leader)
}

// startedWhileOpening says pid, in the process table under root, began
// within the session's opening (startedFrom … startedBy). Unknown bounds, or
// a start that cannot be read, say no.
func (s *ExecSession) startedWhileOpening(root string, pid int) bool {
	start, ok := processStart(root, pid)
	return ok && s.startedBy != 0 && start >= s.startedFrom && start <= s.startedBy
}

// userHZ is the unit /proc gives a process's start in: a hundred ticks a
// second on every architecture Go builds for Linux.
const userHZ = 100

// bootTicks is now on the clock /proc counts a process's start on (the boot
// clock, suspended time included), in its ticks; 0 when it cannot be read.
// A variable so a test can say when now is.
var bootTicks = func() uint64 {
	var ts unix.Timespec
	if err := unix.ClockGettime(unix.CLOCK_BOOTTIME, &ts); err != nil || ts.Nano() <= 0 {
		return 0
	}
	return uint64(ts.Nano()) / (1e9 / userHZ)
}

// execStartedBy waits for the Engine to name the exec's process and returns
// the boot clock then, a moment the process cannot have begun after. The
// Engine starts the process once it has answered the attach, so the first
// answer may not name it yet; one that does keeps naming it after it ends.
// 0 when no answer named it within two seconds.
func execStartedBy(ctx context.Context, cli *client.Client, id string) uint64 {
	deadline := time.Now().Add(2 * time.Second)
	for {
		insp, err := cli.ContainerExecInspect(ctx, id)
		if err != nil {
			return 0
		}
		if insp.Pid > 0 {
			return bootTicks()
		}
		if time.Now().After(deadline) {
			return 0
		}
		select {
		case <-ctx.Done():
			return 0
		case <-time.After(20 * time.Millisecond):
		}
	}
}

// processStart reads when a process began, in boot clock ticks, from its
// stat line: the twentieth field after the command name.
func processStart(root string, pid int) (uint64, bool) {
	stat, err := os.ReadFile(filepath.Join(root, strconv.Itoa(pid), "stat"))
	if err != nil {
		return 0, false
	}
	i := strings.LastIndexByte(string(stat), ')')
	if i < 0 {
		return 0, false
	}
	fields := strings.Fields(string(stat[i+1:]))
	if len(fields) < 20 {
		return 0, false
	}
	start, err := strconv.ParseUint(fields[19], 10, 64)
	return start, err == nil
}

// fullContainerID is a container's id as the Engine spells it in full: the
// form a cgroup path carries, and too long to turn up in one by chance.
func fullContainerID(id string) bool {
	if len(id) != 64 {
		return false
	}
	for _, r := range id {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') {
			return false
		}
	}
	return true
}

// engineInThisPIDNamespace reports whether the Engine at host numbers its
// processes as this process does. It asks the kernel who is at the other end
// of the Engine's socket (SO_PEERCRED): the daemon, or the init that opened
// the socket for it under socket activation. The kernel gives that PID in
// this process's own namespace, and 0 for a process it cannot see, so the
// answer is yes only when that process is visible and in the same PID
// namespace as this one. A TCP, SSH or named-pipe Engine is never local.
func engineInThisPIDNamespace(ctx context.Context, host string) bool {
	u, err := url.Parse(host)
	if err != nil || u.Scheme != "unix" || u.Path == "" {
		return false
	}
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "unix", u.Path)
	if err != nil {
		return false
	}
	defer conn.Close()
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return false
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return false
	}
	var cred *unix.Ucred
	credErr := errors.New("no peer")
	if err := raw.Control(func(fd uintptr) {
		cred, credErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	}); err != nil || credErr != nil || cred == nil || cred.Pid <= 0 {
		return false
	}
	ours, err := os.Stat(filepath.Join(procRoot, "self", "ns", "pid"))
	if err != nil {
		return false
	}
	theirs, err := os.Stat(filepath.Join(procRoot, strconv.Itoa(int(cred.Pid)), "ns", "pid"))
	return err == nil && os.SameFile(ours, theirs)
}

// holdSessionProcess opens a pidfd on pid and keeps it only if the process
// is in the session led by leader (the leader itself leads it) and in the
// container. The files are read after the pidfd is open: if pid was given to
// another process before it was opened, the files are that process's and
// judge it; if the held process ends while they are read, a signal through
// its pidfd reaches nothing. Either way no process is signalled that the
// checks did not pass.
func holdSessionProcess(root string, pid, leader int, containerID string) (int, bool) {
	fd, err := pidfdOpen(pid)
	if err != nil {
		return -1, false
	}
	if sessionOf(root, pid) != leader || !processInContainer(root, pid, containerID) {
		_ = pidfdClose(fd)
		return -1, false
	}
	return fd, true
}

// sessionMembers lists the processes, in the process table under root, of
// the session leader leads, other than leader, that are the container's. An
// exec with a terminal starts its process as a session leader, and a session
// id is its leader's PID, so a process in leader's session is one the shell
// started and that has not left with setsid. The kernel keeps a session's id
// from being handed to a new process while any member lives.
func sessionMembers(root string, leader int, containerID string) []int {
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var pids []int
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid == leader || sessionOf(root, pid) != leader {
			continue
		}
		if processInContainer(root, pid, containerID) {
			pids = append(pids, pid)
		}
	}
	return pids
}

// sessionOf reads the session id from a process's stat line. The command
// name in it is in parentheses and may hold spaces, so the fields are counted
// from the last ')': state, parent, group, session.
func sessionOf(root string, pid int) int {
	stat, err := os.ReadFile(filepath.Join(root, strconv.Itoa(pid), "stat"))
	if err != nil {
		return 0
	}
	i := strings.LastIndexByte(string(stat), ')')
	if i < 0 {
		return 0
	}
	fields := strings.Fields(string(stat[i+1:]))
	if len(fields) < 4 {
		return 0
	}
	sid, _ := strconv.Atoi(fields[3])
	return sid
}

// processInContainer says pid, in the process table under root, belongs to
// the container: its cgroup path names the container's full id, as every
// cgroup driver and version spells it (docker-<id>.scope, /docker/<id>,
// libpod-<id>.scope), seen from the host or from a cgroup namespace.
func processInContainer(root string, pid int, containerID string) bool {
	cgroup, err := os.ReadFile(filepath.Join(root, strconv.Itoa(pid), "cgroup"))
	return err == nil && strings.Contains(string(cgroup), containerID)
}
