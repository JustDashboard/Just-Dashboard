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
