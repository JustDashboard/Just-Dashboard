package netx

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"math/rand/v2"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"
)

func TestContainerFlowsIncludeLateSamplesInKeptSteps(t *testing.T) {
	db := containerDB(t)
	warm := &Service{db: db}
	// A sixty-point hour has 62-second steps. The first late sample falls
	// just inside a step already kept, even with no other samples in it.
	const now = 1_800_000_000 / 62 * 62
	check := func(wantRx uint64) {
		t.Helper()
		for _, view := range []struct {
			only   string
			points int64
		}{{"", seriesPoints}, {"web", detailPoints}} {
			read := func(s *Service) *ContainerTraffic {
				t.Helper()
				got, err := s.containerFlows(t.Context(), time.Hour, time.Unix(now, 0), view.only, view.points)
				if err != nil {
					t.Fatal(err)
				}
				return got
			}
			got, cold := read(warm), read(&Service{db: db})
			if len(cold.Containers) != 1 || cold.Containers[0].RxBytes != wantRx || !reflect.DeepEqual(got, cold) {
				t.Fatalf("view %q, want %d received bytes\n warm %+v\n cold %+v", view.only, wantRx, got, cold)
			}
		}
	}
	addSample(t, db, "web", now-600, 100, 10, true)
	check(0)
	addSample(t, db, "web", now-180, 300, 30, true)
	check(200)
	// A late counter before a restart changes the next step's delta too.
	addSample(t, db, "web", now-400, 450, 45, true)
	check(650)
	// Even a write in the first, partial step changes the first kept delta.
	addSample(t, db, "web", now-597, 30, 3, true)
	check(750)
	// The newest write was an old sample. Pruning it frees its rowid for
	// another late sample, which must not pass for the one already read.
	if _, err := db.Exec(`DELETE FROM metric_container_samples WHERE ts < ?`, now-500); err != nil {
		t.Fatal(err)
	}
	addSample(t, db, "web", now-260, 500, 50, true)
	check(350)
	// A correction can also remove a counter from the chart.
	if _, err := db.Exec(`INSERT OR REPLACE INTO metric_container_samples(ts,name,network_available)
		VALUES (?, 'web', 0)`, now-180); err != nil {
		t.Fatal(err)
	}
	check(50)
	// A backfill outside the window, even for another container, can hide
	// the fact that pruning just removed the first of web's two counters.
	addSample(t, db, "other", now-5000, 0, 0, false)
	addSample(t, db, "other", now-5, 0, 0, false)
	check(50)
	if _, err := db.Exec(`DELETE FROM metric_container_samples WHERE ts < ?`, now-300); err != nil {
		t.Fatal(err)
	}
	addSample(t, db, "other", now-4000, 0, 0, false)
	check(0)
}

func TestContainerRatesExpireBetweenSeconds(t *testing.T) {
	db := containerDB(t)
	s := &Service{db: db}
	const now = 1_800_000_000
	addSample(t, db, "web", now-130, 100, 10, true)
	addSample(t, db, "web", now-120, 300, 30, true)
	for _, ns := range []int64{0, 500_000_000} {
		at := time.Unix(now, ns)
		got, err := s.containerFlows(t.Context(), time.Hour, at, "", seriesPoints)
		if err != nil {
			t.Fatal(err)
		}
		want, err := s.flowsInSQL(t.Context(), time.Hour, at, "", seriesPoints)
		if err != nil {
			t.Fatal(err)
		}
		if len(got.Containers) != 1 || got.Containers[0].RxRate != want.Containers[0].RxRate ||
			(got.Containers[0].RxRate == 0) != (ns > 0) {
			t.Fatalf("at %v: got %+v, want %+v", at, got, want)
		}
	}
}

// Checking for late arrivals must not cost a scan of all the steps kept.
func TestContainerFlowsCheckOnlyNewRows(t *testing.T) {
	db := containerDB(t)
	var id, parent, unused int
	var plan string
	err := db.QueryRow("EXPLAIN QUERY PLAN "+changedFlowSamples, 42, 3600, 0, 0, "").
		Scan(&id, &parent, &unused, &plan)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(plan, "USING INTEGER PRIMARY KEY (rowid>?)") {
		t.Fatalf("the poll must seek past rows already read, got %s", plan)
	}
}

// Whatever was kept of a window, a poll says what reading every sample of it
// again would: over restarts, containers that come and go, samples without a
// network, samples written late and polls that stay away for a while.
func TestAPollSaysWhatReadingTheWholeWindowWould(t *testing.T) {
	random := rand.New(rand.NewPCG(7, 7))
	db := containerDB(t)
	s := testService(t)
	s.db = db
	const began = 1_800_000_000
	type container struct {
		name          string
		from, to      int64
		rx, tx        int64
		every, offset int64
	}
	var all []*container
	for i := range 14 {
		c := &container{name: fmt.Sprintf("c%02d", i), to: math.MaxInt64, every: 15}
		switch {
		case i > 10: // stopped, or started, on the way
			c.from = began + random.Int64N(4000)
			c.to = c.from + 300 + random.Int64N(3000)
		case i > 7: // seen now and then
			c.every, c.offset = 15*(20+random.Int64N(200)), 15*random.Int64N(20)
		}
		all = append(all, c)
	}
	insert, err := db.Prepare(`INSERT INTO metric_container_samples(ts,name,net_rx,net_tx,network_available) VALUES(?,?,?,?,?)`)
	if err != nil {
		t.Fatal(err)
	}
	type late struct {
		at   int64
		args []any
	}
	var delayed []late
	record := func(ts int64) {
		for _, c := range all {
			if ts < c.from || ts > c.to || (ts-c.offset)%c.every != 0 {
				continue
			}
			c.rx, c.tx = c.rx+random.Int64N(90000), c.tx+random.Int64N(9000)
			if random.IntN(150) == 0 {
				c.rx, c.tx = random.Int64N(500), random.Int64N(50)
			}
			var available any = 1
			switch random.IntN(60) {
			case 0:
				available = 0
			case 1:
				available = nil
			}
			args := []any{ts, c.name, c.rx, c.tx, available}
			if random.IntN(12) == 0 {
				delayed = append(delayed, late{ts + 20 + random.Int64N(580), args})
				continue
			}
			if _, err := insert.Exec(args...); err != nil {
				t.Fatal(err)
			}
		}
		delayed = slices.DeleteFunc(delayed, func(l late) bool {
			if l.at > ts {
				return false
			}
			if _, err := insert.Exec(l.args...); err != nil {
				t.Fatal(err)
			}
			return true
		})
	}
	next := int64(began)
	until := func(now int64) {
		for ; next <= now; next += 15 {
			record(next)
		}
	}
	kept := 0
	check := func(now int64, window time.Duration, only string, points int64) {
		t.Helper()
		got, err := s.containerFlows(context.Background(), window, time.Unix(now, 0), only, points)
		if err != nil {
			t.Fatal(err)
		}
		want, err := s.flowsInSQL(context.Background(), window, time.Unix(now, 0), only, points)
		if err != nil {
			t.Fatal(err)
		}
		if g, w := fmt.Sprintf("%+v", got), fmt.Sprintf("%+v", want); g != w {
			t.Fatalf("%s to %d of %q\n got %s\nwant %s", window, now-began, only, g, w)
		}
		for _, h := range s.flowWindows.byKey {
			kept += len(h.series)
		}
	}
	now := int64(began + 100)
	for range 220 {
		until(now)
		for _, w := range []time.Duration{10 * time.Minute, time.Hour, 3 * time.Hour} {
			check(now, w, "", seriesPoints)
		}
		check(now, time.Hour, "c02", detailPoints)
		check(now, time.Hour, "c12", detailPoints)
		switch random.IntN(20) {
		case 0:
			now += 1200 + random.Int64N(6000) // nobody looked for a while
		case 1:
			if _, err := db.Exec(`DELETE FROM metric_container_samples WHERE ts < ?`, now-5400); err != nil {
				t.Fatal(err)
			}
		case 2:
			now -= 40 // the clock was set back
		default:
			now += 1 + random.Int64N(45)
		}
	}
	if kept == 0 {
		t.Fatal("nothing was kept between polls")
	}
	// Containers looked at one after another do not add up.
	for i := range 3 * windowsKept {
		check(now, time.Hour, fmt.Sprintf("c%02d", i), detailPoints)
	}
	if len(s.flowWindows.byKey) != windowsKept {
		t.Fatalf("%d windows are remembered", len(s.flowWindows.byKey))
	}
}

// flowsInSQL is the whole of it worked out by SQLite from every sample of the
// window, which is what containerFlows was.
func (s *Service) flowsInSQL(ctx context.Context, window time.Duration, now time.Time, only string, points int64) (*ContainerTraffic, error) {
	if window <= 0 {
		window = time.Hour
	}
	if window > 31*24*time.Hour {
		window = 31 * 24 * time.Hour
	}
	res := &ContainerTraffic{WindowSeconds: int64(window.Seconds()), Containers: []ContainerFlow{}}
	if s.db == nil {
		return res, nil
	}
	var probe int
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM metric_container_samples LIMIT 1`).Scan(&probe)
	switch {
	case err == sql.ErrNoRows:
		return res, nil
	case err != nil:
		return nil, fmt.Errorf("reading container samples: %w", err)
	}
	res.Recording = true

	from := now.Add(-window).Unix()
	// Both ends of the window are included; leave room for a partial bucket
	// at each end instead of sometimes returning a sixty-first point.
	step := (int64(window.Seconds()) + points - 2) / (points - 1)
	if step < 1 {
		step = 1
	}
	// Differenced and bucketed in SQL: a week of samples at the recorder's
	// grain is hundreds of thousands of rows per container, and a sparkline
	// of sixty points wants sixty. The increase between consecutive samples is
	// taken per row, where a counter that went backwards (the container
	// restarted) is read as what it has carried since, and only then summed
	// into buckets — differencing bucket maxima would lose a restart that
	// fell inside one.
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
		WITH d AS (
		  SELECT name, ts, net_rx, net_tx,
		         LAG(net_rx) OVER w AS prx, LAG(net_tx) OVER w AS ptx
		    FROM metric_container_samples
		   WHERE ts >= ? AND ts <= ? AND (? = '' OR name = ?)
		     AND COALESCE(network_available, net_rx > 0 OR net_tx > 0)
		  WINDOW w AS (PARTITION BY name ORDER BY ts))
		SELECT name, MIN(ts), MAX(ts),
		       SUM(CASE WHEN prx IS NULL THEN 0 WHEN net_rx >= prx THEN net_rx - prx ELSE net_rx END),
		       SUM(CASE WHEN ptx IS NULL THEN 0 WHEN net_tx >= ptx THEN net_tx - ptx ELSE net_tx END)
		  FROM d GROUP BY name, ts / %d ORDER BY name, ts / %d`, step, step), from, now.Unix(), only, only)
	if err != nil {
		return nil, fmt.Errorf("reading container samples: %w", err)
	}
	defer rows.Close()
	byName := map[string]*ContainerFlow{}
	lastTS := map[string]int64{}
	var order []string
	for rows.Next() {
		var name string
		var first, last, rx, tx int64
		if err := rows.Scan(&name, &first, &last, &rx, &tx); err != nil {
			return nil, err
		}
		c := byName[name]
		if c == nil {
			c = &ContainerFlow{Name: name, Series: []RatePoint{}}
			byName[name] = c
			order = append(order, name)
		}
		c.RxBytes += uint64(rx)
		c.TxBytes += uint64(tx)
		// A bucket's bytes accrued since the previous bucket's last sample;
		// the first bucket's, since its own first.
		since := first
		if prev, ok := lastTS[name]; ok {
			since = prev
		}
		if dt := float64(last - since); dt > 0 {
			c.Series = append(c.Series, RatePoint{TS: last, Rx: float64(rx) / dt, Tx: float64(tx) / dt})
		}
		lastTS[name] = last
		c.LastSeen = last
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	// The current rate wants the last two raw samples, which the buckets have
	// averaged away.
	last, err := s.db.QueryContext(ctx, `
		SELECT name, ts, net_rx, net_tx FROM (
		  SELECT name, ts, net_rx, net_tx,
		         ROW_NUMBER() OVER (PARTITION BY name ORDER BY ts DESC) AS n
		    FROM metric_container_samples
		   WHERE ts >= ? AND ts <= ? AND (? = '' OR name = ?)
		     AND COALESCE(network_available, net_rx > 0 OR net_tx > 0))
		 WHERE n <= 2 ORDER BY name, ts`, from, now.Unix(), only, only)
	if err != nil {
		return nil, fmt.Errorf("reading container samples: %w", err)
	}
	defer last.Close()
	type reading struct{ ts, rx, tx int64 }
	tail := map[string]reading{}
	freshFor := staleAfter
	if s.sampler != nil && 2*s.sampler.every > freshFor {
		freshFor = 2 * s.sampler.every
	}
	for last.Next() {
		var name string
		var r reading
		if err := last.Scan(&name, &r.ts, &r.rx, &r.tx); err != nil {
			return nil, err
		}
		if p, ok := tail[name]; ok && r.ts > p.ts && now.Sub(time.Unix(r.ts, 0)) <= freshFor {
			if c := byName[name]; c != nil {
				dt := float64(r.ts - p.ts)
				c.RxRate = float64(counterDelta(p.rx, r.rx)) / dt
				c.TxRate = float64(counterDelta(p.tx, r.tx)) / dt
			}
		}
		tail[name] = r
	}
	if err := last.Err(); err != nil {
		return nil, err
	}

	for _, name := range order {
		res.Containers = append(res.Containers, *byName[name])
	}
	sort.Slice(res.Containers, func(i, j int) bool {
		a, b := res.Containers[i], res.Containers[j]
		if at, bt := a.RxBytes+a.TxBytes, b.RxBytes+b.TxBytes; at != bt {
			return at > bt
		}
		return a.Name < b.Name
	})
	return res, nil
}
