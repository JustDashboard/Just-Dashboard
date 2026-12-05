package metrics

import (
	"context"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/sysinfo"
)

func fp(v float64) *float64 { return &v }
func up(v uint64) *uint64   { return &v }

func TestGPURangeIsPerDeviceWithPeaks(t *testing.T) {
	r := testRecorder(t, 15*time.Second, 24*time.Hour)
	ctx := context.Background()
	base := time.Now().Add(-time.Hour).Truncate(time.Minute)

	for i := range 8 {
		util := 10.0
		if i == 5 {
			util = 97 // one busy sample inside a wide bucket
		}
		if err := r.recordGPUs(ctx, base.Add(time.Duration(i)*15*time.Second), []sysinfo.GPU{
			{ID: "GPU-a", Name: "NVIDIA A10", Utilization: fp(util), MemoryUsed: up(4 << 30), MemoryTotal: up(24 << 30), TempC: fp(50)},
			// A card whose driver reads its temperature and nothing else.
			{ID: "0000:03:00.0", Name: "Intel GPU", TempC: fp(40)},
			{ID: "", Name: "nothing to key a series on"},
			// A card that measured nothing: no row, so no series of nulls.
			{ID: "0000:00:02.0", Name: "Intel UHD Graphics"},
		}); err != nil {
			t.Fatal(err)
		}
	}

	series, err := r.GPURange(ctx, base.Add(-time.Second), base.Add(2*time.Minute), 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(series.GPUs) != 2 {
		t.Fatalf("got %+v, want two devices", series.GPUs)
	}
	byID := map[string]GPUDeviceSeries{}
	for _, g := range series.GPUs {
		byID[g.ID] = g
	}
	a := byID["GPU-a"]
	if a.Name != "NVIDIA A10" || len(a.Points) == 0 {
		t.Fatalf("GPU-a = %+v", a)
	}
	var peak float64
	for _, p := range a.Points {
		if p.UtilizationPeak != nil && *p.UtilizationPeak > peak {
			peak = *p.UtilizationPeak
		}
		if p.MemoryTotal == nil || *p.MemoryTotal != 24<<30 {
			t.Errorf("memory total = %v", p.MemoryTotal)
		}
	}
	if peak != 97 {
		t.Errorf("peak = %v, want the busy sample to survive the bucket", peak)
	}
	for _, p := range byID["0000:03:00.0"].Points {
		if p.Utilization != nil || p.MemoryUsed != nil || p.TempC == nil {
			t.Errorf("figures came back as %+v, want null where unmeasured and the temperature", p)
		}
	}
}

func TestGPURangeIsEmptyOnAHostWithout(t *testing.T) {
	r := testRecorder(t, 15*time.Second, 24*time.Hour)
	ctx := context.Background()
	if err := r.recordGPUs(ctx, time.Now(), nil); err != nil {
		t.Fatal(err)
	}
	series, err := r.GPURange(ctx, time.Now().Add(-time.Hour), time.Now(), 100)
	if err != nil {
		t.Fatal(err)
	}
	if series.GPUs == nil || len(series.GPUs) != 0 || series.Earliest != nil {
		t.Errorf("got %+v, want an empty list and no earliest sample", series)
	}
}

func TestPruneDropsExpiredGPUSamples(t *testing.T) {
	r := testRecorder(t, 15*time.Second, time.Hour)
	ctx := context.Background()
	now := time.Now()
	for _, age := range []time.Duration{3 * time.Hour, 30 * time.Minute} {
		if err := r.recordGPUs(ctx, now.Add(-age), []sysinfo.GPU{{ID: "GPU-a", Utilization: fp(1)}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.prune(ctx); err != nil {
		t.Fatal(err)
	}
	series, err := r.GPURange(ctx, now.Add(-24*time.Hour), now, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if len(series.GPUs) != 1 || len(series.GPUs[0].Points) != 1 {
		t.Fatalf("kept %+v, want the single point inside retention", series.GPUs)
	}
}
