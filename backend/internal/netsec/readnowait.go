package netsec

import (
	"errors"
	"syscall"
)

// errNotRegular is a file that is a pipe, a device or a directory.
var errNotRegular = errors.New("not a regular file")

// readRegularWithoutWaiting reads at most limit bytes of a regular file, for a
// file somebody other than the dashboard controls: os-release under the
// host's root, and the key files an account keeps. It never waits on what is
// there. It opens O_NONBLOCK, so a FIFO cannot hold the open, and checks the
// opened descriptor, not the name before it, so one swapped in between is
// refused too. It then reads the bare descriptor rather than an *os.File:
// a file in /proc can call itself regular and block on read (kmsg, until the
// kernel logs something), and opened O_NONBLOCK it answers EAGAIN, which an
// *os.File does not return but waits out on Go's poller, for ever on a quiet
// kernel. Here EAGAIN is an error like any other. flags adds to the open's
// (O_NOFOLLOW where the name was resolved already).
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
