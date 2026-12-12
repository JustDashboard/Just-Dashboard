package backups

import (
	"fmt"
	"os"
	"strings"
	"time"
)

// ScheduleTimeZone is the zone a schedule's times are read in, by a name a
// browser can show times in: the backend's own clock (NextScheduled reads
// time.Local), which in the shipped container is not the server's unless
// the operator gave it TZ. It answers "" when no name can be told.
func ScheduleTimeZone() string {
	return scheduleTimeZone(os.LookupEnv, os.Readlink, os.ReadFile, time.Now().In(time.Local))
}

func scheduleTimeZone(
	env func(string) (string, bool),
	readlink func(string) (string, error),
	readFile func(string) ([]byte, error),
	now time.Time,
) string {
	known := func(zone string) bool {
		_, err := time.LoadLocation(zone)
		return zone != "" && err == nil
	}
	// Go reads TZ first: set and empty is UTC, and a leading colon is allowed.
	if tz, set := env("TZ"); set {
		tz = strings.TrimPrefix(tz, ":")
		if tz == "" {
			return "UTC"
		}
		if known(tz) {
			return tz
		}
	} else {
		if path, err := readlink("/etc/localtime"); err == nil {
			if _, zone, ok := strings.Cut(path, "/zoneinfo/"); ok && known(zone) {
				return zone
			}
		}
		if raw, err := readFile("/etc/timezone"); err == nil {
			if zone := strings.TrimSpace(string(raw)); known(zone) {
				return zone
			}
		}
	}
	// A zone with no name to find: its offset now, which is right until a
	// change of the clocks, and only in whole hours, which Etc/ can name.
	_, offset := now.Zone()
	switch {
	case offset == 0:
		return "UTC"
	case offset%3600 == 0:
		// Etc/ zones count the other way: Etc/GMT-2 is two hours ahead.
		return fmt.Sprintf("Etc/GMT%+d", -offset/3600)
	}
	return ""
}
