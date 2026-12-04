package metrics

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/procs"
)

// What was using the machine at 03:00 is a question the host series cannot
// answer: it says the CPU was busy, not with what, and the process table keeps
// a few minutes of any one process in memory. So the recorder keeps the
// workloads too — the process table's groups (procs.GroupKey), never PIDs,
// because PIDs churn and "postgres ×18" has to stay one series across every
// backend it forks.

// WorkloadInterval is how often the workloads are sampled. A process scan
// costs more than the host sample, and "what was heavy" wants the shape of an
// hour rather than its every quarter minute; rates are measured over the
// whole interval, so a burst inside it is still counted.
const WorkloadInterval = time.Minute

const (
	// workloadsEach is how many workloads each measure contributes to a
	// sample: the heaviest by CPU, by memory and by disk are seldom the same
	// list, and their union is what is written.
	workloadsEach = 12
	// The longest key and name written. A workload's names are the
	// supervisor's or the program's, which are short; the caps keep a
	// pathological one from filling the table.
	workloadKeyMax  = 160
	workloadNameMax = 80
	// otherKey is the row for everything not written on its own, so a stack
	// of one sample sums to the machine. No group key starts with "other:".
	otherKey = "other:"
	// workloadReach is how far from a moment its nearest sample may be and
	// still answer for it: a moment in a gap of the record answers with
	// nothing rather than with the far side of the gap.
	workloadReach = 5 * time.Minute
	// workloadMomentsMax bounds the moments one request may ask about.
	workloadMomentsMax = 50
)

// WorkloadSampler reads every workload on the machine now. It is handed to
// the recorder by the API, which knows PM2 and Docker and labels the process
// table the way its own handlers do before grouping it.
type WorkloadSampler interface {
	SampleWorkloads(ctx context.Context) ([]procs.ProcessGroup, error)
}

// WorkloadSamplerFunc adapts a function to WorkloadSampler.
type WorkloadSamplerFunc func(ctx context.Context) ([]procs.ProcessGroup, error)

func (f WorkloadSamplerFunc) SampleWorkloads(ctx context.Context) ([]procs.ProcessGroup, error) {
	return f(ctx)
}

// workloadState is the recorder's part for workloads, kept together so the
// Recorder's own fields stay about the host.
type workloadState struct {
	sampler WorkloadSampler
	every   time.Duration
	quiet   bool
	// ids are the numbers workload keys are written under, remembered like
	// the containers' (container_ids.go); mu is held for a whole write and
	// for the pruning of ids, so a number is never used after its row went.
	mu  sync.Mutex
	ids map[string]int64
}

// WithWorkloads attaches the workload history, sampled every WorkloadInterval.
func (r *Recorder) WithWorkloads(sampler WorkloadSampler) *Recorder {
	r.workloads.sampler, r.workloads.every = sampler, WorkloadInterval
	return r
}

// RecordingWorkloads is whether the workload history is being kept.
func (r *Recorder) RecordingWorkloads() bool {
	return r.Enabled() && r.workloads.sampler != nil
}

// workloadLoop reads the workloads once to set the rates' baseline, then
// records them every interval: a first read has nothing to difference
// against, and writing it would record every workload as idle.
func (r *Recorder) workloadLoop(ctx context.Context) {
	if _, err := r.workloads.sampler.SampleWorkloads(ctx); err != nil && ctx.Err() == nil {
		r.log.Info("workload sampler could not prime its counters", "error", err)
	}
	t := time.NewTicker(r.workloads.every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r.recordWorkloads(ctx, time.Now())
		}
	}
}

// recordWorkloads samples and writes one moment, logging a failure once
// rather than every minute it lasts.
func (r *Recorder) recordWorkloads(ctx context.Context, at time.Time) {
	groups, err := r.workloads.sampler.SampleWorkloads(ctx)
	if err != nil {
		if !r.workloads.quiet && ctx.Err() == nil {
			r.workloads.quiet = true
			r.log.Info("not recording workloads", "error", err)
		}
		return
	}
	r.workloads.quiet = false
	chosen, rest := pickWorkloads(groups, workloadsEach)
	if err := r.writeWorkloads(ctx, at, chosen, rest); err != nil && ctx.Err() == nil {
		r.log.Warn("workload write failed", "error", err)
	}
}

// pickWorkloads is the union of the heaviest each by CPU, by memory, by disk
// and by network, in that order, and the sum of every other workload. A
// measure adds only workloads that use some of it: on an idle disk the twelve
// "heaviest" would be twelve arbitrary zeroes. Network counts only where it
// was measured; an unmeasured workload uses none of it as far as the pick
// knows, and is written with no network rather than a zero.
func pickWorkloads(groups []procs.ProcessGroup, each int) ([]procs.ProcessGroup, procs.ProcessGroup) {
	measures := []func(procs.ProcessGroup) float64{
		func(g procs.ProcessGroup) float64 { return g.CPUPercent },
		func(g procs.ProcessGroup) float64 { return float64(g.Memory) },
		func(g procs.ProcessGroup) float64 { return float64(g.IORate) },
		func(g procs.ProcessGroup) float64 {
			if !g.NetReady {
				return 0
			}
			return float64(g.NetRecvRate + g.NetSendRate)
		},
	}
	seen := map[string]bool{}
	var chosen []procs.ProcessGroup
	for _, measure := range measures {
		ranked := make([]procs.ProcessGroup, 0, len(groups))
		for _, g := range groups {
			if measure(g) > 0 {
				ranked = append(ranked, g)
			}
		}
		sort.SliceStable(ranked, func(i, j int) bool {
			if a, b := measure(ranked[i]), measure(ranked[j]); a != b {
				return a > b
			}
			return ranked[i].Key < ranked[j].Key
		})
		for _, g := range ranked[:min(each, len(ranked))] {
			if !seen[g.Key] {
				seen[g.Key] = true
				chosen = append(chosen, g)
			}
		}
	}
	rest := procs.ProcessGroup{Key: otherKey, Manager: "other", Name: "Everything else"}
	for _, g := range groups {
		if seen[g.Key] {
			continue
		}
		rest.Count += g.Count
		rest.CPUPercent += g.CPUPercent
		rest.Memory += g.Memory
		rest.IORate += g.IORate
		// The rest's network is what was measured of it; it is not
		// measured only when none of it was.
		if g.NetReady {
			rest.NetRecvRate += g.NetRecvRate
			rest.NetSendRate += g.NetSendRate
			rest.NetReady = true
		}
	}
	rest.CPUPercent = round2(rest.CPUPercent)
	return chosen, rest
}

func (r *Recorder) writeWorkloads(ctx context.Context, at time.Time, chosen []procs.ProcessGroup, rest procs.ProcessGroup) error {
	r.workloads.mu.Lock()
	defer r.workloads.mu.Unlock()
	tx, err := r.samples().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO metric_workload_samples (ts, workload, procs, cpu_percent, mem_bytes, disk_rate, net_rx, net_tx)
		VALUES (?,?,?,?,?,?,?,?)
		ON CONFLICT(workload, ts) DO UPDATE SET
		  procs       = excluded.procs,
		  cpu_percent = excluded.cpu_percent,
		  mem_bytes   = excluded.mem_bytes,
		  disk_rate   = excluded.disk_rate,
		  net_rx      = excluded.net_rx,
		  net_tx      = excluded.net_tx`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	resolved := map[string]int64{}
	ts := at.Unix()
	// The rest is written even when it is empty: every sample has the row,
	// which is what a read counts a bucket's samples by.
	for _, g := range append(chosen, rest) {
		id, err := r.workloadRef(ctx, tx, g, resolved)
		if err != nil {
			return err
		}
		// NULL is "not measured", which a zero would not say.
		var rx, tx sql.NullFloat64
		if g.NetReady {
			rx = sql.NullFloat64{Float64: float64(g.NetRecvRate), Valid: true}
			tx = sql.NullFloat64{Float64: float64(g.NetSendRate), Valid: true}
		}
		if _, err := stmt.ExecContext(ctx, ts, id, g.Count, g.CPUPercent, int64(g.Memory), float64(g.IORate), rx, tx); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if r.workloads.ids == nil || len(r.workloads.ids)+len(resolved) > containerIDCacheLimit {
		r.workloads.ids = map[string]int64{}
	}
	for key, id := range resolved {
		r.workloads.ids[key] = id
	}
	return nil
}

// workloadRef is the number a workload is written under. A key seen before
// keeps its number; its names are written again on the first sample after a
// restart (a container renamed, a label that was missing), and not on every
// sample after it.
func (r *Recorder) workloadRef(ctx context.Context, tx *sql.Tx, g procs.ProcessGroup, resolved map[string]int64) (int64, error) {
	key := capText(g.Key, workloadKeyMax)
	if id, ok := r.workloads.ids[key]; ok {
		return id, nil
	}
	if id, ok := resolved[key]; ok {
		return id, nil
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO metric_workload_ids (key, manager, name, label) VALUES (?,?,?,?)
		ON CONFLICT(key) DO UPDATE SET manager = excluded.manager, name = excluded.name,
		  label = CASE WHEN excluded.label <> '' THEN excluded.label ELSE metric_workload_ids.label END`,
		key, capText(g.Manager, workloadNameMax), capText(g.Name, workloadNameMax),
		capText(g.Label, workloadNameMax)); err != nil {
		return 0, err
	}
	var id int64
	if err := tx.QueryRowContext(ctx, `SELECT id FROM metric_workload_ids WHERE key = ?`, key).Scan(&id); err != nil {
		return 0, err
	}
	resolved[key] = id
	return id, nil
}

// capText cuts s to at most n bytes without splitting a character.
func capText(s string, n int) string {
	if len(s) <= n {
		return s
	}
	s = s[:n]
	for len(s) > 0 && !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s
}

// pruneWorkloads deletes the samples past the retention and the names no
// sample refers to any longer.
func (r *Recorder) pruneWorkloads(ctx context.Context, cutoff int64) error {
	if _, err := r.samples().ExecContext(ctx, `DELETE FROM metric_workload_samples WHERE ts < ?`, cutoff); err != nil {
		return err
	}
	r.workloads.mu.Lock()
	defer r.workloads.mu.Unlock()
	r.workloads.ids = nil
	_, err := r.samples().ExecContext(ctx, `
		DELETE FROM metric_workload_ids
		 WHERE NOT EXISTS (SELECT 1 FROM metric_workload_samples s WHERE s.workload = metric_workload_ids.id)`)
	return err
}

// WorkloadMeasure is the resource a read ranks and draws workloads by.
type WorkloadMeasure string

const (
	WorkloadCPU     WorkloadMeasure = "cpu"
	WorkloadMemory  WorkloadMeasure = "memory"
	WorkloadDisk    WorkloadMeasure = "disk"
	WorkloadNetwork WorkloadMeasure = "network"
)

// ParseWorkloadMeasure reads the by parameter; empty is CPU.
func ParseWorkloadMeasure(s string) (WorkloadMeasure, error) {
	switch m := WorkloadMeasure(s); m {
	case "":
		return WorkloadCPU, nil
	case WorkloadCPU, WorkloadMemory, WorkloadDisk, WorkloadNetwork:
		return m, nil
	}
	return "", fmt.Errorf("by must be cpu, memory, disk or network, not %q", s)
}

// column is the measure as SQL over a sample row. Network is NULL where it
// was not measured, and so is the sum of its two directions.
func (m WorkloadMeasure) column() string {
	switch m {
	case WorkloadMemory:
		return "mem_bytes"
	case WorkloadDisk:
		return "disk_rate"
	case WorkloadNetwork:
		return "(net_rx + net_tx)"
	}
	return "cpu_percent"
}

func (m WorkloadMeasure) round(v float64) float64 {
	if m == WorkloadCPU {
		return round2(v)
	}
	return float64(int64(v + 0.5))
}

// Workload names one recorded workload.
type Workload struct {
	Key     string `json:"key"`
	Manager string `json:"manager"`
	Name    string `json:"name"`
	// Label is the supervisor's own name beside its id: a container's name.
	Label string `json:"label,omitempty"`
	// Other marks everything not recorded on its own, and in a window's
	// answer every workload not ranked in it too.
	Other bool `json:"other,omitempty"`
}

// WorkloadPoint is one bucket of one workload. Value is the mean over every
// sample in the bucket, a sample the workload was not recorded in counting
// as nothing (it was in the rest then), so the layers of a bucket sum to the
// machine. Null where the measure was not taken.
type WorkloadPoint struct {
	TS    time.Time `json:"ts,omitzero"`
	Value *float64  `json:"value"`
	Peak  *float64  `json:"peak"`
}

// WorkloadTrack is one workload over a window.
type WorkloadTrack struct {
	Workload
	// Mean is over the whole window and is what the workloads are ranked
	// by; Peak is its single heaviest sample.
	Mean   *float64        `json:"mean"`
	Peak   *float64        `json:"peak"`
	Points []WorkloadPoint `json:"points"`
}

// WorkloadSeries is the heaviest workloads over a window by one measure,
// heaviest first, and everything else last.
type WorkloadSeries struct {
	Window
	Recording bool            `json:"recording"`
	By        WorkloadMeasure `json:"by"`
	Workloads []WorkloadTrack `json:"workloads"`
}

// WorkloadReading is one workload in one sample.
type WorkloadReading struct {
	Workload
	Count      int      `json:"count"`
	CPUPercent float64  `json:"cpuPercent"`
	Memory     uint64   `json:"memory"`
	DiskRate   float64  `json:"diskRate"`
	NetRx      *float64 `json:"netRx"`
	NetTx      *float64 `json:"netTx"`
}

// WorkloadMoment is the sample nearest one asked-for instant.
type WorkloadMoment struct {
	At time.Time `json:"at,omitzero"`
	// TS is the sample's own time; null when no sample lies within reach of
	// the instant, and Workloads is then empty.
	TS        *time.Time        `json:"ts"`
	Workloads []WorkloadReading `json:"workloads"`
}

// WorkloadMoments answers several instants in one read.
type WorkloadMoments struct {
	Recording       bool             `json:"recording"`
	IntervalSeconds int              `json:"sampleIntervalSeconds"`
	By              WorkloadMeasure  `json:"by"`
	Moments         []WorkloadMoment `json:"moments"`
}

// WorkloadRange ranks the workloads over [from, to] by one measure and returns
// the heaviest limit of them, each as at most maxPoints buckets, and the rest
// as one last track. The buckets are formed in SQL, as Range's are.
func (r *Recorder) WorkloadRange(ctx context.Context, from, to time.Time, maxPoints, limit int, by WorkloadMeasure) (*WorkloadSeries, error) {
	if to.Before(from) {
		from, to = to, from
	}
	maxPoints, limit = max(maxPoints, 1), max(limit, 1)
	series := &WorkloadSeries{By: by, Workloads: []WorkloadTrack{}, Recording: r.RecordingWorkloads()}
	if !series.Recording {
		series.Window = Window{From: from.UTC(), To: to.UTC(), RetentionSeconds: int(r.retention / time.Second)}
		return series, nil
	}
	window, err := r.windowEvery(ctx, from, to, maxPoints, r.workloads.every, `SELECT MIN(ts) FROM metric_workload_samples`)
	if err != nil {
		return nil, err
	}
	series.Window = window
	secs, lo, hi := int64(window.StepSeconds), from.Unix(), to.Unix()
	col := by.column()

	// The rest's buckets come first: the everything-else row is in every
	// sample, so its count is the bucket's samples, and every bucket with a
	// sample is in it.
	ranked, err := r.rankWorkloads(ctx, lo, hi, limit, col)
	if err != nil {
		return nil, err
	}
	ids := make([]any, 0, len(ranked))
	marks := make([]string, 0, len(ranked))
	for _, t := range ranked {
		ids = append(ids, t.id)
		marks = append(marks, "?")
	}
	exclude := ""
	if len(marks) > 0 {
		exclude = ` AND workload NOT IN (` + strings.Join(marks, ",") + `)`
	}
	args := append([]any{secs, secs, lo, hi}, ids...)
	rows, err := r.history().QueryContext(ctx, `
		SELECT (ts / ?) * ? AS bucket, COUNT(*), SUM(v), MAX(v)
		  FROM (SELECT ts, SUM(`+col+`) AS v FROM metric_workload_samples
		         WHERE ts >= ? AND ts <= ?`+exclude+` GROUP BY ts)
		 GROUP BY bucket ORDER BY bucket`, args...)
	if err != nil {
		return nil, err
	}
	type bucketRest struct {
		samples   int
		sum, peak sql.NullFloat64
	}
	var buckets []int64
	restBy := map[int64]bucketRest{}
	total := 0
	for rows.Next() {
		var b int64
		var br bucketRest
		if err := rows.Scan(&b, &br.samples, &br.sum, &br.peak); err != nil {
			rows.Close()
			return nil, err
		}
		buckets = append(buckets, b)
		restBy[b] = br
		total += br.samples
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(buckets) == 0 {
		return series, nil
	}

	cells, err := r.workloadBuckets(ctx, secs, lo, hi, col, ids, marks)
	if err != nil {
		return nil, err
	}
	point := func(b int64, sum, peak sql.NullFloat64, measured bool) WorkloadPoint {
		p := WorkloadPoint{TS: time.Unix(b, 0).UTC()}
		if !measured {
			return p
		}
		v, pk := 0.0, 0.0
		if sum.Valid {
			v = by.round(sum.Float64 / float64(restBy[b].samples))
		}
		if peak.Valid {
			pk = by.round(peak.Float64)
		}
		p.Value, p.Peak = &v, &pk
		return p
	}
	for _, t := range ranked {
		track := t.track
		track.Points = make([]WorkloadPoint, 0, len(buckets))
		for _, b := range buckets {
			c := cells[cellKey{t.id, b}]
			track.Points = append(track.Points, point(b, c.sum, c.peak, restBy[b].sum.Valid || c.sum.Valid))
		}
		mean := by.round(t.sum / float64(total))
		peak := by.round(t.peak)
		track.Mean, track.Peak = &mean, &peak
		series.Workloads = append(series.Workloads, track)
	}
	rest := WorkloadTrack{Workload: Workload{Key: otherKey, Manager: "other", Name: "Everything else", Other: true},
		Points: make([]WorkloadPoint, 0, len(buckets))}
	var restSum, restPeak float64
	restMeasured := false
	for _, b := range buckets {
		br := restBy[b]
		rest.Points = append(rest.Points, point(b, br.sum, br.peak, br.sum.Valid))
		if br.sum.Valid {
			restMeasured = true
			restSum += br.sum.Float64
			restPeak = max(restPeak, br.peak.Float64)
		}
	}
	if restMeasured {
		mean, peak := by.round(restSum/float64(total)), by.round(restPeak)
		rest.Mean, rest.Peak = &mean, &peak
	}
	series.Workloads = append(series.Workloads, rest)
	return series, nil
}

type rankedWorkload struct {
	id        int64
	sum, peak float64
	track     WorkloadTrack
}

// rankWorkloads is the heaviest workloads over a window by the sum of one
// measure, which over a common sample count is the order of their means.
func (r *Recorder) rankWorkloads(ctx context.Context, lo, hi int64, limit int, col string) ([]rankedWorkload, error) {
	rows, err := r.history().QueryContext(ctx, `
		SELECT s.workload, i.key, i.manager, i.name, i.label, SUM(`+col+`) AS total, MAX(`+col+`)
		  FROM metric_workload_samples s JOIN metric_workload_ids i ON i.id = s.workload
		 WHERE s.ts >= ? AND s.ts <= ? AND i.key <> ?
		 GROUP BY s.workload
		HAVING COUNT(`+col+`) > 0 AND SUM(`+col+`) > 0
		 ORDER BY total DESC, i.key
		 LIMIT ?`, lo, hi, otherKey, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []rankedWorkload
	for rows.Next() {
		var w rankedWorkload
		if err := rows.Scan(&w.id, &w.track.Key, &w.track.Manager, &w.track.Name, &w.track.Label, &w.sum, &w.peak); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

type cellKey struct {
	id     int64
	bucket int64
}

type cell struct{ sum, peak sql.NullFloat64 }

// workloadBuckets is each ranked workload's sum and peak per bucket.
func (r *Recorder) workloadBuckets(ctx context.Context, secs, lo, hi int64, col string, ids []any, marks []string) (map[cellKey]cell, error) {
	out := map[cellKey]cell{}
	if len(ids) == 0 {
		return out, nil
	}
	args := append([]any{secs, secs, lo, hi}, ids...)
	rows, err := r.history().QueryContext(ctx, `
		SELECT workload, (ts / ?) * ? AS bucket, SUM(`+col+`), MAX(`+col+`)
		  FROM metric_workload_samples
		 WHERE ts >= ? AND ts <= ? AND workload IN (`+strings.Join(marks, ",")+`)
		 GROUP BY workload, bucket`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var k cellKey
		var c cell
		if err := rows.Scan(&k.id, &k.bucket, &c.sum, &c.peak); err != nil {
			return nil, err
		}
		out[k] = c
	}
	return out, rows.Err()
}

// WorkloadsAt answers each instant with the recorded sample nearest it, its
// workloads ranked by one measure and everything else last.
func (r *Recorder) WorkloadsAt(ctx context.Context, instants []time.Time, by WorkloadMeasure) (*WorkloadMoments, error) {
	out := &WorkloadMoments{
		Recording: r.RecordingWorkloads(), By: by,
		IntervalSeconds: int(WorkloadInterval / time.Second), Moments: []WorkloadMoment{},
	}
	if len(instants) > workloadMomentsMax {
		instants = instants[:workloadMomentsMax]
	}
	for _, at := range instants {
		m := WorkloadMoment{At: at.UTC(), Workloads: []WorkloadReading{}}
		if out.Recording {
			ts, err := r.nearestWorkloadSample(ctx, at)
			if err != nil {
				return nil, err
			}
			if ts != nil {
				m.TS = ts
				if m.Workloads, err = r.workloadSample(ctx, ts.Unix(), by); err != nil {
					return nil, err
				}
			}
		}
		out.Moments = append(out.Moments, m)
	}
	return out, nil
}

func (r *Recorder) nearestWorkloadSample(ctx context.Context, at time.Time) (*time.Time, error) {
	var before, after sql.NullInt64
	if err := r.history().QueryRowContext(ctx, `
		SELECT (SELECT MAX(ts) FROM metric_workload_samples WHERE ts <= ?1 AND ts >= ?2),
		       (SELECT MIN(ts) FROM metric_workload_samples WHERE ts >= ?1 AND ts <= ?3)`,
		at.Unix(), at.Add(-workloadReach).Unix(), at.Add(workloadReach).Unix()).Scan(&before, &after); err != nil {
		return nil, err
	}
	best := before
	if after.Valid && (!before.Valid || after.Int64-at.Unix() < at.Unix()-before.Int64) {
		best = after
	}
	if !best.Valid {
		return nil, nil
	}
	ts := time.Unix(best.Int64, 0).UTC()
	return &ts, nil
}

func (r *Recorder) workloadSample(ctx context.Context, ts int64, by WorkloadMeasure) ([]WorkloadReading, error) {
	rows, err := r.history().QueryContext(ctx, `
		SELECT i.key, i.manager, i.name, i.label, s.procs, s.cpu_percent, s.mem_bytes, s.disk_rate, s.net_rx, s.net_tx
		  FROM metric_workload_samples s JOIN metric_workload_ids i ON i.id = s.workload
		 WHERE s.ts = ?`, ts)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []WorkloadReading{}
	for rows.Next() {
		var w WorkloadReading
		var mem int64
		var rx, tx sql.NullFloat64
		if err := rows.Scan(&w.Key, &w.Manager, &w.Name, &w.Label, &w.Count, &w.CPUPercent, &mem, &w.DiskRate, &rx, &tx); err != nil {
			return nil, err
		}
		w.Memory, w.Other = uint64(max(mem, 0)), w.Key == otherKey
		if rx.Valid {
			w.NetRx = &rx.Float64
		}
		if tx.Valid {
			w.NetTx = &tx.Float64
		}
		out = append(out, w)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Other != out[j].Other {
			return out[j].Other
		}
		if a, b := readingOf(out[i], by), readingOf(out[j], by); a != b {
			return a > b
		}
		return out[i].Key < out[j].Key
	})
	return out, nil
}

func readingOf(w WorkloadReading, by WorkloadMeasure) float64 {
	switch by {
	case WorkloadMemory:
		return float64(w.Memory)
	case WorkloadDisk:
		return w.DiskRate
	case WorkloadNetwork:
		if w.NetRx == nil || w.NetTx == nil {
			return -1
		}
		return *w.NetRx + *w.NetTx
	}
	return w.CPUPercent
}
