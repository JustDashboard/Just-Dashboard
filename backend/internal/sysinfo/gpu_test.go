package sysinfo

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// The nvidia-smi fixtures under testdata/nvidia-smi follow the format the
// nvidia-smi(1) manual documents for --format=csv,noheader,nounits: one line
// per device, fields separated by ", ", and "[N/A]" or "[Not Supported]" for
// a field the device or driver cannot give. No GPU was at hand to capture
// them from, so they are written to that documented shape.

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "nvidia-smi", name))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestParseNvidiaGPUsOneCard(t *testing.T) {
	gpus := parseNvidiaGPUs(fixture(t, "one.csv"))
	if len(gpus) != 1 {
		t.Fatalf("got %d gpus, want 1", len(gpus))
	}
	g := gpus[0]
	if g.ID != "GPU-3f4c2a8e-1b7d-4c0e-9a51-2d6f8e0b7c11" || g.Name != "NVIDIA A10" || g.Vendor != "nvidia" {
		t.Errorf("identity = %+v", g)
	}
	if g.PCI != "0000:17:00.0" {
		t.Errorf("pci = %q, want sysfs's form 0000:17:00.0", g.PCI)
	}
	if g.Utilization == nil || *g.Utilization != 37 {
		t.Errorf("utilization = %v", g.Utilization)
	}
	if g.MemoryUsed == nil || *g.MemoryUsed != 4096*mib || g.MemoryTotal == nil || *g.MemoryTotal != 23028*mib {
		t.Errorf("memory = %v / %v", g.MemoryUsed, g.MemoryTotal)
	}
	if g.TempC == nil || *g.TempC != 45 || g.PowerW == nil || *g.PowerW != 61.6 || g.PowerLimitW == nil || *g.PowerLimitW != 150 {
		t.Errorf("temp/power = %v %v %v", g.TempC, g.PowerW, g.PowerLimitW)
	}
}

func TestParseNvidiaGPUsSeveralCards(t *testing.T) {
	gpus := parseNvidiaGPUs(fixture(t, "two.csv"))
	if len(gpus) != 2 {
		t.Fatalf("got %d gpus, want 2", len(gpus))
	}
	// An idle card is at 0%, which is a reading, not a missing one.
	if gpus[1].Utilization == nil || *gpus[1].Utilization != 0 {
		t.Errorf("idle card utilization = %v, want measured 0", gpus[1].Utilization)
	}
	if gpus[1].PCI != "0000:65:00.0" {
		t.Errorf("second pci = %q", gpus[1].PCI)
	}
}

func TestParseNvidiaGPUsFieldsNotSupported(t *testing.T) {
	gpus := parseNvidiaGPUs(fixture(t, "not-supported.csv"))
	if len(gpus) != 1 {
		t.Fatalf("got %d gpus, want 1", len(gpus))
	}
	g := gpus[0]
	if g.Utilization != nil || g.TempC != nil || g.PowerW != nil || g.PowerLimitW != nil {
		t.Errorf("unsupported fields must read as not measured, got %+v", g)
	}
	if g.MemoryUsed == nil || *g.MemoryUsed != 1024*mib {
		t.Errorf("memory used = %v, want the field that was reported", g.MemoryUsed)
	}
	if g.PCI != "0000:00:1e.0" {
		t.Errorf("pci = %q, want lower case", g.PCI)
	}
}

func TestParseNvidiaGPUsIgnoresLinesThatAreNotCards(t *testing.T) {
	out := "Unable to determine the device handle for GPU0000:65:00.0: Unknown Error\n\n" +
		"No devices were found\n"
	if gpus := parseNvidiaGPUs([]byte(out)); len(gpus) != 0 {
		t.Errorf("got %+v, want no cards", gpus)
	}
}

func TestParseNvidiaApps(t *testing.T) {
	procs := parseNvidiaApps(fixture(t, "apps.csv"))
	// The process whose memory reads [N/A] has nowhere to go in a list
	// ranked by memory, so it is left out.
	if len(procs) != 3 {
		t.Fatalf("got %d processes, want 3: %+v", len(procs), procs)
	}
	if procs[0].PID != 2841 || procs[0].MemoryUsed != 3210*mib {
		t.Errorf("largest first, got %+v", procs[0])
	}
	reading := GPUReading{Processes: procs}
	if got := reading.MemoryByPID()[2841]; got != (3210+256)*mib {
		t.Errorf("a process on two cards sums to %d, want %d", got, (3210+256)*mib)
	}
}

func smiFrom(t *testing.T, gpus, apps string, err error) func(context.Context, ...string) ([]byte, error) {
	return func(_ context.Context, args ...string) ([]byte, error) {
		if err != nil {
			return nil, err
		}
		if strings.HasPrefix(args[0], "--query-compute-apps") {
			return fixture(t, apps), nil
		}
		return fixture(t, gpus), nil
	}
}

func sysAt(dir string) func() string {
	return func() string { return filepath.Join("testdata", dir) }
}

func TestSysfsAMDCard(t *testing.T) {
	src := gpuSource{sysRoot: sysAt("gpu-sys-amd"), pciNames: func(v, d string) string {
		if v == "1002" && d == "73bf" {
			return "Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]"
		}
		return ""
	}}
	reading, failed := src.read(context.Background())
	if failed {
		t.Error("a host without nvidia-smi is not a failed reading")
	}
	if len(reading.Devices) != 1 {
		t.Fatalf("got %d devices, want the one card and not its connector or render node: %+v", len(reading.Devices), reading.Devices)
	}
	g := reading.Devices[0]
	if g.ID != "0000:03:00.0" || g.Vendor != "amd" || g.Driver != "amdgpu" {
		t.Errorf("identity = %+v", g)
	}
	if g.Name != "Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]" {
		t.Errorf("name = %q", g.Name)
	}
	if g.Utilization == nil || *g.Utilization != 42 {
		t.Errorf("busy = %v", g.Utilization)
	}
	if g.MemoryUsed == nil || *g.MemoryUsed != 2147483648 || g.MemoryTotal == nil || *g.MemoryTotal != 17163091968 {
		t.Errorf("vram = %v / %v", g.MemoryUsed, g.MemoryTotal)
	}
	if g.TempC == nil || *g.TempC != 51 || g.PowerW == nil || *g.PowerW != 87 || g.PowerLimitW == nil || *g.PowerLimitW != 255 {
		t.Errorf("hwmon = %v %v %v", g.TempC, g.PowerW, g.PowerLimitW)
	}
}

func TestSysfsNamesACardWithoutPCIIDs(t *testing.T) {
	src := gpuSource{sysRoot: sysAt("gpu-sys-amd")}
	reading, _ := src.read(context.Background())
	if len(reading.Devices) != 1 || reading.Devices[0].Name != "AMD GPU 1002:73bf" {
		t.Errorf("got %+v", reading.Devices)
	}
}

// A KVM guest's display adapters and the firmware framebuffer are not GPUs,
// and must not make the Graphics section appear.
func TestSysfsIgnoresVirtualAdapters(t *testing.T) {
	src := gpuSource{sysRoot: sysAt("gpu-sys-virtual")}
	reading, failed := src.read(context.Background())
	if failed || len(reading.Devices) != 0 || len(reading.Processes) != 0 {
		t.Errorf("got %+v, want nothing", reading)
	}
}

func TestEmptyHostHasNoGPUs(t *testing.T) {
	src := gpuSource{sysRoot: func() string { return t.TempDir() }}
	reading, failed := src.read(context.Background())
	if failed || reading.Devices != nil || reading.Processes != nil {
		t.Errorf("got %+v, want nil lists so the snapshot leaves them out", reading)
	}
}

func TestNvidiaReadingReplacesSysfsCardsAndSkipsTheBMC(t *testing.T) {
	src := gpuSource{sysRoot: sysAt("gpu-sys-nvidia"), nvidiaSMI: smiFrom(t, "two.csv", "apps.csv", nil),
		procName: func(_ context.Context, pid int32) string {
			if pid == 2841 {
				return "python3"
			}
			return ""
		}}
	reading, failed := src.read(context.Background())
	if failed {
		t.Error("failed = true")
	}
	if len(reading.Devices) != 2 {
		t.Fatalf("got %d devices, want the two cards once each and not the ast chip: %+v", len(reading.Devices), reading.Devices)
	}
	for _, g := range reading.Devices {
		if !strings.HasPrefix(g.ID, "GPU-") || g.Utilization == nil {
			t.Errorf("card %+v should be nvidia-smi's reading", g)
		}
	}
	if len(reading.Processes) != 3 || reading.Processes[0].Name != "python3" {
		t.Errorf("processes = %+v", reading.Processes)
	}
}

// A broken driver is the common NVIDIA failure: the cards are still listed by
// name, with nothing measured, and the page shows them rather than an error.
func TestFailingNvidiaSMIKeepsCardsUnmeasured(t *testing.T) {
	src := gpuSource{sysRoot: sysAt("gpu-sys-nvidia"),
		nvidiaSMI: smiFrom(t, "", "", errors.New("exit status 9"))}
	reading, failed := src.read(context.Background())
	if !failed {
		t.Error("failed = false, want the reading kept for the retry period")
	}
	if len(reading.Devices) != 2 {
		t.Fatalf("got %+v, want both cards from sysfs", reading.Devices)
	}
	for _, g := range reading.Devices {
		if g.Utilization != nil || g.MemoryUsed != nil || g.TempC != nil {
			t.Errorf("%s has a figure the failed command could not have given: %+v", g.ID, g)
		}
		if g.Vendor != "nvidia" || g.ID != g.PCI {
			t.Errorf("identity = %+v", g)
		}
	}
}

func TestMissingNvidiaSMIIsNotAFailure(t *testing.T) {
	src := gpuSource{sysRoot: sysAt("gpu-sys-amd"), nvidiaSMI: smiFrom(t, "", "", errNoNvidiaSMI)}
	if _, failed := src.read(context.Background()); failed {
		t.Error("a host without nvidia-smi read as failed")
	}
}

func TestReaderSharesOneReading(t *testing.T) {
	var calls atomic.Int32
	r := &gpuReader{src: gpuSource{nvidiaSMI: func(_ context.Context, args ...string) ([]byte, error) {
		calls.Add(1)
		if strings.HasPrefix(args[0], "--query-compute-apps") {
			return nil, nil
		}
		return fixture(t, "one.csv"), nil
	}}}
	for range 5 {
		if got := r.read(context.Background()); len(got.Devices) != 1 {
			t.Fatalf("got %+v", got)
		}
	}
	// One reading is two calls: the cards and the processes.
	if n := calls.Load(); n != 2 {
		t.Errorf("nvidia-smi ran %d times for five reads, want one reading", n)
	}
	r.mu.Lock()
	r.at = time.Now().Add(-gpuFresh - time.Second)
	r.mu.Unlock()
	r.read(context.Background())
	if n := calls.Load(); n != 4 {
		t.Errorf("a stale reading was not refreshed: %d calls", n)
	}
}

func TestReaderKeepsAFailedReadingLonger(t *testing.T) {
	r := &gpuReader{src: gpuSource{nvidiaSMI: smiFrom(t, "", "", errors.New("timed out"))}}
	r.read(context.Background())
	r.mu.Lock()
	keep := r.keep
	r.mu.Unlock()
	if keep != gpuRetry {
		t.Errorf("keep = %v, want %v after a failure", keep, gpuRetry)
	}
}

func TestPCIIDsName(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pci.ids")
	write(t, path, "# comment\n10de  NVIDIA Corporation\n\t2236  GA102GL [A10]\n\t\t10de 1482  A10\n"+
		"1002  Advanced Micro Devices, Inc. [AMD/ATI]\n\t73bf  Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]\n")
	if got := pciIDsName(path, "1002", "73BF"); got != "Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]" {
		t.Errorf("got %q", got)
	}
	if got := pciIDsName(path, "10de", "1482"); got != "" {
		t.Errorf("a subsystem line matched: %q", got)
	}
}

// A wedged driver hangs nvidia-smi for its whole timeout. Every caller, the
// one that found the reading stale included, gets the previous reading within
// the wait; one refresh runs however many ask; and what it reads is served
// once it lands.
func TestReaderDoesNotWaitOnAWedgedDriver(t *testing.T) {
	release := make(chan struct{})
	var calls atomic.Int32
	r := &gpuReader{wait: 50 * time.Millisecond, src: gpuSource{
		nvidiaSMI: func(_ context.Context, args ...string) ([]byte, error) {
			if strings.HasPrefix(args[0], "--query-compute-apps") {
				return nil, nil
			}
			calls.Add(1)
			<-release
			return fixture(t, "two.csv"), nil
		},
	}}
	previous := GPUReading{Devices: []GPU{{ID: "GPU-previous"}}}
	r.last, r.at, r.keep = previous, time.Now().Add(-time.Minute), gpuFresh

	errs := make(chan string, 8)
	for range 8 {
		go func() {
			start := time.Now()
			got := r.read(context.Background())
			if took := time.Since(start); took > 500*time.Millisecond {
				errs <- "a caller waited " + took.String()
				return
			}
			if len(got.Devices) != 1 || got.Devices[0].ID != "GPU-previous" {
				errs <- "a caller did not get the previous reading"
				return
			}
			errs <- ""
		}()
	}
	for range 8 {
		if msg := <-errs; msg != "" {
			t.Error(msg)
		}
	}
	if n := calls.Load(); n != 1 {
		t.Errorf("%d refreshes ran, want one", n)
	}

	close(release)
	deadline := time.Now().Add(5 * time.Second)
	for {
		r.mu.Lock()
		landed := r.inflight == nil
		r.mu.Unlock()
		if landed || time.Now().After(deadline) {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if got := r.read(context.Background()); len(got.Devices) != 2 {
		t.Errorf("after the refresh landed got %+v, want its two cards", got.Devices)
	}
	if n := calls.Load(); n != 1 {
		t.Errorf("the landed reading was not served from the cache: %d refreshes", n)
	}
}

// A host without nvidia-smi is sysfs alone, which answers at once: the first
// caller gets the cards, not an empty reading.
func TestReaderAnswersAtOnceWithoutNvidia(t *testing.T) {
	r := &gpuReader{wait: time.Second, src: gpuSource{sysRoot: sysAt("gpu-sys-amd")}}
	start := time.Now()
	got := r.read(context.Background())
	if len(got.Devices) != 1 {
		t.Fatalf("got %+v, want the AMD card on the first read", got)
	}
	if took := time.Since(start); took > 500*time.Millisecond {
		t.Errorf("took %v", took)
	}
}

// A caller whose request has gone says nothing about the host: it returns at
// once with what was there, and the refresh it started still lands.
func TestCancelledCallerDoesNotCancelTheRefresh(t *testing.T) {
	release := make(chan struct{})
	r := &gpuReader{wait: time.Minute, src: gpuSource{
		nvidiaSMI: func(ctx context.Context, args ...string) ([]byte, error) {
			if strings.HasPrefix(args[0], "--query-compute-apps") {
				return nil, nil
			}
			select {
			case <-release:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			return fixture(t, "one.csv"), nil
		},
	}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	start := time.Now()
	if got := r.read(ctx); len(got.Devices) != 0 {
		t.Errorf("got %+v, want the empty previous reading", got)
	}
	if took := time.Since(start); took > 500*time.Millisecond {
		t.Errorf("a cancelled caller waited %v", took)
	}
	close(release)
	if got := r.read(context.Background()); len(got.Devices) != 1 {
		t.Errorf("the refresh did not land: %+v", got)
	}
}

func TestNvidiaLookupKeepsAFoundBinary(t *testing.T) {
	looks := 0
	l := &nvidiaLookup{look: func(context.Context) bool { looks++; return true }}
	for range 3 {
		if !l.available(func() bool { return false }) {
			t.Fatal("not available")
		}
	}
	if looks != 1 {
		t.Errorf("looked %d times, want once", looks)
	}
}

// A host without an NVIDIA card looks once in its life.
func TestNvidiaLookupWithoutACardLooksOnce(t *testing.T) {
	looks := 0
	l := &nvidiaLookup{look: func(context.Context) bool { looks++; return false }}
	l.available(func() bool { return false })
	l.mu.Lock()
	l.checked = time.Now().Add(-time.Hour)
	l.mu.Unlock()
	for range 3 {
		if l.available(func() bool { return false }) {
			t.Fatal("available without a binary")
		}
	}
	if looks != 1 {
		t.Errorf("looked %d times, want once", looks)
	}
}

// A card with the driver installed after the dashboard started is found on
// the next look, which comes at a slow pace and not every read.
func TestNvidiaLookupFindsALateDriver(t *testing.T) {
	installed := false
	looks := 0
	l := &nvidiaLookup{look: func(context.Context) bool { looks++; return installed }}
	card := func() bool { return true }
	if l.available(card) {
		t.Fatal("found before it was installed")
	}
	installed = true
	if l.available(card) || looks != 1 {
		t.Fatalf("looked again within the relook period: %d looks", looks)
	}
	l.mu.Lock()
	l.checked = time.Now().Add(-nvidiaRelook - time.Second)
	l.mu.Unlock()
	if !l.available(card) || looks != 2 {
		t.Errorf("not found on the slow relook: %d looks", looks)
	}
}

func TestNvidiaHardwareFromPCI(t *testing.T) {
	root := t.TempDir()
	dev := func(name, vendor, class string) {
		if err := os.MkdirAll(filepath.Join(root, "bus", "pci", "devices", name), 0o755); err != nil {
			t.Fatal(err)
		}
		write(t, filepath.Join(root, "bus", "pci", "devices", name, "vendor"), vendor+"\n")
		write(t, filepath.Join(root, "bus", "pci", "devices", name, "class"), class+"\n")
	}
	dev("0000:00:00.0", "0x8086", "0x060000")
	dev("0000:00:1f.6", "0x10de", "0x040300") // an NVIDIA card's audio function
	src := gpuSource{sysRoot: func() string { return root }}
	if src.nvidiaHardware(nil) {
		t.Error("a host without an NVIDIA display device read as having one")
	}
	dev("0000:17:00.0", "0x10de", "0x030200")
	if !src.nvidiaHardware(nil) {
		t.Error("a headless NVIDIA card with no driver was not seen")
	}
	if !(gpuSource{}).nvidiaHardware([]GPU{{Vendor: "nvidia"}}) {
		t.Error("a DRM card the nvidia driver holds was not seen")
	}
}

// Without NVIDIA hardware the PCI scan waits out the relook interval too: it
// runs at most once per interval, however often the reading refreshes.
func TestNvidiaLookupAsksAboutHardwareAtTheSlowPace(t *testing.T) {
	looks, scans := 0, 0
	l := &nvidiaLookup{look: func(context.Context) bool { looks++; return false }}
	hardware := func() bool { scans++; return false }
	l.available(hardware)
	age := func() {
		l.mu.Lock()
		l.checked = time.Now().Add(-nvidiaRelook - time.Second)
		l.mu.Unlock()
	}
	age()
	for range 20 {
		l.available(hardware)
	}
	if scans != 1 {
		t.Errorf("scanned %d times in one interval, want once", scans)
	}
	age()
	for range 20 {
		l.available(hardware)
	}
	if scans != 2 || looks != 1 {
		t.Errorf("scans = %d, looks = %d; want 2 scans over two intervals and the one lookup", scans, looks)
	}
}

// ParseFloat reads "nan", "inf" and "1e400" as numbers. None is a figure a
// card reported, and each, rounded or turned into bytes, would chart as an
// arbitrary huge one; a busy figure past 100% is not a share either.
func TestParseNvidiaGPUsRefusesFiguresThatAreNotReadings(t *testing.T) {
	out := "0, GPU-a, NVIDIA A10, 00000000:17:00.0, 140, nan, inf, NaN, 1e400, -Inf\n"
	gpus := parseNvidiaGPUs([]byte(out))
	if len(gpus) != 1 {
		t.Fatalf("got %d gpus, want the card with nothing measured", len(gpus))
	}
	g := gpus[0]
	if g.Utilization != nil || g.MemoryUsed != nil || g.MemoryTotal != nil || g.TempC != nil || g.PowerW != nil || g.PowerLimitW != nil {
		t.Errorf("figures that are not readings came back measured: %+v", g)
	}
	dir := t.TempDir()
	for name, value := range map[string]string{"busy": "NaN", "temp": "inf", "power": "1e400"} {
		write(t, filepath.Join(dir, name), value)
	}
	if v := sysPercent(filepath.Join(dir, "busy")); v != nil {
		t.Errorf("busy = %v", *v)
	}
	if v := sysScaled(filepath.Join(dir, "temp"), 1000); v != nil {
		t.Errorf("temp = %v", *v)
	}
	if v := sysScaled(filepath.Join(dir, "power"), 1e6); v != nil {
		t.Errorf("power = %v", *v)
	}
}

// nvidia-smi stuck in the kernel on a wedged driver cannot be killed, and the
// refresh waiting on it never lands. Once it is overdue the last figures are
// not served as current: the cards stay, unmeasured, and no caller waits.
func TestReaderGivesUpOnARefreshThatNeverLands(t *testing.T) {
	stuck := make(chan struct{})
	defer close(stuck)
	r := &gpuReader{wait: 50 * time.Millisecond, overdue: 150 * time.Millisecond, src: gpuSource{
		nvidiaSMI: func(context.Context, ...string) ([]byte, error) {
			<-stuck
			return nil, nil
		},
	}}
	busy := 64.0
	r.last = GPUReading{
		Devices:   []GPU{{ID: "GPU-a", Name: "NVIDIA A10", Vendor: "nvidia", Utilization: &busy}},
		Processes: []GPUProcess{{PID: 7, GPU: "GPU-a", MemoryUsed: mib}},
	}
	r.at, r.keep = time.Now().Add(-time.Minute), gpuFresh
	if got := r.read(context.Background()); got.Devices[0].Utilization == nil {
		t.Fatal("inside the overdue bound the previous reading should stand in")
	}
	time.Sleep(200 * time.Millisecond)
	start := time.Now()
	got := r.read(context.Background())
	if took := time.Since(start); took >= 50*time.Millisecond {
		t.Errorf("a caller waited %v on a refresh known to be stuck", took)
	}
	if len(got.Devices) != 1 || got.Devices[0].ID != "GPU-a" || got.Devices[0].Name != "NVIDIA A10" {
		t.Fatalf("got %+v, want the card still named", got.Devices)
	}
	if got.Devices[0].Utilization != nil || len(got.Processes) != 0 {
		t.Errorf("figures from before the wedge were served as current: %+v", got)
	}
}

// The lookup crosses into the host's namespaces from inside the refresh every
// reader shares, so it runs on a deadline of its own and a lookup that does
// not answer is a binary not found, not a refresh held up.
func TestNvidiaLookupHasADeadline(t *testing.T) {
	var deadline time.Time
	l := &nvidiaLookup{look: func(ctx context.Context) bool {
		deadline, _ = ctx.Deadline()
		<-ctx.Done()
		return false
	}}
	start := time.Now()
	if l.available(func() bool { return true }) {
		t.Fatal("a lookup that never answered found the binary")
	}
	if deadline.IsZero() || deadline.Sub(start) > nvidiaLookTimeout+time.Second {
		t.Fatalf("deadline = %v after the start, want at most %v", deadline.Sub(start), nvidiaLookTimeout)
	}
	if took := time.Since(start); took > nvidiaLookTimeout+time.Second {
		t.Errorf("the lookup held the caller %v", took)
	}
}

// While nvidia-smi fails, sysfs still lists the cards, by PCI address. Each
// keeps the UUID and name nvidia-smi gave it last, so its line does not split
// into a second card for as long as the driver is broken.
func TestNvidiaCardKeepsItsUUIDWhileNvidiaSMIFails(t *testing.T) {
	broken := false
	r := &gpuReader{wait: time.Second, src: gpuSource{sysRoot: sysAt("gpu-sys-nvidia"),
		nvidiaSMI: func(ctx context.Context, args ...string) ([]byte, error) {
			if broken {
				return nil, errors.New("exit status 9")
			}
			return smiFrom(t, "two.csv", "apps.csv", nil)(ctx, args...)
		}}}
	before := r.read(context.Background())
	broken = true
	r.mu.Lock()
	r.at = time.Now().Add(-time.Hour)
	r.mu.Unlock()
	after := r.read(context.Background())
	if len(before.Devices) != 2 || len(after.Devices) != 2 {
		t.Fatalf("before=%+v after=%+v", before.Devices, after.Devices)
	}
	ids := map[string]string{}
	for _, d := range before.Devices {
		ids[d.PCI] = d.ID
	}
	for _, d := range after.Devices {
		if d.Utilization != nil {
			t.Errorf("%s measured with the command failing", d.PCI)
		}
		if d.ID != ids[d.PCI] || !strings.HasPrefix(d.ID, "GPU-") || d.Name != "NVIDIA A10" {
			t.Errorf("card at %s came back as %q %q, want %q", d.PCI, d.ID, d.Name, ids[d.PCI])
		}
	}
}

// The identity kept for a slot is the card's that was in it: a card swapped
// into the slot while the dashboard runs, whose PCI ids differ, keeps its own
// address and name rather than taking the old card's UUID while nvidia-smi
// cannot name it.
func TestNvidiaCardSwappedIntoASlotKeepsItsOwnName(t *testing.T) {
	r := &gpuReader{}
	r.keepNvidiaIDs(GPUReading{Devices: []GPU{{ID: "GPU-a", Name: "NVIDIA A10", Vendor: "nvidia", PCI: "0000:17:00.0", model: "0x10de:0x2236"}}})
	failing := func(model, name string) GPU {
		reading := GPUReading{Devices: []GPU{{ID: "0000:17:00.0", Name: name, Vendor: "nvidia", PCI: "0000:17:00.0", model: model}}}
		r.keepNvidiaIDs(reading)
		return reading.Devices[0]
	}
	if got := failing("0x10de:0x2236", "GA102GL [A10]"); got.ID != "GPU-a" || got.Name != "NVIDIA A10" {
		t.Fatalf("the same card came back as %q %q", got.ID, got.Name)
	}
	if got := failing("0x10de:0x27b8", "AD104GL [L4]"); got.ID != "0000:17:00.0" || got.Name != "AD104GL [L4]" {
		t.Fatalf("another card in the slot came back as %q %q", got.ID, got.Name)
	}
}
