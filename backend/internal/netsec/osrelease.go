package netsec

import (
	"os"
	"strconv"
	"strings"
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

// readOSRelease reads the host's file, never the dashboard's own. On most
// distributions /etc/os-release is a relative link into /usr/lib, and the
// container mounts the host's /etc without its /usr: read at its own path the
// link lands on the image's file and names the wrong distribution. Through
// the host's root (`hostPathOf`) the link resolves on the host.
func readOSRelease() osRelease {
	for _, p := range osReleaseFiles {
		if b, err := os.ReadFile(hostPathOf(p)); err == nil {
			return parseOSRelease(string(b))
		}
	}
	return osRelease{}
}

func parseOSRelease(body string) osRelease {
	vars := parseEnvFile(body)
	return osRelease{
		id:      strings.ToLower(vars["ID"]),
		pretty:  vars["PRETTY_NAME"],
		version: vars["VERSION_ID"],
		like:    strings.Fields(strings.ToLower(vars["ID_LIKE"])),
	}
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
