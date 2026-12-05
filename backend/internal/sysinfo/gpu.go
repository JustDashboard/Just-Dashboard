package sysinfo

import (
	"bufio"
	"context"
	"errors"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v4/common"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// GPU is one graphics processor and what its driver could say about it.
//
// Every figure is a pointer because "not measured" and "zero" are different
// readings: an idle card is at 0%, a card whose driver will not say is not at
// anything, and a chart that drew the second as the first would show a broken
// driver as a quiet one. Most servers have no GPU at all, and then the
// snapshot carries no list and the page says nothing.
type GPU struct {
	// ID is the device's stable identity across reboots and re-enumeration:
	// the UUID NVIDIA gives each card, and the PCI address for everything
	// else. History is keyed by it.
	ID     string `json:"id"`
	Name   string `json:"name"`
	Vendor string `json:"vendor"`
	Driver string `json:"driver,omitempty"`
	PCI    string `json:"pciAddress,omitempty"`

	Utilization *float64 `json:"utilizationPercent"`
	MemoryUsed  *uint64  `json:"memoryUsed"`
	MemoryTotal *uint64  `json:"memoryTotal"`
	TempC       *float64 `json:"tempC"`
	PowerW      *float64 `json:"powerW"`
	PowerLimitW *float64 `json:"powerLimitW"`

	// model is the PCI vendor and device ids sysfs gives ("0x10de:0x2236"),
	// carried onto nvidia-smi's reading of the same card, so a card swapped
	// into a slot is not given the identity of the one before (keepNvidiaIDs).
	model string
}

// GPUProcess is a process holding memory on a GPU. Only NVIDIA's driver says
// this cheaply; AMD's answer is spread across every process's fdinfo, which
// would cost a walk of the whole process table each read.
type GPUProcess struct {
	PID int32 `json:"pid"`
	// Name is the process's command name from /proc, so a list of them can
	// be read without opening each one; empty if it exited since.
	Name       string `json:"name,omitempty"`
	GPU        string `json:"gpu"`
	MemoryUsed uint64 `json:"memoryUsed"`
}

// GPUReading is every GPU on the host and the processes on them.
type GPUReading struct {
	Devices   []GPU        `json:"devices"`
	Processes []GPUProcess `json:"processes"`
}

// unmeasured is the same cards with nothing measured on them and no
// processes: what can be said of them while no reading lands.
func (g GPUReading) unmeasured() GPUReading {
	if len(g.Devices) == 0 {
		return GPUReading{}
	}
	out := GPUReading{Devices: make([]GPU, len(g.Devices))}
	for i, d := range g.Devices {
		out.Devices[i] = GPU{ID: d.ID, Name: d.Name, Vendor: d.Vendor, Driver: d.Driver, PCI: d.PCI}
	}
	return out
}

// MemoryByPID sums each process's memory across every GPU it holds.
func (g GPUReading) MemoryByPID() map[int32]uint64 {
	if len(g.Processes) == 0 {
		return nil
	}
	out := make(map[int32]uint64, len(g.Processes))
	for _, p := range g.Processes {
		out[p.PID] += p.MemoryUsed
	}
	return out
}

// gpuDrivers are the drivers that make a card a GPU for this dashboard,
// decided by driver rather than by the fact that /sys/class/drm lists it.
//
// The list is an allowlist on purpose. Most of what a server shows under
// /sys/class/drm is not a processor anyone schedules work on: a KVM guest's
// virtio_gpu, bochs-drm, cirrus or qxl adapter, the simpledrm framebuffer the
// firmware left behind, VMware's vmwgfx, Hyper-V's hyperv_drm, and on bare
// metal the BMC's display chip (ast, mgag200). Counting any of those would put
// a Graphics section with nothing in it on nearly every server there is.
var gpuDrivers = map[string]string{
	"nvidia":  "nvidia",
	"nouveau": "nvidia",
	"amdgpu":  "amd",
	"radeon":  "amd",
	"i915":    "intel",
	"xe":      "intel",
}

// PCI vendor ids, for naming a card whose driver is not one the vendor ships.
var pciVendors = map[string]string{"0x10de": "nvidia", "0x1002": "amd", "0x8086": "intel"}

var vendorNames = map[string]string{"nvidia": "NVIDIA", "amd": "AMD", "intel": "Intel"}

// The fields asked of nvidia-smi, in the order parseNvidiaGPUs reads them.
// Memory comes in MiB and power in watts, with --format nounits.
const nvidiaGPUFields = "index,uuid,name,pci.bus_id,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit"

const nvidiaAppFields = "pid,used_memory,gpu_uuid"

// nvidiaTimeout bounds one nvidia-smi call. A wedged driver is the usual way
// nvidia-smi fails, and it fails by hanging, not by exiting.
const nvidiaTimeout = 5 * time.Second

// gpuFresh is how long one reading serves every reader. Each live socket has
// its own Collector and ticks every two seconds, and nvidia-smi takes a
// noticeable fraction of a second; one call per few seconds for the whole
// dashboard is the budget.
const gpuFresh = 5 * time.Second

// gpuRetry is how long a reading whose command failed is kept before trying
// again, so a hung driver costs one stuck command per half minute rather than
// one per tick.
const gpuRetry = 30 * time.Second

// gpuWait is how long a caller waits for a refresh it found stale before it
// takes the previous reading instead. sysfs answers in microseconds and a
// healthy nvidia-smi with the persistence daemon in well under this, so on a
// working host the caller gets the new reading; a wedged driver costs a live
// tick or a request this much and no more.
const gpuWait = 400 * time.Millisecond

// gpuRefreshTimeout bounds a whole refresh: two nvidia-smi calls at
// nvidiaTimeout each, and the sysfs reads around them.
const gpuRefreshTimeout = 2*nvidiaTimeout + 5*time.Second

// gpuOverdue is how long a refresh may run before its reading is given up on.
// The deadline above stops a command that can be killed; one stuck in the
// kernel on a wedged driver cannot be, and Wait does not return until it
// does, so the refresh never lands. Past this, the previous reading is not
// "a few seconds old" any more and its figures are not served as current.
// The margin is exec's WaitDelay after a kill.
const gpuOverdue = gpuRefreshTimeout + 5*time.Second

// nvidiaRelook is how often the binary is looked for again on a host where it
// was missing but an NVIDIA card is plugged in: the driver installed after the
// dashboard started is found within this, without a restart.
const nvidiaRelook = 3 * time.Minute

const mib = 1 << 20

// gpuSource is how a reading is made, so the tests can give the reader a
// sysfs tree and a captured nvidia-smi without a GPU.
type gpuSource struct {
	// sysRoot is /sys as this process sees it.
	sysRoot func() string
	// nvidiaFound says whether nvidia-smi can be run. hardware reports
	// whether the host has an NVIDIA display device, which is what decides
	// whether a missing binary is worth looking for again. Nil means it can.
	nvidiaFound func(hardware func() bool) bool
	// nvidiaSMI runs nvidia-smi with the given arguments, or reports that
	// there is none.
	nvidiaSMI func(ctx context.Context, args ...string) ([]byte, error)
	// pciNames names a PCI device from pci.ids, or returns "".
	pciNames func(vendor, device string) string
	// procName is a PID's command name, or "".
	procName func(ctx context.Context, pid int32) string
}

// errNoNvidiaSMI is the host without the binary, which is not a failure.
var errNoNvidiaSMI = errors.New("nvidia-smi not installed")

// gpuReader shares one reading between every caller.
type gpuReader struct {
	src gpuSource
	// wait is gpuWait and overdue gpuOverdue; the tests shorten them.
	wait    time.Duration
	overdue time.Duration

	mu   sync.Mutex
	last GPUReading
	at   time.Time
	keep time.Duration
	// inflight is closed when the refresh under way finishes; nil when none
	// is running, so there is never more than one. started is when it began.
	inflight chan struct{}
	started  time.Time
	// nvidiaIDs is each NVIDIA card's identity as nvidia-smi last gave it,
	// by PCI address (keepNvidiaIDs). One entry per card the host has had.
	nvidiaIDs map[string]nvidiaID
}

type nvidiaID struct{ id, name, model string }

// keepNvidiaIDs gives an NVIDIA card sysfs listed alone (nvidia-smi failed,
// or did not print it) the UUID and name nvidia-smi gave it last, so its line
// on the live page and its key in the record stay the card's rather than
// turning into its PCI address for as long as the driver is broken. A card
// nvidia-smi has never named keeps its address, and so does one whose PCI ids
// differ from those the address had then: another card in the same slot.
// Called under mu.
func (r *gpuReader) keepNvidiaIDs(reading GPUReading) {
	for i := range reading.Devices {
		d := &reading.Devices[i]
		if d.Vendor != "nvidia" || d.PCI == "" {
			continue
		}
		if d.ID != d.PCI {
			if r.nvidiaIDs == nil {
				r.nvidiaIDs = map[string]nvidiaID{}
			}
			r.nvidiaIDs[d.PCI] = nvidiaID{id: d.ID, name: d.Name, model: d.model}
			continue
		}
		if known, ok := r.nvidiaIDs[d.PCI]; ok && known.model == d.model {
			d.ID, d.Name = known.id, known.name
		}
	}
}

// hostGPUs is the reader every Collector and handler shares.
var hostGPUs = &gpuReader{wait: gpuWait, src: gpuSource{
	sysRoot: hostSysRoot, nvidiaFound: hostNvidia.available, nvidiaSMI: runNvidiaSMI,
	pciNames: hostPCIName, procName: hostProcName,
}}

// hostProcName reads /proc/<pid>/comm in the host's /proc, the one the
// process table reads, so a PID here names the process the table shows.
func hostProcName(ctx context.Context, pid int32) string {
	return readTrim(hostProcPath(ctx, strconv.Itoa(int(pid)), "comm"))
}

// ReadGPUs is the host's GPUs, from a reading at most a few seconds old.
func ReadGPUs(ctx context.Context) GPUReading { return hostGPUs.read(ctx) }

// read serves the cached reading while it is fresh. When it is stale it
// starts one refresh, unless one is already running, and waits for it at most
// the reader's wait before handing back the previous reading.
//
// The refresh runs on its own goroutine under its own deadline, never on the
// caller's: a driver that hangs nvidia-smi for its whole timeout costs the
// process list, a live tick or the recorder's sample the short wait and no
// more, and a socket that closes mid-read does not cancel a reading every
// other caller is about to share. A cancelled caller says nothing about the
// host: it takes what was there, and the refresh it started still lands.
func (r *gpuReader) read(ctx context.Context) GPUReading {
	r.mu.Lock()
	if !r.at.IsZero() && time.Since(r.at) < r.keep {
		out := r.last
		r.mu.Unlock()
		return out
	}
	done := r.inflight
	if done == nil {
		done = make(chan struct{})
		r.inflight, r.started = done, time.Now()
		go r.refresh(done)
	}
	overdue := r.overdue
	if overdue <= 0 {
		overdue = gpuOverdue
	}
	if time.Since(r.started) > overdue {
		// The refresh is stuck where no deadline reaches it. The cards are
		// still there; what they measured when it started is not now, and
		// waiting for it again on every call would cost each one the wait.
		out := r.last.unmeasured()
		r.mu.Unlock()
		return out
	}
	r.mu.Unlock()

	wait := r.wait
	if wait <= 0 {
		wait = gpuWait
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
	case <-ctx.Done():
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.last
}

// refresh makes one reading and stores it for every caller.
func (r *gpuReader) refresh(done chan struct{}) {
	ctx, cancel := context.WithTimeout(context.Background(), gpuRefreshTimeout)
	defer cancel()
	reading, failed := r.src.read(ctx)

	r.mu.Lock()
	r.keepNvidiaIDs(reading)
	r.last, r.at, r.keep = reading, time.Now(), gpuFresh
	if failed {
		r.keep = gpuRetry
	}
	r.inflight = nil
	r.mu.Unlock()
	close(done)
}

// read makes one reading: the cards sysfs lists, with nvidia-smi's figures
// laid over the NVIDIA ones. failed reports that nvidia-smi was there and did
// not answer, so the reading is kept for longer before it is tried again.
func (s gpuSource) read(ctx context.Context) (GPUReading, bool) {
	cards := s.sysfsGPUs()
	var reading GPUReading
	failed := false

	nvidia, procs, err := s.nvidiaReading(ctx, cards)
	if err != nil && !errors.Is(err, errNoNvidiaSMI) {
		failed = true
	}
	models := make(map[string]string, len(cards))
	for _, c := range cards {
		models[c.PCI] = c.model
	}
	byPCI := map[string]bool{}
	for _, g := range nvidia {
		if g.PCI != "" {
			byPCI[g.PCI] = true
			g.model = models[g.PCI]
		}
		reading.Devices = append(reading.Devices, g)
	}
	for _, c := range cards {
		// nvidia-smi's own reading of a card replaces sysfs's, which for an
		// NVIDIA card has nothing in it but the name.
		if byPCI[c.PCI] {
			continue
		}
		reading.Devices = append(reading.Devices, c)
	}
	reading.Processes = procs
	return reading, failed
}

// nvidiaReading asks nvidia-smi for every card and for the processes on them.
// A process list that fails costs the processes and not the cards.
func (s gpuSource) nvidiaReading(ctx context.Context, cards []GPU) ([]GPU, []GPUProcess, error) {
	if s.nvidiaSMI == nil {
		return nil, nil, errNoNvidiaSMI
	}
	if s.nvidiaFound != nil && !s.nvidiaFound(func() bool { return s.nvidiaHardware(cards) }) {
		return nil, nil, errNoNvidiaSMI
	}
	out, err := s.nvidiaSMI(ctx, "--query-gpu="+nvidiaGPUFields, "--format=csv,noheader,nounits")
	// A driver that has lost one card prints the others and exits non-zero;
	// the cards it did print are still readings, and the lost one keeps
	// sysfs's name with nothing measured.
	gpus := parseNvidiaGPUs(out)
	if err != nil || len(gpus) == 0 {
		return gpus, nil, err
	}
	apps, err := s.nvidiaSMI(ctx, "--query-compute-apps="+nvidiaAppFields, "--format=csv,noheader,nounits")
	if err != nil {
		return gpus, nil, nil
	}
	procs := parseNvidiaApps(apps)
	if s.procName != nil {
		for i := range procs {
			procs[i].Name = s.procName(ctx, procs[i].PID)
		}
	}
	return gpus, procs, nil
}

// parseNvidiaGPUs reads nvidia-smi's CSV, one card per line:
//
//	0, GPU-5f1e…, NVIDIA A10, 00000000:17:00.0, 37, 4096, 23028, 45, 61.62, 150.00
//
// A field the card or driver cannot give reads "[N/A]" or "[Not Supported]",
// and becomes a figure not measured rather than a zero. A line that does not
// have every field is not a card.
func parseNvidiaGPUs(out []byte) []GPU {
	var gpus []GPU
	for _, line := range strings.Split(string(out), "\n") {
		f := splitNvidiaCSV(line)
		if len(f) != 10 {
			continue
		}
		g := GPU{
			ID:     f[1],
			Name:   f[2],
			Vendor: "nvidia",
			Driver: "nvidia",
			PCI:    normalisePCI(f[3]),
		}
		if !measuredField(g.ID) {
			g.ID = g.PCI
		}
		if !measuredField(g.Name) {
			g.Name = "NVIDIA GPU"
		}
		if g.ID == "" {
			g.ID = "nvidia:" + f[0]
		}
		g.Utilization = percentField(f[4])
		g.MemoryUsed = mibField(f[5])
		g.MemoryTotal = mibField(f[6])
		g.TempC = floatField(f[7])
		g.PowerW = floatField(f[8])
		g.PowerLimitW = floatField(f[9])
		gpus = append(gpus, g)
	}
	return gpus
}

// parseNvidiaApps reads --query-compute-apps: "pid, used_memory, gpu_uuid".
// A process whose memory the driver will not give is left out: the list is
// ranked by that figure, and a row without it would have nowhere to go.
func parseNvidiaApps(out []byte) []GPUProcess {
	var procs []GPUProcess
	for _, line := range strings.Split(string(out), "\n") {
		f := splitNvidiaCSV(line)
		if len(f) != 3 {
			continue
		}
		pid, err := strconv.ParseInt(f[0], 10, 32)
		if err != nil || pid <= 0 {
			continue
		}
		mem := mibField(f[1])
		if mem == nil {
			continue
		}
		procs = append(procs, GPUProcess{PID: int32(pid), GPU: f[2], MemoryUsed: *mem})
	}
	sort.SliceStable(procs, func(i, j int) bool { return procs[i].MemoryUsed > procs[j].MemoryUsed })
	return procs
}

// splitNvidiaCSV splits one line on nvidia-smi's ", " separator. Names never
// carry a comma, so a quoted-field parser would only be a slower way to the
// same fields.
func splitNvidiaCSV(line string) []string {
	line = strings.TrimSpace(line)
	if line == "" {
		return nil
	}
	parts := strings.Split(line, ",")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}
	return parts
}

// measuredField is false for nvidia-smi's ways of saying it could not read a
// field: "[N/A]", "N/A", "[Not Supported]", "[Unknown Error]" and the like.
func measuredField(v string) bool {
	if v == "" || strings.HasPrefix(v, "[") {
		return false
	}
	return !strings.EqualFold(v, "N/A")
}

// readingFloat parses a figure a driver or tool printed, or reports that it
// is not one. ParseFloat takes "NaN", "Inf" and "1e400" as numbers; none is a
// reading, and converted to an integer for rounding or bytes each turns into
// an arbitrary huge figure on the chart. maxReading is far past anything a
// card reports in watts, degrees, percent or MiB, and keeps round1's int64
// and mibField's uint64 in range.
func readingFloat(v string) (float64, bool) {
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || math.IsNaN(f) || f < 0 || f > maxReading {
		return 0, false
	}
	return f, true
}

const maxReading = 1e12

func floatField(v string) *float64 {
	if !measuredField(v) {
		return nil
	}
	f, ok := readingFloat(v)
	if !ok {
		return nil
	}
	f = round1(f)
	return &f
}

// percentField is a share: a busy figure past 100% is not one, as sysPercent
// holds for the figure AMD's sysfs gives.
func percentField(v string) *float64 {
	f := floatField(v)
	if f == nil || *f > 100 {
		return nil
	}
	return f
}

func mibField(v string) *uint64 {
	if !measuredField(v) {
		return nil
	}
	f, ok := readingFloat(v)
	if !ok {
		return nil
	}
	b := uint64(f * mib)
	return &b
}

// normalisePCI turns nvidia-smi's "00000000:17:00.0" into sysfs's
// "0000:17:00.0", so one card is the same address from both.
func normalisePCI(addr string) string {
	if !measuredField(addr) {
		return ""
	}
	addr = strings.ToLower(addr)
	domain, rest, ok := strings.Cut(addr, ":")
	if !ok {
		return addr
	}
	if len(domain) > 4 {
		domain = domain[len(domain)-4:]
	}
	return domain + ":" + rest
}

var drmCard = regexp.MustCompile(`^card[0-9]+$`)

// sysfsGPUs lists the cards under /sys/class/drm whose driver makes them a GPU
// (gpuDrivers), with the figures AMD's driver publishes and the temperature
// and power any card's hwmon gives.
func (s gpuSource) sysfsGPUs() []GPU {
	if s.sysRoot == nil {
		return nil
	}
	root := s.sysRoot()
	entries, err := os.ReadDir(filepath.Join(root, "class", "drm"))
	if err != nil {
		return nil
	}
	var out []GPU
	seen := map[string]bool{}
	for _, e := range entries {
		// card0-DP-1 and the like are a card's connectors, not cards.
		if !drmCard.MatchString(e.Name()) {
			continue
		}
		dev := filepath.Join(root, "class", "drm", e.Name(), "device")
		driver := linkBase(filepath.Join(dev, "driver"))
		vendor, ok := gpuDrivers[driver]
		if !ok {
			continue
		}
		pci := linkBase(dev)
		if pci == "" || seen[pci] {
			continue
		}
		seen[pci] = true
		g := GPU{ID: pci, PCI: pci, Vendor: vendor, Driver: driver}
		g.model = readTrim(filepath.Join(dev, "vendor")) + ":" + readTrim(filepath.Join(dev, "device"))
		if v := pciVendors[readTrim(filepath.Join(dev, "vendor"))]; v != "" {
			g.Vendor = v
		}
		g.Name = s.cardName(dev, g.Vendor)
		if vendor == "amd" {
			g.Utilization = sysPercent(filepath.Join(dev, "gpu_busy_percent"))
			g.MemoryUsed = sysUint(filepath.Join(dev, "mem_info_vram_used"))
			g.MemoryTotal = sysUint(filepath.Join(dev, "mem_info_vram_total"))
		}
		g.TempC, g.PowerW, g.PowerLimitW = hwmonReadings(dev)
		out = append(out, g)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].PCI < out[j].PCI })
	return out
}

// cardName is the product's name where the driver gives one, then pci.ids,
// then the vendor and the device id: something a person can match to the box.
func (s gpuSource) cardName(dev, vendor string) string {
	if name := readTrim(filepath.Join(dev, "product_name")); name != "" {
		return name
	}
	vid := strings.TrimPrefix(readTrim(filepath.Join(dev, "vendor")), "0x")
	did := strings.TrimPrefix(readTrim(filepath.Join(dev, "device")), "0x")
	if s.pciNames != nil && vid != "" && did != "" {
		if name := s.pciNames(vid, did); name != "" {
			return name
		}
	}
	label := vendorNames[vendor]
	if label == "" {
		label = "Graphics"
	}
	if did != "" {
		return label + " GPU " + vid + ":" + did
	}
	return label + " GPU"
}

// hwmonReadings is temperature and power from the device's hwmon, in the
// kernel's units: millidegrees and microwatts. power1_average is AMD's mean,
// power1_input the instant other drivers give; either is the draw.
func hwmonReadings(dev string) (temp, power, limit *float64) {
	mons, _ := filepath.Glob(filepath.Join(dev, "hwmon", "hwmon*"))
	sort.Strings(mons)
	for _, h := range mons {
		if temp == nil {
			temp = sysScaled(filepath.Join(h, "temp1_input"), 1000)
		}
		if power == nil {
			power = sysScaled(filepath.Join(h, "power1_average"), 1e6)
		}
		if power == nil {
			power = sysScaled(filepath.Join(h, "power1_input"), 1e6)
		}
		if limit == nil {
			limit = sysScaled(filepath.Join(h, "power1_cap"), 1e6)
		}
	}
	// A sensor at zero is one the driver could not read, as in ReadSensors.
	if temp != nil && *temp <= 0 {
		temp = nil
	}
	if limit != nil && *limit <= 0 {
		limit = nil
	}
	return temp, power, limit
}

func linkBase(path string) string {
	target, err := os.Readlink(path)
	if err != nil {
		return ""
	}
	return filepath.Base(target)
}

func readTrim(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

func sysUint(path string) *uint64 {
	v, err := strconv.ParseUint(readTrim(path), 10, 64)
	if err != nil {
		return nil
	}
	return &v
}

func sysPercent(path string) *float64 {
	v, ok := readingFloat(readTrim(path))
	if !ok || v > 100 {
		return nil
	}
	v = round1(v)
	return &v
}

func sysScaled(path string, div float64) *float64 {
	// The raw value is in milli- or micro-units, so it may be div times the
	// largest reading; past that it is not one either.
	raw, err := strconv.ParseFloat(readTrim(path), 64)
	if err != nil || math.IsNaN(raw) || raw < 0 || raw/div > maxReading {
		return nil
	}
	v := round1(raw / div)
	return &v
}

// hostSysRoot is gopsutil's rule for where /sys is, as hostProcPath is for
// /proc. sysfs is not namespaced for devices, so the container's /sys lists
// the host's cards.
func hostSysRoot() string {
	if set := os.Getenv(string(common.HostSysEnvKey)); set != "" {
		return set
	}
	return "/sys"
}

// nvidiaLookup remembers whether nvidia-smi is installed.
//
// A binary once found stays found. One not found is looked for once, and
// again every nvidiaRelook only while the host has an NVIDIA display device:
// that is the server whose driver is installed after the dashboard started,
// and it gets its figures without a restart. A host with no NVIDIA card looks
// once in its life, since the lookup crosses into the host's namespaces and
// there is nothing to find.
type nvidiaLookup struct {
	// look is given a context that ends at nvidiaLookTimeout.
	look func(ctx context.Context) bool

	mu      sync.Mutex
	found   bool
	checked time.Time
}

var hostNvidia = &nvidiaLookup{look: func(ctx context.Context) bool {
	return hostexec.AvailableContext(ctx, "nvidia-smi")
}}

// nvidiaLookTimeout bounds one lookup. It crosses into the host's namespaces
// from inside a refresh every reader shares; `command -v` answers in
// milliseconds, and a host that does not has nothing it is worth waiting on.
const nvidiaLookTimeout = 2 * time.Second

func (l *nvidiaLookup) available(hardware func() bool) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.found {
		return true
	}
	if !l.checked.IsZero() {
		if time.Since(l.checked) < nvidiaRelook {
			return false
		}
		// The hardware question waits out the same interval as the lookup:
		// a host without an NVIDIA card scans its PCI devices once every
		// nvidiaRelook at most, rather than on every refresh, and never
		// looks for the binary again.
		l.checked = time.Now()
		if !hardware() {
			return false
		}
	}
	l.checked = time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), nvidiaLookTimeout)
	defer cancel()
	l.found = l.look(ctx)
	return l.found
}

// nvidiaHardware reports an NVIDIA display device: a DRM card the nvidia
// driver holds, or any PCI device of NVIDIA's (vendor 0x10de) in the display
// class (0x03xxxx), which is how a headless card with no DRM node, or one
// whose driver is not installed yet, shows.
func (s gpuSource) nvidiaHardware(cards []GPU) bool {
	for _, c := range cards {
		if c.Vendor == "nvidia" {
			return true
		}
	}
	if s.sysRoot == nil {
		return false
	}
	devices := filepath.Join(s.sysRoot(), "bus", "pci", "devices")
	entries, err := os.ReadDir(devices)
	if err != nil {
		return false
	}
	for _, e := range entries {
		dev := filepath.Join(devices, e.Name())
		if readTrim(filepath.Join(dev, "vendor")) == "0x10de" &&
			strings.HasPrefix(readTrim(filepath.Join(dev, "class")), "0x03") {
			return true
		}
	}
	return false
}

// runNvidiaSMI runs nvidia-smi locally or on the host, with an explicit argv
// and a timeout. Whether it is there at all is nvidiaLookup's question.
func runNvidiaSMI(ctx context.Context, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, nvidiaTimeout)
	defer cancel()
	return hostexec.Command(ctx, "nvidia-smi", args...).Output()
}

var (
	pciNamesMu sync.Mutex
	pciNamed   = map[string]string{}
)

// hostPCIName finds a device's name in the host's pci.ids, once per device:
// a card does not change its name, and the file is a megabyte.
func hostPCIName(vendor, device string) string {
	key := vendor + ":" + device
	pciNamesMu.Lock()
	defer pciNamesMu.Unlock()
	if name, ok := pciNamed[key]; ok {
		return name
	}
	name := ""
	for _, p := range []string{"/usr/share/misc/pci.ids", "/usr/share/hwdata/pci.ids", "/usr/share/pci.ids"} {
		if name = pciIDsName(hostexec.HostPath(p), vendor, device); name != "" {
			break
		}
	}
	pciNamed[key] = name
	return name
}

// pciIDsName reads pci.ids: a vendor line "1002  Advanced Micro Devices…",
// then its devices indented by one tab, "\t73bf  Navi 21 [Radeon RX 6800…]".
func pciIDsName(path, vendor, device string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	vendor, device = strings.ToLower(vendor), strings.ToLower(device)
	inVendor := false
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		if line == "" || line[0] == '#' {
			continue
		}
		if line[0] != '\t' {
			if inVendor {
				return ""
			}
			inVendor = strings.HasPrefix(strings.ToLower(line), vendor+"  ")
			continue
		}
		if !inVendor || strings.HasPrefix(line, "\t\t") {
			continue
		}
		id, name, ok := strings.Cut(strings.TrimPrefix(line, "\t"), "  ")
		if ok && strings.ToLower(id) == device {
			return strings.TrimSpace(name)
		}
	}
	return ""
}
