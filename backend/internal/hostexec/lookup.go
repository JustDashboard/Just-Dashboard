package hostexec

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

// hostRoot is the host's root folder as this container sees it.
const hostRoot = "/proc/1/root"

// onHostPath says whether the host has a program of this name where a host
// command would be found: in PATH, which nsenter hands on unchanged.
//
// The answer was `command -v` in a shell on the host, two programs started
// for every tool a page asks about and most pages ask about several. The
// folders can be looked in from here, and are. Only where they cannot be, on
// a kernel without openat2 or with /proc/1/root closed to this process, is
// the shell asked. Nothing is remembered, so a tool installed a moment ago is
// there.
func onHostPath(ctx context.Context, name string) bool {
	if found, known := lookIn(hostRoot, os.Getenv("PATH"), name); known {
		return found
	}
	if ctx.Err() != nil {
		return false
	}
	return contextCommand(ctx, "nsenter", append(nsenterArgs, "sh", "-c", `command -v "$1" >/dev/null 2>&1`, "sh", name)...).Run() == nil
}

// lookIn looks for an executable file called name in each folder of path
// under root. known is false when root could not be looked in.
//
// The kernel resolves a link met under /proc/1/root against this process's
// own root, and half of /usr/bin is links (/etc/alternatives), so the path is
// opened with RESOLVE_IN_ROOT, which reads them as the host does.
func lookIn(root, path, name string) (found, known bool) {
	if name == "" || path == "" {
		return false, false
	}
	candidates := []string{name}
	if !strings.HasPrefix(name, "/") {
		if strings.Contains(name, "/") {
			return false, false
		}
		candidates = candidates[:0]
		for _, dir := range filepath.SplitList(path) {
			if strings.HasPrefix(dir, "/") {
				candidates = append(candidates, filepath.Join(dir, name))
			}
		}
	}
	at, err := unix.Open(root, unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return false, false
	}
	defer unix.Close(at)
	for _, candidate := range candidates {
		fd, err := openIn(at, candidate, unix.O_PATH)
		switch err {
		case nil:
		case unix.ENOENT, unix.ENOTDIR, unix.ELOOP:
			continue
		default:
			return false, false
		}
		var stat unix.Stat_t
		err = unix.Fstat(fd, &stat)
		unix.Close(fd)
		if err != nil {
			return false, false
		}
		if stat.Mode&unix.S_IFMT == unix.S_IFREG && stat.Mode&0o111 != 0 {
			return true, true
		}
	}
	return false, true
}

// ExistsOnHost says whether there is anything at an absolute path on the host,
// as `test -e` run there would.
func ExistsOnHost(ctx context.Context, path string) (bool, error) {
	if !hostReachable() {
		_, err := os.Stat(path)
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ENOTDIR) {
			return false, nil
		}
		return err == nil, err
	}
	if exists, known := existsIn(hostRoot, path); known {
		return exists, nil
	}
	err := CommandOnHost(ctx, "test", "-e", path).Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		return false, nil
	}
	return err == nil, err
}

// existsIn looks for path under root, whose links are read as the host does.
func existsIn(root, path string) (exists, known bool) {
	at, err := unix.Open(root, unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return false, false
	}
	defer unix.Close(at)
	fd, err := openIn(at, path, unix.O_PATH)
	switch err {
	case nil:
		unix.Close(fd)
		return true, true
	case unix.ENOENT, unix.ENOTDIR, unix.ELOOP:
		return false, true
	}
	return false, false
}

func openIn(at int, path string, flags uint64) (fd int, err error) {
	path = strings.TrimPrefix(path, "/")
	if path == "" {
		path = "."
	}
	for range 4 {
		fd, err = unix.Openat2(at, path, &unix.OpenHow{
			Flags: flags | unix.O_CLOEXEC, Resolve: unix.RESOLVE_IN_ROOT | unix.RESOLVE_NO_MAGICLINKS,
		})
		// The kernel declines to resolve across a rename under way.
		if err != unix.EAGAIN {
			break
		}
	}
	return fd, err
}
