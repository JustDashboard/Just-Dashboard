package dockerx

import (
	"strings"
	"time"
)

// An exit was asked for when one of two things Docker writes only for a
// request names it, the rule the browser's settleAskedExits draws for the
// container and stack pages (lib/docker-events.ts), so a deployment's pages,
// its stored record and the host's alerts say the same of one exit:
//
//   - a kill of the same container moments before it whose signal ends a
//     process (KillEndsProcess), as `docker stop`, `docker restart` and
//     `docker kill` send. A HUP or a USR1 asks for a reload, and an exit
//     after one is the program's own;
//   - the `stop` Docker writes once a stopped container is down, which names
//     a stop whose grace outran the kill's window and an image's own stop
//     signal (`STOPSIGNAL SIGWINCH`). The stop and the exit are written by
//     two goroutines once the container is down, so either can come first:
//     Docker 29 writes the stop a few milliseconds before the die.
//
// Neither comes before a crash or the kernel's OOM kill (`oom`). And neither
// reaches across a start of the container, or another exit: the process a
// start began is not the one the kill asked to end, so a restart whose new
// process crashes on boot is a crash, and a kill is answered by one exit — a
// start the stream dropped does not lend it to the next. Docker writes no
// stop for a container that is not running.

// KillExplainsExitWithin is how long after a kill that ends a process the
// container's exit is still the one it asked for: a stop's grace period, with
// room (the browser's ASKED_EXIT_MS).
const KillExplainsExitWithin = 30 * time.Second

// StopNamesExitWithin is how far from an exit, before or after it, the `stop`
// that answered it is written: the moment the container is down (the
// browser's STOP_NEAR_EXIT_MS).
const StopNamesExitWithin = 2 * time.Second

// KillEndsProcess reports whether a kill asked for the process to end: KILL,
// TERM, INT and QUIT, by number or name, as Docker writes the signal it sent.
// A kill with no signal said is from a record that did not keep it, and
// counts.
func KillEndsProcess(signal string) bool {
	if signal == "" {
		return true
	}
	name := strings.TrimPrefix(strings.ToUpper(strings.TrimSpace(signal)), "SIG")
	switch name {
	case "2", "3", "9", "15", "INT", "QUIT", "KILL", "TERM":
		return true
	}
	return false
}

// stopNamesExit says whether a stop at one time answered an exit at another.
func stopNamesExit(stop, exit time.Time) bool {
	gap := stop.Sub(exit)
	return gap >= -StopNamesExitWithin && gap <= StopNamesExitWithin
}

// asked is what a stream has said of one container since it last started:
// the last kill that asked its process to end, the last stop, and when that
// start was.
type asked struct {
	kill, stop, start time.Time
}

// askedLedger reads a stream's events in order and remembers, per container,
// what asked its process to end, so the exit that follows is known for the
// one asked for. An exit whose stop comes after it is the reader's to settle
// once the stop arrives.
type askedLedger map[string]asked

// note reads one event and reports, for a `die`, whether a kill or a stop
// heard before it asked for it.
func (l askedLedger) note(key string, ev Event) bool {
	switch ev.Action {
	case "kill":
		if KillEndsProcess(ev.Signal) {
			mark := l[key]
			mark.kill = ev.Time
			l[key] = mark
			l.forgetOld(ev.Time)
		}
	case "stop":
		mark := l[key]
		mark.stop = ev.Time
		l[key] = mark
		l.forgetOld(ev.Time)
	case "die":
		mark, ok := l[key]
		if !ok {
			return false
		}
		killed := !mark.kill.IsZero() && !ev.Time.Before(mark.kill) && ev.Time.Sub(mark.kill) <= KillExplainsExitWithin
		stopped := !mark.stop.IsZero() && stopNamesExit(mark.stop, ev.Time)
		// Answered: the next exit needs an ask of its own.
		l[key] = asked{start: mark.start}
		return killed || stopped
	case "start":
		// A new process: whatever was asked of the last one has been
		// answered.
		l[key] = asked{start: ev.Time}
		l.forgetOld(ev.Time)
	case "destroy":
		delete(l, key)
	}
	return false
}

// startedAt is when the container last started, as far as the stream has
// said: zero when it has not.
func (l askedLedger) startedAt(key string) time.Time { return l[key].start }

func (l askedLedger) forgetOld(now time.Time) {
	if len(l) < 1024 {
		return
	}
	// A container's start is forgotten with what was asked of it, which
	// costs only an exit an old stop could otherwise not reach past.
	for key, mark := range l {
		if now.Sub(mark.kill) > KillExplainsExitWithin && now.Sub(mark.stop) > StopNamesExitWithin {
			delete(l, key)
		}
	}
}

func askedKey(ev Event) string {
	if ev.ID != "" {
		return ev.ID
	}
	return ev.Name
}

// settleAsked is an exit somebody asked for drawn as the stop it was: a
// notice rather than an error, its status still said, and Requested set, as
// the store sets it on the row.
func settleAsked(ev Event) Event {
	ev.Requested = true
	if ev.Level == "error" {
		ev.Level = "notice"
	}
	return ev
}

// SettleAskedExits is the events with every exit that was asked for settled
// as a stop, by the rule above: a row the store already judged (Requested), a
// kill that ends a process up to KillExplainsExitWithin before it, or a stop
// within StopNamesExitWithin of it, either way, with no start or other exit
// of the container between. The order of the list does not matter, and the
// list is not changed: the settled exits are copies.
func SettleAskedExits(events []Event) []Event {
	kills := map[string][]time.Time{}
	stops := map[string][]time.Time{}
	turns := map[string][]time.Time{}
	for _, ev := range events {
		if ev.Type != "container" {
			continue
		}
		key := askedKey(ev)
		switch {
		case ev.Action == "kill" && KillEndsProcess(ev.Signal):
			kills[key] = append(kills[key], ev.Time)
		case ev.Action == "stop":
			stops[key] = append(stops[key], ev.Time)
		case ev.Action == "start" || ev.Action == "die":
			turns[key] = append(turns[key], ev.Time)
		}
	}
	turnedBetween := func(key string, a, b time.Time) bool {
		if b.Before(a) {
			a, b = b, a
		}
		for _, at := range turns[key] {
			if at.After(a) && at.Before(b) {
				return true
			}
		}
		return false
	}
	out := make([]Event, len(events))
	for i, ev := range events {
		out[i] = ev
		if ev.Type != "container" || ev.Action != "die" {
			continue
		}
		key := askedKey(ev)
		asked := ev.Requested
		for _, at := range kills[key] {
			if !at.After(ev.Time) && ev.Time.Sub(at) <= KillExplainsExitWithin && !turnedBetween(key, at, ev.Time) {
				asked = true
			}
		}
		for _, at := range stops[key] {
			if stopNamesExit(at, ev.Time) && !turnedBetween(key, at, ev.Time) {
				asked = true
			}
		}
		if asked {
			out[i] = settleAsked(ev)
		}
	}
	return out
}

// ExitSettler settles exits one at a time as a stream delivers them: by the
// kill or the stop heard before each. An exit only a stop written after it
// names is settled where the list is read again (SettleAskedExits), not as it
// passes.
type ExitSettler struct {
	ledger askedLedger
}

// NewExitSettler starts a settler with nothing heard.
func NewExitSettler() *ExitSettler { return &ExitSettler{ledger: askedLedger{}} }

// Settle reads the next event of the stream and returns it, settled when it
// is an exit a kill or a stop just before it asked for.
func (s *ExitSettler) Settle(ev Event) Event {
	if ev.Type != "container" {
		return ev
	}
	if s.ledger.note(askedKey(ev), ev) {
		return settleAsked(ev)
	}
	return ev
}
