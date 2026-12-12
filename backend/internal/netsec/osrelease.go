package netsec

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// osRelease is the host's os-release(5): what the security pages choose a
// package, a repository or a file's place by. One reader for every page:
// sshd's install line, fail2ban's, the engines' and the login record's each
// had their own, and they did not agree on where the file is.
type osRelease struct {
	id, pretty, version string
	like                []string
}

// osReleaseFiles are where it is, in the order os-release(5) gives.
var osReleaseFiles = []string{"/etc/os-release", "/usr/lib/os-release"}

// osReleaseCap bounds the read: the file is a few hundred bytes, and a link
// to something endless must not hold a page's request.
const osReleaseCap = 64 << 10

// readOSRelease reads the host's file, never the dashboard's own. On most
// distributions /etc/os-release is a relative link into /usr/lib, and the
// container mounts the host's /etc without its /usr: read at its own path the
// link lands on the image's file and names the wrong distribution. It is read
// under the host's root (`hostPathOf`).
func readOSRelease() osRelease {
	return readOSReleaseUnder(hostPathOf("/"))
}

// readOSReleaseUnder reads os-release as a system whose root is root sees it.
// The kernel resolves an absolute link met under /proc/1/root against this
// process's root, not the host's, so links are followed here, each one kept
// inside root.
func readOSReleaseUnder(root string) osRelease {
	for _, p := range osReleaseFiles {
		if b, err := readUnderRoot(root, p, osReleaseCap); err == nil {
			return parseOSRelease(string(b))
		}
	}
	return osRelease{}
}

var errTooManyLinks = errors.New("too many levels of links")

// resolveUnderRoot follows p's links one name at a time as if root were "/":
// an absolute target starts again from root, and ".." stops at root, so no
// link reaches a file outside it.
func resolveUnderRoot(root, p string) (string, error) {
	pending := strings.Split(strings.TrimPrefix(path.Clean("/"+p), "/"), "/")
	done := "/"
	for hops := 0; len(pending) > 0; {
		name := pending[0]
		pending = pending[1:]
		switch name {
		case "", ".":
			continue
		case "..":
			done = path.Dir(done)
			continue
		}
		next := path.Join(done, name)
		info, err := os.Lstat(filepath.Join(root, next))
		if err != nil {
			return "", err
		}
		if info.Mode()&fs.ModeSymlink == 0 {
			done = next
			continue
		}
		if hops++; hops > 40 {
			return "", errTooManyLinks
		}
		target, err := os.Readlink(filepath.Join(root, next))
		if err != nil {
			return "", err
		}
		if strings.HasPrefix(target, "/") {
			done = "/"
		}
		pending = append(strings.Split(target, "/"), pending...)
	}
	return filepath.Join(root, done), nil
}

// readUnderRoot reads at most limit bytes of a regular file at p under root.
func readUnderRoot(root, p string, limit int64) ([]byte, error) {
	resolved, err := resolveUnderRoot(root, p)
	if err != nil {
		return nil, err
	}
	f, err := openRegularFile(resolved)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, limit))
}

// openRegularFile opens a regular file without waiting on it, and refuses
// anything else. The check is made on the opened descriptor, not on the name
// before it: a FIFO swapped in between would hold the open, and a file in
// /proc that blocks on read (kmsg) returns at once with O_NONBLOCK. The last
// name was resolved already, so a link there now is refused, not followed.
func openRegularFile(name string) (*os.File, error) {
	f, err := os.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		if err == nil {
			err = fs.ErrInvalid
		}
		return nil, err
	}
	return f, nil
}

// parseOSRelease reads os-release(5): shell-style assignments whose values
// may be quoted, with backslash escapes. A line that is not an assignment is
// skipped, as systemd skips it.
func parseOSRelease(body string) osRelease {
	vars := map[string]string{}
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || line[0] == '#' {
			continue
		}
		name, value, ok := strings.Cut(line, "=")
		if !ok || strings.ContainsAny(name, " \t") {
			continue
		}
		vars[name] = unquoteOSReleaseValue(value)
	}
	return osRelease{
		id:      strings.ToLower(vars["ID"]),
		pretty:  vars["PRETTY_NAME"],
		version: vars["VERSION_ID"],
		like:    strings.Fields(strings.ToLower(vars["ID_LIKE"])),
	}
}

// unquoteOSReleaseValue undoes the shell quoting os-release(5) allows: single
// quotes keep everything, double quotes take \ before $ " \ and `, and an
// unquoted backslash keeps the character after it. One pass over the value.
func unquoteOSReleaseValue(v string) string {
	var b strings.Builder
	quote := byte(0)
	for i := 0; i < len(v); i++ {
		c := v[i]
		switch {
		case quote == '\'':
			if c == '\'' {
				quote = 0
			} else {
				b.WriteByte(c)
			}
		case quote == '"':
			switch {
			case c == '"':
				quote = 0
			case c == '\\' && i+1 < len(v) && strings.IndexByte("$\"\\`", v[i+1]) >= 0:
				i++
				b.WriteByte(v[i])
			default:
				b.WriteByte(c)
			}
		case c == '\'' || c == '"':
			quote = c
		case c == '\\' && i+1 < len(v):
			i++
			b.WriteByte(v[i])
		case c == ' ' || c == '\t':
			// An unquoted blank ends the value, as it does in the shell.
			return b.String()
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}

// is reports whether the distribution is one of ids or says it is like one.
func (r osRelease) is(ids ...string) bool {
	for _, id := range ids {
		if r.id == id {
			return true
		}
		for _, l := range r.like {
			if l == id {
				return true
			}
		}
	}
	return false
}

// major is VERSION_ID's number before the first dot: 22 for 22.04.
func (r osRelease) major() int {
	n, _ := strconv.Atoi(strings.SplitN(r.version, ".", 2)[0])
	return n
}
