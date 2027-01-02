package accesslog

import (
	"context"
	"errors"
	"fmt"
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

// A log drain can be the only reader of every route. Its first poll reads
// the whole record even though FromNow returns no rows.
func TestTailsAloneKeepTheStoreWithinItsCap(t *testing.T) {
	store, readers, clock, opened := crowdedStore(t)
	routes := []string{"a", "b", "c", "d"}
	cursors := map[string]uint64{}
	for _, route := range routes {
		got, cursor, err := store.After(t.Context(), route, FromNow, Filter{}, 1)
		if err != nil || len(got) != 0 || cursor != 90_000 {
			t.Fatalf("tail of %s got %d rows, cursor %d, %v", route, len(got), cursor, err)
		}
		cursors[route] = cursor
		clock.Advance(time.Second)
	}
	if held := heldBy(store); held > storeCap {
		t.Fatalf("tails alone hold %d requests, limit %d", held, storeCap)
	}
	for _, route := range routes {
		readers[route].append(line(clock.Now(), "/new", 200))
		got, next, err := store.After(t.Context(), route, cursors[route], Filter{}, 1)
		if err != nil || len(got) != 1 || got[0].Path != "/new" || next != cursors[route]+1 || opened[route] != 1 {
			t.Fatalf("tail of %s after the cut got %+v, cursor %d, opened %d times, %v", route, got, next, opened[route], err)
		}
	}

	// A merged window restores a's earlier rows. Its budget must still
	// leave the tails outside that answer able to continue where they were.
	window, answers := store.Merged(t.Context(), []Source{{Route: "a"}}, Filter{Limit: 1}, time.Second)
	if answers[0].Err != nil || window.Summary.Total != 90_001 || opened["a"] != 2 || heldBy(store) > storeCap {
		t.Fatalf("merged restoration got %+v, opened %d times, holding %d", answers[0], opened["a"], heldBy(store))
	}
	for _, route := range routes[1:] {
		if rec := store.routes[route]; rec == nil || rec.nextSeq != cursors[route]+2 {
			t.Fatalf("merged answer lost the tail of %s", route)
		}
	}
}

// When every request is needed for alerts, a cut by age cannot make room.
// Losing a follower's file offset here would restart its sequences at one.
func TestBusyTailsKeepTheirCursorsUnderPressure(t *testing.T) {
	store, readers, clock, opened := crowdedStore(t)
	for _, route := range []string{"a", "b", "c", "d"} {
		if _, _, err := store.After(t.Context(), route, FromNow, Filter{}, 1); err != nil {
			t.Fatal(err)
		}
		alert := Filter{FiguresOnly: true, Since: clock.Now().Add(-24 * time.Hour)}
		if _, err := store.Cached(t.Context(), route, alert, time.Minute); err != nil {
			t.Fatal(err)
		}
		clock.Advance(time.Second)
	}
	if held := heldBy(store); held > storeCap {
		t.Fatalf("busy tails hold %d requests, limit %d", held, storeCap)
	}
	// On disk the original files have already rolled away. Only the store
	// knows which sequence to give the first arrival on the new file.
	readers["a"].roll()
	readers["a"].deleteRolled()
	readers["a"].append(line(clock.Now(), "/new", 200))
	got, next, err := store.After(t.Context(), "a", 90_000, Filter{}, 1)
	if err != nil || len(got) != 1 || got[0].Path != "/new" || next != 90_001 || opened["a"] != 1 {
		t.Fatalf("busy tail after the roll got %+v, cursor %d, opened %d times, %v", got, next, opened["a"], err)
	}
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
			if held := heldBy(store); held > storeCap {
				t.Fatalf("after restoring the record the store holds %d requests, limit %d", held, storeCap)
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

// A page can open between two polls of a live tail or a log drain. Reading
// older rows must leave the requests on both sides of that cursor in place.
func TestRestoringACutRecordKeepsTheTail(t *testing.T) {
	for _, test := range []struct {
		name     string
		change   func(*fakeReader, time.Time)
		retained []string
		arrivals []string
	}{
		{"append", func(r *fakeReader, now time.Time) {
			r.append(line(now, "/new", 200))
		}, []string{"/first", "/second", "/recent"}, []string{"/new"}},
		{"roll", func(r *fakeReader, now time.Time) {
			r.append(line(now, "/tail", 200))
			r.roll()
			r.append(line(now, "/new", 200))
		}, []string{"/first", "/second", "/recent"}, []string{"/tail", "/new"}},
		{"two rolls in the same second", func(r *fakeReader, now time.Time) {
			r.append(line(now, "/tail", 200))
			r.roll()
			r.append(line(now, "/middle", 200))
			r.roll()
			r.append(line(now, "/new", 200))
		}, []string{"/first", "/second", "/recent"}, []string{"/tail", "/middle", "/new"}},
		{"roll and remove the old generation", func(r *fakeReader, now time.Time) {
			r.roll()
			r.deleteRolled()
			r.append(line(now, "/new", 200))
		}, []string{"/recent"}, []string{"/new"}},
		{"truncate", func(r *fakeReader, now time.Time) {
			r.truncate()
			r.append(line(now, "/new", 200))
		}, []string{"/recent"}, []string{"/new"}},
		{"truncate and grow past the old offset", func(r *fakeReader, now time.Time) {
			r.truncate()
			for _, path := range []string{"/new-one", "/new-two", "/new-three"} {
				r.append(line(now, path, 200))
			}
		}, []string{"/recent"}, []string{"/new-one", "/new-two", "/new-three"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			reader, clock := newFake()
			store := newTestStore(reader, clock)
			now := clock.Now()
			reader.append(line(now.Add(-3*time.Hour), "/first", 200))
			reader.append(line(now.Add(-2*time.Hour), "/second", 200))
			reader.append(line(now, "/recent", 200))
			if _, err := store.Window(t.Context(), "r", Filter{}); err != nil {
				t.Fatal(err)
			}
			if dropped := store.routes["r"].keepRecent(now); dropped != 2 {
				t.Fatalf("cut dropped %d requests", dropped)
			}
			_, cursor, err := store.After(t.Context(), "r", FromNow, Filter{}, 10)
			if err != nil || cursor != 3 {
				t.Fatalf("before the wider read, cursor %d, %v", cursor, err)
			}
			test.change(reader, now)
			clock.Advance(time.Second)
			w, err := store.Window(t.Context(), "r", Filter{})
			if err != nil {
				t.Fatal(err)
			}
			got, next, err := store.After(t.Context(), "r", cursor, Filter{}, 10)
			if err != nil || !slices.Equal(paths(got), test.arrivals) || next != cursor+uint64(len(test.arrivals)) {
				t.Fatalf("tail after %d got %v, cursor %d, %v", cursor, paths(got), next, err)
			}
			// A slower follower can need several batches for the same files.
			for _, path := range test.arrivals {
				batch, after, err := store.After(t.Context(), "r", cursor, Filter{}, 1)
				if err != nil || len(batch) != 1 || batch[0].Path != path || after != cursor+1 {
					t.Fatalf("batch after %d got %v, cursor %d, %v", cursor, paths(batch), after, err)
				}
				cursor = after
			}
			want := slices.Concat(test.retained, test.arrivals)
			slices.Reverse(want)
			if !slices.Equal(paths(w.Result.Entries), want) || w.Coverage.Cursor != next ||
				w.Coverage.Held != len(want) || w.Coverage.Complete != (len(test.retained) == 3) {
				t.Fatalf("restored %v, coverage %+v, want %v", paths(w.Result.Entries), w.Coverage, want)
			}
			for i, entry := range w.Result.Entries {
				if entry.Seq != next-uint64(i) {
					t.Fatalf("%s got sequence %d, want %d", entry.Path, entry.Seq, next-uint64(i))
				}
			}
			before := reader.bytesRead
			clock.Advance(time.Second)
			last := line(clock.Now(), "/last", 200)
			reader.append(last)
			got, cursor, err = store.After(t.Context(), "r", next, Filter{}, 10)
			if err != nil || len(got) != 1 || got[0].Path != "/last" || got[0].Seq != next+1 ||
				cursor != next+1 || reader.bytesRead-before != int64(len(last)+1) {
				t.Fatalf("next poll got %+v, cursor %d, read %d bytes, %v", got, cursor, reader.bytesRead-before, err)
			}
		})
	}
}

// Only part of the prefix is still on disk. A request followed before the
// wider read and another appended since must each keep their own sequence.
func TestRestoringOnlyTheSurvivingPartOfACut(t *testing.T) {
	reader, clock := newFake()
	store := newTestStore(reader, clock)
	now := clock.Now()
	reader.append(line(now.Add(-3*time.Hour), "/expired", 200))
	reader.roll()
	reader.append(line(now.Add(-2*time.Hour), "/old", 200))
	reader.append(line(now, "/recent", 200))
	_, cursor, err := store.After(t.Context(), "r", FromNow, Filter{}, 10)
	if err != nil || cursor != 3 || store.routes["r"].keepRecent(now) != 2 {
		t.Fatalf("before the cut, cursor %d, %v", cursor, err)
	}
	reader.deleteRolled()
	clock.Advance(time.Second)
	reader.append(line(clock.Now(), "/same", 200))
	got, cursor, err := store.After(t.Context(), "r", cursor, Filter{}, 10)
	if err != nil || len(got) != 1 || got[0].Seq != 4 || cursor != 4 {
		t.Fatalf("tail before the wider read got %+v, cursor %d, %v", got, cursor, err)
	}
	reader.append(line(clock.Now(), "/same", 200))
	clock.Advance(time.Second)
	w, err := store.Window(t.Context(), "r", Filter{})
	if err != nil || w.Coverage.Complete || w.Coverage.Held != 4 || w.Coverage.Cursor != 5 ||
		!slices.Equal(paths(w.Result.Entries), []string{"/same", "/same", "/recent", "/old"}) ||
		w.Result.Entries[3].Seq != 2 {
		t.Fatalf("restored %+v, %v", w, err)
	}
	got, next, err := store.After(t.Context(), "r", cursor, Filter{}, 10)
	if err != nil || len(got) != 1 || got[0].Seq != 5 || next != 5 {
		t.Fatalf("tail after the wider read got %+v, cursor %d, %v", got, next, err)
	}
}

func TestFailedRestoreLeavesTheTailInPlace(t *testing.T) {
	reader, clock := newFake()
	store := newTestStore(reader, clock)
	now := clock.Now()
	reader.append(line(now.Add(-2*time.Hour), "/old", 200))
	reader.append(line(now, "/recent", 200))
	_, cursor, err := store.After(t.Context(), "r", FromNow, Filter{}, 10)
	if err != nil || cursor != 2 || store.routes["r"].keepRecent(now) != 1 {
		t.Fatalf("before the cut, cursor %d, %v", cursor, err)
	}
	reader.fail = errors.New("unavailable ingress")
	if _, err := store.Window(t.Context(), "r", Filter{}); !errors.Is(err, reader.fail) {
		t.Fatalf("wider read got %v, want the read failure", err)
	}
	reader.fail = nil
	clock.Advance(time.Second)
	last := line(clock.Now(), "/new", 200)
	reader.append(last)
	before := reader.bytesRead
	got, next, err := store.After(t.Context(), "r", cursor, Filter{}, 10)
	if err != nil || len(got) != 1 || got[0].Path != "/new" || next != 3 || reader.bytesRead-before != int64(len(last)+1) {
		t.Fatalf("tail after failure got %+v, cursor %d, read %d bytes, %v", got, next, reader.bytesRead-before, err)
	}
	w, err := store.Window(t.Context(), "r", Filter{})
	if err != nil || !w.Coverage.Complete || w.Coverage.Cursor != next ||
		!slices.Equal(paths(w.Result.Entries), []string{"/new", "/recent", "/old"}) {
		t.Fatalf("retried restoration got %+v, %v", w, err)
	}
}

func TestACutReleasesDiscardedStrings(t *testing.T) {
	reader, clock := newFake()
	now := clock.Now()
	const old = 1_000
	for i := range old {
		reader.append(line(now.Add(-2*time.Hour), fmt.Sprintf("/old/%d", i), 200))
	}
	reader.append(line(now, "/recent", 200))
	store := newTestStore(reader, clock)
	if _, err := store.Window(t.Context(), "r", Filter{}); err != nil {
		t.Fatal(err)
	}
	rec := store.routes["r"]
	if len(rec.intern) < old || rec.keepRecent(now) != old {
		t.Fatal("expected to cut a record with a thousand distinct paths")
	}
	if len(rec.intern) > 4 || rec.intern["/old/0"] != "" {
		t.Fatalf("one remaining request holds %d interned strings", len(rec.intern))
	}
	clock.Advance(time.Second)
	reader.append(line(clock.Now(), "/next", 200))
	if got, _, err := store.After(t.Context(), "r", old+1, Filter{}, 10); err != nil ||
		len(got) != 1 || got[0].Path != "/next" || rec.intern["/next"] != "/next" {
		t.Fatalf("after the cut, got %+v, %v", got, err)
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
