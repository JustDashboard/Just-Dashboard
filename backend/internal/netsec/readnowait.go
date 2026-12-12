package netsec

import (
	"errors"
	"io"
	"os"
	"strconv"
	"syscall"

	"golang.org/x/sys/unix"
)

// errNotRegular is a file that is a pipe, a device, a directory or a link
// not to be followed, or one that lives where reading it would take something
// or wait on someone (`refusedFS`).
var errNotRegular = errors.New("not a regular file")

// kernelMadeFS are the filesystems whose files the kernel writes as they are
// read. No os-release or key file lives on one, and some of their files call
// themselves regular while a read takes something away: /proc/kmsg hands each
// kernel message to one reader only (syslog(2)'s destructive read), so a key
// file linked to it would take the host's kernel log from rsyslog every time
// the SSH page was drawn, and tracefs's trace_pipe does the same to a trace.
// /proc/kcore would be kernel memory. nsfs is what /proc/<pid>/ns/* lead to,
// which statfs names nsfs rather than proc. By the statfs magic numbers of
// linux/magic.h.
var kernelMadeFS = map[uint32]bool{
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

// fuseSuperMagic is FUSE's, fuseblk's included. A FUSE file's open and every
// read wait on its daemon, and O_NONBLOCK does not change that for a regular
// file, so a key file linked into one would hold the request for as long as
// the daemon pleases. The check runs before the file is opened, so neither its
// open nor a read reaches the daemon.
const fuseSuperMagic = 0x65735546

// refusedFS says whether a file on the filesystem of this statfs magic is
// never opened for reading (`kernelMadeFS`, `fuseSuperMagic`).
func refusedFS(magic int64) bool {
	return kernelMadeFS[uint32(magic)] || uint32(magic) == fuseSuperMagic
}

// statfsMagic is fstatfs's type of fd; a test swaps it to stand in for a
// filesystem this machine cannot mount, such as FUSE.
var statfsMagic = func(fd int) (int64, error) {
	var fs unix.Statfs_t
	err := retryingEINTR(func() error { return unix.Fstatfs(fd, &fs) })
	return int64(fs.Type), err
}

// readRegularWithoutWaiting reads at most limit bytes of a regular file, for a
// file somebody other than the dashboard controls: os-release under the
// host's root, and the key files an account keeps. It never opens what it
// should not and never waits on what is there.
//
//   - The name is resolved with O_PATH, which follows links (as sshd follows a
//     key file's) but opens nothing: the dashboard reads as root where sshd
//     opens a key file as the account, and opening /dev/watchdog, which a key
//     file can link to, arms the hardware watchdog, which reboots the machine
//     when it is closed unwritten.
//   - That descriptor is judged before anything is opened: fstat refuses all
//     but a regular file (a FIFO, a device, a directory, and the link itself
//     where flags has O_NOFOLLOW because the name was resolved already), and
//     fstatfs refuses a file of /proc or another filesystem the kernel makes
//     up (`kernelMadeFS`: with messages waiting kmsg calls itself regular and
//     answers at once, and the read takes them) or of FUSE (`fuseSuperMagic`).
//   - Only then is the file opened, through /proc/self/fd, O_NONBLOCK, and
//     checked to be the one judged: same device and inode, still regular.
//     These checks are `openJudged`, which the engines' reads share.
//   - It is read from the bare descriptor rather than an *os.File: a read
//     that would wait answers EAGAIN, which an *os.File does not return but
//     waits out on Go's poller. Here EAGAIN is an error like any other.
func readRegularWithoutWaiting(name string, flags int, limit int64) ([]byte, error) {
	var path int
	err := retryingEINTR(func() (err error) {
		path, err = unix.Open(name, unix.O_PATH|unix.O_CLOEXEC|flags, 0)
		return err
	})
	if err != nil {
		return nil, err
	}
	defer unix.Close(path)
	fd, _, err := openJudged(path)
	if err != nil {
		return nil, err
	}
	defer unix.Close(fd)
	return readWithoutWaiting(fd, limit)
}

// openJudged is the one place a host file is judged and opened for reading,
// from an O_PATH descriptor that reached it without opening it: this reader's
// and the engines' (`regularFromPathFD`). It refuses all but a regular file,
// and a file on a filesystem in `refusedFS`, before anything is opened; then
// opens the same file through /proc/self/fd (`selfFDDir`), O_NONBLOCK and
// O_NOCTTY, never the name again; and refuses it unless what was opened is
// still a regular file of the same device and inode. Where /proc/self/fd
// cannot be opened the file is not read. The caller closes the descriptor it
// gets back and keeps its own.
func openJudged(path int) (int, unix.Stat_t, error) {
	var judged unix.Stat_t
	if err := retryingEINTR(func() error { return unix.Fstat(path, &judged) }); err != nil {
		return -1, judged, err
	}
	if judged.Mode&unix.S_IFMT != unix.S_IFREG {
		return -1, judged, errNotRegular
	}
	magic, err := statfsMagic(path)
	if err != nil {
		return -1, judged, err
	}
	if refusedFS(magic) {
		return -1, judged, errNotRegular
	}
	var fd int
	err = retryingEINTR(func() (err error) {
		fd, err = unix.Open(selfFDDir+strconv.Itoa(path), unix.O_RDONLY|unix.O_NONBLOCK|unix.O_CLOEXEC|unix.O_NOCTTY, 0)
		return err
	})
	if err != nil {
		return -1, judged, err
	}
	var opened unix.Stat_t
	if err := retryingEINTR(func() error { return unix.Fstat(fd, &opened) }); err != nil {
		unix.Close(fd)
		return -1, judged, err
	}
	if opened.Mode&unix.S_IFMT != unix.S_IFREG || opened.Dev != judged.Dev || opened.Ino != judged.Ino {
		unix.Close(fd)
		return -1, judged, errNotRegular
	}
	return fd, opened, nil
}

// selfFDDir is where this process's descriptors are opened again by number;
// a test points it where nothing is, as on a host without /proc.
var selfFDDir = "/proc/self/fd/"

// listDirNoWait is at most max entries of a directory, opened with
// O_DIRECTORY: the kernel refuses anything else before it is opened, so a
// pipe put where the directory was does not hold the read, and a device's
// driver is not asked to open (os.ReadDir does the same, but os.Open does
// not, and neither bounds the listing).
func listDirNoWait(path string, max int) ([]os.DirEntry, error) {
	var fd int
	err := retryingEINTR(func() (err error) {
		fd, err = unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NONBLOCK|unix.O_CLOEXEC|unix.O_NOCTTY, 0)
		return err
	})
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	d := os.NewFile(uintptr(fd), path)
	defer d.Close()
	entries, err := d.ReadDir(max)
	if errors.Is(err, io.EOF) {
		err = nil
	}
	return entries, err
}

// readWithoutWaiting reads at most limit bytes from fd, and gives up with
// EAGAIN on one that would make it wait (`readRegularWithoutWaiting`).
func readWithoutWaiting(fd int, limit int64) ([]byte, error) {
	var out []byte
	chunk := make([]byte, 4096)
	for int64(len(out)) < limit {
		want := min(int64(len(chunk)), limit-int64(len(out)))
		n, err := syscall.Read(fd, chunk[:want])
		if err == syscall.EINTR {
			continue
		}
		if err != nil {
			return nil, err
		}
		if n == 0 {
			break
		}
		out = append(out, chunk[:n]...)
	}
	return out, nil
}

func retryingEINTR(call func() error) error {
	for {
		if err := call(); err != syscall.EINTR {
			return err
		}
	}
}
