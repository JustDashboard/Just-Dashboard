package netsec

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"strconv"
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
// says it is a regular file is the same file opened through
// /proc/self/fd, so nothing swapped in at the path between the check and the
// read is read instead. With follow false a link at the last level is
// refused rather than followed; the levels above it are followed either way.
// Where /proc is not mounted the path is opened without waiting and checked
// to be the file the handle saw.
func openRegularNoWait(path string, follow bool) (*os.File, os.FileInfo, error) {
	flags := unix.O_PATH | unix.O_CLOEXEC
	if !follow {
		flags |= unix.O_NOFOLLOW
	}
	fd, err := unix.Open(path, flags, 0)
	if err != nil {
		return nil, nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	defer unix.Close(fd)
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return nil, nil, &os.PathError{Op: "stat", Path: path, Err: err}
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG {
		return nil, nil, &os.PathError{Op: "open", Path: path, Err: errHostNotRegular}
	}
	f, err := os.OpenFile("/proc/self/fd/"+strconv.Itoa(fd), os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if errors.Is(err, fs.ErrNotExist) {
		reopen := os.O_RDONLY | syscall.O_NONBLOCK
		if !follow {
			reopen |= syscall.O_NOFOLLOW
		}
		f, err = os.OpenFile(path, reopen, 0)
	}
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

// openHostRegular opens a host path as openRegularNoWait does, its links
// resolved as on the host (resolveHostOpen). The resolved path's last level
// is no link, and one swapped in since is not followed.
func openHostRegular(path string) (*os.File, os.FileInfo, error) {
	_, open, err := resolveHostOpen(path)
	if err != nil {
		return nil, nil, err
	}
	return openRegularNoWait(open, false)
}

// resolveHostOpen is a host path with its links resolved as on the host
// (resolveInRoot), under the first of hostRoots it resolves in, and the path
// this process reaches it at. A path that does not resolve is not there: it
// is never opened where this process's own links would lead.
func resolveHostOpen(path string) (onHost, open string, err error) {
	err = &os.PathError{Op: "open", Path: path, Err: fs.ErrNotExist}
	for _, root := range hostRoots {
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
