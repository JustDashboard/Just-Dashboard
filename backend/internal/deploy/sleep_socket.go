package deploy

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Use the same pinned directory for probing, binding and unlinking. Besides
// keeping each operation out of links, this fits even the longest Docker
// volume path into a Unix socket address.
func openWakeDir(path string, create bool) (*os.File, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || filepath.Base(path) != "wake.sock" {
		return nil, fmt.Errorf("unsafe wake socket path %q", path)
	}
	dir := filepath.Dir(path)
	parent, err := os.Open("/")
	if err != nil {
		return nil, err
	}
	for part := range strings.SplitSeq(strings.TrimPrefix(dir, "/"), "/") {
		const flags = unix.O_CLOEXEC | unix.O_DIRECTORY | unix.O_NOFOLLOW | unix.O_RDONLY
		fd, err := unix.Openat(int(parent.Fd()), part, flags, 0)
		if errors.Is(err, unix.ENOENT) && create {
			if err = unix.Mkdirat(int(parent.Fd()), part, 0o755); err == nil || errors.Is(err, unix.EEXIST) {
				fd, err = unix.Openat(int(parent.Fd()), part, flags, 0)
			}
		}
		parent.Close()
		if err != nil {
			return nil, err
		}
		parent = os.NewFile(uintptr(fd), part)
	}
	info, err := parent.Stat()
	if err != nil || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) || info.Mode().Perm()&0o022 != 0 {
		parent.Close()
		return nil, fmt.Errorf("wake directory %s must be owned by the dashboard user and writable only by that user", dir)
	}
	return parent, nil
}

func wakeAddress(dir *os.File) string {
	return fmt.Sprintf("/proc/self/fd/%d/wake.sock", dir.Fd())
}

// Retain the filesystem identity across a crash. An arbitrary directory an
// operator configures can contain another program's stale wake.sock.
type wakeIdentity struct {
	Device uint64 `json:"device"`
	Inode  uint64 `json:"inode"`
}

func wakeID(info os.FileInfo) wakeIdentity {
	stat := info.Sys().(*syscall.Stat_t)
	return wakeIdentity{Device: uint64(stat.Dev), Inode: stat.Ino}
}

// Accept the previous public mode and the mode this proxy uses now.
// Only a refused connection establishes that it is stale. A timeout or a
// permission error can equally well be a live listener.
func removeStaleWake(dir *os.File, previous *wakeIdentity, mode os.FileMode) error {
	address := wakeAddress(dir)
	info, err := os.Lstat(address)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	stat := info.Sys().(*syscall.Stat_t)
	// A recorded nginx socket may outlive the worker group in nginx.conf.
	ownedMode := info.Mode() == os.ModeSocket|0o666 || info.Mode() == os.ModeSocket|mode ||
		(previous != nil && mode == 0o666 && info.Mode() == os.ModeSocket|0o660)
	if previous != nil && wakeID(info) != *previous || !ownedMode || stat.Uid != uint32(os.Geteuid()) || stat.Nlink != 1 {
		return errors.New("another file occupies the wake socket path")
	}
	conn, err := net.DialTimeout("unix", address, 250*time.Millisecond)
	if err == nil {
		conn.Close()
		return errors.New("another process is listening on the wake socket")
	}
	if !errors.Is(err, syscall.ECONNREFUSED) {
		return err
	}
	return unlinkWake(dir, info)
}

func unlinkWake(dir *os.File, expected os.FileInfo) error {
	current, err := os.Lstat(wakeAddress(dir))
	if err != nil {
		return err
	}
	if !os.SameFile(current, expected) || current.Mode()&os.ModeSocket == 0 {
		return errors.New("the wake socket was replaced")
	}
	return unix.Unlinkat(int(dir.Fd()), "wake.sock", 0)
}

// The old dedicated directory can go only if it is still the directory we
// inspected and is empty. Never remove a configured mount or its contents.
func cleanWake(path string, previous *wakeIdentity, legacy bool) {
	dir, err := openWakeDir(path, false)
	if err != nil {
		return
	}
	defer dir.Close()
	owned, err := dir.Stat()
	if err != nil || legacy && owned.Mode().Perm() != 0o755 {
		return
	}
	if removeStaleWake(dir, previous, 0o660) != nil || !legacy {
		return
	}
	name := filepath.Dir(path)
	if current, err := os.Lstat(name); err == nil && os.SameFile(owned, current) {
		_ = unix.Rmdir(name)
	}
}

type wakeListener struct {
	*net.UnixListener
	inode os.FileInfo
}

func (l *wakeListener) current(path string, gid *int, mode os.FileMode) bool {
	dir, err := openWakeDir(path, false)
	if err != nil {
		return false
	}
	defer dir.Close()
	info, err := os.Lstat(wakeAddress(dir))
	return err == nil && os.SameFile(info, l.inode) && info.Mode().Perm() == mode &&
		(gid == nil || int(info.Sys().(*syscall.Stat_t).Gid) == *gid)
}

func (l *wakeListener) retire(path string) {
	// Close the listener alone: nginx may have a wake in flight while its
	// replacement workers start asking through the new socket.
	defer l.Close()
	if dir, err := openWakeDir(path, false); err == nil {
		_ = unlinkWake(dir, l.inode)
		dir.Close()
	}
}

func listenWakeFor(path string, previous *wakeIdentity, gid *int, mode os.FileMode) (*wakeListener, error) {
	dir, err := openWakeDir(path, true)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	if err := removeStaleWake(dir, previous, mode); err != nil {
		return nil, err
	}
	address := wakeAddress(dir)
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: address, Net: "unix"})
	if err != nil {
		return nil, err
	}
	// An automatic unlink would target a reused directory descriptor.
	listener.SetUnlinkOnClose(false)
	// Pin the inode before changing its mode. O_PATH works with Unix sockets
	// and /proc/self/fd works even on kernels without fchmodat2.
	fd, err := unix.Open(address, unix.O_CLOEXEC|unix.O_PATH|unix.O_NOFOLLOW, 0)
	if err != nil {
		listener.Close()
		return nil, err
	}
	file := os.NewFile(uintptr(fd), path)
	defer file.Close()
	info, err := file.Stat()
	if err != nil || info.Mode()&os.ModeSocket == 0 {
		listener.Close()
		return nil, errors.New("the bound wake socket disappeared")
	}
	pinned := fmt.Sprintf("/proc/self/fd/%d", file.Fd())
	if gid != nil {
		if err := os.Chown(pinned, -1, *gid); err != nil {
			_ = unlinkWake(dir, info)
			listener.Close()
			return nil, err
		}
	}
	if err := os.Chmod(pinned, mode); err != nil {
		_ = unlinkWake(dir, info)
		listener.Close()
		return nil, err
	}
	return &wakeListener{UnixListener: listener, inode: info}, nil
}
