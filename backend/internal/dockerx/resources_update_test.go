package dockerx

import (
	"encoding/json"
	"fmt"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/client"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMemoryUpdatePreservesSwapHeadroom(t *testing.T) {
	for _, tc := range []struct {
		name                             string
		oldMemory, oldSwap, expectedSwap int64
		explicit                         int64
	}{{"unset", 0, 0, 128 << 20, 0}, {"unlimited", 0, -1, -1, 0}, {"no swap", 128 << 20, 128 << 20, 64 << 20, 0}, {"headroom", 128 << 20, 384 << 20, 320 << 20, 0}, {"explicit", 0, 0, 192 << 20, 192}} {
		t.Run(tc.name, func(t *testing.T) {
			updated := false
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				path := strings.TrimPrefix(r.URL.Path, "/v1.47")
				if path == "/containers/web/json" && r.Method == http.MethodGet {
					json.NewEncoder(w).Encode(map[string]any{"HostConfig": map[string]any{"Memory": tc.oldMemory, "MemorySwap": tc.oldSwap}})
					return
				}
				if path == "/containers/web/update" && r.Method == http.MethodPost {
					var update container.UpdateConfig
					if err := json.NewDecoder(r.Body).Decode(&update); err != nil {
						t.Error(err)
					}
					if update.Memory != 64<<20 || update.MemorySwap != tc.expectedSwap {
						t.Errorf("limits=%d/%d expected 64MiB/%d", update.Memory, update.MemorySwap, tc.expectedSwap)
					}
					updated = true
					fmt.Fprint(w, `{"Warnings":[]}`)
					return
				}
				t.Errorf("unexpected %s %s", r.Method, path)
				w.WriteHeader(500)
			}))
			defer server.Close()
			api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
			if err != nil {
				t.Fatal(err)
			}
			defer api.Close()
			c := &Client{cli: api}
			if _, err := c.UpdateResources(t.Context(), "web", ResourceLimits{MemoryMB: 64, MemorySwapMB: tc.explicit}); err != nil || !updated {
				t.Fatalf("update=%v %v", updated, err)
			}
		})
	}
}

func TestResourceUpdateRejectsOverflowAndEmptyRequests(t *testing.T) {
	c := &Client{}
	for _, limits := range []ResourceLimits{{}, {MemoryMB: 1}, {MemoryMB: -2}, {CPUs: -0.5}, {CPUs: -2}, {MemoryMB: NoLimit, MemorySwapMB: 128}, {MemoryMB: 1 << 62}, {MemorySwapMB: 1 << 62}, {PidsLimit: -1}} {
		if _, err := c.UpdateResources(t.Context(), "web", limits); err == nil {
			t.Fatalf("invalid limits accepted: %+v", limits)
		}
	}
}

// fakeUpdateEngine answers one container's inspect with hostConfig, the
// machine's processor count, and records the update it is sent.
func fakeUpdateEngine(t *testing.T, hostConfig map[string]any, ncpu int) (*Client, *container.UpdateConfig) {
	t.Helper()
	sent := &container.UpdateConfig{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		switch {
		case path == "/containers/web/json" && r.Method == http.MethodGet:
			json.NewEncoder(w).Encode(map[string]any{"HostConfig": hostConfig})
		case path == "/info" && ncpu > 0:
			json.NewEncoder(w).Encode(map[string]any{"NCPU": ncpu, "MemTotal": 8 << 30})
		case path == "/containers/web/update" && r.Method == http.MethodPost:
			if err := json.NewDecoder(r.Body).Decode(sent); err != nil {
				t.Error(err)
			}
			fmt.Fprint(w, `{"Warnings":[]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"message":"not found"}`)
		}
	}))
	t.Cleanup(server.Close)
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { api.Close() })
	return &Client{cli: api}, sent
}

// A limit is lifted in place by raising it past the machine, since Docker's
// update reads zero as "unchanged" and refuses anything that says "none";
// and a CPU limit keeps the form the container holds it in, since Docker
// refuses --cpus beside a quota and the reverse (verified on Engine 29).
func TestResourceUpdateLiftsLimitsAndKeepsTheCPUForm(t *testing.T) {
	cases := []struct {
		name   string
		host   map[string]any
		ncpu   int
		limits ResourceLimits
		check  func(container.Resources) bool
	}{
		{"lift memory", map[string]any{"Memory": 64 << 20, "MemorySwap": 128 << 20}, 0, ResourceLimits{MemoryMB: NoLimit},
			func(r container.Resources) bool { return r.Memory == liftedMemory && r.MemorySwap == liftedSwap }},
		{"lift absent memory", map[string]any{}, 0, ResourceLimits{MemoryMB: NoLimit},
			func(r container.Resources) bool { return r.Memory == 0 && r.MemorySwap == 0 }},
		{"limit after a lift", map[string]any{"Memory": liftedMemory, "MemorySwap": liftedSwap}, 0, ResourceLimits{MemoryMB: 64},
			func(r container.Resources) bool { return r.Memory == 64<<20 && r.MemorySwap == 128<<20 }},
		{"lift --cpus", map[string]any{"NanoCpus": 1_500_000_000}, 12, ResourceLimits{CPUs: NoLimit},
			func(r container.Resources) bool { return r.NanoCPUs == 12e9 && r.CPUQuota == 0 }},
		{"lift a quota", map[string]any{"CpuQuota": 50_000, "CpuPeriod": 100_000}, 12, ResourceLimits{CPUs: NoLimit},
			func(r container.Resources) bool { return r.CPUQuota == -1 && r.NanoCPUs == 0 }},
		{"lift nothing", map[string]any{}, 12, ResourceLimits{CPUs: NoLimit},
			func(r container.Resources) bool { return r.CPUQuota == 0 && r.NanoCPUs == 0 }},
		{"quota with its period", map[string]any{"CpuQuota": 25_000, "CpuPeriod": 50_000}, 12, ResourceLimits{CPUs: 1.5},
			func(r container.Resources) bool { return r.CPUQuota == 75_000 && r.CPUPeriod == 0 && r.NanoCPUs == 0 }},
		{"quota on the default period", map[string]any{"CpuQuota": 50_000}, 12, ResourceLimits{CPUs: 1.5},
			func(r container.Resources) bool {
				return r.CPUQuota == 150_000 && r.CPUPeriod == 100_000 && r.NanoCPUs == 0
			}},
		{"quota after a lift", map[string]any{"CpuQuota": -1, "CpuPeriod": 100_000}, 12, ResourceLimits{CPUs: 2},
			func(r container.Resources) bool { return r.CPUQuota == 200_000 && r.NanoCPUs == 0 }},
		{"--cpus kept", map[string]any{"NanoCpus": 1_000_000_000}, 12, ResourceLimits{CPUs: 1.5},
			func(r container.Resources) bool { return r.NanoCPUs == 1_500_000_000 && r.CPUQuota == 0 }},
		{"never limited", map[string]any{}, 12, ResourceLimits{CPUs: 0.5},
			func(r container.Resources) bool { return r.NanoCPUs == 500_000_000 && r.CPUQuota == 0 }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, sent := fakeUpdateEngine(t, tc.host, tc.ncpu)
			if _, err := c.UpdateResources(t.Context(), "web", tc.limits); err != nil {
				t.Fatal(err)
			}
			if !tc.check(sent.Resources) {
				t.Fatalf("sent %+v", sent.Resources)
			}
		})
	}

	// Lifting --cpus needs the machine's count; without it nothing is sent.
	c, sent := fakeUpdateEngine(t, map[string]any{"NanoCpus": 1_500_000_000}, 0)
	if _, err := c.UpdateResources(t.Context(), "web", ResourceLimits{CPUs: NoLimit}); err == nil || sent.NanoCPUs != 0 {
		t.Fatalf("lifted --cpus without the machine's count: err=%v sent=%+v", err, sent.Resources)
	}
}

// A lifted limit, or a --cpus of every core, reads back as none.
func TestLimitsReadALiftedLimitAsNone(t *testing.T) {
	cases := []struct {
		hc     container.HostConfig
		memory int64
		cpus   float64
	}{
		{container.HostConfig{Resources: container.Resources{Memory: 64 << 20, NanoCPUs: 1_500_000_000}}, 64 << 20, 1.5},
		{container.HostConfig{Resources: container.Resources{Memory: liftedMemory, NanoCPUs: 12e9}}, 0, 0},
		{container.HostConfig{Resources: container.Resources{Memory: 9223372036854771712, CPUQuota: 50_000}}, 0, 0.5},
		{container.HostConfig{Resources: container.Resources{CPUQuota: 25_000, CPUPeriod: 50_000}}, 0, 0.5},
		{container.HostConfig{Resources: container.Resources{CPUQuota: -1, CPUPeriod: 100_000}}, 0, 0},
	}
	for i, tc := range cases {
		if got := memoryLimitOf(&tc.hc); got != tc.memory {
			t.Errorf("%d: memory %d, want %d", i, got, tc.memory)
		}
		if got := cpuLimitOf(&tc.hc, 12); got != tc.cpus {
			t.Errorf("%d: cpus %v, want %v", i, got, tc.cpus)
		}
	}
	// The machine's count unknown, a --cpus is read as it stands.
	if got := cpuLimitOf(&container.HostConfig{Resources: container.Resources{NanoCPUs: 12e9}}, 0); got != 12 {
		t.Errorf("unknown machine: cpus %v", got)
	}
}

// A spec read back carries a swap limit somebody chose; a replacement that
// changes the memory beside it keeps the swap fitting it, as `docker update`
// does: lifted with the memory (Docker refuses swap with no memory limit),
// moved by the same amount otherwise.
func TestSettingASpecsMemoryKeepsItsSwapFitting(t *testing.T) {
	for _, c := range []struct {
		name         string
		before       ResourceLimits
		mb           int64
		memory, swap int64
	}{
		{"lifted, swap off", ResourceLimits{MemoryMB: 1024, MemorySwapMB: 1024}, 0, 0, 0},
		{"lifted, swap chosen", ResourceLimits{MemoryMB: 1024, MemorySwapMB: 3072}, 0, 0, 0},
		{"raised past the old swap", ResourceLimits{MemoryMB: 1024, MemorySwapMB: 1024}, 2048, 2048, 2048},
		{"raised, headroom kept", ResourceLimits{MemoryMB: 1024, MemorySwapMB: 1536}, 2048, 2048, 2560},
		{"lowered, headroom kept", ResourceLimits{MemoryMB: 1024, MemorySwapMB: 1536}, 256, 256, 768},
		{"swap left to Docker", ResourceLimits{MemoryMB: 1024}, 2048, 2048, 0},
		{"a first limit", ResourceLimits{}, 512, 512, 0},
	} {
		l := c.before
		l.SetMemory(c.mb)
		if l.MemoryMB != c.memory || l.MemorySwapMB != c.swap {
			t.Errorf("%s: memory %d swap %d, want %d and %d", c.name, l.MemoryMB, l.MemorySwapMB, c.memory, c.swap)
		}
	}
}
