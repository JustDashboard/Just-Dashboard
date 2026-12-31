package accesslog

import (
	"context"
	"reflect"
	"slices"
	"testing"
	"time"
)

// crowdedStore is a store over more requests than it may hold: four routes of
// ninety thousand each, twenty hours long. opened counts the reads begun from
// the start of a route's files.
func crowdedStore(t *testing.T) (store *Store, readers map[string]*fakeReader, clock *fakeClock, opened map[string]int) {
	t.Helper()
	_, clock = newFake()
	now := clock.Now()
	const each = 90_000
	readers, opened = map[string]*fakeReader{}, map[string]int{}
	store = NewStore(func(_ context.Context, route string) (Reader, Facts, error) {
		opened[route]++
		return readers[route], Facts{Driver: "fake", Format: FormatCaddyJSON, Latency: true}, nil
	})
	store.now = clock.Now
	if len(crowd) > 0 {
		for route, data := range crowd {
			readers[route] = &fakeReader{clock: clock}
			readers[route].live = readers[route].newFile()
			readers[route].live.data = slices.Clone(data)
		}
		return store, readers, clock, opened
	}
	for _, route := range []string{"a", "b", "c", "d"} {
		r := &fakeReader{clock: clock}
		for j := range each {
			status := 200
			if j%7 == 0 {
				status = 502
			}
			r.append(line(now.Add(time.Duration(j-each)*20*time.Hour/each), "/"+route, status))
		}
		readers[route] = r
		crowd[route] = slices.Clone(r.live.data)
	}
	if 4*each <= storeCap {
		t.Fatalf("the records must exceed the cap of %d", storeCap)
	}
	return store, readers, clock, opened
}

// crowd is the logs of crowdedStore, written once.
var crowd = map[string][]byte{}

func heldBy(store *Store) int64 {
	store.mu.Lock()
	defer store.mu.Unlock()
	var total int64
	for _, rec := range store.routes {
		total += rec.held.Load()
	}
	return total
}

// The overview, the cards and the alerts ask about every route in turn. On a
// host whose logs together are more than the store holds, each log is still
// read from its start once, and the figures are the whole record's.
func TestFiguresOverTheCapReadEachLogOnce(t *testing.T) {
	store, readers, clock, opened := crowdedStore(t)
	routes := []string{"a", "b", "c", "d"}
	hour := func() Filter {
		return Filter{Since: clock.Now().Add(-time.Hour), Until: clock.Now(), FiguresOnly: true}
	}
	for poll := range 3 {
		for _, route := range routes {
			before := readers[route].bytesRead
			got, err := store.Cached(t.Context(), route, hour(), 15*time.Second)
			if err != nil {
				t.Fatal(err)
			}
			if read := readers[route].bytesRead - before; poll > 0 && read > 1000 {
				t.Errorf("poll %d read %d bytes of %s again", poll, read, route)
			}
			if poll == 1 || route == "c" {
				continue
			}
			alone := NewStore(func(context.Context, string) (Reader, Facts, error) {
				return readers[route], got.Facts, nil
			})
			alone.now = clock.Now
			want, err := alone.Window(t.Context(), route, hour())
			if err != nil {
				t.Fatal(err)
			}
			// A cursor counts from where its own record began.
			want.Coverage.Cursor = got.Coverage.Cursor
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("poll %d of %s\n got %+v\nwant %+v", poll, route, got, want)
			}
		}
		if held := heldBy(store); held > storeCap {
			t.Fatalf("the store holds %d requests", held)
		}
		clock.Advance(time.Minute)
		readers["b"].append(line(clock.Now(), "/b", 200))
	}
	for _, route := range routes {
		if opened[route] != 1 {
			t.Errorf("%s was opened %d times", route, opened[route])
		}
	}
}

// A record that was cut answers for figures over what it holds and for
// nothing else: a page, a download, older rows and a wider alert read the log
// again rather than take the recent part for all of it.
func TestACutRecordIsNotTakenForTheWhole(t *testing.T) {
	for name, ask := range map[string]func(*Store, time.Time) (int, error){
		"a page": func(s *Store, now time.Time) (int, error) {
			got, err := s.Window(context.Background(), "a", Filter{Since: now.Add(-24 * time.Hour)})
			return got.Result.Summary.Total, err
		},
		"a page of the last hour, whose coverage and rows go further": func(s *Store, now time.Time) (int, error) {
			got, err := s.Window(context.Background(), "a", Filter{Since: now.Add(-time.Hour)})
			return got.Coverage.Held, err
		},
		"a download": func(s *Store, now time.Time) (int, error) {
			return s.Export(context.Background(), "a", Filter{}, 1_000_000, func(Entry) {})
		},
		"a wider alert": func(s *Store, now time.Time) (int, error) {
			got, err := s.Window(context.Background(), "a", Filter{Since: now.Add(-24 * time.Hour), FiguresOnly: true})
			return got.Result.Summary.Total, err
		},
		"the whole record's figures": func(s *Store, now time.Time) (int, error) {
			got, err := s.Window(context.Background(), "a", Filter{FiguresOnly: true})
			return got.Result.Summary.Total, err
		},
		"older rows": func(s *Store, now time.Time) (int, error) {
			rows, more, err := s.Rows(context.Background(), "a", Filter{Until: now.Add(-10 * time.Hour), Limit: 10}, 0)
			if len(rows) == 10 && more {
				return 90_000, err
			}
			return len(rows), err
		},
	} {
		t.Run(name, func(t *testing.T) {
			store, _, clock, opened := crowdedStore(t)
			for _, route := range []string{"a", "b", "c", "d"} {
				if _, err := store.Cached(t.Context(), route, Filter{Since: clock.Now().Add(-time.Hour), FiguresOnly: true}, time.Second); err != nil {
					t.Fatal(err)
				}
				clock.Advance(time.Second)
			}
			if store.routes["a"].cut == 0 || heldBy(store) > storeCap {
				t.Fatalf("the oldest record was not cut; the store holds %d", heldBy(store))
			}
			got, err := ask(store, clock.Now())
			if err != nil || got != 90_000 {
				t.Fatalf("answered from %d requests, %v", got, err)
			}
			if opened["a"] != 2 || store.routes["a"].cut != 0 {
				t.Fatalf("opened %d times, cut %d", opened["a"], store.routes["a"].cut)
			}
		})
	}
}

// A tail goes on from its cursor over the cut, and a wider alert is not cut
// below what it asks for a second time.
func TestACutKeepsTheTailAndTheWidestFigures(t *testing.T) {
	store, readers, clock, opened := crowdedStore(t)
	_, cursor, err := store.After(t.Context(), "a", FromNow, Filter{}, 10)
	if err != nil {
		t.Fatal(err)
	}
	three := func() Filter { return Filter{Since: clock.Now().Add(-3 * time.Hour), FiguresOnly: true} }
	for range 3 {
		for _, route := range []string{"a", "b", "c", "d"} {
			clock.Advance(time.Second)
			if _, err := store.Cached(t.Context(), route, three(), time.Second); err != nil {
				t.Fatal(err)
			}
		}
	}
	if store.routes["a"].cut == 0 {
		t.Fatal("nothing was cut")
	}
	readers["a"].append(line(clock.Now(), "/new", 200))
	clock.Advance(time.Second)
	got, _, err := store.After(t.Context(), "a", cursor, Filter{}, 10)
	if err != nil || len(got) != 1 || got[0].Path != "/new" {
		t.Fatalf("the tail got %+v, %v", got, err)
	}
	for route, n := range opened {
		if n != 1 {
			t.Errorf("%s was opened %d times", route, n)
		}
	}
}

// A cut record that has to let go of more than its cut did, because the route
// got busy or a merged answer needs the room, is the record a store that read
// the same log now would hold. It used to go on saying it reached back to
// where the whole one began: a window past what was dropped was answered from
// the rest, called complete, and the history was not asked.
func TestACutRecordThatDropsMoreSaysSo(t *testing.T) {
	const old, recent, polls, each = 1_000, 2_000, 4, 40_000
	first, clock := newFake()
	now := clock.Now()
	history := &fakeArchive{recording: true}
	add := func(at time.Time, path string, status int) {
		text := line(at, path, status)
		first.append(text)
		e, ok := Parse(text)
		if !ok {
			t.Fatalf("the log line does not parse: %s", text)
		}
		history.entries = append(history.entries, e)
	}
	storeOver := func(archive Archive) *Store {
		s := newTestStore(first, clock)
		if archive != nil {
			s = s.WithArchive(archive)
		}
		return s
	}
	figures := func(s *Store) Window {
		t.Helper()
		got, err := s.Window(t.Context(), "r", Filter{Since: clock.Now().Add(-time.Hour), Until: clock.Now(), FiguresOnly: true})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	for i := range old {
		add(now.Add(-3*time.Hour).Add(time.Duration(i)*time.Second), "/old", 200)
	}
	for i := range recent {
		add(now.Add(-time.Hour).Add(time.Duration(i)*time.Second), "/recent", 200)
	}
	stores := map[string]*Store{"with a history": storeOver(history), "without one": storeOver(nil)}
	shrunk := storeOver(history)
	for name, s := range map[string]*Store{"with a history": stores["with a history"], "without one": stores["without one"], "shrunk": shrunk} {
		figures(s)
		if dropped := s.routes["r"].keepRecent(clock.Now()); dropped != old || !figures(s).Coverage.Complete {
			t.Fatalf("%s: the cut let go of %d requests, want %d", name, dropped, old)
		}
	}

	// A merged answer takes the room of half the hour.
	shrunk.routes["r"].shrink(recent / 2)
	if got, want := figures(shrunk), figures(storeOver(history)); !reflect.DeepEqual(got.Result, want.Result) || got.Result.Summary.Total != recent {
		t.Errorf("shrunk, the hour has %d requests, want %d", got.Result.Summary.Total, recent)
	}

	// 160,000 requests in fifty minutes, the first tenth of them failing.
	for poll := range polls {
		for i := range each {
			status := 200
			if n := poll*each + i; n < polls*each/10 {
				status = 502
			}
			add(clock.Now().Add(time.Duration(i)*12*time.Minute/each), "/busy", status)
		}
		clock.Advance(12*time.Minute + time.Second)
		if poll < polls-1 {
			for _, s := range stores {
				figures(s)
			}
		}
	}
	for name, s := range stores {
		got, archive := figures(s), Archive(nil)
		if name == "with a history" {
			archive = history
		}
		if want := figures(storeOver(archive)); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %d requests, %.2f%% failed, %+v\nwant %d, %.2f%%, %+v", name,
				got.Result.Summary.Total, got.Result.Summary.ErrorRate*100, got.Coverage,
				want.Result.Summary.Total, want.Result.Summary.ErrorRate*100, want.Coverage)
		}
		if whole := got.Result.Summary.Classes["5xx"] == polls*each/10; whole != got.Coverage.Complete || whole != (archive != nil) {
			t.Errorf("%s: %v, complete=%v", name, got.Result.Summary.Classes, got.Coverage.Complete)
		}
	}
}
