package netx

import (
	"bufio"
	"context"
	"database/sql"
	"io"
	"log/slog"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// The sampler reads every device's counters every two seconds.
//
// Two grains, for two questions. The live figures and the topology's moving
// lines want "now", and two seconds is the step at which a figure reads as
// alive without being noise; that is a fifteen-minute ring in memory. The
// charts want "what happened at three this morning", which only something
// that was running at three can answer; that is a row per device every
// metrics interval in metric_interface_samples, carrying the interval's mean
// and its busiest two seconds — a one-second burst inside a fifteen-second
// mean is otherwise invisible, the same reason the host series keeps peaks.

const (
	liveStep = 2 * time.Second
	liveKeep = 450 // fifteen minutes
)

// Rate is bytes a second in each direction.
type Rate struct {
	Rx float64 `json:"rx"`
	Tx float64 `json:"tx"`
}

// LivePoint is one two-second reading.
type LivePoint struct {
	TS int64   `json:"t"`
	Rx float64 `json:"rx"`
	Tx float64 `json:"tx"`
	// RxPackets and TxPackets are packets a second. A byte rate alone cannot
	// tell a flood of small packets from one bulk transfer, and a device that
	// drops under the first is a different problem from one that saturates.
	RxPackets float64 `json:"rxp"`
	TxPackets float64 `json:"txp"`
	// Errors and Drops are what the step added, both directions together, so
	// a fault is drawn at the two seconds it happened rather than as a
	// counter that has grown since boot.
	Errors uint64 `json:"err,omitempty"`
	Drops  uint64 `json:"drop,omitempty"`
}

// devCounters is one line of /proc/net/dev.
type devCounters struct {
	rxBytes, rxPackets, rxErrs, rxDrop uint64
	txBytes, txPackets, txErrs, txDrop uint64
}

// Sampler keeps the rings and writes the recorded history.
type Sampler struct {
	db        *sql.DB
	log       *slog.Logger
	every     time.Duration
	retention time.Duration

	mu    sync.RWMutex
	last  map[string]devCounters
	at    time.Time
	rings map[string][]LivePoint
	// tcp is the host's TCP counters beside the devices' (traffic_context.go):
	// the step the retransmissions and resets are counted over is the step the
	// rates are.
	tcpLast  *tcpCounters
	tcpAt    time.Time
	tcpRing  []TCPPoint
	tcpError string
	// pending accumulates the live points since the last recorded row, per
	// device, so the row's peak is the busiest two seconds in its interval.
	pending map[string][]LivePoint
	drops   map[string]devCounters
	// tallies are the exact counter growth since the last recorded row, per
	// device, which a quota is measured against: a mean rate times an
	// interval loses whatever fell between two-second steps.
	tallies map[string]*byteTally
	// ranked caches percentile reads per window (traffic_history.go).
	ranked map[percentileKey]*rankedWindow
	// windows are the ended steps of the windows last looked at.
	windows keptWindows[historyStep]
	// reader and bulk are the Options', for the reads of the recorded past and
	// the writes of samples.
	reader, bulk func() *sql.DB

	stop     chan struct{}
	done     chan struct{}
	stopOnce sync.Once
}

// procNetDev is read from the namespace the dashboard runs in, which is the
// host's: the backend container shares the host network. A variable for
// tests.
var procNetDev = func() (io.ReadCloser, error) { return os.Open("/proc/net/dev") }

func newSampler(db *sql.DB, log *slog.Logger, every, retention time.Duration) *Sampler {
	if every <= 0 {
		every = 15 * time.Second
	}
	if every < liveStep {
		every = liveStep
	}
	return &Sampler{
		db: db, log: log, every: every, retention: retention,
		last: map[string]devCounters{}, rings: map[string][]LivePoint{},
		pending: map[string][]LivePoint{}, drops: map[string]devCounters{},
		tallies: map[string]*byteTally{},
	}
}

// Start reads once, so the first rates exist one step later, and then keeps
// sampling until Stop.
func (s *Sampler) Start(parent context.Context) {
	s.mu.Lock()
	if s.stop != nil {
		s.mu.Unlock()
		return
	}
	s.stop, s.done = make(chan struct{}), make(chan struct{})
	s.mu.Unlock()
	s.tick(time.Now())
	safego.Go(parent, nil, "network interface sampler", s.loop, safego.Close(s.done))
}

// Stop ends sampling and waits for the loop to finish.
func (s *Sampler) Stop() {
	s.mu.Lock()
	stop, done := s.stop, s.done
	s.mu.Unlock()
	if stop == nil {
		return
	}
	s.stopOnce.Do(func() { close(stop) })
	<-done
}

func (s *Sampler) loop(ctx context.Context) {
	live := time.NewTicker(liveStep)
	defer live.Stop()
	record := time.NewTicker(s.every)
	defer record.Stop()
	prune := time.NewTicker(time.Hour)
	defer prune.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.stop:
			return
		case now := <-live.C:
			s.tick(now)
		case now := <-record.C:
			s.record(ctx, now)
		case <-prune.C:
			s.prune(ctx)
		}
	}
}

// tick reads the counters and appends a rate per device.
func (s *Sampler) tick(now time.Time) {
	f, err := procNetDev()
	if err != nil {
		return
	}
	cur := parseProcNetDev(f)
	f.Close()
	s.observe(now, cur)
	tcp, err := readTCPCounters()
	s.observeTCP(now, tcp, err)
}

// observe is tick's arithmetic, separate so tests feed it counters.
func (s *Sampler) observe(now time.Time, cur map[string]devCounters) {
	s.mu.Lock()
	defer s.mu.Unlock()
	elapsed := now.Sub(s.at).Seconds()
	if !s.at.IsZero() && elapsed > 0 {
		for name, c := range cur {
			prev, ok := s.last[name]
			if !ok {
				continue
			}
			p := LivePoint{
				TS:        now.Unix(),
				Rx:        rate(prev.rxBytes, c.rxBytes, elapsed),
				Tx:        rate(prev.txBytes, c.txBytes, elapsed),
				RxPackets: rate(prev.rxPackets, c.rxPackets, elapsed),
				TxPackets: rate(prev.txPackets, c.txPackets, elapsed),
				Errors:    delta(prev.rxErrs, c.rxErrs) + delta(prev.txErrs, c.txErrs),
				Drops:     delta(prev.rxDrop, c.rxDrop) + delta(prev.txDrop, c.txDrop),
			}
			ring := append(s.rings[name], p)
			if len(ring) > liveKeep {
				ring = ring[len(ring)-liveKeep:]
			}
			s.rings[name] = ring
			if s.db != nil && s.retention > 0 {
				s.pending[name] = append(s.pending[name], p)
				t := s.tallies[name]
				if t == nil {
					t = &byteTally{}
					s.tallies[name] = t
				}
				t.add(prev, c, elapsed)
			}
		}
	}
	// A device that went away takes its ring with it; Docker makes and
	// removes veths all day.
	for name := range s.rings {
		if _, ok := cur[name]; !ok {
			delete(s.rings, name)
			delete(s.pending, name)
			delete(s.tallies, name)
		}
	}
	s.last, s.at = cur, now
}

// byteTally is one device's exact counter growth over the steps since the
// last recorded row, and how many seconds those steps covered.
type byteTally struct {
	rxBytes, txBytes, rxPackets, txPackets uint64
	seconds                                float64
}

// add counts one step. A counter that went backwards was reset with its
// device inside the step, so its new value is what it carried since; unlike a
// rate, which would draw that as a burst, a byte count only loses accuracy by
// leaving it out.
func (t *byteTally) add(prev, cur devCounters, seconds float64) {
	t.rxBytes += grown(prev.rxBytes, cur.rxBytes)
	t.txBytes += grown(prev.txBytes, cur.txBytes)
	t.rxPackets += grown(prev.rxPackets, cur.rxPackets)
	t.txPackets += grown(prev.txPackets, cur.txPackets)
	t.seconds += seconds
}

func grown(prev, cur uint64) uint64 {
	if cur < prev {
		return cur
	}
	return cur - prev
}

// rate is a counter's change per second. A counter that went backwards was
// reset (the device was recreated); its new value is its whole history and
// would read as a burst, so the step is zero.
func rate(prev, cur uint64, seconds float64) float64 {
	if cur < prev {
		return 0
	}
	return math.Round(float64(cur-prev)/seconds*10) / 10
}

// Rates is every device's most recent rate.
func (s *Sampler) Rates() map[string]Rate {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]Rate, len(s.rings))
	for name, ring := range s.rings {
		if n := len(ring); n > 0 {
			out[name] = Rate{Rx: ring[n-1].Rx, Tx: ring[n-1].Tx}
		}
	}
	return out
}

// Live is every device's ring since a moment, so a poll asks only for the
// points it has not drawn.
func (s *Sampler) Live(since int64) map[string][]LivePoint {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string][]LivePoint, len(s.rings))
	for name, ring := range s.rings {
		i := sort.Search(len(ring), func(i int) bool { return ring[i].TS > since })
		pts := make([]LivePoint, len(ring)-i)
		copy(pts, ring[i:])
		out[name] = pts
	}
	return out
}

// record writes one row per device for the interval just ended.
func (s *Sampler) record(ctx context.Context, now time.Time) {
	if s.db == nil || s.retention <= 0 {
		return
	}
	s.mu.Lock()
	pending := s.pending
	s.pending = map[string][]LivePoint{}
	tallies := s.tallies
	s.tallies = map[string]*byteTally{}
	last := s.last
	prevDrops := s.drops
	s.drops = last
	s.mu.Unlock()

	tx, err := poolOr(s.bulk, s.db).BeginTx(ctx, nil)
	if err != nil {
		return
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `INSERT OR REPLACE INTO metric_interface_samples
		(ts, iface, rx_rate, tx_rate, rx_peak, tx_peak, rx_errors, tx_errors, rx_dropped, tx_dropped,
		 rx_bytes, tx_bytes, rx_packets, tx_packets, span)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return
	}
	defer stmt.Close()
	ts := now.Unix()
	for name, pts := range pending {
		// Docker's veths come and go with every container; each container's
		// own traffic is recorded with the container, and a row per veth per
		// interval would be most of this table.
		if strings.HasPrefix(name, "veth") || len(pts) == 0 {
			continue
		}
		var rx, tx, rxPeak, txPeak float64
		for _, p := range pts {
			rx += p.Rx
			tx += p.Tx
			rxPeak = math.Max(rxPeak, p.Rx)
			txPeak = math.Max(txPeak, p.Tx)
		}
		n := float64(len(pts))
		cur := last[name]
		// A device with no previous row has no interval to count errors in:
		// its counters are its whole history, not this interval's.
		prev, seen := prevDrops[name]
		if !seen {
			prev = cur
		}
		t := tallies[name]
		if t == nil {
			t = &byteTally{}
		}
		if _, err := stmt.ExecContext(ctx, ts, name,
			math.Round(rx/n*10)/10, math.Round(tx/n*10)/10, rxPeak, txPeak,
			delta(prev.rxErrs, cur.rxErrs), delta(prev.txErrs, cur.txErrs),
			delta(prev.rxDrop, cur.rxDrop), delta(prev.txDrop, cur.txDrop),
			t.rxBytes, t.txBytes, t.rxPackets, t.txPackets, int64(math.Round(t.seconds))); err != nil {
			s.log.Debug("recording interface sample", "iface", name, "err", err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		s.log.Debug("recording interface samples", "err", err)
	}
}

// delta is a counter's growth over an interval; a counter that went
// backwards was reset with its device and grew by nothing we can know.
func delta(prev, cur uint64) uint64 {
	if cur < prev {
		return 0
	}
	return cur - prev
}

func (s *Sampler) prune(ctx context.Context) {
	if s.db == nil || s.retention <= 0 {
		return
	}
	cutoff := time.Now().Add(-s.retention).Unix()
	if _, err := poolOr(s.bulk, s.db).ExecContext(ctx, `DELETE FROM metric_interface_samples WHERE ts < ?`, cutoff); err != nil {
		s.log.Debug("pruning interface samples", "err", err)
	}
}

// HistoryPoint is one bucket of a device's recorded traffic.
type HistoryPoint struct {
	TS     int64   `json:"t"`
	Rx     float64 `json:"rx"`
	Tx     float64 `json:"tx"`
	RxPeak float64 `json:"rxPeak"`
	TxPeak float64 `json:"txPeak"`
	// Errors and Dropped are summed over the bucket, both directions.
	Errors  uint64 `json:"errors"`
	Dropped uint64 `json:"dropped"`
}

// History is every recorded device's traffic over a window, reduced to at
// most maxPoints buckets in SQL.
type History struct {
	From        int64                     `json:"from"`
	To          int64                     `json:"to"`
	StepSeconds int64                     `json:"stepSeconds"`
	Interfaces  map[string][]HistoryPoint `json:"interfaces"`
	// Recording is false where the metrics retention is zero, so nothing is
	// kept and the page says so instead of drawing an empty chart.
	Recording bool `json:"recording"`
	// Percentiles are each device's interval means ranked over the window;
	// only an explicit range read carries them (traffic_history.go).
	Percentiles map[string]Percentiles `json:"percentiles,omitempty"`
	// RetainedFrom is the oldest instant the retention still keeps, so a
	// range reaching before it says why its start is empty.
	RetainedFrom int64 `json:"retainedFrom,omitempty"`
}

// History reads the recorded window. iface narrows it to one device.
func (s *Sampler) History(ctx context.Context, window time.Duration, maxPoints int, iface string) (*History, error) {
	to := time.Now()
	return s.history(ctx, to.Add(-window), to, maxPoints, iface)
}

func (s *Sampler) history(ctx context.Context, from, to time.Time, maxPoints int, iface string) (*History, error) {
	return s.readHistory(ctx, from, to, maxPoints, iface, false)
}

func (s *Sampler) readHistory(ctx context.Context, from, to time.Time, maxPoints int, iface string, ranks bool) (*History, error) {
	window := to.Sub(from)
	if maxPoints < 2 {
		maxPoints = 2
	}
	step := (int64(window.Seconds()) + int64(maxPoints) - 2) / int64(maxPoints-1)
	if min := int64(s.every.Seconds()); step < min {
		step = min
	}
	if step < 1 {
		step = 1
	}
	h := &History{From: from.Unix(), To: to.Unix(), StepSeconds: step,
		Interfaces: map[string][]HistoryPoint{}, Recording: s.db != nil && s.retention > 0}
	if !h.Recording {
		return h, nil
	}
	kept, release, err := s.windows.take(ctx, windowKey{int64(window.Seconds()), step, iface})
	if err != nil {
		return nil, err
	}
	defer release()

	// A batch committed while we read must either be in the chart and its
	// ranks or still count as new on the next poll.
	tx, err := poolOr(s.reader, s.db).BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	samples := interfaceSnapshot{tx: tx}
	err = tx.QueryRowContext(ctx, `
		SELECT (SELECT MIN(ts) FROM metric_interface_samples), rowid, ts, iface
		  FROM metric_interface_samples ORDER BY rowid DESC LIMIT 1`).
		Scan(&samples.oldest, &samples.last.row, &samples.last.stamp, &samples.last.name)
	if err == sql.ErrNoRows {
		kept.series = nil
		s.mu.Lock()
		s.ranked = nil
		s.mu.Unlock()
		if ranks {
			h.Percentiles = map[string]Percentiles{}
		}
		return h, nil
	}
	if err != nil {
		return nil, err
	}
	start := max(h.From, samples.oldest)
	if kept.reusable(start, h.To, step) {
		changed, err := samples.changed(ctx, kept.cursor, start, kept.through*step-1, iface)
		if err != nil {
			return nil, err
		}
		if changed.Valid {
			kept.forgetFrom(changed.Int64 / step)
		}
	}
	head, tail, err := kept.read(start, h.To, step,
		func(from, to int64, _ func(string) *historyStep) (map[string][]historyStep, error) {
			return readHistorySteps(ctx, tx, from, to, step, iface)
		})
	if err != nil {
		return nil, err
	}
	kept.cursor = samples.last
	if ranks {
		h.Percentiles, err = s.percentiles(ctx, samples, h.From, h.To, iface)
		if err != nil {
			return nil, err
		}
	}
	for _, part := range []map[string][]historyStep{head, kept.series, tail} {
		for name, steps := range part {
			points := h.Interfaces[name]
			for _, p := range steps {
				points = append(points, p.HistoryPoint)
			}
			h.Interfaces[name] = points
		}
	}
	return h, nil
}

// The recorder keeps the tick's time even if it waits minutes for the
// writer. INSERT OR REPLACE gives each interval a new rowid, including a
// correction to one already drawn.
type interfaceSnapshot struct {
	tx     *sql.Tx
	oldest int64
	last   flowCursor
}

// Seek past the rows already read. The time index would make MIN(ts) scan
// the kept window. A newly inserted oldest row can hide a prune, even if
// it belongs to another device or falls before this window.
const changedInterfaceSamples = `
	SELECT EXISTS (SELECT 1 FROM metric_interface_samples WHERE rowid = ?1 AND ts = ?2 AND iface = ?3),
	       MIN(ts) FROM metric_interface_samples NOT INDEXED
	 WHERE rowid > ?1 AND ts <= ?4
	   AND (ts = ?5 OR (ts >= ?6 AND (?7 = '' OR iface = ?7)))`

func (samples interfaceSnapshot) changed(ctx context.Context, after flowCursor, from, to int64, iface string) (sql.NullInt64, error) {
	var changed sql.NullInt64
	if after == samples.last {
		return changed, nil
	}
	var intact bool
	err := samples.tx.QueryRowContext(ctx, changedInterfaceSamples,
		after.row, after.stamp, after.name, to, samples.oldest, from, iface).Scan(&intact, &changed)
	if !intact {
		// Pruning can free the last rowid for a different sample.
		changed = sql.NullInt64{Int64: from, Valid: true}
	}
	return changed, err
}

// historyStep is a point with its place in the window.
type historyStep struct {
	HistoryPoint
	step int64
}

func (p historyStep) place() int64 { return p.step }

// readHistorySteps works out the steps of the samples in [from, to] in SQL.
func readHistorySteps(ctx context.Context, db *sql.Tx, from, to, step int64, iface string) (map[string][]historyStep, error) {
	steps := map[string][]historyStep{}
	if from > to {
		return steps, nil
	}
	query := `SELECT iface, ts / ? AS step,
		       AVG(rx_rate), AVG(tx_rate), MAX(rx_peak), MAX(tx_peak),
		       SUM(rx_errors + tx_errors), SUM(rx_dropped + tx_dropped)
		  FROM metric_interface_samples
		 WHERE ts >= ? AND ts <= ?`
	args := []any{step, from, to}
	if iface != "" {
		query += ` AND iface = ?`
		args = append(args, iface)
	}
	query += ` GROUP BY iface, step ORDER BY iface, step`
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		var p historyStep
		if err := rows.Scan(&name, &p.step, &p.Rx, &p.Tx, &p.RxPeak, &p.TxPeak, &p.Errors, &p.Dropped); err != nil {
			return nil, err
		}
		p.TS = p.step * step
		p.Rx, p.Tx = math.Round(p.Rx*10)/10, math.Round(p.Tx*10)/10
		steps[name] = append(steps[name], p)
	}
	return steps, rows.Err()
}

// parseProcNetDev reads /proc/net/dev.
func parseProcNetDev(r io.Reader) map[string]devCounters {
	out := map[string]devCounters{}
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		name, rest, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		f := strings.Fields(rest)
		if len(f) < 16 {
			continue
		}
		n := func(i int) uint64 {
			v, _ := strconv.ParseUint(f[i], 10, 64)
			return v
		}
		out[strings.TrimSpace(name)] = devCounters{
			rxBytes: n(0), rxPackets: n(1), rxErrs: n(2), rxDrop: n(3),
			txBytes: n(8), txPackets: n(9), txErrs: n(10), txDrop: n(11),
		}
	}
	return out
}

// RecentErrors sums each recorded device's errors and drops over a window.
// The kernel's counters run since boot, so only the recorded deltas can tell
// a fault happening now from one last month.
func (s *Sampler) RecentErrors(ctx context.Context, window time.Duration) (map[string]uint64, error) {
	out := map[string]uint64{}
	if s.db == nil || s.retention <= 0 {
		return out, nil
	}
	rows, err := poolOr(s.reader, s.db).QueryContext(ctx, `SELECT iface, SUM(rx_errors + tx_errors + rx_dropped + tx_dropped)
		  FROM metric_interface_samples WHERE ts >= ? GROUP BY iface`, time.Now().Add(-window).Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		var n uint64
		if err := rows.Scan(&name, &n); err != nil {
			return nil, err
		}
		out[name] = n
	}
	return out, rows.Err()
}
