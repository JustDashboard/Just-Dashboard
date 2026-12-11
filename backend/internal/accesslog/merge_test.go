package accesslog

import (
	"context"
	"errors"
	"reflect"
	"sync"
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
	if len(result.Slowest) == 0 {
		t.Fatal("no slowest rows: the records are timed, so the window has some")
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

// Records that together hold more than the store's cap are read once: a
// merged answer polled again re-reads none of them from the start, whatever
// order the polls read them in, and leaves alone the record a single site's
// page is holding. The store stays within its cap throughout.
func TestStoreMergedOverTheCapReadsEachRecordOnce(t *testing.T) {
	_, clock := newFake()
	now := clock.Now()
	const routes, each = 4, 90_000
	if routes*each <= storeCap {
		t.Fatalf("the records must exceed the cap: %d <= %d", routes*each, storeCap)
	}
	readers := map[string]*fakeReader{}
	sources := []Source{}
	for i := 0; i < routes; i++ {
		route := string(rune('a' + i))
		r := &fakeReader{clock: clock}
		for j := 0; j < each; j++ {
			r.append(line(now.Add(-time.Hour).Add(time.Duration(j)*30*time.Millisecond), "/"+route, 200))
		}
		readers[route] = r
		sources = append(sources, Source{Route: route, Site: route + ".example"})
	}
	solo := &fakeReader{clock: clock}
	solo.append(line(now.Add(-time.Minute), "/solo", 200))
	readers["solo"] = solo

	var mu sync.Mutex
	opens := map[string]int{}
	store := NewStore(func(_ context.Context, route string) (Reader, Facts, error) {
		mu.Lock()
		opens[route]++
		mu.Unlock()
		return readers[route], Facts{Driver: "fake", Format: FormatCaddyJSON, Latency: true}, nil
	})
	store.now = clock.Now
	held := func() int64 {
		store.mu.Lock()
		defer store.mu.Unlock()
		var total int64
		for _, rec := range store.routes {
			total += rec.held.Load()
		}
		return total
	}

	// A single site's page holds its record, and the overview polls.
	if _, err := store.Window(context.Background(), "solo", Filter{Limit: 10}); err != nil {
		t.Fatal(err)
	}
	filter := Filter{Since: now.Add(-2 * time.Hour), Limit: 50}
	first, answers := store.Merged(context.Background(), sources, filter, time.Second)
	if first.Summary.Total != routes*each {
		t.Fatalf("the first answer counted %d, want every request read: %d", first.Summary.Total, routes*each)
	}
	for _, a := range answers {
		if a.Err != nil {
			t.Fatalf("%s: %v", a.Route, a.Err)
		}
	}
	if total := held(); total > storeCap {
		t.Fatalf("the store holds %d requests, past its cap of %d", total, storeCap)
	}
	bytes := map[string]int64{}
	for route, r := range readers {
		bytes[route] = r.bytesRead
	}

	for poll := 0; poll < 3; poll++ {
		clock.Advance(2 * time.Second)
		// Each poll reads the sources the other way round as well, so no
		// eviction order can line up with the read.
		order := sources
		if poll%2 == 1 {
			order = append([]Source(nil), sources...)
			for i, j := 0, len(order)-1; i < j; i, j = i+1, j-1 {
				order[i], order[j] = order[j], order[i]
			}
		}
		result, _ := store.Merged(context.Background(), order, filter, time.Second)
		if result.Summary.Total == 0 {
			t.Fatalf("poll %d answered nothing", poll)
		}
		if total := held(); total > storeCap {
			t.Fatalf("poll %d: the store holds %d requests, past its cap of %d", poll, total, storeCap)
		}
	}
	// The single site's page asks again, and finds its record still held.
	if _, err := store.Window(context.Background(), "solo", Filter{Limit: 10}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	for route, r := range readers {
		if opens[route] != 1 {
			t.Errorf("%s was opened %d times, want once", route, opens[route])
		}
		if r.bytesRead != bytes[route] {
			t.Errorf("%s: polls with nothing new on disk read %d bytes", route, r.bytesRead-bytes[route])
		}
	}
}

// A merged answer that read the history is kept for half a minute, as a
// single record's long window is: the page's "last 7 days" polled every ten
// seconds does not scan every route's history every time.
func TestStoreMergedCachesWindowsThatReadTheHistory(t *testing.T) {
	store, reader, clock, archive, now := historyFixture(t)
	sources := []Source{{Route: "r", Site: "one.example"}, {Route: "q", Site: "two.example"}}
	ask := func(since time.Time) (*Result, []SourceAnswer) {
		t.Helper()
		result, answers := store.Merged(context.Background(), sources, Filter{Since: since, Limit: 500}, time.Second)
		for _, a := range answers {
			if a.Err != nil {
				t.Fatalf("%s: %v", a.Route, a.Err)
			}
		}
		return result, answers
	}
	first, answers := ask(clock.Now().Add(-7 * 24 * time.Hour))
	if archive.scanCount() != 2 || len(answers) != 2 || answers[0].Matched == 0 {
		t.Fatalf("the first week scanned the history %d times: %+v", archive.scanCount(), answers)
	}
	clock.Advance(10 * time.Second)
	reader.append(line(clock.Now(), "/new", 200))
	again, cached := ask(clock.Now().Add(-7 * 24 * time.Hour))
	if archive.scanCount() != 2 || again.Summary.Total != first.Summary.Total || !reflect.DeepEqual(cached, answers) {
		t.Fatalf("a second week ten seconds later scanned the history again (%d scans)", archive.scanCount())
	}
	// Another set of sources is another question.
	if _, _ = store.Merged(context.Background(), sources[:1], Filter{Since: clock.Now().Add(-7 * 24 * time.Hour), Limit: 500}, time.Second); archive.scanCount() != 3 {
		t.Fatalf("one source answered from the cache of two (%d scans)", archive.scanCount())
	}
	clock.Advance(windowCacheFor)
	if later, _ := ask(clock.Now().Add(-7 * 24 * time.Hour)); archive.scanCount() != 5 || later.Summary.Total <= first.Summary.Total {
		t.Fatalf("after the cache's half minute: %d scans, total %d (was %d)", archive.scanCount(), later.Summary.Total, first.Summary.Total)
	}
	// A short window is memory's and never cached.
	ask(now.Add(-2 * time.Hour))
	if _, ok := store.cache.lookup(cacheKey(mergedCacheRoute(sources), Filter{Since: now.Add(-2 * time.Hour), Limit: 500}, clock.Now()), clock.Now()); ok {
		t.Fatal("a two-hour merged window was cached")
	}
}
