package dockerx

import (
	"math"

	"github.com/docker/docker/api/types/container"
)

// Lifting a limit in place.
//
// Docker's update has no word for "no limit" on memory or on a --cpus quota:
// zero means "leave it as it is", a memory figure under 6 MiB is refused, and
// so is a negative CPU count (checked against Engine 29, API 1.51 to 1.56). A
// limit is lifted instead by raising it past anything the machine has, which
// the kernel enforces exactly as it enforces none, and the figure is read
// back as no limit everywhere this package reports one.

// NoLimit, as a memory or CPU figure in a limits update, lifts that limit;
// zero leaves it as it is.
const NoLimit = -1

// liftedMemory and liftedSwap are what lifting a memory limit sets: 4 EiB of
// memory and as much again of memory and swap, so the container may swap as a
// container with no limit may. (Unlimited swap, -1, is refused beside such a
// figure by runc, which reads it as memory and swap smaller than memory.)
const (
	liftedMemory int64 = 1 << 62
	liftedSwap   int64 = math.MaxInt64 &^ 0xfff
)

// unlimitedMemory is where a memory figure stops being a limit. No server has
// a pebibyte of memory, so a figure past it was set to lift a limit, by this
// dashboard or by a `docker update` doing the same.
const unlimitedMemory int64 = 1 << 50

// defaultCPUPeriod is the CFS period Docker uses when none is set: 100 ms.
const defaultCPUPeriod int64 = 100_000

// memoryLimitOf is the container's memory limit in bytes, zero for none.
func memoryLimitOf(hc *container.HostConfig) int64 {
	if hc == nil || hc.Memory <= 0 || hc.Memory >= unlimitedMemory {
		return 0
	}
	return hc.Memory
}

// cpuLimitOf is the container's processor limit in cores, zero for none,
// whichever form it was set in: --cpus (NanoCPUs) or --cpu-quota with or
// without --cpu-period (CPUQuota of -1 is none). A --cpus of every core the
// machine has limits nothing, and is how such a limit is lifted, so it reads
// as none when the machine's count is known.
func cpuLimitOf(hc *container.HostConfig, hostCPUs int) float64 {
	if hc == nil {
		return 0
	}
	switch {
	case hc.NanoCPUs > 0:
		if hostCPUs > 0 && hc.NanoCPUs >= int64(hostCPUs)*1e9 {
			return 0
		}
		return float64(hc.NanoCPUs) / 1e9
	case hc.CPUQuota > 0:
		period := hc.CPUPeriod
		if period <= 0 {
			period = defaultCPUPeriod
		}
		return float64(hc.CPUQuota) / float64(period)
	}
	return 0
}

// quotaForm says the container's CPU limit is held as a quota and period
// rather than as --cpus. Docker refuses to change one form on a container that
// has the other, and a quota of -1 (lifted) still overrides a --cpus set
// beside it, so an update keeps to the form the container already has; one
// that has never had a limit takes --cpus, the form `docker update --cpus`
// and compose's `cpus:` speak.
func quotaForm(hc *container.HostConfig) bool {
	return hc != nil && hc.NanoCPUs <= 0 && (hc.CPUQuota != 0 || hc.CPUPeriod > 0)
}
