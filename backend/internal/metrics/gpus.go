package metrics

import (
	"context"
	"database/sql"
	"slices"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/sysinfo"
)

// GPUPoint is one bucket of one GPU's history. Every figure is null when no
// sample in the bucket measured it: a driver that cannot read a card's
// temperature has not reported a card at zero degrees.
type GPUPoint struct {
	TS      time.Time `json:"ts,omitzero"`
	Samples int       `json:"samples"`

	Utilization     *float64 `json:"utilization"`
	UtilizationPeak *float64 `json:"utilizationPeak"`

	MemoryUsed     *uint64 `json:"memoryUsed"`
	MemoryUsedPeak *uint64 `json:"memoryUsedPeak"`
	MemoryTotal    *uint64 `json:"memoryTotal"`

	TempC     *float64 `json:"tempC"`
	TempCPeak *float64 `json:"tempCPeak"`
}

// GPUDeviceSeries is one GPU's history. ID is the identity the live snapshot
// gives the same card, so a page can put the two together.
type GPUDeviceSeries struct {
	ID     string     `json:"id"`
	Name   string     `json:"name"`
	Points []GPUPoint `json:"points"`
}

// GPUSeries is every GPU's history over one window; on a host without one the
// list is empty.
type GPUSeries struct {
	Window
	GPUs []GPUDeviceSeries `json:"gpus"`
}

// recordGPUs stores one row per GPU that measured anything. Nothing is
// written on a host without one, nor for a card with no figure: an Intel card
// whose driver gives none would add a row of nulls every sample, and an NVIDIA
// card whose nvidia-smi failed, keyed then by its PCI address rather than its
// UUID, would come back from the range as a second card of the same name with
// nothing drawn on it.
func (r *Recorder) recordGPUs(ctx context.Context, at time.Time, gpus []sysinfo.GPU) error {
	gpus = slices.DeleteFunc(slices.Clone(gpus), func(g sysinfo.GPU) bool {
		return g.ID == "" || (g.Utilization == nil && g.MemoryUsed == nil && g.MemoryTotal == nil && g.TempC == nil)
	})
	if len(gpus) == 0 {
		return nil
	}
	tx, err := r.samples().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO metric_gpu_samples (ts, device, name, utilization, memory_used, memory_total, temp_c)
		VALUES (?,?,?,?,?,?,?)
		ON CONFLICT(device, ts) DO UPDATE SET
		  name         = excluded.name,
		  utilization  = excluded.utilization,
		  memory_used  = excluded.memory_used,
		  memory_total = excluded.memory_total,
		  temp_c       = excluded.temp_c`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	ts := at.Unix()
	for _, g := range gpus {
		if _, err := stmt.ExecContext(ctx, ts, g.ID, g.Name, nullFloat(g.Utilization),
			nullUint(g.MemoryUsed), nullUint(g.MemoryTotal), nullFloat(g.TempC)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// GPURange returns every GPU's history over a window, bucketed in SQL with
// the mean and the peak like the host series. AVG and MAX skip nulls, so a
// bucket where a figure was never measured comes back null rather than zero.
func (r *Recorder) GPURange(ctx context.Context, from, to time.Time, maxPoints int) (*GPUSeries, error) {
	if to.Before(from) {
		from, to = to, from
	}
	if maxPoints < 1 {
		maxPoints = 1
	}
	window, err := r.window(ctx, from, to, maxPoints, `SELECT MIN(ts) FROM metric_gpu_samples`)
	if err != nil {
		return nil, err
	}
	series := &GPUSeries{Window: window, GPUs: []GPUDeviceSeries{}}

	secs := int64(window.StepSeconds)
	rows, err := r.history().QueryContext(ctx, `
		SELECT device, MAX(name),
		       (ts / ?) * ? AS bucket,
		       COUNT(*),
		       AVG(utilization), MAX(utilization),
		       AVG(memory_used), MAX(memory_used), MAX(memory_total),
		       AVG(temp_c), MAX(temp_c)
		  FROM metric_gpu_samples
		 WHERE ts >= ? AND ts <= ?
		 GROUP BY device, bucket
		 ORDER BY device, bucket`,
		secs, secs, from.Unix(), to.Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var device, name string
		var bucket int64
		var p GPUPoint
		var util, utilPeak, used, usedPeak, total, temp, tempPeak sql.NullFloat64
		if err := rows.Scan(&device, &name, &bucket, &p.Samples,
			&util, &utilPeak, &used, &usedPeak, &total, &temp, &tempPeak); err != nil {
			return nil, err
		}
		p.TS = time.Unix(bucket, 0).UTC()
		p.Utilization, p.UtilizationPeak = roundedPtr(util), roundedPtr(utilPeak)
		p.MemoryUsed, p.MemoryUsedPeak, p.MemoryTotal = bytesPtr(used), bytesPtr(usedPeak), bytesPtr(total)
		p.TempC, p.TempCPeak = roundedPtr(temp), roundedPtr(tempPeak)

		if n := len(series.GPUs); n > 0 && series.GPUs[n-1].ID == device {
			last := &series.GPUs[n-1]
			last.Points = append(last.Points, p)
			// The newest name wins: a card renamed by a driver update is
			// still the same card.
			if name != "" {
				last.Name = name
			}
			continue
		}
		series.GPUs = append(series.GPUs, GPUDeviceSeries{ID: device, Name: name, Points: []GPUPoint{p}})
	}
	return series, rows.Err()
}

func nullFloat(v *float64) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullUint(v *uint64) any {
	if v == nil {
		return nil
	}
	return int64(*v)
}

func roundedPtr(v sql.NullFloat64) *float64 {
	if !v.Valid {
		return nil
	}
	f := round1(v.Float64)
	return &f
}

func bytesPtr(v sql.NullFloat64) *uint64 {
	if !v.Valid || v.Float64 < 0 {
		return nil
	}
	b := uint64(v.Float64)
	return &b
}
