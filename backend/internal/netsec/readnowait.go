package netsec

import (
	"errors"
	"syscall"
)

// errNotRegular is a file that is a pipe, a device or a directory, or one the
// kernel makes up as it is read (`kernelMadeFS`).
var errNotRegular = errors.New("not a regular file")

// kernelMadeFS are the filesystems whose files the kernel writes as they are
// read. No os-release or key file lives on one, and some of their files call
// themselves regular while a read takes something away: /proc/kmsg hands each
// kernel message to one reader only (syslog(2)'s destructive read), so a key
// file linked to it would take the host's kernel log from rsyslog every time
// the SSH page was drawn, and tracefs's trace_pipe does the same to a trace.
// /proc/kcore would be kernel memory. By the statfs magic numbers of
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
}

// readRegularWithoutWaiting reads at most limit bytes of a regular file, for a
// file somebody other than the dashboard controls: os-release under the
// host's root, and the key files an account keeps. It never waits on what is
// there. It opens O_NONBLOCK, so a FIFO cannot hold the open, and checks the
// opened descriptor, not the name before it, so one swapped in between is
// refused too. It then reads the bare descriptor rather than an *os.File:
// a file in /proc can call itself regular and block on read (kmsg, until the
// kernel logs something), and opened O_NONBLOCK it answers EAGAIN, which an
// *os.File does not return but waits out on Go's poller, for ever on a quiet
// kernel. Here EAGAIN is an error like any other. Nor is a file of /proc or
// another filesystem the kernel makes up read at all (`kernelMadeFS`): with
// messages waiting, kmsg answers at once, and the read takes them. flags adds
// to the open's (O_NOFOLLOW where the name was resolved already).
func readRegularWithoutWaiting(name string, flags int, limit int64) ([]byte, error) {
	var fd int
	err := retryingEINTR(func() (err error) {
		fd, err = syscall.Open(name, syscall.O_RDONLY|syscall.O_NONBLOCK|syscall.O_CLOEXEC|syscall.O_NOCTTY|flags, 0)
		return err
	})
	if err != nil {
		return nil, err
	}
	defer syscall.Close(fd)
	var st syscall.Stat_t
	if err := retryingEINTR(func() error { return syscall.Fstat(fd, &st) }); err != nil {
		return nil, err
	}
	if st.Mode&syscall.S_IFMT != syscall.S_IFREG {
		return nil, errNotRegular
	}
	var fs syscall.Statfs_t
	if err := retryingEINTR(func() error { return syscall.Fstatfs(fd, &fs) }); err != nil {
		return nil, err
	}
	if kernelMadeFS[uint32(fs.Type)] {
		return nil, errNotRegular
	}
	return readWithoutWaiting(fd, limit)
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
