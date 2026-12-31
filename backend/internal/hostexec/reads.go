package hostexec

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// A page asks the server several questions at once, and many of them are
// answered from the same command: opening Network ran `ufw status` three times
// (nine processes each), `wg show` seven times and `ip route get` five, one
// beside the other. Reads lets the questions of read requests share a run.
//
// Only a context marked with WithSharedReads takes part, which the API gives
// to GET requests and to nothing else: whoever is changing the server, and
// every loop, runs its commands itself. Only a command sharedRead knows to be
// a plain question about how things stand is shared; one that measures
// (counters, rates) never is, since the point of asking twice is the
// difference. And a run is only ever handed to somebody who asked after the
// last change the dashboard made (ForgetReads).

// readsKept is how old a shared answer may be, counted from when its command
// started. It is shorter than any page's poll, so a poll always asks the
// server, and about as long as the slowest of these commands takes: within one
// page's opening an answer is the server's own of a moment ago.
const readsKept = 3 * time.Second

// readsLongest bounds a shared run, which no one request's deadline does.
const readsLongest = 30 * time.Second

// readLargest is the longest answer kept; a longer one is only handed to who
// is waiting for it.
const readLargest = 1 << 20

type sharedReadsKey struct{}

// WithSharedReads marks ctx as a read request's.
func WithSharedReads(ctx context.Context) context.Context {
	return context.WithValue(ctx, sharedReadsKey{}, true)
}

// WithoutSharedReads takes the mark off again: whoever has it runs its commands
// itself. A reader that keeps what it worked out for longer than readsKept asks
// this way. A shared run may have begun before the moment the answer is filed
// under, and would be believed for as long as the reader keeps it.
func WithoutSharedReads(ctx context.Context) context.Context {
	if !SharesReads(ctx) {
		return ctx
	}
	return context.WithValue(ctx, sharedReadsKey{}, false)
}

// SharesReads reports whether ctx is a read request's, for a reader that keeps
// what it worked out from a command and must not where a change asks.
func SharesReads(ctx context.Context) bool {
	on, _ := ctx.Value(sharedReadsKey{}).(bool)
	return on
}

// Read is one command that asks the server something and whose two outputs
// matter apart, or whose environment does.
type Read struct {
	// Near runs it as Command does, on this side where the tool is here;
	// otherwise it always runs on the host, as CommandOnHost does.
	Near bool
	// Env is added to the environment the command would have.
	Env  []string
	Name string
	Args []string

	// merged has both outputs in one, in the order they were written.
	merged bool
}

// Run runs the command, or hands on what another read request's run of the
// very same command printed. See CombinedOnHost for when.
func (r Read) Run(ctx context.Context) (stdout, stderr string, err error) {
	return reads.ask(ctx, r)
}

func (r Read) key() string {
	var b strings.Builder
	fmt.Fprintf(&b, "%t\x00%t\x00%s\x00%s", r.Near, r.merged, strings.Join(r.Env, "\x01"), r.Name)
	for _, a := range r.Args {
		b.WriteString("\x00" + a)
	}
	return b.String()
}

type readFlight struct {
	started     time.Time
	done        chan struct{}
	out, errOut string
	err         error
}

type readShare struct {
	mu sync.Mutex
	// flights holds the runs under way and the ones begun in the last
	// readsKept that have answered. A change empties it, so nothing begun
	// before a change is found by who asks after it.
	flights map[string]*readFlight
	run     func(ctx context.Context, r Read) (stdout, stderr string, err error)
	now     func() time.Time
}

var reads = &readShare{flights: map[string]*readFlight{}, run: runRead, now: time.Now}

// CombinedOnHost runs a command on the host and returns what it printed on
// both of its outputs, with the error as os/exec gives it. A read request's
// plain question may be answered by a run another one began within the last few
// seconds. Any other command run outside a read request may change the server,
// so what was kept is forgotten once it has run.
func CombinedOnHost(ctx context.Context, name string, args ...string) (string, error) {
	out, _, err := reads.ask(ctx, Read{Name: name, Args: args, merged: true})
	return out, err
}

// Question is what CombinedOnHost asks, for Ahead.
func Question(name string, args ...string) Read { return Read{Name: name, Args: args, merged: true} }

// Ahead begins what a read request is about to ask one after another, and does
// not wait: each question then finds its own run under way, so a page takes as
// long as its slowest command and not as all of them. It is a hint alone. Not
// in a read request, for a command that is not shared, or for a tool the
// server does not have, nothing is begun and whoever asks runs it as ever.
func Ahead(ctx context.Context, questions ...Read) {
	if !SharesReads(ctx) || ctx.Err() != nil {
		return
	}
	for _, r := range questions {
		if sharedRead(r.Name, r.Args) && (r.Near || AvailableOnHost(r.Name)) {
			reads.flight(r)
		}
	}
}

// ForgetReads drops every shared answer, and keeps the runs under way from
// being handed to anyone who asks from now on. The API calls it around every
// request that is not a read, and before such a request is answered, so what a
// person has just changed is never shown to them as it was.
func ForgetReads() { reads.forget() }

func (s *readShare) forget() {
	s.mu.Lock()
	clear(s.flights)
	s.mu.Unlock()
}

func (s *readShare) ask(ctx context.Context, r Read) (string, string, error) {
	if !SharesReads(ctx) {
		// Whoever is changing the server, or a loop, which might be.
		if !sharedRead(r.Name, r.Args) && !onlyMeasures(r.Name) {
			defer s.forget()
		}
		return s.run(ctx, r)
	}
	if !sharedRead(r.Name, r.Args) {
		return s.run(ctx, r)
	}
	flight := s.flight(r)
	select {
	case <-flight.done:
		return flight.out, flight.errOut, flight.err
	case <-ctx.Done():
		return "", "", ctx.Err()
	}
}

// flight is the run that answers r: the one under way or just over, or a new
// one.
func (s *readShare) flight(r Read) *readFlight {
	key := r.key()
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	flight := s.flights[key]
	if flight == nil || now.Sub(flight.started) >= readsKept {
		flight = &readFlight{started: now, done: make(chan struct{})}
		s.flights[key] = flight
		go s.fly(key, flight, r)
	}
	return flight
}

// fly runs a command for everyone waiting on flight. It is detached from the
// request that began it: a closed tab does not end the others' read.
func (s *readShare) fly(key string, flight *readFlight, r Read) {
	defer close(flight.done)
	ctx, cancel := context.WithTimeout(context.Background(), readsLongest)
	defer cancel()
	flight.out, flight.errOut, flight.err = s.run(ctx, r)
	// A tool that ran and said no has answered: there is no such table, the
	// unit is not active. One that could not be run or was cut short has not,
	// which is all who is waiting can be told, and the next question asks
	// again.
	var no *exec.ExitError
	answered := flight.err == nil || errors.As(flight.err, &no) && no.Exited() && ctx.Err() == nil
	if !answered || printsKeys(r.Name, r.Args) || len(flight.out)+len(flight.errOut) > readLargest {
		s.drop(key, flight)
		return
	}
	// The answer goes by itself, asked for again or not: a page that is closed
	// leaves nothing of what the server's tools said in memory.
	time.AfterFunc(readsKept-s.now().Sub(flight.started), func() { s.drop(key, flight) })
}

// drop takes a run off the share, if it is still the one there.
func (s *readShare) drop(key string, flight *readFlight) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.flights[key] == flight {
		delete(s.flights, key)
	}
}

func runRead(ctx context.Context, r Read) (string, string, error) {
	build := CommandOnHost
	if r.Near {
		build = Command
	}
	cmd := build(ctx, r.Name, r.Args...)
	if len(r.Env) > 0 {
		cmd.Env = append(cmd.Environ(), r.Env...)
	}
	var out, errOut bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errOut
	if r.merged {
		cmd.Stderr = &out
	}
	// The whole group is stopped with the context: a tool that forked would
	// otherwise go on after its caller had given up on it.
	_, err := RunGroup(ctx, cmd, 200*time.Millisecond)
	return out.String(), errOut.String(), err
}

// onlyMeasures are tools that change nothing whatever they are given, and
// whose every run is wanted for itself.
func onlyMeasures(name string) bool {
	return slices.Contains([]string{"ss", "journalctl", "last", "lastb", "wtmpdb", "ping", "bridge", "modinfo", "bpftool"}, filepath.Base(name))
}

// printsKeys reports whether a command that is shared prints private keys.
// Requests that ask while it runs still wait for the one run; nothing of it is
// kept once it is over.
func printsKeys(name string, args []string) bool {
	if i := slices.Index(args, "--"); i > 0 && filepath.Base(name) == "nsenter" && len(args) > i+1 {
		return printsKeys(args[i+1], args[i+2:])
	}
	return filepath.Base(name) == "wg" && slices.ContainsFunc(args, func(a string) bool {
		return a == "dump" || a == "private-key" || a == "preshared-keys"
	})
}

// sharedRead reports whether a command only asks how the server is set up. It
// is a list of what is known, not a guess at what is harmless: anything it
// does not recognise runs on its own.
func sharedRead(name string, args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch filepath.Base(name) {
	case "nsenter":
		// The same question asked inside another process's network.
		if i := slices.Index(args, "--"); i > 0 && len(args) > i+1 {
			return sharedRead(args[i+1], args[i+2:])
		}
	case "ip":
		return ipRead(args)
	case "wg":
		return args[0] == "show"
	case "ufw":
		return args[0] == "status" || args[0] == "show" ||
			args[0] == "app" && len(args) > 1 && (args[1] == "list" || args[1] == "info")
	case "firewall-cmd":
		return !slices.ContainsFunc(args, func(a string) bool {
			for _, asks := range []string{"--state", "--version", "--list-", "--get-", "--info-", "--query-", "--zone=", "--policy=", "--permanent"} {
				if strings.HasPrefix(a, asks) {
					return false
				}
			}
			return true
		})
	case "iptables", "ip6tables":
		// -v and -x are the packet counters.
		return args[0] == "-S" || args[0] == "-L" && !slices.Contains(args, "-v") || args[0] == "-V"
	case "iptables-save", "ip6tables-save":
		return slices.Equal(args, []string{"-t", "filter"})
	case "nft":
		for i, a := range args {
			if !strings.HasPrefix(a, "-") {
				return a == "list" && !slices.Contains(args[i:], "counters")
			}
			if a != "-j" && a != "-t" && a != "-a" && a != "-n" {
				return false
			}
		}
	case "ss":
		// Who listens and who is connected; with -i it is a measurement.
		return strings.HasPrefix(args[0], "-") && !strings.ContainsAny(args[0], "ieK") &&
			!slices.ContainsFunc(args[1:], func(a string) bool {
				return strings.HasPrefix(a, "-") && len(a) != 2 || a == "-i" || a == "-e" || a == "-K"
			})
	case "sysctl":
		return !slices.ContainsFunc(args, func(a string) bool {
			return strings.Contains(a, "=") || strings.HasPrefix(a, "-") && a != "-n" && a != "-e"
		})
	case "systemctl":
		return slices.Contains([]string{"show", "cat", "is-active", "is-enabled", "is-failed", "is-system-running",
			"list-units", "list-unit-files", "list-timers", "list-sockets"}, args[0])
	case "sshd":
		return args[0] == "-T" || args[0] == "-V"
	case "nginx":
		// -T prints the configuration it has read; -t is a verdict on files
		// somebody is in the middle of writing.
		return args[0] == "-T" && len(args) == 1 || args[0] == "-V" || args[0] == "-v"
	case "who":
		return args[0] == "-u"
	case "loginctl":
		return args[0] == "list-sessions" || args[0] == "show-session"
	case "resolvectl":
		return args[0] == "status"
	case "tailscale":
		return args[0] == "status" || args[0] == "version"
	}
	return false
}

// ipRead reports whether an ip(8) command shows or looks something up. Its
// options come first, and one that repeats or measures (-s, -batch) is refused.
func ipRead(args []string) bool {
	for len(args) > 0 && strings.HasPrefix(args[0], "-") {
		switch args[0] {
		case "-j", "-d", "-4", "-6", "-o":
			args = args[1:]
		case "-n", "-netns":
			if len(args) < 2 {
				return false
			}
			args = args[2:]
		default:
			return false
		}
	}
	if len(args) < 2 || args[0] == "monitor" {
		return false
	}
	return slices.Contains([]string{"show", "list", "ls", "get"}, args[1])
}
