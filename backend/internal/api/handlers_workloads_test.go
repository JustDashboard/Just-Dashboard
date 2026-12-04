package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/metrics"
	"github.com/Wayy01/Just-Dashboard/backend/internal/procs"
)

// The two workload reads answer from the record: a window ranked by the
// chosen measure with the rest last, and several moments in one request,
// each with its sample's own time. With recording off both say so with empty
// lists, not an error.
func TestWorkloadRoutesReadTheRecord(t *testing.T) {
	b := newKeyBench(t)
	b.s.modules.metrics = metrics.New(b.s.Store, b.s.Log, 15*time.Second, 24*time.Hour).
		WithWorkloads(metrics.WorkloadSamplerFunc(func(context.Context) ([]procs.ProcessGroup, error) { return nil, nil }))
	at := time.Now().Add(-10 * time.Minute).Truncate(time.Minute)
	db := b.s.Store.DB
	if _, err := db.Exec(`INSERT INTO metric_workload_ids(id, key, manager, name) VALUES
		(1, 'systemd:postgres.service', 'systemd', 'postgres.service'), (2, 'other:', 'other', 'Everything else')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO metric_workload_samples(ts, workload, procs, cpu_percent, mem_bytes, disk_rate)
		VALUES (?, 1, 18, 140, 2147483648, 0), (?, 2, 200, 12, 1073741824, 0)`, at.Unix(), at.Unix()); err != nil {
		t.Fatal(err)
	}

	w := b.inSession(http.MethodGet, "/api/v1/system/metrics/workloads?range=1h&by=memory&points=60", nil)
	var series metrics.WorkloadSeries
	if err := json.Unmarshal(w.Body.Bytes(), &series); err != nil || w.Code != http.StatusOK {
		t.Fatalf("workloads = %d %s", w.Code, w.Body.String())
	}
	if !series.Recording || series.By != metrics.WorkloadMemory || len(series.Workloads) != 2 ||
		series.Workloads[0].Name != "postgres.service" || !series.Workloads[1].Other {
		t.Fatalf("series = %+v", series)
	}

	stamp := strconv.FormatInt(at.Add(20*time.Second).Unix(), 10)
	w = b.inSession(http.MethodGet, "/api/v1/system/metrics/workloads/at?at="+stamp+","+stamp, nil)
	var moments metrics.WorkloadMoments
	if err := json.Unmarshal(w.Body.Bytes(), &moments); err != nil || w.Code != http.StatusOK {
		t.Fatalf("moments = %d %s", w.Code, w.Body.String())
	}
	if len(moments.Moments) != 2 || moments.Moments[0].TS == nil || !moments.Moments[0].TS.Equal(at.UTC()) ||
		moments.Moments[0].Workloads[0].Count != 18 {
		t.Fatalf("moments = %+v", moments)
	}

	for _, path := range []string{"/workloads?by=gpu", "/workloads/at", "/workloads/at?at=yesterday"} {
		if w := b.inSession(http.MethodGet, "/api/v1/system/metrics"+path, nil); w.Code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", path, w.Code)
		}
	}

	b.s.modules.metrics = metrics.New(b.s.Store, b.s.Log, 15*time.Second, 0)
	w = b.inSession(http.MethodGet, "/api/v1/system/metrics/workloads?range=1h", nil)
	series = metrics.WorkloadSeries{}
	if err := json.Unmarshal(w.Body.Bytes(), &series); err != nil || w.Code != http.StatusOK || series.Recording || len(series.Workloads) != 0 {
		t.Fatalf("recording off = %d %s", w.Code, w.Body.String())
	}
}
