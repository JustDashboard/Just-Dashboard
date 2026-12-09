package dockerx

import (
	"strings"
	"testing"
)

// Unlimited swap beside a memory limit (--memory-swap -1) is kept by a
// replacement, said by the run line and the compose file, and kept when a
// database's memory is changed; with no memory limit it is nothing.
func TestUnlimitedSwapIsCarried(t *testing.T) {
	e := &stateEngine{running: true, present: true}
	spec, err := e.client(t).SpecOf(t.Context(), "web")
	if err != nil {
		t.Fatal(err)
	}
	if spec.Limits.MemoryMB != 64 || spec.Limits.MemorySwapMB != NoLimit {
		t.Fatalf("read back %+v", spec.Limits)
	}
	_, hc, _, _, err := spec.toEngine()
	if err != nil || hc.Memory != 64<<20 || hc.MemorySwap != -1 {
		t.Fatalf("engine %d/%d, %v", hc.Memory, hc.MemorySwap, err)
	}
	if run := spec.RunCommand(); !strings.Contains(run, "--memory-swap -1") {
		t.Fatalf("run:\n%s", run)
	}
	if compose := spec.ComposeService("web"); !strings.Contains(compose, "    memswap_limit: -1\n") {
		t.Fatalf("compose:\n%s", compose)
	}
	raised := spec.Limits
	raised.SetMemory(128)
	if raised.MemoryMB != 128 || raised.MemorySwapMB != NoLimit {
		t.Fatalf("raised %+v", raised)
	}
	lifted := spec.Limits
	lifted.SetMemory(0)
	if lifted.MemorySwapMB != 0 {
		t.Fatalf("lifted %+v", lifted)
	}
	alone := ContainerSpec{Image: "app:2", Limits: ResourceLimits{MemorySwapMB: NoLimit}}
	_, hc, _, _, _ = alone.toEngine()
	if hc.MemorySwap != 0 || strings.Contains(alone.RunCommand(), "memory-swap") || strings.Contains(alone.ComposeService("web"), "memswap") {
		t.Fatalf("swap with no memory limit: %d", hc.MemorySwap)
	}
}
