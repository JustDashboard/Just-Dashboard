package metrics

import (
	"context"
	"time"
)

// ContainerRange preserves name continuity across recreates, but rates never
// cross an identity change, counter reset or a gap longer than three samples.
//
// Given the container's id (empty for one that is gone), it follows a rename
// too: the series is the container's own samples under any name it had, and
// the name's samples from before the container was first sampled — the
// containers it replaced. The name's samples of another container from then
// on are not its: that is one that held the name alongside it, before this
// one was renamed into it, and drawing both would interleave two containers.
func (r *Recorder) ContainerRange(ctx context.Context, name, id string, from, to time.Time, maxPoints int) (*ContainerSeries, error) {
	if to.Before(from) {
		from, to = to, from
	}
	window, err := r.window(ctx, from, to, max(maxPoints, 1), containerEarliest, name, id)
	if err != nil {
		return nil, err
	}
	series := &ContainerSeries{Window: window, Name: name, Points: []ContainerPoint{}}
	gap := int64(3 * r.interval / time.Second)
	// cpu_percent is NOT NULL, so a sample with no interval to measure is
	// stored as 0 and only recognisable here: the first sample after a
	// container starts has no predecessor under its id, and a reset or a long
	// gap has no usable interval either. Those samples leave the CPU figures
	// null rather than drawing an idle dip. Rows from before container ids
	// were recorded (container_id = '') keep their stored value.
	//
	// Difference BEFORE bucketing. MAX(counter)-MIN(counter) inside a bucket
	// loses every boundary interval, turns single-sample buckets into zero,
	// and treats a counter reset as a spike. The bounded look-behind includes
	// the predecessor of the first visible sample without scanning all history.
	//
	// identity is the id a sample was taken from, whether the row spells it
	// out or holds its number (container_ids.go).
	rows, err := r.history().QueryContext(ctx, containerRangeQuery,
		name, id, from.Unix()-gap, to.Unix(), gap, from.Unix(), window.StepSeconds)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var bucket int64
		var p ContainerPoint
		var memBytes, memPeak, memLimit, sizeRw, pidsPeak float64
		if err := rows.Scan(&bucket, &p.Samples, &p.CPU, &p.CPUPeak, &p.Mem, &p.MemPeak,
			&memBytes, &memPeak, &memLimit, &p.PIDs, &sizeRw, &pidsPeak,
			&p.NetRx, &p.NetTx, &p.BlockRead, &p.BlockWrite,
			&p.NetRxPeak, &p.NetTxPeak, &p.BlockReadPeak, &p.BlockWritePeak); err != nil {
			return nil, err
		}
		p.TS = time.Unix(bucket, 0).UTC()
		p.MemBytes, p.MemBytesPeak, p.MemLimit = uint64(memBytes), uint64(memPeak), uint64(memLimit)
		p.SizeRw, p.PIDsPeak = uint64(sizeRw), uint64(pidsPeak)
		for _, v := range []*float64{p.CPU, p.CPUPeak} {
			if v != nil {
				*v = round2(*v)
			}
		}
		p.Mem, p.MemPeak, p.PIDs = round1(p.Mem), round1(p.MemPeak), round1(p.PIDs)
		series.Points = append(series.Points, p)
	}
	return series, rows.Err()
}

// containerRangeQuery is ContainerRange's read: ?1 the name, ?2 the id or
// empty, ?3 and ?4 the samples read (a look-behind before the window, its
// end), ?5 the longest interval a rate spans, ?6 the window's start and ?7
// its step.
const containerRangeQuery = `
		WITH samples AS (
		  SELECT s.*, ` + containerIdentity + ` AS identity
		    FROM metric_container_samples s` + containerIdentityJoin + `
		   WHERE s.rowid IN (
		     SELECT rowid FROM metric_container_samples
		      WHERE name = ?1 AND ts >= ?3 AND ts <= ?4 AND ts < ` + containerOwnFirst + `
		     UNION
		     SELECT rowid FROM metric_container_samples
		      WHERE ?2 <> '' AND container_id = ?2 AND ts >= ?3 AND ts <= ?4
		     UNION
		     SELECT rowid FROM metric_container_samples
		      WHERE container_ref = (SELECT id FROM metric_container_ids WHERE container_id = ?2)
		        AND ts >= ?3 AND ts <= ?4)
		), previous AS (
		  SELECT *, COALESCE(sample_time, ts) - LAG(COALESCE(sample_time, ts)) OVER w AS elapsed,
		    LAG(identity) OVER w AS prev_id, LAG(cpu_total) OVER w AS prev_cpu,
		    LAG(net_rx) OVER w AS prev_rx, LAG(net_tx) OVER w AS prev_tx,
		    LAG(block_read) OVER w AS prev_read, LAG(block_write) OVER w AS prev_write,
		    LAG(COALESCE(network_available, net_rx > 0 OR net_tx > 0)) OVER w AS prev_net,
		    LAG(COALESCE(block_available, block_read > 0 OR block_write > 0)) OVER w AS prev_block
		  FROM samples
		  WINDOW w AS (ORDER BY ts)
		), deltas AS (
		  SELECT *,
		    CASE WHEN COALESCE(network_available, net_rx > 0 OR net_tx > 0) AND prev_net
		      AND net_rx >= prev_rx THEN net_rx - prev_rx END AS rx,
		    CASE WHEN COALESCE(network_available, net_rx > 0 OR net_tx > 0) AND prev_net
		      AND net_tx >= prev_tx THEN net_tx - prev_tx END AS tx,
		    CASE WHEN COALESCE(block_available, block_read > 0 OR block_write > 0) AND prev_block
		      AND block_read >= prev_read THEN block_read - prev_read END AS rd,
		    CASE WHEN COALESCE(block_available, block_read > 0 OR block_write > 0) AND prev_block
		      AND block_write >= prev_write THEN block_write - prev_write END AS wr,
		    CASE WHEN elapsed > 0 AND elapsed <= ?5 AND identity = prev_id
		      AND (cpu_total IS NULL OR prev_cpu IS NULL OR cpu_total >= prev_cpu)
		      THEN elapsed END AS dt
		  FROM previous WHERE ts >= ?6
		)
		SELECT (ts / ?7) * ?7 AS bucket, COUNT(*),
		  AVG(CASE WHEN dt IS NOT NULL OR identity = '' THEN cpu_percent END),
		  MAX(CASE WHEN dt IS NOT NULL OR identity = '' THEN cpu_percent END), AVG(mem_percent), MAX(mem_percent),
		  AVG(mem_bytes), MAX(mem_bytes), MAX(CASE WHEN mem_limited = 1 THEN mem_limit ELSE 0 END),
		  AVG(pids), MAX(size_rw), MAX(pids),
		  1.0 * SUM(CASE WHEN dt IS NOT NULL THEN rx END) / SUM(CASE WHEN rx IS NOT NULL THEN dt END),
		  1.0 * SUM(CASE WHEN dt IS NOT NULL THEN tx END) / SUM(CASE WHEN tx IS NOT NULL THEN dt END),
		  1.0 * SUM(CASE WHEN dt IS NOT NULL THEN rd END) / SUM(CASE WHEN rd IS NOT NULL THEN dt END),
		  1.0 * SUM(CASE WHEN dt IS NOT NULL THEN wr END) / SUM(CASE WHEN wr IS NOT NULL THEN dt END),
		  MAX(1.0 * rx / dt), MAX(1.0 * tx / dt), MAX(1.0 * rd / dt), MAX(1.0 * wr / dt)
		FROM deltas GROUP BY bucket ORDER BY bucket`
