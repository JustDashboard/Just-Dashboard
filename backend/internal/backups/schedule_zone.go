package backups

import (
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

// ScheduleTimeZone is the zone a schedule's times are read in, by a name a
// browser can show times in: the backend's own clock (NextScheduled reads
// time.Local), which in the shipped container is not the server's unless
// the operator gave it TZ. It answers "" when no name can be told. The
// answer is kept until it may no longer hold: a name for the year its clock
// was compared over, an offset only until time.Local next changes its clocks.
func ScheduleTimeZone() string {
	now := time.Now()
	scheduleZoneMu.Lock()
	defer scheduleZoneMu.Unlock()
	if now.Before(scheduleZoneUntil) {
		return scheduleZone
	}
	scheduleZone, scheduleZoneUntil = scheduleTimeZone(os.LookupEnv, os.Readlink, os.ReadFile, time.Local, now)
	return scheduleZone
}

// The lock is held only to read two words, or for the few file reads a fresh
// answer takes, once a year or at a change of the clocks.
var (
	scheduleZoneMu    sync.Mutex
	scheduleZone      string
	scheduleZoneUntil time.Time
)

func scheduleTimeZone(
	env func(string) (string, bool),
	readlink func(string) (string, error),
	readFile func(string) ([]byte, error),
	local *time.Location,
	now time.Time,
) (string, time.Time) {
	// The names the system gives, in the order Go reads them: TZ (set and
	// empty is UTC, a leading colon is allowed, a path names a zone file),
	// then the zone file /etc/localtime links to, then /etc/timezone. Each
	// is only a guess at what time.Local holds: /etc/localtime may be a copy
	// rather than a link, /etc/timezone may be stale or present without
	// /etc/localtime (Go then runs on UTC), and an unknown TZ leaves Go on
	// UTC. So a name is taken only if its clock is time.Local's for the
	// coming year, change of the clocks included.
	var names []string
	if tz, set := env("TZ"); set {
		tz = strings.TrimPrefix(tz, ":")
		if _, zone, ok := strings.Cut(tz, "/zoneinfo/"); ok {
			tz = zone
		}
		if tz == "" {
			tz = "UTC"
		}
		names = append(names, tz)
	}
	if path, err := readlink("/etc/localtime"); err == nil {
		if _, zone, ok := strings.Cut(path, "/zoneinfo/"); ok {
			names = append(names, zone)
		}
	}
	if raw, err := readFile("/etc/timezone"); err == nil {
		names = append(names, strings.TrimSpace(string(raw)))
	}
	year := now.AddDate(1, 0, 0)
	for _, name := range names {
		if zone, err := time.LoadLocation(name); name != "" && err == nil && sameClock(zone, local, now) {
			return name, year
		}
	}
	// A clock with no name to find: its offset now, which is right until a
	// change of the clocks, and only in whole hours, which Etc/ can name.
	until := year
	if _, end := now.In(local).ZoneBounds(); !end.IsZero() && end.Before(until) {
		until = end
	}
	_, offset := now.In(local).Zone()
	switch {
	case offset == 0:
		return "UTC", until
	case offset%3600 == 0:
		// Etc/ zones count the other way: Etc/GMT-2 is two hours ahead.
		return fmt.Sprintf("Etc/GMT%+d", -offset/3600), until
	}
	return "", until
}

// sameClock says whether two zones read the same wall time at every moment
// of the coming year. It walks from one change of the clocks to the next in
// either zone (ZoneBounds), so two zones that change hours apart, on the same
// day or either side of midnight, are told apart.
func sameClock(a, b *time.Location, now time.Time) bool {
	until := now.AddDate(1, 0, 1)
	for at := now; at.Before(until); {
		_, x := at.In(a).Zone()
		_, y := at.In(b).Zone()
		if x != y {
			return false
		}
		_, endA := at.In(a).ZoneBounds()
		_, endB := at.In(b).ZoneBounds()
		next := endA
		if next.IsZero() || (!endB.IsZero() && endB.Before(next)) {
			next = endB
		}
		if next.IsZero() || !next.After(at) {
			return true
		}
		at = next
	}
	return true
}
