package netx

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"time"
)

// flowCell is what one container carried in one step of a window.
type flowCell struct {
	step        int64
	first, last int64
	// rx and tx are the increases of every sample over the one before it, of
	// which leadRx and leadTx are the first sample's: they came in before it
	// and do not count in a window that starts with it.
	rx, tx, leadRx, leadTx int64
	// lastRx and lastTx are the counters at last, and the was ones at the
	// sample before.
	lastRx, lastTx      int64
	wasAt, wasRx, wasTx int64
}

func (c flowCell) place() int64 { return c.step }

func (c *flowCell) add(ts, rx, tx int64) {
	c.rx, c.tx = c.rx+counterDelta(c.lastRx, rx), c.tx+counterDelta(c.lastTx, tx)
	c.wasAt, c.wasRx, c.wasTx = c.last, c.lastRx, c.lastTx
	c.last, c.lastRx, c.lastTx = ts, rx, tx
}

// past is where recorded samples are read from.
func (s *Service) past() *sql.DB { return poolOr(s.reader, s.db) }

// poolOr is the pool of the store's that was given, or db.
func poolOr(pool func() *sql.DB, db *sql.DB) *sql.DB {
	if pool != nil {
		if named := pool(); named != nil {
			return named
		}
	}
	return db
}

func (s *Service) containerFlows(ctx context.Context, window time.Duration, now time.Time, only string, points int64) (*ContainerTraffic, error) {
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
	var oldest sql.NullInt64
	if err := s.past().QueryRowContext(ctx, `SELECT MIN(ts) FROM metric_container_samples`).Scan(&oldest); err != nil {
		return nil, fmt.Errorf("reading container samples: %w", err)
	}
	if !oldest.Valid {
		return res, nil
	}
	res.Recording = true

	// Both ends of the window are included; leave room for a partial step at
	// each end instead of sometimes returning a sixty-first point.
	step := (int64(window.Seconds()) + points - 2) / (points - 1)
	if step < 1 {
		step = 1
	}
	// Nothing is older than the oldest sample, so what the recorder has pruned
	// is gone from what is kept too.
	from := max(now.Add(-window).Unix(), oldest.Int64)
	freshFor := staleAfter
	if s.sampler != nil && 2*s.sampler.every > freshFor {
		freshFor = 2 * s.sampler.every
	}
	kept, release, err := s.flowWindows.take(ctx, windowKey{int64(window.Seconds()), step, only})
	if err != nil {
		return nil, err
	}
	defer release()
	head, tail, err := kept.read(from, now.Unix(), step, func(from, to int64, before func(string) *flowCell) (map[string][]flowCell, error) {
		return s.readFlows(ctx, from, to, step, only, before)
	})
	if err != nil {
		return nil, fmt.Errorf("reading container samples: %w", err)
	}
	names := map[string]bool{}
	for _, part := range []map[string][]flowCell{head, kept.series, tail} {
		for name := range part {
			names[name] = true
		}
	}
	for name := range names {
		res.Containers = append(res.Containers,
			flowOf(name, from, now.Unix()-int64(freshFor/time.Second), head[name], kept.series[name], tail[name]))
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

// flowOf is one container's traffic from the parts of its window, which are in
// order of time. Its rate is the last two samples', if the last is no older
// than fresh.
func flowOf(name string, from, fresh int64, parts ...[]flowCell) ContainerFlow {
	flow := ContainerFlow{Name: name, Series: []RatePoint{}}
	var last flowCell
	for _, cells := range parts {
		for _, c := range cells {
			rx, tx := c.rx, c.tx
			// A step's bytes accrued since the last sample of the step before
			// it; the first step's, since its own first.
			since := last.last
			if since == 0 {
				rx, tx, since = rx-c.leadRx, tx-c.leadTx, c.first
			}
			flow.RxBytes += uint64(rx)
			flow.TxBytes += uint64(tx)
			if dt := float64(c.last - since); dt > 0 {
				flow.Series = append(flow.Series, RatePoint{TS: c.last, Rx: float64(rx) / dt, Tx: float64(tx) / dt})
			}
			last = c
		}
	}
	flow.LastSeen = last.last
	if last.wasAt >= from && last.wasAt > 0 && last.last >= fresh {
		dt := float64(last.last - last.wasAt)
		flow.RxRate = float64(counterDelta(last.wasRx, last.lastRx)) / dt
		flow.TxRate = float64(counterDelta(last.wasTx, last.lastTx)) / dt
	}
	return flow
}

// readFlows reads the samples of [from, to] in order of time into cells.
//
// The increase between two samples is taken sample by sample, where a counter
// that went backwards (the container restarted) is read as what it has carried
// since: the difference between a step's ends would lose a restart in it.
func (s *Service) readFlows(ctx context.Context, from, to, step int64, only string, before func(string) *flowCell) (map[string][]flowCell, error) {
	cells := map[string][]flowCell{}
	if from > to {
		return cells, nil
	}
	// In order of time the samples lie side by side in the table. Through the
	// primary key, which is by name first and which the planner prefers, every
	// one of them is a page of its own.
	query := `SELECT name, ts, net_rx, net_tx FROM metric_container_samples INDEXED BY idx_container_samples_ts
		WHERE ts >= ? AND ts <= ? AND COALESCE(network_available, net_rx > 0 OR net_tx > 0) ORDER BY ts`
	args := []any{from, to}
	if only != "" {
		query = `SELECT name, ts, net_rx, net_tx FROM metric_container_samples
			WHERE ts >= ? AND ts <= ? AND name = ? AND COALESCE(network_available, net_rx > 0 OR net_tx > 0) ORDER BY ts`
		args = append(args, only)
	}
	rows, err := s.past().QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var raw sql.RawBytes
	var ts, rx, tx int64
	for rows.Next() {
		if err := rows.Scan(&raw, &ts, &rx, &tx); err != nil {
			return nil, err
		}
		mine := cells[string(raw)]
		if n := len(mine); n > 0 && mine[n-1].step == ts/step {
			mine[n-1].add(ts, rx, tx)
			continue
		}
		name := string(raw)
		cell := flowCell{step: ts / step, first: ts, last: ts, lastRx: rx, lastTx: tx}
		was := before(name)
		if n := len(mine); n > 0 {
			was = &mine[n-1]
		}
		if was != nil {
			cell.leadRx, cell.leadTx = counterDelta(was.lastRx, rx), counterDelta(was.lastTx, tx)
			cell.rx, cell.tx = cell.leadRx, cell.leadTx
			cell.wasAt, cell.wasRx, cell.wasTx = was.last, was.lastRx, was.lastTx
		}
		cells[name] = append(mine, cell)
	}
	return cells, errors.Join(rows.Err(), ctx.Err())
}
