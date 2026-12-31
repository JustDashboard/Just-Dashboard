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
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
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
//
// A listing is believed for minutes, so neither it nor the state it is filed
// under is ever taken from a run another page began: that one may be from
// before a change the other half already shows, and the rules would be listed
// under numbers they no longer have. Only the look that finds a kept listing
// still good may use the page's shared answers, as any other read does. Pages
// that find the same state share a run begun after it was found.

// ufwListingLongest is how long a listing stands on that evidence, for
// whatever it does not show.
const ufwListingLongest = 5 * time.Minute

// ufwListingTimeout bounds a run, which no one page's deadline does.
const ufwListingTimeout = 30 * time.Second

type ufwListing struct {
	state string
	at    time.Time
	out   string
}

// ufwRun is a listing being printed for everyone who found one state.
type ufwRun struct {
	done chan struct{}
	out  string
	err  error
}

type ufwListings struct {
	mu   sync.Mutex
	kept map[string]ufwListing
	runs map[string]*ufwRun
	// gen moves on every change the dashboard makes, so a run begun before
	// one is neither kept nor joined after it.
	gen uint64
	// state is ufwState, or a test's stand-in for it.
	state func(context.Context, commandRunner) string
}

type commandRunner = func(ctx context.Context, name string, args ...string) (string, error)

var listings = &ufwListings{state: ufwState}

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
	if state := l.state(ctx, run); state != "" {
		l.mu.Lock()
		out, ok := l.found(form, state, began)
		l.mu.Unlock()
		if ok {
			return out, nil
		}
	}
	alone := hostexec.WithoutSharedReads(ctx)
	began = time.Now()
	state := l.state(alone, run)
	if state == "" {
		return run(ctx, "ufw", "status", form)
	}
	l.mu.Lock()
	if out, ok := l.found(form, state, began); ok {
		l.mu.Unlock()
		return out, nil
	}
	key := form + "\x00" + state
	flight := l.runs[key]
	if flight == nil {
		flight = &ufwRun{done: make(chan struct{})}
		if l.runs == nil {
			l.runs = map[string]*ufwRun{}
		}
		l.runs[key] = flight
		go l.fly(context.WithoutCancel(alone), run, form, key, flight, ufwListing{state: state, at: began}, l.gen)
	}
	l.mu.Unlock()
	select {
	case <-flight.done:
		return flight.out, flight.err
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

// found is the listing kept under a state. Must be called with l.mu held.
func (l *ufwListings) found(form, state string, now time.Time) (string, bool) {
	kept, ok := l.kept[form]
	return kept.out, ok && kept.state == state && now.Sub(kept.at) < ufwListingLongest
}

// fly prints a listing for everyone waiting on flight. It is detached from the
// page that began it: a closed tab does not end the others' read.
func (l *ufwListings) fly(ctx context.Context, run commandRunner, form, key string, flight *ufwRun, listing ufwListing, gen uint64) {
	defer close(flight.done)
	ctx, cancel := context.WithTimeout(ctx, ufwListingTimeout)
	defer cancel()
	flight.err = safego.Try(nil, "ufw listing", func() error {
		var err error
		flight.out, err = run(ctx, "ufw", "status", form)
		return err
	})
	listing.out = flight.out
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.runs[key] == flight {
		delete(l.runs, key)
	}
	// Kept under the state read before it ran: a change made meanwhile leaves
	// a listing that no later state matches.
	if flight.err == nil && gen == l.gen && listing.agrees() {
		if l.kept == nil {
			l.kept = map[string]ufwListing{}
		}
		l.kept[form] = listing
	}
}

// agrees says a listing and the state it is filed under are of one moment.
// Loading its rules again, ufw takes its chains down and puts them back
// without touching a file: "inactive" is what it prints just then, under a
// state that is back as it was a moment later.
func (l ufwListing) agrees() bool {
	loaded := true
	for _, chain := range []string{"ufw-user-input", "ufw-user-output", "ufw-user-forward"} {
		loaded = loaded && strings.Contains(l.state, chain)
	}
	return strings.Contains(l.out, "Status: active") == loaded
}

// forget drops what is kept and lets no run under way be kept or joined, after
// a change to the firewall made here.
func (l *ufwListings) forget() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.gen++
	clear(l.kept)
	clear(l.runs)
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
	chains, ok := ufwChains(ctx, run)
	if !ok {
		return ""
	}
	return b.String() + chains
}

// ufwChains names the chains of ufw's that are loaded, of either family.
func ufwChains(ctx context.Context, run commandRunner) (string, bool) {
	hostexec.Ahead(ctx, hostexec.Question("iptables-save", "-t", "filter"), hostexec.Question("ip6tables-save", "-t", "filter"))
	var b strings.Builder
	for _, save := range []string{"iptables-save", "ip6tables-save"} {
		out, err := run(ctx, save, "-t", "filter")
		if err != nil {
			return "", false
		}
		var chains []string
		for _, m := range ufwChain.FindAllStringSubmatch(out, -1) {
			chains = append(chains, m[1])
		}
		slices.Sort(chains)
		fmt.Fprintf(&b, "%s %s\n", save, strings.Join(chains, " "))
	}
	return b.String(), true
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
