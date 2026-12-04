package metrics

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/procs"
)

func group(key string, cpu float64, mem, io uint64) procs.ProcessGroup {
	manager, name, _ := strings.Cut(key, ":")
	return procs.ProcessGroup{Key: key, Manager: manager, Name: name, Count: 1, CPUPercent: cpu, Memory: mem, IORate: io}
}

func workloadRecorder(t *testing.T, retention time.Duration) *Recorder {
	t.Helper()
	r := testRecorder(t, 15*time.Second, retention)
	return r.WithWorkloads(WorkloadSamplerFunc(func(context.Context) ([]procs.ProcessGroup, error) {
		return nil, errors.New("not sampled in this test")
	}))
}

// The union of the heaviest by each measure, each adding only what uses some
// of it, and the rest summed into one row, so a sample sums to the machine.
func TestPickWorkloadsTakesTheHeaviestOfEachMeasureAndSumsTheRest(t *testing.T) {
	groups := []procs.ProcessGroup{
		group("name:spinner", 90, 1<<20, 0),
		group("systemd:postgres.service", 10, 4<<30, 0),
		group("container:abc", 0, 1<<20, 50<<20),
		group("name:idle", 0, 2<<20, 0),
		group("name:quiet", 0.5, 3<<20, 0),
	}
	chosen, rest := pickWorkloads(groups, 1)
	keys := []string{}
	for _, g := range chosen {
		keys = append(keys, g.Key)
	}
	if strings.Join(keys, ",") != "name:spinner,systemd:postgres.service,container:abc" {
		t.Fatalf("chosen = %v", keys)
	}
	if rest.Key != otherKey || rest.Count != 2 || rest.CPUPercent != 0.5 || rest.Memory != 5<<20 || rest.IORate != 0 {
		t.Fatalf("rest = %+v", rest)
	}
	// An idle disk adds no twelve arbitrary zeroes.
	chosen, _ = pickWorkloads([]procs.ProcessGroup{group("name:a", 1, 1, 0), group("name:b", 0, 0, 0)}, 12)
	if len(chosen) != 1 {
		t.Fatalf("chosen = %+v, want only the workload using something", chosen)
	}
}

func recordMoments(t *testing.T, r *Recorder, base time.Time, moments ...[]procs.ProcessGroup) {
	t.Helper()
	for i, groups := range moments {
		chosen, rest := pickWorkloads(groups, workloadsEach)
		if err := r.writeWorkloads(context.Background(), base.Add(time.Duration(i)*time.Minute), chosen, rest); err != nil {
			t.Fatal(err)
		}
	}
}

// A window ranks by the chosen measure, a sample a workload is missing from
// counts as nothing in its bucket's mean, the rest carries every workload not
// ranked, and the layers of a bucket sum to the machine.
func TestWorkloadRangeRanksStacksAndSumsToTheMachine(t *testing.T) {
	r := workloadRecorder(t, 24*time.Hour)
	ctx := context.Background()
	// Buckets are cut on the epoch, so the three samples start on an edge of
	// the one-point bucket; from the minute alone they straddled one as often
	// as the clock put an edge inside their three minutes.
	step := int64(bucketFor(11*time.Minute, 1, time.Minute) / time.Second)
	base := time.Unix(time.Now().Add(-30*time.Minute).Unix()/step*step, 0)
	recordMoments(t, r, base,
		[]procs.ProcessGroup{group("name:build", 300, 1<<30, 0), group("systemd:db.service", 20, 6<<30, 0), group("name:cron", 10, 1<<20, 0)},
		[]procs.ProcessGroup{group("name:build", 100, 1<<30, 0), group("systemd:db.service", 20, 6<<30, 0), group("name:cron", 30, 1<<20, 0)},
		[]procs.ProcessGroup{group("systemd:db.service", 40, 6<<30, 0), group("name:cron", 20, 1<<20, 0)},
	)

	series, err := r.WorkloadRange(ctx, base.Add(-time.Minute), base.Add(10*time.Minute), 1, 1, WorkloadCPU)
	if err != nil {
		t.Fatal(err)
	}
	if !series.Recording || series.By != WorkloadCPU || series.IntervalSeconds != 60 {
		t.Fatalf("series = %+v", series)
	}
	if len(series.Workloads) != 2 || series.Workloads[0].Key != "name:build" || !series.Workloads[1].Other {
		t.Fatalf("workloads = %+v", series.Workloads)
	}
	build, rest := series.Workloads[0], series.Workloads[1]
	if len(build.Points) != 1 || *build.Points[0].Value != round2(400.0/3) || *build.Points[0].Peak != 300 {
		t.Fatalf("build = %+v %v %v", build.Points, *build.Points[0].Value, *build.Points[0].Peak)
	}
	if *build.Mean != round2(400.0/3) || *build.Peak != 300 {
		t.Fatalf("build mean %v peak %v", *build.Mean, *build.Peak)
	}
	// db and cron are the rest now: 30, 50, 60 per sample.
	if *rest.Points[0].Value != round2(140.0/3) || *rest.Points[0].Peak != 60 {
		t.Fatalf("rest = %v peak %v", *rest.Points[0].Value, *rest.Points[0].Peak)
	}

	byMemory, err := r.WorkloadRange(ctx, base.Add(-time.Minute), base.Add(10*time.Minute), 100, 1, WorkloadMemory)
	if err != nil {
		t.Fatal(err)
	}
	if byMemory.Workloads[0].Key != "systemd:db.service" || len(byMemory.Workloads[0].Points) != 3 {
		t.Fatalf("by memory = %+v", byMemory.Workloads)
	}
	for i, p := range byMemory.Workloads[0].Points {
		sum := *p.Value + *byMemory.Workloads[1].Points[i].Value
		want := []float64{6<<30 + 1<<30 + 1<<20, 6<<30 + 1<<30 + 1<<20, 6<<30 + 1<<20}[i]
		if sum != want {
			t.Errorf("bucket %d sums to %v, want the machine's %v", i, sum, want)
		}
	}
}

// A workload whose network was not measured is written with none: its
// layers are null, never zero, and nothing is ranked by it.
func TestWorkloadNetworkReadsAsNotMeasured(t *testing.T) {
	r := workloadRecorder(t, 24*time.Hour)
	base := time.Now().Add(-10 * time.Minute).Truncate(time.Minute)
	recordMoments(t, r, base, []procs.ProcessGroup{group("name:a", 5, 1, 1)})
	series, err := r.WorkloadRange(context.Background(), base.Add(-time.Minute), base.Add(time.Minute), 10, 8, WorkloadNetwork)
	if err != nil {
		t.Fatal(err)
	}
	if len(series.Workloads) != 1 || !series.Workloads[0].Other {
		t.Fatalf("workloads = %+v", series.Workloads)
	}
	rest := series.Workloads[0]
	if rest.Mean != nil || rest.Points[0].Value != nil || rest.Points[0].Peak != nil {
		t.Fatalf("network read as measured: %+v", rest)
	}
	moments, err := r.WorkloadsAt(context.Background(), []time.Time{base}, WorkloadNetwork)
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range moments.Moments[0].Workloads {
		if w.NetRx != nil || w.NetTx != nil {
			t.Fatalf("%s has a network reading nobody took", w.Key)
		}
	}
}

// Each moment is answered with its nearest sample and that sample's own time,
// ranked by the measure with everything else last; a moment with no sample
// within reach answers with nothing rather than with the far side of a gap.
func TestWorkloadsAtTheNearestSample(t *testing.T) {
	r := workloadRecorder(t, 24*time.Hour)
	base := time.Now().Add(-time.Hour).Truncate(time.Minute)
	recordMoments(t, r, base,
		[]procs.ProcessGroup{group("name:a", 10, 3<<20, 0), group("name:b", 50, 1<<20, 0)},
		[]procs.ProcessGroup{group("name:a", 70, 3<<20, 0), group("name:b", 5, 1<<20, 0)},
	)
	asked := []time.Time{base.Add(50 * time.Second), base.Add(-20 * time.Second), base.Add(30 * time.Minute)}
	moments, err := r.WorkloadsAt(context.Background(), asked, WorkloadCPU)
	if err != nil {
		t.Fatal(err)
	}
	if !moments.Recording || len(moments.Moments) != 3 {
		t.Fatalf("moments = %+v", moments)
	}
	first := moments.Moments[0]
	if first.TS == nil || !first.TS.Equal(base.Add(time.Minute).UTC()) || !first.At.Equal(asked[0].UTC()) {
		t.Fatalf("first = %+v", first)
	}
	if len(first.Workloads) != 3 || first.Workloads[0].Key != "name:a" || first.Workloads[0].CPUPercent != 70 || !first.Workloads[2].Other {
		t.Fatalf("first workloads = %+v", first.Workloads)
	}
	if second := moments.Moments[1]; second.TS == nil || !second.TS.Equal(base.UTC()) || second.Workloads[0].Key != "name:b" {
		t.Fatalf("second = %+v", second)
	}
	if far := moments.Moments[2]; far.TS != nil || len(far.Workloads) != 0 {
		t.Fatalf("a moment in a gap answered with %+v", far)
	}
}

// With retention 0 nothing is written and every read says it is not
// recording, with empty lists rather than an error.
func TestWorkloadsAreNotRecordedWithRetentionOff(t *testing.T) {
	r := testRecorder(t, 15*time.Second, 0)
	sampled := false
	r.WithWorkloads(WorkloadSamplerFunc(func(context.Context) ([]procs.ProcessGroup, error) {
		sampled = true
		return nil, nil
	}))
	if err := r.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	r.Stop()
	if sampled {
		t.Fatal("the workloads were sampled with recording off")
	}
	series, err := r.WorkloadRange(context.Background(), time.Now().Add(-time.Hour), time.Now(), 10, 8, WorkloadCPU)
	if err != nil || series.Recording || series.Workloads == nil || len(series.Workloads) != 0 {
		t.Fatalf("series = %+v, %v", series, err)
	}
	moments, err := r.WorkloadsAt(context.Background(), []time.Time{time.Now()}, WorkloadCPU)
	if err != nil || moments.Recording || len(moments.Moments) != 1 || moments.Moments[0].TS != nil {
		t.Fatalf("moments = %+v, %v", moments, err)
	}
	var n int
	if err := r.st.DB.QueryRow(`SELECT COUNT(*) FROM metric_workload_samples`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("%d samples written, %v", n, err)
	}
}

// The loop primes the rates before its first write, so no sample records
// every workload as idle; then it writes on its own interval.
func TestWorkloadLoopPrimesThenRecords(t *testing.T) {
	r := testRecorder(t, 15*time.Second, time.Hour)
	reads := 0
	r.WithWorkloads(WorkloadSamplerFunc(func(context.Context) ([]procs.ProcessGroup, error) {
		reads++
		return []procs.ProcessGroup{group("name:a", float64(reads), 1, 0)}, nil
	}))
	r.workloads.every = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.workloadLoop(ctx); close(done) }()
	deadline := time.Now().Add(5 * time.Second)
	var n int
	for time.Now().Before(deadline) {
		if err := r.st.DB.QueryRow(`SELECT COUNT(*) FROM metric_workload_samples WHERE cpu_percent = 1`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		var written int
		_ = r.st.DB.QueryRow(`SELECT COUNT(*) FROM metric_workload_samples`).Scan(&written)
		if written > 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	if n != 0 {
		t.Fatal("the priming read was written")
	}
}

// A sample's names are capped and keep whole characters; nothing but names is
// written.
func TestWorkloadNamesAreCapped(t *testing.T) {
	r := workloadRecorder(t, time.Hour)
	long := "name:" + strings.Repeat("é", 200)
	g := procs.ProcessGroup{Key: long, Manager: "unmanaged", Name: strings.Repeat("ü", 100), Label: strings.Repeat("x", 300), Count: 1, CPUPercent: 1}
	if err := r.writeWorkloads(context.Background(), time.Now(), []procs.ProcessGroup{g}, procs.ProcessGroup{Key: otherKey}); err != nil {
		t.Fatal(err)
	}
	rows, err := r.st.DB.Query(`SELECT key, name, label FROM metric_workload_ids`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var key, name, label string
		if err := rows.Scan(&key, &name, &label); err != nil {
			t.Fatal(err)
		}
		if len(key) > workloadKeyMax || len(name) > workloadNameMax || len(label) > workloadNameMax {
			t.Errorf("uncapped: %d %d %d", len(key), len(name), len(label))
		}
		if !utf8.ValidString(key) || !utf8.ValidString(name) {
			t.Errorf("a character was split: %q", name)
		}
	}
}

// Pruning drops the samples past the retention and the names nothing refers
// to any longer.
func TestWorkloadPruneDropsOldSamplesAndTheirNames(t *testing.T) {
	r := workloadRecorder(t, time.Hour)
	ctx := context.Background()
	recordMoments(t, r, time.Now().Add(-3*time.Hour), []procs.ProcessGroup{group("name:gone", 5, 1, 0)})
	recordMoments(t, r, time.Now().Add(-time.Minute), []procs.ProcessGroup{group("name:here", 5, 1, 0)})
	if err := r.prune(ctx); err != nil {
		t.Fatal(err)
	}
	var keys []string
	rows, err := r.st.DB.Query(`SELECT key FROM metric_workload_ids ORDER BY key`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var k string
		_ = rows.Scan(&k)
		keys = append(keys, k)
	}
	if strings.Join(keys, ",") != "name:here,other:" {
		t.Fatalf("names left = %v", keys)
	}
	recordMoments(t, r, time.Now(), []procs.ProcessGroup{group("name:gone", 5, 1, 0)})
}

func netGroup(key string, rx, tx uint64) procs.ProcessGroup {
	g := group(key, 0, 1<<20, 0)
	g.NetRecvRate, g.NetSendRate, g.NetReady = rx, tx, true
	return g
}

// Network is a fourth measure that picks what a sample keeps, adding only
// workloads measured and moving something; the rest sums what was measured
// of it, and has no network only when none of it was measured.
func TestPickWorkloadsByNetwork(t *testing.T) {
	groups := []procs.ProcessGroup{
		group("name:spinner", 90, 1<<20, 0),
		netGroup("systemd:nginx.service", 5000, 90000),
		netGroup("container:abc", 300, 100),
		netGroup("name:idle", 0, 0),
		netGroup("name:quiet", 10, 10),
		group("name:unmeasured", 0, 1<<20, 0),
	}
	chosen, rest := pickWorkloads(groups, 2)
	var keys []string
	for _, g := range chosen {
		keys = append(keys, g.Key)
	}
	// CPU adds the spinner, memory the two largest of the 1 MiB ties by key,
	// network nginx and the container.
	if !strings.Contains(strings.Join(keys, ","), "systemd:nginx.service") || !strings.Contains(strings.Join(keys, ","), "container:abc") {
		t.Fatalf("chosen = %v, want the two heaviest by network", keys)
	}
	if !rest.NetReady || rest.NetRecvRate+rest.NetSendRate != 20 {
		t.Fatalf("rest = %+v, want the measured remainder summed", rest)
	}
	_, rest = pickWorkloads([]procs.ProcessGroup{group("name:a", 5, 1, 0), group("name:b", 4, 1, 0), group("name:c", 3, 1, 0)}, 1)
	if rest.NetReady {
		t.Fatalf("rest = %+v, measured with nothing in it measured", rest)
	}
}

// What the recorder writes it reads back: a measured workload's two
// directions, an unmeasured one's null, and a ranking by network.
func TestWorkloadNetworkIsRecordedAndRanked(t *testing.T) {
	r := workloadRecorder(t, 24*time.Hour)
	ctx := context.Background()
	base := time.Now().Add(-10 * time.Minute).Truncate(time.Minute)
	recordMoments(t, r, base, []procs.ProcessGroup{
		netGroup("systemd:nginx.service", 5000, 90000),
		netGroup("container:abc", 300, 100),
		group("name:cpu", 50, 1<<20, 0),
	})
	moments, err := r.WorkloadsAt(ctx, []time.Time{base}, WorkloadNetwork)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]WorkloadReading{}
	for _, w := range moments.Moments[0].Workloads {
		got[w.Key] = w
	}
	if w := got["systemd:nginx.service"]; w.NetRx == nil || *w.NetRx != 5000 || *w.NetTx != 90000 {
		t.Fatalf("nginx = %+v", w)
	}
	if w := got["name:cpu"]; w.NetRx != nil || w.NetTx != nil {
		t.Fatalf("an unmeasured workload was written with network: %+v", w)
	}
	if moments.Moments[0].Workloads[0].Key != "systemd:nginx.service" {
		t.Fatalf("ranked by network = %+v", moments.Moments[0].Workloads)
	}
	series, err := r.WorkloadRange(ctx, base.Add(-time.Minute), base.Add(time.Minute), 1, 1, WorkloadNetwork)
	if err != nil {
		t.Fatal(err)
	}
	if series.Workloads[0].Key != "systemd:nginx.service" || series.Workloads[0].Mean == nil || *series.Workloads[0].Mean != 95000 {
		t.Fatalf("series = %+v", series.Workloads[0])
	}
}
