package netx

import (
	"context"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

const procNetDevSample = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:    1000      10    0    0    0     0          0         0     1000      10    0    0    0     0       0          0
  eth0: 5000000    4000    2    5    0     0          0         0  3000000    3500    0    0    0     0       0          0
`

func TestParseProcNetDev(t *testing.T) {
	got := parseProcNetDev(strings.NewReader(procNetDevSample))
	if c := got["eth0"]; c.rxBytes != 5000000 || c.txBytes != 3000000 || c.rxErrs != 2 || c.rxDrop != 5 || c.txPackets != 3500 {
		t.Fatalf("eth0 = %+v", c)
	}
	if len(got) != 2 {
		t.Fatalf("the two header lines are not devices: %v", got)
	}
}

func TestSamplerRatesAndRingAndResets(t *testing.T) {
	s := newSampler(nil, nil, 0, 0)
	t0 := time.Unix(1_000_000, 0)
	s.observe(t0, map[string]devCounters{"eth0": {rxBytes: 1000, txBytes: 500}, "veth1": {}})
	if len(s.Rates()) != 0 {
		t.Fatal("one reading is not a rate")
	}
	s.observe(t0.Add(2*time.Second), map[string]devCounters{"eth0": {rxBytes: 5000, txBytes: 1500}, "veth1": {}})
	if r := s.Rates()["eth0"]; r.Rx != 2000 || r.Tx != 500 {
		t.Fatalf("rate = %+v", r)
	}
	// A recreated device restarts its counters; that is not a burst.
	s.observe(t0.Add(4*time.Second), map[string]devCounters{"eth0": {rxBytes: 10, txBytes: 10}})
	if r := s.Rates()["eth0"]; r.Rx != 0 || r.Tx != 0 {
		t.Fatalf("a reset read as %+v", r)
	}
	if _, ok := s.Rates()["veth1"]; ok {
		t.Fatal("a device that went away keeps no ring")
	}
	if pts := s.Live(t0.Add(2 * time.Second).Unix()); len(pts["eth0"]) != 1 {
		t.Fatalf("since filters the ring: %v", pts["eth0"])
	}
}

func TestSamplerDoesNotAccumulateDisabledHistory(t *testing.T) {
	s := newSampler(nil, nil, 0, 0)
	now := time.Unix(1_000_000, 0)
	for i := 0; i < liveKeep*2; i++ {
		s.observe(now.Add(time.Duration(i)*liveStep), map[string]devCounters{"eth0": {rxBytes: uint64(i * 100)}})
	}
	if len(s.pending) != 0 || len(s.Live(0)["eth0"]) != liveKeep {
		t.Fatalf("disabled history retained %d pending devices and %d live points", len(s.pending), len(s.Live(0)["eth0"]))
	}
}

func TestSamplerStopIsConcurrentAndIdempotent(t *testing.T) {
	s := newSampler(nil, nil, 0, 0)
	s.Start(context.Background())
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(s.Stop)
	}
	wg.Wait()
	s.Stop()
}

func TestInterfaceHistoryHonorsItsPointLimitAtInclusiveWindowEnds(t *testing.T) {
	db := containerDB(t)
	_, err := db.Exec(`CREATE TABLE metric_interface_samples (
		ts INTEGER, iface TEXT, rx_rate REAL, tx_rate REAL,
		rx_peak REAL, tx_peak REAL, rx_errors INTEGER, tx_errors INTEGER,
		rx_dropped INTEGER, tx_dropped INTEGER)`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<3600)
		INSERT INTO metric_interface_samples
		SELECT ?+i, 'eth0', 100, 10, 100, 10, 0, 0, 0, 0 FROM n`, time.Now().Unix()-3600)
	if err != nil {
		t.Fatal(err)
	}
	s := newSampler(db, nil, liveStep, time.Hour)
	history, err := s.History(context.Background(), time.Hour, 60, "eth0")
	if err != nil || len(history.Interfaces["eth0"]) > 60 || len(history.Interfaces["eth0"]) == 0 {
		t.Fatalf("history exceeds requested point bound: %+v, %v", history, err)
	}
}

// A ticker can fire before the recorder gets the writer. With 62-second
// steps the interval ending three minutes ago is already in a kept step.
func TestInterfaceHistoryIncludesLateSamplesInKeptSteps(t *testing.T) {
	db := trafficStore(t)
	warm := newSampler(db, nil, 15*time.Second, 24*time.Hour)
	const now = 1_800_000_000 / 62 * 62
	to := time.Unix(now, 0)
	check := func(points, samples int) {
		t.Helper()
		for _, iface := range []string{"", "eth0"} {
			read := func(s *Sampler) *History {
				t.Helper()
				h, err := s.HistoryRange(t.Context(), to.Add(-time.Hour), to, 60, iface)
				if err != nil {
					t.Fatal(err)
				}
				return h
			}
			got, want := read(warm), read(newSampler(db, nil, 15*time.Second, 24*time.Hour))
			if len(want.Interfaces["eth0"]) != points || want.Percentiles["eth0"].Samples != samples ||
				!reflect.DeepEqual(got.Interfaces, want.Interfaces) || !reflect.DeepEqual(got.Percentiles, want.Percentiles) {
				t.Fatalf("iface %q, want %d points from %d samples\n warm %+v\n cold %+v", iface, points, samples, got, want)
			}
		}
	}
	seedInterface(t, db, "eth0", now-600, 100, 10, nil, nil, nil)
	check(1, 1)
	warm.observe(to.Add(-182*time.Second), map[string]devCounters{"eth0": {}})
	warm.observe(to.Add(-180*time.Second), map[string]devCounters{"eth0": {rxBytes: 600, txBytes: 60}})
	warm.record(t.Context(), to.Add(-180*time.Second))
	check(2, 2)
	// A second late interval changes a bucket already drawn, including
	// its mean and peak. Replacing a recorded interval must do so too.
	seedInterface(t, db, "eth0", now-165, 500, 50, nil, nil, nil)
	check(2, 3)
	if _, err := db.Exec(`INSERT OR REPLACE INTO metric_interface_samples(ts, iface, rx_rate, rx_peak, rx_errors)
		VALUES (?, 'eth0', 700, 900, 2)`, now-180); err != nil {
		t.Fatal(err)
	}
	check(2, 3)

	// Pruning the last write releases its rowid for a different interval.
	seedInterface(t, db, "eth0", now-450, 200, 20, nil, nil, nil)
	seedInterface(t, db, "eth0", now-520, 400, 40, nil, nil, nil)
	check(4, 5)
	if _, err := db.Exec(`DELETE FROM metric_interface_samples WHERE ts < ?`, now-500); err != nil {
		t.Fatal(err)
	}
	seedInterface(t, db, "eth0", now-260, 800, 80, nil, nil, nil)
	check(3, 4)

	// A backfill on another device can hide that a prune removed an
	// interval from the middle of the kept chart, even with a filter.
	seedInterface(t, db, "wg0", now-5000, 100, 10, nil, nil, nil)
	seedInterface(t, db, "wg0", now-20, 200, 20, nil, nil, nil)
	check(3, 4)
	if _, err := db.Exec(`DELETE FROM metric_interface_samples WHERE ts < ?`, now-300); err != nil {
		t.Fatal(err)
	}
	seedInterface(t, db, "wg0", now-4200, 300, 30, nil, nil, nil)
	check(2, 3)

	// Once the table empties, even a row with the same key and rowid
	// can be a new reading.
	for _, rate := range []float64{100, 200} {
		if _, err := db.Exec(`DELETE FROM metric_interface_samples`); err != nil {
			t.Fatal(err)
		}
		check(0, 0)
		seedInterface(t, db, "eth0", now-600, rate, 10, nil, nil, nil)
		check(1, 1)
	}
}

func TestInterfaceHistoryChecksOnlyNewRows(t *testing.T) {
	db := historyDB(t)
	var id, parent, unused int
	var plan string
	err := db.QueryRow("EXPLAIN QUERY PLAN "+changedInterfaceSamples, 42, 480, "eth0", 3600, 10, 0, "eth0").
		Scan(&id, &parent, &unused, &plan)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(plan, "USING INTEGER PRIMARY KEY (rowid>?)") {
		t.Fatalf("the poll must seek past rows already read, got %s", plan)
	}
}

func TestInterfaceHistoryKeepsRanksForOrdinaryAppends(t *testing.T) {
	st, err := storetest.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	storetest.OwnHandles(t, st)
	s := newSampler(st.DB, nil, 15*time.Second, 24*time.Hour)
	s.reader = st.Reader
	const now = 1_800_000_000
	read := func(end int64, points, samples int) {
		t.Helper()
		to := time.Unix(end, 0)
		// Different resolutions have separate chart windows and share ranks.
		var wg sync.WaitGroup
		for _, limit := range []int{60, 120} {
			wg.Go(func() {
				h, err := s.HistoryRange(t.Context(), to.Add(-time.Hour), to, limit, "eth0")
				if err != nil {
					t.Error(err)
					return
				}
				if len(h.Interfaces["eth0"]) != points || h.Percentiles["eth0"].Samples != samples {
					t.Errorf("at %d limit %d want %d points and %d ranked samples, got %+v", end, limit, points, samples, h)
				}
			})
		}
		wg.Wait()
	}
	seedInterface(t, st.DB, "eth0", now-600, 100, 10, nil, nil, nil)
	read(now, 1, 1)
	// The range moved within the same five-minute grain. A new interval
	// after the ranked range updates the chart without sorting again.
	seedInterface(t, st.DB, "eth0", now+15, 200, 20, nil, nil, nil)
	read(now+15, 2, 1)
	// Both views pick up a delayed interval only once it commits, even
	// where the chart already rereads the step on every poll.
	tx, err := st.Bulk().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`INSERT INTO metric_interface_samples(ts, iface, rx_rate) VALUES (?, 'eth0', 300)`, now-90); err != nil {
		t.Fatal(err)
	}
	read(now+15, 2, 1)
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	read(now+15, 3, 3)
}
