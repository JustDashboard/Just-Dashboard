package netsec

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// maxHostLinks is how many links one path may pass through, as Linux allows
// (MAXSYMLINKS).
const maxHostLinks = 40

var errHostLinkLoop = errors.New("too many levels of symbolic links")

// resolveInRoot resolves a host path's links as the host would, with the
// host's root mounted at root ("" for this process's own): a relative link
// from the directory it is in, an absolute one from the host's root, and ".."
// never above it. The dashboard's container mounts the host's root at /host,
// where filepath.EvalSymlinks follows an absolute link into the container's
// own filesystem instead, so a file the host reaches through
// /etc/suricata/rules -> /usr/share/suricata/rules read as not there. It
// returns the path on the host, every level a real directory or file.
func resolveInRoot(root, path string) (string, error) {
	return resolveHostPath(root, path, false)
}

// resolveForNew resolves a host path as resolveInRoot does where its deepest
// levels may not be there yet: from the first level that is not there, the
// rest is taken as named, to be made. A link to nothing resolves to where it
// points, so the result says where the levels would be made. A ".." past a
// missing level cannot be told and is refused.
func resolveForNew(root, path string) (string, error) {
	return resolveHostPath(root, path, true)
}

func resolveHostPath(root, path string, missingOK bool) (string, error) {
	if !filepath.IsAbs(path) {
		return "", errors.New("not an absolute path")
	}
	resolved, rest, links := "/", path, 0
	for rest != "" {
		var name string
		name, rest, _ = strings.Cut(rest, "/")
		switch name {
		case "", ".":
			continue
		case "..":
			resolved = filepath.Dir(resolved)
			continue
		}
		next := filepath.Join(resolved, name)
		st, err := os.Lstat(root + next)
		if missingOK && errors.Is(err, fs.ErrNotExist) {
			for _, part := range strings.Split(rest, "/") {
				if part == ".." {
					return "", errors.New("a level that is not there is followed by ..")
				}
			}
			return filepath.Join(next, rest), nil
		}
		if err != nil {
			return "", err
		}
		if st.Mode()&os.ModeSymlink == 0 {
			resolved = next
			continue
		}
		if links++; links > maxHostLinks {
			return "", errHostLinkLoop
		}
		target, err := os.Readlink(root + next)
		if err != nil {
			return "", err
		}
		if filepath.IsAbs(target) {
			resolved = "/"
		}
		if rest != "" {
			target += "/" + rest
		}
		rest = target
	}
	return resolved, nil
}

// hostResolved is a host path with its links resolved as on the host, under
// the first of hostRootsHostFirst it resolves in, and the path this process
// opens it at.
func hostResolved(path string) (onHost, open string, ok bool) {
	for _, root := range hostRootsHostFirst() {
		if real, err := resolveInRoot(root, path); err == nil {
			return real, root + real, true
		}
	}
	return "", "", false
}
