package netsec

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// errHostNotRegular is a path that is there and is not a regular file: a pipe,
// a socket, a device, a directory or, where links are not followed, a link.
var errHostNotRegular = errors.New("not a regular file")

// openRegularNoWait opens a file for reading only when it is a regular file,
// without opening anything else first.
//
// The path is opened with O_PATH, which reaches the file without opening it:
// a pipe is not waited on, and a device's driver is not asked to open (some
// do something when opened, a watchdog among them). Only once that handle
// says it is a regular file, on a filesystem whose files are what they say
// (engineRefusedFS), is the same file opened through /proc/self/fd, so
// nothing swapped in at the path between the check and the read is read
// instead. With follow false a link at the last level is refused rather than
// followed; the levels above it are followed either way. Where /proc/self/fd
// cannot be opened the file is not read: opening the path again by name
// would open whatever had been put there since, a device among them.
func openRegularNoWait(path string, follow bool) (*os.File, os.FileInfo, error) {
	flags := unix.O_PATH | unix.O_CLOEXEC
	if !follow {
		flags |= unix.O_NOFOLLOW
	}
	fd, err := unix.Open(path, flags, 0)
	if err != nil {
		return nil, nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return regularFromPathFD(fd, path)
}

// openHostResolved opens a path resolveHostOpen or hostResolved gave (onHost,
// reached at open) as openRegularNoWait does, every level of onHost taken
// without following a link: each was resolved to a real directory or file,
// so a link met now was put there since. Opened by name, a level of the
// path swapped for a link after it was resolved was followed in this
// process's own filesystem. Accounts other than root can do that on a stock
// install: Ubuntu's /var/log is the syslog account's group's, and on the RHEL
// family /etc/suricata and /var/lib/suricata are the suricata account's.
func openHostResolved(onHost, open string) (*os.File, os.FileInfo, error) {
	root, ok := strings.CutSuffix(open, onHost)
	if !ok || !filepath.IsAbs(onHost) {
		return nil, nil, &os.PathError{Op: "open", Path: open, Err: errHostNotRegular}
	}
	if root == "" {
		root = "/"
	}
	fd, err := unix.Open(root, unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, nil, &os.PathError{Op: "open", Path: open, Err: err}
	}
	levels := strings.Split(strings.Trim(onHost, "/"), "/")
	for i, name := range levels {
		if name == "" || name == "." || name == ".." {
			unix.Close(fd)
			return nil, nil, &os.PathError{Op: "open", Path: open, Err: errHostNotRegular}
		}
		next, err := openatNoFollow(fd, name)
		unix.Close(fd)
		if err != nil {
			return nil, nil, &os.PathError{Op: "open", Path: open, Err: err}
		}
		fd = next
		if i == len(levels)-1 {
			break
		}
		var st unix.Stat_t
		if err := unix.Fstat(fd, &st); err != nil || st.Mode&unix.S_IFMT != unix.S_IFDIR {
			unix.Close(fd)
			return nil, nil, &os.PathError{Op: "open", Path: open, Err: errHostLevelChanged}
		}
	}
	return regularFromPathFD(fd, open)
}

// errHostLevelChanged is a level of a resolved path that is no longer a
// directory: a link or something else was put in its place.
var errHostLevelChanged = errors.New("a level of the path changed after it was resolved")

func openatNoFollow(dir int, name string) (int, error) {
	for {
		fd, err := unix.Openat(dir, name, unix.O_PATH|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
		if err != unix.EINTR {
			return fd, err
		}
	}
}

// regularFromPathFD opens for reading the file an O_PATH descriptor holds,
// when it is a regular file on a filesystem whose files are what they say,
// through /proc/self/fd, and closes the descriptor.
func regularFromPathFD(fd int, path string) (*os.File, os.FileInfo, error) {
	defer unix.Close(fd)
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return nil, nil, &os.PathError{Op: "stat", Path: path, Err: err}
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG {
		return nil, nil, &os.PathError{Op: "open", Path: path, Err: errHostNotRegular}
	}
	magic, err := engineStatfsMagic(fd)
	if err != nil {
		return nil, nil, &os.PathError{Op: "statfs", Path: path, Err: err}
	}
	if engineRefusedFS(magic) {
		return nil, nil, &os.PathError{Op: "open", Path: path, Err: errHostNotRegular}
	}
	f, err := os.OpenFile(selfFDDir+strconv.Itoa(fd), os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOCTTY, 0)
	if err != nil {
		return nil, nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, nil, err
	}
	got, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || got.Dev != st.Dev || got.Ino != st.Ino {
		f.Close()
		return nil, nil, &os.PathError{Op: "open", Path: path, Err: errHostNotRegular}
	}
	return f, info, nil
}

// selfFDDir is where this process's descriptors are opened again by number;
// a test points it where nothing is, as on a host without /proc.
var selfFDDir = "/proc/self/fd/"

// engineKernelMadeFS are the filesystems whose files the kernel makes up as
// they are read, by the statfs magic numbers of linux/magic.h. Some call
// themselves regular while a read takes something: /proc/kmsg hands each
// kernel message to one reader only, so an engine file linked to it would
// take the host's kernel log from its syslog daemon at every poll, and the
// read waits when there is none. The host's root is mounted with its /proc
// and /sys under it, so a host link can lead there. The same list as the
// shared reader's (readnowait.go's kernelMadeFS); the two are to be one.
var engineKernelMadeFS = map[uint32]bool{
	0x9fa0:     true, // proc
	0x62656572: true, // sysfs
	0x64626720: true, // debugfs
	0x74726163: true, // tracefs
	0x73636673: true, // securityfs
	0x62656570: true, // configfs
	0x27e0eb:   true, // cgroup
	0x63677270: true, // cgroup2
	0xcafe4a11: true, // bpf
	0xde5e81e4: true, // efivarfs
	0x6165676c: true, // pstore
	0x6e736673: true, // nsfs
	0x65735543: true, // fusectl
	0x42494e4d: true, // binfmt_misc
	0x67596969: true, // rpc_pipefs
	0x19800202: true, // mqueue
	0xf97cff8c: true, // selinuxfs
	0x43415d53: true, // smackfs
}

// engineFUSEMagic is FUSE's: a FUSE file's open and every read wait on its
// daemon, and O_NONBLOCK does not change that for a regular file.
const engineFUSEMagic = 0x65735546

// engineRefusedFS says whether a file on the filesystem of this statfs magic
// is never opened for an engine read.
func engineRefusedFS(magic int64) bool {
	return engineKernelMadeFS[uint32(magic)] || uint32(magic) == engineFUSEMagic
}

// engineStatfsMagic is fstatfs's type of fd; a test swaps it to stand in for
// a filesystem this machine cannot mount, such as FUSE.
var engineStatfsMagic = func(fd int) (int64, error) {
	var fs unix.Statfs_t
	for {
		err := unix.Fstatfs(fd, &fs)
		if err != unix.EINTR {
			return int64(fs.Type), err
		}
	}
}

// openHostRegular opens a host path as openRegularNoWait does, its links
// resolved as on the host (resolveHostOpen). No level of the resolved path
// is a link, and one swapped in since is not followed (openHostResolved).
func openHostRegular(path string) (*os.File, os.FileInfo, error) {
	onHost, open, err := resolveHostOpen(path)
	if err != nil {
		return nil, nil, err
	}
	return openHostResolved(onHost, open)
}

// resolveHostOpen is a host path with its links resolved as on the host
// (resolveInRoot), under the first of hostRootsHostFirst it resolves in, and the
// path this process reaches it at. A path that does not resolve is not there:
// it is never opened where this process's own links would lead.
func resolveHostOpen(path string) (onHost, open string, err error) {
	err = &os.PathError{Op: "open", Path: path, Err: fs.ErrNotExist}
	for _, root := range hostRootsHostFirst() {
		real, rerr := resolveInRoot(root, path)
		if rerr == nil {
			return real, root + real, nil
		}
		if !errors.Is(rerr, fs.ErrNotExist) {
			err = &os.PathError{Op: "open", Path: path, Err: rerr}
		}
	}
	return "", "", err
}

// hostRootsHostFirst is the host roots engine reads resolve under: the
// host's own (/host) where it is there, and this process's root ("") only
// where it is not. The container mounts the host's /etc and /var/log at their
// own paths and the whole host at /host: a host link found under the own
// root, as /etc/default/suricata -> /usr/share/..., is resolved there in the
// container's /usr, and where the container has that path its file was read,
// not the host's (a link into /proc read the dashboard's own process). Under
// /host the same link leads where it leads on the host, and one that leads
// nowhere there is not there: tried under the own root next, it read the
// container's file again. Without /host, as when the backend runs on the
// host itself, the own root is the host's.
func hostRootsHostFirst() []string {
	out := make([]string, 0, len(hostRoots))
	for _, root := range hostRoots {
		if root == "" {
			continue
		}
		if st, err := os.Stat(root); err == nil && st.IsDir() {
			out = append(out, root)
		}
	}
	if len(out) == 0 && slices.Contains(hostRoots, "") {
		out = append(out, "")
	}
	return out
}

// readHostFile reads a regular host file (openHostRegular) of at most max
// bytes; a longer one is an error rather than a cut read.
func readHostFile(path string, max int64) ([]byte, error) {
	f, _, err := openHostRegular(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return readAtMost(f, path, max)
}

// readRegular reads a regular file at a path of this process's (openRegularNoWait)
// of at most max bytes.
func readRegular(path string, follow bool, max int64) ([]byte, error) {
	f, _, err := openRegularNoWait(path, follow)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return readAtMost(f, path, max)
}

func readAtMost(f *os.File, path string, max int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, fmt.Errorf("%s is larger than %d bytes", path, max)
	}
	return b, nil
}
