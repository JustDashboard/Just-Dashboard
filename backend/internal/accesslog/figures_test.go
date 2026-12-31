package accesslog

import (
	"fmt"
	"math/rand/v2"
	"reflect"
	"testing"
	"time"
)

// trafficOf is n requests over an hour the way a public site gets them: a
// few hundred paths and visitors, crawlers, scanners, and failures.
func trafficOf(n int, start time.Time) []Entry {
	pick := rand.New(rand.NewPCG(7, 11))
	agents := []string{"Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0", "Mozilla/5.0 (iPhone) Safari/605.1.15",
		"Googlebot/2.1 (+http://www.google.com/bot.html)", "curl/8.5.0", ""}
	paths := []string{"/", "/login", "/static/app.js", "/wp-login.php", "/.env", "/items/%d", "/feed.xml"}
	statuses := []int{200, 200, 200, 304, 301, 404, 403, 500, 502}
	out := make([]Entry, n)
	for i := range out {
		path := paths[pick.IntN(len(paths))]
		if path == "/items/%d" {
			path = fmt.Sprintf(path, pick.IntN(400))
		}
		e := entry(start.Add(time.Duration(i)*time.Hour/time.Duration(n)), "GET", path, statuses[pick.IntN(len(statuses))], 0)
		e.RemoteIP = fmt.Sprintf("203.0.113.%d", pick.IntN(250))
		e.UserAgent = agents[pick.IntN(len(agents))]
		e.Referer = []string{"", "", "https://search.example/", "https://site.example/"}[pick.IntN(4)]
		e.Host, e.Size = "site.example", int64(pick.IntN(40_000))
		// Some logs time only part of their requests.
		e.duration, e.timed = float64(pick.IntN(9000))/10, pick.IntN(5) > 0
		out[i] = e
	}
	return out
}

func collect(entries []Entry, f Filter) *Result {
	c := NewCollector(f)
	for _, e := range entries {
		c.Feed(e)
	}
	return c.Result()
}

// A card's figures are the page's: leaving the tables out changes nothing
// that is counted, timed or drawn.
func TestFiguresAreTheFullAnswersWithoutItsTables(t *testing.T) {
	start := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	entries := trafficOf(20_000, start)
	for name, f := range map[string]Filter{
		"an hour":      {Since: start, Until: start.Add(time.Hour)},
		"part of it":   {Since: start.Add(12 * time.Minute), Until: start.Add(31 * time.Minute)},
		"one release":  {Release: "none"},
		"only 5xx":     {Classes: []string{"5xx"}},
		"no bounds":    {},
		"pages people": {PagesOnly: true, Who: WhoPeople},
	} {
		t.Run(name, func(t *testing.T) {
			full := collect(entries, f)
			f.FiguresOnly = true
			figures := collect(entries, f)
			if len(figures.Entries)+len(figures.Slowest)+len(figures.Summary.Paths)+len(figures.Summary.Clients) != 0 {
				t.Fatalf("figures carry rows or tables: %+v", figures.Summary)
			}
			want, empty := full.Summary, collect(nil, f).Summary
			want.Methods, want.Statuses, want.Paths = empty.Methods, empty.Statuses, empty.Paths
			want.Hosts, want.Clients, want.Agents = empty.Hosts, empty.Clients, empty.Agents
			want.Referers, want.Probes, want.Scanners = empty.Referers, empty.Probes, empty.Scanners
			want.EdgeRules, want.Audience = empty.EdgeRules, empty.Audience
			for i := range want.Buckets {
				want.Buckets[i].Visitors = 0
			}
			if !reflect.DeepEqual(figures.Summary, want) {
				t.Fatalf("figures\n%+v\nfull answer\n%+v", figures.Summary, want)
			}
		})
	}
}

// The two answers to one question are not each other's cached answer.
func TestFiguresAndTheFullAnswerAreKeptApart(t *testing.T) {
	now := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	f := Filter{Since: now.Add(-24 * time.Hour), Until: now}
	full := cacheKey("r", f, now)
	f.FiguresOnly = true
	if figures := cacheKey("r", f, now); figures == full || figures == "" {
		t.Fatalf("one key for both: %q", figures)
	}
}

func BenchmarkCollect(b *testing.B) {
	start := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	entries := trafficOf(60_000, start)
	for name, only := range map[string]bool{"full": false, "figures": true} {
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				collect(entries, Filter{Since: start, Until: start.Add(time.Hour), FiguresOnly: only})
			}
		})
	}
}
