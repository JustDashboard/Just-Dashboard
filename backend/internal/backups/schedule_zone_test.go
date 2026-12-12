package backups

import (
	"errors"
	"testing"
	"time"
)

func TestScheduleTimeZoneNamesTheClockRunsFireOn(t *testing.T) {
	noLink := func(string) (string, error) { return "", errors.New("not a link") }
	noFile := func(string) ([]byte, error) { return nil, errors.New("no file") }
	link := func(to string) func(string) (string, error) {
		return func(string) (string, error) { return to, nil }
	}
	file := func(body string) func(string) ([]byte, error) {
		return func(string) ([]byte, error) { return []byte(body), nil }
	}
	env := func(values map[string]string) func(string) (string, bool) {
		return func(name string) (string, bool) {
			value, ok := values[name]
			return value, ok
		}
	}
	zone := func(name string) *time.Location {
		loc, err := time.LoadLocation(name)
		if err != nil {
			t.Fatal(err)
		}
		return loc
	}
	now := time.Date(2026, 12, 12, 3, 0, 0, 0, time.UTC)
	berlin, paris, newYork := zone("Europe/Berlin"), zone("Europe/Paris"), zone("America/New_York")
	cases := []struct {
		name     string
		env      map[string]string
		readlink func(string) (string, error)
		readFile func(string) ([]byte, error)
		local    *time.Location
		want     string
	}{
		{"TZ", map[string]string{"TZ": "Europe/Berlin"}, noLink, noFile, berlin, "Europe/Berlin"},
		{"TZ with a colon", map[string]string{"TZ": ":Europe/Berlin"}, noLink, noFile, berlin, "Europe/Berlin"},
		{"TZ as a zone file", map[string]string{"TZ": "/usr/share/zoneinfo/Europe/Berlin"}, noLink, noFile, berlin, "Europe/Berlin"},
		{"empty TZ is UTC", map[string]string{"TZ": ""}, noLink, noFile, time.UTC, "UTC"},
		{"TZ wins over the link", map[string]string{"TZ": "Asia/Tokyo"}, link("/usr/share/zoneinfo/Europe/Paris"), noFile, zone("Asia/Tokyo"), "Asia/Tokyo"},
		{"the link", nil, link("/usr/share/zoneinfo/Europe/Paris"), noFile, paris, "Europe/Paris"},
		{"a relative link", nil, link("../usr/share/zoneinfo/Europe/Paris"), noFile, paris, "Europe/Paris"},
		{"/etc/timezone", nil, noLink, file("America/New_York\n"), newYork, "America/New_York"},
		// Go reads /etc/localtime, not /etc/timezone: a stale /etc/timezone
		// beside a copied zone file, or one with no zone file at all (Go then
		// runs on UTC), must not name a clock the runs do not fire on.
		{"a stale /etc/timezone", nil, noLink, file("America/New_York\n"), berlin, "Etc/GMT-1"},
		{"/etc/timezone without a zone file", nil, noLink, file("Europe/Berlin\n"), time.UTC, "UTC"},
		{"a link time.Local did not follow", nil, link("/usr/share/zoneinfo/Europe/Paris"), noFile, time.UTC, "UTC"},
		{"an unknown TZ leaves Go on UTC", map[string]string{"TZ": "Not/AZone"}, noLink, noFile, time.UTC, "UTC"},
		{"nothing named, UTC", nil, noLink, noFile, time.UTC, "UTC"},
		{"nothing named, whole hours", nil, noLink, noFile, time.FixedZone("EET", 2*3600), "Etc/GMT-2"},
		{"nothing named, half an hour", nil, noLink, noFile, time.FixedZone("IST", 5*3600+1800), ""},
	}
	for _, c := range cases {
		if got, _ := scheduleTimeZone(env(c.env), c.readlink, c.readFile, c.local, now); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}

	// A name is kept for the year its clock was compared over. An offset is
	// kept only until the clock changes: Berlin's +1 in December is +2 from
	// the last Sunday of March, and the answer must not outlive that.
	if _, until := scheduleTimeZone(env(nil), link("/usr/share/zoneinfo/Europe/Paris"), noFile, paris, now); !until.Equal(now.AddDate(1, 0, 0)) {
		t.Errorf("a name is kept until %v, want a year", until)
	}
	name, until := scheduleTimeZone(env(nil), noLink, file("America/New_York\n"), berlin, now)
	if change := time.Date(2027, 3, 28, 1, 0, 0, 0, time.UTC); name != "Etc/GMT-1" || !until.Equal(change) {
		t.Errorf("Berlin's winter offset is %q until %v, want Etc/GMT-1 until %v", name, until, change)
	}
	summer, _ := scheduleTimeZone(env(nil), noLink, noFile, berlin, until)
	if summer != "Etc/GMT-2" {
		t.Errorf("Berlin's offset after the change is %q, want Etc/GMT-2", summer)
	}
	if _, until := scheduleTimeZone(env(nil), noLink, noFile, time.FixedZone("EET", 2*3600), now); !until.Equal(now.AddDate(1, 0, 0)) {
		t.Errorf("a fixed offset is kept until %v, want a year", until)
	}
}

func TestScheduleTimeZoneTellsZonesApartByTheirChangesOfTheClocks(t *testing.T) {
	// The same offset in December, not in July: a name is only taken for a
	// clock that agrees all year.
	london, _ := time.LoadLocation("Europe/London")
	now := time.Date(2026, 12, 12, 3, 0, 0, 0, time.UTC)
	if sameClock(london, time.UTC, now) {
		t.Fatal("London's summer time was read as UTC")
	}
	// Beirut and Athens keep the same offsets but change their clocks hours
	// apart (22:00 and 01:00 UTC, either side of midnight): a look once a day
	// at one time read them as one clock.
	beirut, _ := time.LoadLocation("Asia/Beirut")
	athens, _ := time.LoadLocation("Europe/Athens")
	if sameClock(beirut, athens, now) {
		t.Fatal("Beirut's changes of the clocks were read as Athens's")
	}
	tokyo, _ := time.LoadLocation("Asia/Tokyo")
	if !sameClock(tokyo, time.FixedZone("JST", 9*3600), now) {
		t.Fatal("a zone without changes of the clocks is not its own offset")
	}
	if !sameClock(time.UTC, time.UTC, now) {
		t.Fatal("UTC is not its own clock")
	}
}
