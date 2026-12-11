package accesslog

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"
)

// Records fed one after another keep the newest rows by instant, where a
// single record's rows are the last fed — which, read oldest to newest, are
// the newest too, and stay exactly as they were.
func TestCollectorKeepsTheNewestAcrossRecords(t *testing.T) {
	base := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	at := func(seconds int, path string) Entry {
		return entry(base.Add(time.Duration(seconds)*time.Second), "GET", path, 200, 1)
	}
	// Two records, each oldest to newest; the first's newest is newer than
	// most of the second's.
	shop := []Entry{at(1, "/shop-1"), at(4, "/shop-4"), at(9, "/shop-9")}
	blog := []Entry{at(2, "/blog-2"), at(3, "/blog-3"), at(5, "/blog-5"), at(6, "/blog-6")}
	both := append(append([]Entry{}, shop...), blog...)
	for _, tc := range []struct {
		name   string
		newest bool
		feed   []Entry
		limit  int
		want   []string
	}{
		{"merged, the newest across both", true, both, 3, []string{"/shop-9", "/blog-6", "/blog-5"}},
		{"merged, fed the other way round", true, append(append([]Entry{}, blog...), shop...), 3, []string{"/shop-9", "/blog-6", "/blog-5"}},
		{"merged, fewer than the limit", true, both, 50, []string{"/shop-9", "/blog-6", "/blog-5", "/shop-4", "/blog-3", "/blog-2", "/shop-1"}},
		{"merged, a tie goes to the later fed", true, []Entry{at(7, "/first"), at(7, "/second"), at(1, "/old")}, 2, []string{"/second", "/first"}},
		{"one record, the last fed", false, shop, 2, []string{"/shop-9", "/shop-4"}},
		{"one record, records fed in turn keep the last fed", false, both, 3, []string{"/blog-6", "/blog-5", "/blog-3"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := NewCollector(Filter{Limit: tc.limit})
			if tc.newest {
				c.KeepNewest()
			}
			for _, e := range tc.feed {
				c.Feed(e)
			}
			result := c.Result()
			if got := paths(result.Entries); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("rows %v, want %v", got, tc.want)
			}
			if result.Summary.Total != len(tc.feed) {
				t.Fatalf("total %d, want %d: the rows' limit must not cap the readings", result.Summary.Total, len(tc.feed))
			}
			// Asked twice, the answer is the same: sorting is not done in place.
			if again := paths(c.Result().Entries); !reflect.DeepEqual(again, tc.want) {
				t.Fatalf("second result %v", again)
			}
		})
	}
}

// Several records are one window: readings over all of them, the newest rows
// of all of them stamped with their site, and a record that cannot be read
// reported beside the answer rather than failing it. What each record holds
// is not written to: the same record read on its own carries no site.
func TestStoreMergedAnswersSeveralRecordsAsOne(t *testing.T) {
	shop, clock := newFake()
	blog := &fakeReader{clock: clock}
	broken := &fakeReader{clock: clock, fail: errors.New("docker exec: broken pipe")}
	now := clock.Now()
	shop.append(line(now.Add(-3*time.Minute), "/cart", 200))
	shop.append(line(now.Add(-time.Minute), "/pay", 502))
	blog.append(line(now.Add(-2*time.Minute), "/post", 200))
	blog.append(line(now.Add(-30*time.Second), "/feed", 404))
	readers := map[string]*fakeReader{"shop": shop, "blog": blog, "broken": broken}
	store := NewStore(func(_ context.Context, route string) (Reader, Facts, error) {
		return readers[route], Facts{Driver: "fake", Format: FormatCaddyJSON, Latency: true}, nil
	})
	store.now = clock.Now

	filter := Filter{Since: now.Add(-time.Hour), Limit: 3}
	result, answers := store.Merged(context.Background(), []Source{
		{Route: "shop", Site: "shop.example"}, {Route: "broken", Site: "broken.example"}, {Route: "blog", Site: "blog.example"},
	}, filter, time.Second)

	if result.Summary.Total != 4 || result.Summary.Classes["5xx"] != 1 || result.Summary.Classes["4xx"] != 1 {
		t.Fatalf("total %d classes %v", result.Summary.Total, result.Summary.Classes)
	}
	if got := paths(result.Entries); !reflect.DeepEqual(got, []string{"/feed", "/pay", "/post"}) {
		t.Fatalf("rows %v", got)
	}
	sites := []string{}
	for _, e := range result.Entries {
		sites = append(sites, e.Site)
	}
	if !reflect.DeepEqual(sites, []string{"blog.example", "shop.example", "blog.example"}) {
		t.Fatalf("rows stamped %v", sites)
	}
	for _, e := range result.Slowest {
		if e.Site == "" {
			t.Fatalf("a slowest row carries no site: %+v", e)
		}
	}
	matched := map[string]int{}
	for _, a := range answers {
		matched[a.Site] = a.Matched
		if (a.Err != nil) != (a.Route == "broken") {
			t.Fatalf("%s: err %v", a.Route, a.Err)
		}
	}
	if !reflect.DeepEqual(matched, map[string]int{"shop.example": 2, "blog.example": 2, "broken.example": 0}) {
		t.Fatalf("matched %v", matched)
	}

	alone, err := store.Window(context.Background(), "shop", filter)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range alone.Result.Entries {
		if e.Site != "" {
			t.Fatalf("a held entry was stamped: %+v", e)
		}
	}

	// An answer whose time is up reads no more records, and says so of each.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, answers = store.Merged(ctx, []Source{{Route: "shop", Site: "shop.example"}}, filter, time.Second)
	if len(answers) != 1 || !errors.Is(answers[0].Err, context.Canceled) {
		t.Fatalf("after the context ended: %+v", answers)
	}
}
