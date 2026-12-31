package updates

import (
	"fmt"
	"hash/maphash"
	"path/filepath"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// stateful is a manager whose answers follow from files that can be looked at.
// Simulating an upgrade reads the whole package index and takes a second or
// several of a core, and the Overview, Proxy and Packages pages each ask for
// it; while none of those files has changed the answer is the one already had.
//
// Only apt is one: dnf, zypper and pacman ask their repositories in the course
// of listing, so what they answer changes without anything here changing.
type stateful interface {
	// State names what the listings are worked out from. "" is not known.
	State() string
}

// statedLongest is how long a listing is reused on the word of its files
// alone, for whatever they do not show.
const statedLongest = 10 * time.Minute

var stateSeed = maphash.MakeSeed()

// aptStatePaths are the package database, the indexes apt-get update fetched,
// and what decides which version is preferred. A directory stands for its
// entries: an index is renamed into place and a sources or preferences file
// may be edited where it is. File times only move every few milliseconds, so
// a file's number is noted beside them.
var aptStatePaths = []string{
	"/var/lib/dpkg/status", "/var/lib/dpkg/arch", "/var/lib/dpkg/updates",
	"/var/lib/apt/extended_states", "/var/lib/apt/lists",
	"/etc/apt/sources.list", "/etc/apt/sources.list.d",
	"/etc/apt/preferences", "/etc/apt/preferences.d",
	"/etc/apt/apt.conf", "/etc/apt/apt.conf.d",
}

func (aptManager) State() string { return aptState(hostexec.HostRoot()) }

func aptState(root string) string {
	var h maphash.Hash
	h.SetSeed(stateSeed)
	for _, path := range aptStatePaths {
		mark, err := hostexec.Mark(root, path)
		// What cannot be looked at may have changed, and without the database
		// nothing below says anything.
		if err != nil || path == "/var/lib/dpkg/status" && !mark.There() {
			return ""
		}
		fmt.Fprintf(&h, "%s %s\n", path, mark)
		if !mark.IsDir() {
			continue
		}
		entries, _, err := hostexec.Marks(root, path)
		if err != nil {
			return ""
		}
		for _, entry := range entries {
			// Followed: a sources file may be a link to one kept elsewhere.
			if entry.IsLink() {
				if entry.FileMark, err = hostexec.Mark(root, filepath.Join(path, entry.Name)); err != nil {
					return ""
				}
			}
			fmt.Fprintf(&h, "%s %s\n", entry.Name, entry.FileMark)
		}
	}
	return fmt.Sprintf("%016x", h.Sum64())
}
