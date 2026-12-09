package metrics

import (
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

func TestContainerUsageRatesCrossBucketBoundaries(t *testing.T) {
	r := testRecorder(t, 5*time.Second, time.Hour)
	base := time.Unix(1_800_000_000, 0).UTC()
	for i := range 4 {
		st := dockerx.ContainerStats{ID: "id", Name: "web", TS: base.Add(time.Duration(i) * 5 * time.Second),
			NetworkAvailable: true, BlockAvailable: true, NetRx: uint64(i * 500), NetTx: uint64(i * 250),
			BlockRead: uint64(i * 1000), BlockWrite: uint64(i * 2000)}
		if err := r.writeContainers(t.Context(), base.Add(time.Hour), []dockerx.ContainerStats{st}); err != nil {
			t.Fatal(err)
		}
	}
	// The predecessor lies outside the requested range; each bucket has just
	// one sample. Neither condition should discard a measurable interval.
	series, err := r.ContainerRange(t.Context(), "web", "", base.Add(5*time.Second), base.Add(15*time.Second), 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(series.Points) != 3 {
		t.Fatalf("points = %d", len(series.Points))
	}
	for _, p := range series.Points {
		for _, pair := range []struct {
			got  *float64
			want float64
		}{{p.NetRx, 100}, {p.NetTx, 50}, {p.BlockRead, 200}, {p.BlockWrite, 400}, {p.NetRxPeak, 100}} {
			if pair.got == nil || *pair.got != pair.want {
				t.Fatalf("rate = %v, want %v: %+v", pair.got, pair.want, p)
			}
		}
	}
}

func TestContainerUsageKeepsFractionalSampleTime(t *testing.T) {
	r := testRecorder(t, 5*time.Second, time.Hour)
	base := time.Unix(1_800_000_000, 900_000_000).UTC()
	for i := range 2 {
		st := dockerx.ContainerStats{ID: "id", Name: "web", TS: base.Add(time.Duration(i) * 5100 * time.Millisecond),
			NetworkAvailable: true, NetRx: uint64(i * 510)}
		if err := r.writeContainers(t.Context(), base, []dockerx.ContainerStats{st}); err != nil {
			t.Fatal(err)
		}
	}
	s, err := r.ContainerRange(t.Context(), "web", "", base, base.Add(time.Minute), 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Points) != 2 {
		t.Fatalf("points = %d", len(s.Points))
	}
	rate := s.Points[1].NetRx
	if rate == nil || math.Abs(*rate-100) > 0.001 {
		t.Fatalf("rate = %v; truncating the 5.1s interval to 6s understates traffic", rate)
	}
}

func TestContainerUsageUsesElapsedTimeAndPreservesPeaks(t *testing.T) {
	r := testRecorder(t, 5*time.Second, time.Hour)
	base := time.Unix(1_800_000_000, 0).UTC()
	for i, second := range []int{0, 6, 15} {
		st := dockerx.ContainerStats{ID: "id", Name: "web", NetworkAvailable: true, NetRx: []uint64{0, 600, 2400}[i]}
		if err := r.writeContainers(t.Context(), base.Add(time.Duration(second)*time.Second), []dockerx.ContainerStats{st}); err != nil {
			t.Fatal(err)
		}
	}
	series, err := r.ContainerRange(t.Context(), "web", "", base, base.Add(60*time.Second), 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(series.Points) != 1 {
		t.Fatalf("points = %d", len(series.Points))
	}
	p := series.Points[0]
	if p.NetRx == nil || math.Abs(*p.NetRx-160) > 0.001 || p.NetRxPeak == nil || *p.NetRxPeak != 200 {
		t.Fatalf("weighted rate/peak = %+v", p)
	}
}

func TestContainerUsageRejectsResetsGapsAndAbsentCounters(t *testing.T) {
	for _, kind := range []string{"first", "identity", "cpu reset", "counter reset", "gap", "unavailable", "idle"} {
		t.Run(kind, func(t *testing.T) {
			r := testRecorder(t, 5*time.Second, time.Hour)
			base := time.Unix(1_800_000_000, 0).UTC()
			before := dockerx.ContainerStats{ID: "old", Name: "web", CPUTotal: 100, NetworkAvailable: true, NetRx: 1000}
			after := before
			after.NetRx = 1500
			elapsed := 5 * time.Second
			switch kind {
			case "identity":
				after.ID = "new"
			case "cpu reset":
				after.CPUTotal = 1
			case "counter reset":
				after.NetRx = 1
			case "gap":
				elapsed = time.Minute
			case "unavailable":
				after.NetworkAvailable = false
			case "idle":
				before.NetRx = 0
				after.NetRx = 0
			}
			if kind != "first" {
				if err := r.writeContainers(t.Context(), base, []dockerx.ContainerStats{before}); err != nil {
					t.Fatal(err)
				}
			}
			if err := r.writeContainers(t.Context(), base.Add(elapsed), []dockerx.ContainerStats{after}); err != nil {
				t.Fatal(err)
			}
			series, err := r.ContainerRange(t.Context(), "web", "", base.Add(elapsed), base.Add(elapsed+time.Second), 10)
			if err != nil {
				t.Fatal(err)
			}
			if len(series.Points) != 1 {
				t.Fatalf("points = %d", len(series.Points))
			}
			rx := series.Points[0].NetRx
			if kind == "idle" {
				if rx == nil || *rx != 0 {
					t.Fatalf("idle rate = %v", rx)
				}
			} else if rx != nil {
				t.Fatalf("%s fabricated a rate: %v", kind, *rx)
			}
		})
	}
}

func TestContainerUsageDoesNotInventLegacyAvailabilityOrLimits(t *testing.T) {
	r := testRecorder(t, 5*time.Second, time.Hour)
	base := time.Unix(1_800_000_000, 0).UTC()
	for i := range 2 {
		_, err := r.st.DB.Exec(`INSERT INTO metric_container_samples(ts,name,mem_limit) VALUES(?,?,?)`, base.Unix()+int64(i*5), "old", 8<<30)
		if err != nil {
			t.Fatal(err)
		}
	}
	series, err := r.ContainerRange(t.Context(), "old", "", base, base.Add(time.Minute), 20)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range series.Points {
		if p.NetRx != nil || p.BlockRead != nil || p.MemLimit != 0 {
			t.Fatalf("legacy absence inferred as measurement: %+v", p)
		}
	}
	for _, limited := range []bool{false, true} {
		st := dockerx.ContainerStats{Name: "new", MemLimit: 512 << 20, MemLimited: limited}
		if err := r.writeContainers(t.Context(), base, []dockerx.ContainerStats{st}); err != nil {
			t.Fatal(err)
		}
		s, err := r.ContainerRange(t.Context(), "new", "", base, base.Add(time.Second), 1)
		if err != nil {
			t.Fatal(err)
		}
		if (s.Points[0].MemLimit > 0) != limited {
			t.Fatalf("limited=%v but limit=%v", limited, s.Points[0].MemLimit)
		}
	}
}

// The first sample after a container starts has nothing to difference against
// and is stored as 0%. Read back as a measurement it draws a dip after every
// deploy, so the history reports it as absent.
func TestContainerUsageLeavesUnmeasuredCPUNull(t *testing.T) {
	r := testRecorder(t, 5*time.Second, time.Hour)
	base := time.Unix(1_800_000_000, 0).UTC()
	samples := []dockerx.ContainerStats{
		{ID: "old", Name: "web", CPUPercent: 40, CPUReady: true, CPUTotal: 500},
		{ID: "old", Name: "web", CPUPercent: 60, CPUReady: true, CPUTotal: 900},
		{ID: "new", Name: "web", CPUPercent: 0, CPUTotal: 10},
		{ID: "new", Name: "web", CPUPercent: 20, CPUReady: true, CPUTotal: 50},
	}
	for i, st := range samples {
		if err := r.writeContainers(t.Context(), base.Add(time.Duration(i)*5*time.Second), []dockerx.ContainerStats{st}); err != nil {
			t.Fatal(err)
		}
	}
	// One point per sample, so each reports its own reading.
	series, err := r.ContainerRange(t.Context(), "web", "", base.Add(5*time.Second), base.Add(15*time.Second), 1000)
	if err != nil {
		t.Fatal(err)
	}
	if len(series.Points) != 3 {
		t.Fatalf("points = %d", len(series.Points))
	}
	for i, want := range []*float64{ptr(60.0), nil, ptr(20.0)} {
		p := series.Points[i]
		switch {
		case want == nil && (p.CPU != nil || p.CPUPeak != nil):
			t.Fatalf("point %d: the first sample of a new container reported cpu %v / %v, want null", i, p.CPU, p.CPUPeak)
		case want != nil && (p.CPU == nil || *p.CPU != *want || p.CPUPeak == nil || *p.CPUPeak != *want):
			t.Fatalf("point %d: cpu = %v / %v, want %v", i, p.CPU, p.CPUPeak, *want)
		}
	}
}

func TestContainerUsageReportsPeakPIDs(t *testing.T) {
	r := testRecorder(t, 5*time.Second, time.Hour)
	base := time.Unix(1_800_000_000, 0).UTC()
	for i, pids := range []uint64{4, 40, 10} {
		st := dockerx.ContainerStats{ID: "id", Name: "web", PIDs: pids}
		if err := r.writeContainers(t.Context(), base.Add(time.Duration(i)*5*time.Second), []dockerx.ContainerStats{st}); err != nil {
			t.Fatal(err)
		}
	}
	series, err := r.ContainerRange(t.Context(), "web", "", base, base.Add(time.Minute), 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(series.Points) != 1 {
		t.Fatalf("points = %d", len(series.Points))
	}
	if p := series.Points[0]; p.PIDs != 18 || p.PIDsPeak != 40 {
		t.Fatalf("pids mean/peak = %v / %d, want 18 / 40", p.PIDs, p.PIDsPeak)
	}
}

func ptr[T any](v T) *T { return &v }

// A container's chart follows it through a rename: its own samples under the
// name it had, and the name's from before it existed (the container it
// replaced), but not those of another container that held the new name
// alongside it, which would interleave two containers in one line.
func TestContainerHistoryFollowsARename(t *testing.T) {
	x, y, z := strings.Repeat("x", 64), strings.Repeat("y", 64), strings.Repeat("z", 64)
	base := time.Unix(1_800_000_000, 0).UTC()
	sample := func(i int, id, name string, mib uint64) dockerx.ContainerStats {
		return dockerx.ContainerStats{ID: id, Name: name, TS: base.Add(time.Duration(i) * 5 * time.Second), MemUsage: mib << 20}
	}
	batches := [][]dockerx.ContainerStats{}
	for i := range 25 {
		batch := []dockerx.ContainerStats{}
		switch {
		case i < 5: // z was "b" before x existed
			batch = append(batch, sample(i, z, "b", 100))
		case i < 15: // x runs as "a", and y as "b" for half of it
			batch = append(batch, sample(i, x, "a", 300))
			if i < 10 {
				batch = append(batch, sample(i, y, "b", 200))
			}
		default: // y is gone and x is renamed "b"
			batch = append(batch, sample(i, x, "b", 300))
		}
		batches = append(batches, batch)
	}
	for _, numbered := range []bool{false, true} {
		r := testRecorder(t, 5*time.Second, time.Hour)
		r.numberIDs = numbered
		for _, batch := range batches {
			if err := r.writeContainers(t.Context(), batch[0].TS, batch); err != nil {
				t.Fatal(err)
			}
		}
		read := func(name, id string) string {
			t.Helper()
			series, err := r.ContainerRange(t.Context(), name, id, base, base.Add(2*time.Minute), 100)
			if err != nil {
				t.Fatal(err)
			}
			line := []string{}
			for _, p := range series.Points {
				line = append(line, fmt.Sprintf("%d:%d", p.TS.Sub(base)/(5*time.Second), p.MemBytes>>20))
			}
			if series.Window.Earliest == nil || !series.Window.Earliest.Equal(base) {
				t.Errorf("earliest = %v", series.Window.Earliest)
			}
			return strings.Join(line, " ")
		}
		followed := "0:100 1:100 2:100 3:100 4:100 5:300 6:300 7:300 8:300 9:300 10:300 11:300 12:300 13:300 14:300 " +
			"15:300 16:300 17:300 18:300 19:300 20:300 21:300 22:300 23:300 24:300"
		if got := read("b", x); got != followed {
			t.Errorf("numbered=%v, x renamed to b:\n got %s\nwant %s", numbered, got, followed)
		}
		// Gone, or asked by name alone, the name's samples are what there is.
		byName := "0:100 1:100 2:100 3:100 4:100 5:200 6:200 7:200 8:200 9:200 " +
			"15:300 16:300 17:300 18:300 19:300 20:300 21:300 22:300 23:300 24:300"
		if got := read("b", ""); got != byName {
			t.Errorf("numbered=%v, b by name:\n got %s\nwant %s", numbered, got, byName)
		}
	}
}

// The read stays on the indexes: the name's, and the id's in both
// spellings, never every sample in the window.
func TestContainerRangeReadsByIndex(t *testing.T) {
	r := testRecorder(t, 5*time.Second, time.Hour)
	for _, query := range []string{containerRangeQuery, containerEarliest} {
		rows, err := r.st.DB.Query(`EXPLAIN QUERY PLAN `+query, "web", strings.Repeat("a", 64), 0, 1, 15, 0, 5)
		if err != nil {
			t.Fatal(err)
		}
		plan := []string{}
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			plan = append(plan, detail)
		}
		rows.Close()
		whole := strings.Join(plan, "\n")
		t.Logf("plan:\n%s", whole)
		if strings.Contains(whole, "SCAN s\n") || strings.HasSuffix(whole, "SCAN s") ||
			strings.Contains(whole, "SCAN metric_container_samples") || strings.Contains(whole, "idx_container_samples_ts") {
			t.Errorf("the read walks every container's samples:\n%s", whole)
		}
		for _, index := range []string{"sqlite_autoindex_metric_container_samples_1 (name=?",
			"idx_container_samples_identity_ts (container_id=?", "idx_container_samples_ref_ts (container_ref=?"} {
			if !strings.Contains(whole, index) {
				t.Errorf("the read does not use %s:\n%s", index, whole)
			}
		}
	}
}

// A container replaced under its name keeps the name's line: a compose
// recreate (the old one stopped and set aside under another name, the new one
// created under the name) and the page's Recreate (the old one renamed aside
// while the new one starts) both read as the old container up to the new
// one's first sample and the new one after it, with the old one's samples
// under the name it was set aside as left out.
func TestContainerHistoryKeepsTheLineThroughAReplacement(t *testing.T) {
	old, replacement := strings.Repeat("o", 64), strings.Repeat("n", 64)
	base := time.Unix(1_800_000_000, 0).UTC()
	sample := func(i int, id, name string, mib uint64) dockerx.ContainerStats {
		return dockerx.ContainerStats{ID: id, Name: name, TS: base.Add(time.Duration(i) * 5 * time.Second), MemUsage: mib << 20}
	}
	for _, numbered := range []bool{false, true} {
		r := testRecorder(t, 5*time.Second, time.Hour)
		r.numberIDs = numbered
		for i := range 16 {
			batch := []dockerx.ContainerStats{}
			switch {
			case i < 8:
				batch = append(batch, sample(i, old, "web", 100))
			case i < 10: // set aside while the replacement starts
				batch = append(batch, sample(i, old, "web-replaced", 150), sample(i, replacement, "web", 200))
			default:
				batch = append(batch, sample(i, replacement, "web", 200))
			}
			if err := r.writeContainers(t.Context(), batch[0].TS, batch); err != nil {
				t.Fatal(err)
			}
		}
		want := "0:100 1:100 2:100 3:100 4:100 5:100 6:100 7:100 8:200 9:200 10:200 11:200 12:200 13:200 14:200 15:200"
		for _, id := range []string{replacement, ""} {
			series, err := r.ContainerRange(t.Context(), "web", id, base, base.Add(2*time.Minute), 100)
			if err != nil {
				t.Fatal(err)
			}
			line := []string{}
			for _, p := range series.Points {
				line = append(line, fmt.Sprintf("%d:%d", p.TS.Sub(base)/(5*time.Second), p.MemBytes>>20))
			}
			if got := strings.Join(line, " "); got != want {
				t.Errorf("numbered=%v id=%q:\n got %s\nwant %s", numbered, id, got, want)
			}
		}
	}
}
