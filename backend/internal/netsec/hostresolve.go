package netsec

import (
	"errors"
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
// the first of hostRoots it resolves in, and the path this process opens it
// at.
func hostResolved(path string) (onHost, open string, ok bool) {
	for _, root := range hostRoots {
		if real, err := resolveInRoot(root, path); err == nil {
			return real, root + real, true
		}
	}
	return "", "", false
}
