package netx

import (
	"context"
	"database/sql"
	"fmt"
	"math/rand/v2"
	"testing"
	"time"
)

func historyDB(t *testing.T) *sql.DB {
	t.Helper()
	db := containerDB(t)
	if _, err := db.Exec(`CREATE TABLE metric_interface_samples (
		ts INTEGER NOT NULL, iface TEXT NOT NULL, rx_rate REAL DEFAULT 0, tx_rate REAL DEFAULT 0,
		rx_peak REAL DEFAULT 0, tx_peak REAL DEFAULT 0, rx_errors INTEGER DEFAULT 0, tx_errors INTEGER DEFAULT 0,
		rx_dropped INTEGER DEFAULT 0, tx_dropped INTEGER DEFAULT 0, span INTEGER DEFAULT 0,
		PRIMARY KEY (iface, ts));
		CREATE INDEX idx_interface_samples_ts ON metric_interface_samples(ts)`); err != nil {
		t.Fatal(err)
	}
	return db
}

// A chart polled for hours is the chart somebody opening it now is shown.
func TestADevicesChartIsTheSamePolledOrNew(t *testing.T) {
	random := rand.New(rand.NewPCG(3, 5))
	db := historyDB(t)
	const began = 1_800_000_000
	insert, err := db.Prepare(`INSERT INTO metric_interface_samples(ts,iface,rx_rate,tx_rate,rx_peak,tx_peak,rx_errors,tx_dropped,span) VALUES(?,?,?,?,?,?,?,?,15)`)
	if err != nil {
		t.Fatal(err)
	}
	next := int64(began)
	until := func(now int64) {
		for ; next <= now; next += 15 {
			for i := range 5 {
				if i == 4 && (next/3000)%2 == 0 {
					continue // a tunnel that comes and goes
				}
				rate := random.Float64() * 1e5
				if _, err := insert.Exec(next, fmt.Sprint("eth", i), rate, rate/3, rate*2, rate, random.IntN(2), random.IntN(3)); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	polled := newSampler(db, nil, 15*time.Second, 24*time.Hour)
	now := int64(began + 40)
	for range 150 {
		until(now)
		for _, w := range []struct {
			from, to int64
			only     string
		}{
			{now - 3600, now, ""}, {now - 7200, now, "eth4"},
			{now - 5000, now - 1400, ""}, // the hour before: as long as the last one, and over
		} {
			chart := func(s *Sampler) string {
				h, err := s.history(context.Background(), time.Unix(w.from, 0), time.Unix(w.to, 0), 60, w.only)
				if err != nil {
					t.Fatal(err)
				}
				return fmt.Sprintf("%+v", *h)
			}
			if got, want := chart(polled), chart(newSampler(db, nil, 15*time.Second, 24*time.Hour)); got != want {
				t.Fatalf("at %d %+v\n got %s\nwant %s", now-began, w, got, want)
			}
		}
		now += 1 + random.Int64N(120)
		if random.IntN(25) == 0 {
			now += 4000
		}
	}
	if len(polled.windows.byKey) != 2 {
		t.Fatalf("%d windows are kept", len(polled.windows.byKey))
	}
}

// Two tabs asking for one window at once have it read once, and one that is
// closed while it waits does not hold up the other.
func TestAWindowIsReadByOneAtATime(t *testing.T) {
	var windows keptWindows[flowCell]
	key := windowKey{3600, 60, ""}
	kept, release, err := windows.take(t.Context(), key)
	if err != nil {
		t.Fatal(err)
	}
	closed, leave := context.WithCancel(t.Context())
	leave()
	if _, _, err := windows.take(closed, key); err == nil {
		t.Fatal("a closed tab was given the window")
	}
	second := make(chan *keptWindow[flowCell])
	go func() {
		again, release, _ := windows.take(t.Context(), key)
		release()
		second <- again
	}()
	release()
	if again := <-second; again != kept {
		t.Fatal("the same window was kept twice")
	}
}
