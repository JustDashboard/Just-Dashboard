package backups

import (
	"errors"
	"testing"
	"time"
)

func TestScheduleTimeZoneNamesTheClockRunsFireOn(t *testing.T) {
	noLink := func(string) (string, error) { return "", errors.New("not a link") }
	noFile := func(string) ([]byte, error) { return nil, errors.New("no file") }
	env := func(values map[string]string) func(string) (string, bool) {
		return func(name string) (string, bool) {
			value, ok := values[name]
			return value, ok
		}
	}
	utc := time.Date(2026, 12, 12, 3, 0, 0, 0, time.UTC)
	plusTwo := time.Date(2026, 12, 12, 3, 0, 0, 0, time.FixedZone("EET", 2*3600))
	cases := []struct {
		name     string
		env      map[string]string
		readlink func(string) (string, error)
		readFile func(string) ([]byte, error)
		now      time.Time
		want     string
	}{
		{"TZ", map[string]string{"TZ": "Europe/Berlin"}, noLink, noFile, utc, "Europe/Berlin"},
		{"TZ with a colon", map[string]string{"TZ": ":Europe/Berlin"}, noLink, noFile, utc, "Europe/Berlin"},
		{"empty TZ is UTC", map[string]string{"TZ": ""}, noLink, noFile, plusTwo, "UTC"},
		{"TZ wins over the link", map[string]string{"TZ": "Asia/Tokyo"}, func(string) (string, error) { return "/usr/share/zoneinfo/Europe/Paris", nil }, noFile, utc, "Asia/Tokyo"},
		{"the link", nil, func(string) (string, error) { return "/usr/share/zoneinfo/Europe/Paris", nil }, noFile, utc, "Europe/Paris"},
		{"/etc/timezone", nil, noLink, func(string) ([]byte, error) { return []byte("America/New_York\n"), nil }, utc, "America/New_York"},
		{"nothing named, UTC", nil, noLink, noFile, utc, "UTC"},
		{"nothing named, whole hours", nil, noLink, noFile, plusTwo, "Etc/GMT-2"},
		{"nothing named, half an hour", nil, noLink, noFile, time.Date(2026, 12, 12, 3, 0, 0, 0, time.FixedZone("IST", 5*3600+1800)), ""},
		{"an unknown TZ", map[string]string{"TZ": "Not/AZone"}, noLink, noFile, utc, "UTC"},
	}
	for _, c := range cases {
		if got := scheduleTimeZone(env(c.env), c.readlink, c.readFile, c.now); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}
