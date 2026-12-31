package updates

import (
	"fmt"
	"hash/maphash"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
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

func (aptManager) State() string { return aptState(hostexec.HostPath) }

func aptState(at func(string) string) string {
	var h maphash.Hash
	h.SetSeed(stateSeed)
	note := func(path string, info fs.FileInfo, err error) {
		if err != nil {
			fmt.Fprintf(&h, "%s -\n", path)
			return
		}
		var inode uint64
		if stat, ok := info.Sys().(*syscall.Stat_t); ok {
			inode = stat.Ino
		}
		fmt.Fprintf(&h, "%s %d %d %d %v\n", path, inode, info.Size(), info.ModTime().UnixNano(), info.Mode())
	}
	for _, path := range aptStatePaths {
		info, err := os.Stat(at(path))
		if path == "/var/lib/dpkg/status" && err != nil {
			// Without the database nothing below says anything.
			return ""
		}
		note(path, info, err)
		if err != nil || !info.IsDir() {
			continue
		}
		entries, _ := os.ReadDir(at(path))
		for _, entry := range entries {
			// Followed: a sources file may be a link to one kept elsewhere.
			info, err := os.Stat(at(filepath.Join(path, entry.Name())))
			note(filepath.Join(path, entry.Name()), info, err)
		}
	}
	return fmt.Sprintf("%016x", h.Sum64())
}
