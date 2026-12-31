package netsec

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// ufw is a script: each `ufw status` starts an interpreter and seven to ten
// more programs, and every page that says anything about the firewall needs
// two of them. What it prints follows from its own files, from whether its
// chains are loaded and from three kernel settings, so a page is given the
// listing printed last for as long as all of those say the same, which takes
// two short commands to see.
//
// This is for reads a page makes (hostexec.WithSharedReads) alone. A change to
// the firewall, its preview and its check afterwards ask ufw itself.

// ufwListingLongest is how long a listing stands on that evidence, for
// whatever it does not show.
const ufwListingLongest = 5 * time.Minute

type ufwListing struct {
	state string
	at    time.Time
	out   string
}

type ufwListings struct {
	mu   sync.Mutex
	kept map[string]ufwListing
	// state is ufwState, or a test's stand-in for it.
	state func(context.Context, commandRunner) string
}

type commandRunner = func(ctx context.Context, name string, args ...string) (string, error)

var listings = &ufwListings{kept: map[string]ufwListing{}, state: ufwState}

// UFWStatus is what `ufw status <form>` prints, run by run. The network module
// asks through it too, so the two never start ufw for the same thing.
func UFWStatus(ctx context.Context, run commandRunner, form string) (string, error) {
	return listings.status(ctx, run, form)
}

func (l *ufwListings) status(ctx context.Context, run commandRunner, form string) (string, error) {
	if !hostexec.SharesReads(ctx) {
		return run(ctx, "ufw", "status", form)
	}
	began := time.Now()
	state := l.state(ctx, run)
	if state != "" {
		l.mu.Lock()
		kept, ok := l.kept[form]
		l.mu.Unlock()
		if ok && kept.state == state && began.Sub(kept.at) < ufwListingLongest {
			return kept.out, nil
		}
	}
	out, err := run(ctx, "ufw", "status", form)
	// Kept under the state read before it ran: a change made meanwhile leaves
	// a listing that no later state matches.
	if err == nil && state != "" {
		l.mu.Lock()
		l.kept[form] = ufwListing{state: state, at: began, out: out}
		l.mu.Unlock()
	}
	return out, err
}

// ufwFiles are where ufw keeps its rules and settings, over the versions that
// are still installed somewhere.
var ufwFiles = []string{"/etc/default/ufw", "/etc/ufw", "/lib/ufw", "/var/lib/ufw"}

// ufwForwarding are the settings `status verbose` asks sysctl for.
var ufwForwarding = []string{"net/ipv4/ip_forward", "net/ipv6/conf/default/forwarding", "net/ipv6/conf/all/forwarding"}

var ufwChain = regexp.MustCompile(`(?m)^:(ufw6?-user-(?:input|output|forward)) `)

// ufwState names what a listing is worked out from, or "" where it cannot be
// told.
func ufwState(ctx context.Context, run commandRunner) string {
	files := ufwFilesState(hostexec.HostPath)
	if files == "" {
		return ""
	}
	// /proc/sys answers for the network this process is in, which is the
	// server's in the shipped stack and has to be for the settings to count.
	own, err := os.Readlink("/proc/self/ns/net")
	server, serverErr := os.Readlink("/proc/1/ns/net")
	if err != nil || serverErr != nil || own != server {
		return ""
	}
	var b strings.Builder
	b.WriteString(files)
	for _, key := range ufwForwarding {
		value, err := os.ReadFile("/proc/sys/" + key)
		fmt.Fprintf(&b, "%s=%s %t\n", key, strings.TrimSpace(string(value)), err == nil)
	}
	hostexec.Ahead(ctx, hostexec.Question("iptables-save", "-t", "filter"), hostexec.Question("ip6tables-save", "-t", "filter"))
	for _, save := range []string{"iptables-save", "ip6tables-save"} {
		out, err := run(ctx, save, "-t", "filter")
		if err != nil {
			return ""
		}
		var chains []string
		for _, m := range ufwChain.FindAllStringSubmatch(out, -1) {
			chains = append(chains, m[1])
		}
		slices.Sort(chains)
		fmt.Fprintf(&b, "%s %s\n", save, strings.Join(chains, " "))
	}
	return b.String()
}

// ufwFilesState is the names, numbers, sizes and times of ufw's files. ufw
// writes a rules file whole and renames it into place, so every rule it takes
// moves it.
func ufwFilesState(at func(string) string) string {
	var b strings.Builder
	found := false
	note := func(path string) os.FileInfo {
		info, err := os.Stat(at(path))
		if err != nil {
			fmt.Fprintf(&b, "%s -\n", path)
			return nil
		}
		var inode uint64
		if stat, ok := info.Sys().(*syscall.Stat_t); ok {
			inode = stat.Ino
		}
		fmt.Fprintf(&b, "%s %d %d %d\n", path, inode, info.Size(), info.ModTime().UnixNano())
		return info
	}
	for _, path := range ufwFiles {
		info := note(path)
		if info == nil || !info.IsDir() {
			continue
		}
		entries, err := os.ReadDir(at(path))
		if err != nil {
			return ""
		}
		for _, entry := range entries {
			found = true
			note(filepath.Join(path, entry.Name()))
		}
	}
	if !found {
		return ""
	}
	return b.String()
}
