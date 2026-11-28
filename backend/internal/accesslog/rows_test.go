package accesslog

import (
	"context"
	"fmt"
	"testing"
	"time"
)

// Pages read back from a window's oldest row continue through memory and into
// the history, each request once and in order.
func TestRowsReadOnPastTheWindowIntoTheHistory(t *testing.T) {
	store, _, _, _, now := historyFixture(t)
	ctx := context.Background()
	since := now.Add(-7 * 24 * time.Hour)
	window, err := store.Window(ctx, "r", Filter{Since: since, Limit: 25})
	if err != nil {
		t.Fatal(err)
	}
	held := append([]Entry(nil), window.Result.Entries...)
	for page := 0; ; page++ {
		oldest := held[len(held)-1].At()
		skip := 0
		for _, e := range held {
			if e.At().Equal(oldest) {
				skip++
			}
		}
		rows, more, err := store.Rows(ctx, "r", Filter{Since: since, Until: oldest, Limit: 25}, skip)
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, rows...)
		if !more {
			break
		}
		if page > 20 {
			t.Fatal("the pages never ended")
		}
	}
	if len(held) != window.Result.Summary.Total {
		t.Fatalf("read %d rows of a window of %d", len(held), window.Result.Summary.Total)
	}
	for i := 1; i < len(held); i++ {
		if held[i].At().After(held[i-1].At()) {
			t.Fatalf("row %d is newer than the one above it", i)
		}
		if held[i].At().Equal(held[i-1].At()) {
			t.Fatalf("row %d repeats the instant of the one above it", i)
		}
	}
}

// More than a page of requests can share one instant — a second is one in
// nginx's format — and skip is what walks through them.
func TestRowsWalkThroughASharedInstant(t *testing.T) {
	reader, clock := newFake()
	at := clock.Now().Add(-time.Minute)
	for i := 0; i < 7; i++ {
		reader.append(line(at, fmt.Sprintf("/%d", i), 200))
	}
	store := newTestStore(reader, clock)
	var got []string
	skip := 0
	for range 5 {
		rows, more, err := store.Rows(context.Background(), "r", Filter{Until: at, Limit: 3}, skip)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, paths(rows)...)
		skip += len(rows)
		if !more {
			break
		}
	}
	if fmt.Sprint(got) != "[/6 /5 /4 /3 /2 /1 /0]" {
		t.Fatalf("rows = %v", got)
	}
}

func TestRowsKeepTheFilter(t *testing.T) {
	reader, clock := newFake()
	now := clock.Now()
	for i := 0; i < 10; i++ {
		status := 200
		if i%2 == 0 {
			status = 500
		}
		reader.append(line(now.Add(time.Duration(i-20)*time.Second), fmt.Sprintf("/%d", i), status))
	}
	store := newTestStore(reader, clock)
	rows, more, err := store.Rows(context.Background(), "r",
		Filter{Since: now.Add(-16 * time.Second), Until: now, Classes: []string{"5xx"}, Limit: 10}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if more || fmt.Sprint(paths(rows)) != "[/8 /6 /4]" {
		t.Fatalf("rows = %v, more %v", paths(rows), more)
	}
}
