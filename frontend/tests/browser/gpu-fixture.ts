import type { Page } from "@playwright/test"
import { host, iso, json, now, processes, snapshot, windowOf } from "./host-fixture"

/**
 * A server with two NVIDIA A10s, for the Graphics section of /metrics.
 *
 * The figures are shaped as the backend gives them: nvidia-smi's MiB turned
 * into bytes, null for what the driver does not read. The first card is busy
 * with a training job and a model server; the second is idle with nothing on
 * it but a sliver of the same job.
 */
const GiB = 1024 ** 3
const MiB = 1024 ** 2

export const gpus = [
  {
    id: "GPU-3f4c2a8e-1b7d-4c0e-9a51-2d6f8e0b7c11",
    name: "NVIDIA A10",
    vendor: "nvidia",
    driver: "nvidia",
    pciAddress: "0000:17:00.0",
    utilizationPercent: 64,
    memoryUsed: 13_456 * MiB,
    memoryTotal: 23_028 * MiB,
    tempC: 61,
    powerW: 118.4,
    powerLimitW: 150,
  },
  {
    id: "GPU-9b0e7d55-6a2c-4f83-b1d4-7c3e5a9f0d22",
    name: "NVIDIA A10",
    vendor: "nvidia",
    driver: "nvidia",
    pciAddress: "0000:65:00.0",
    utilizationPercent: 3,
    memoryUsed: 256 * MiB,
    memoryTotal: 23_028 * MiB,
    tempC: 34,
    powerW: 21.7,
    powerLimitW: 150,
  },
]

export const gpuProcesses = [
  { pid: 2841, name: "python3", gpu: gpus[0].id, memoryUsed: 9_800 * MiB },
  { pid: 9910, name: "ollama", gpu: gpus[0].id, memoryUsed: 3_400 * MiB },
  { pid: 2841, name: "python3", gpu: gpus[1].id, memoryUsed: 256 * MiB },
]

export const gpuSnapshot = { ...snapshot, gpus, gpuProcesses }

/** The python3 process the GPU list links to, holding memory on both cards. */
export const gpuProcess = {
  ...processes[0],
  pid: 2841,
  name: "python3",
  cmdline: "python3 train.py --epochs 40",
  username: "ml",
  manager: "systemd",
  managerName: "train.service",
  gpuMemory: (9_800 + 256) * MiB,
  // Swapped too, so its Memory tile carries all three lines.
  swap: 412 * MiB,
  // Measured on the network too, so its page draws every reading it can.
  fdReady: true,
  ioReady: true,
  netReady: true,
  netRecvRate: 2048,
  netSendRate: 1024,
  netNamespace: "host",
}

function gpuHistory(from: number, to: number) {
  const step = 60_000
  const count = Math.floor((to - from) / step) + 1
  const card = (id: string, name: string, base: number, mem: number, temp: number) => ({
    id,
    name,
    points: Array.from({ length: count }, (_, i) => {
      const wave = Math.round(base + base * 0.4 * Math.sin(i / 6))
      return {
        ts: iso(from + i * step),
        samples: 4,
        utilization: wave,
        utilizationPeak: Math.min(100, wave + 12),
        memoryUsed: mem * GiB,
        memoryUsedPeak: (mem + 1) * GiB,
        memoryTotal: 23_028 * MiB,
        tempC: temp + (wave % 5),
        tempCPeak: temp + 6,
      }
    }),
  })
  return {
    from: iso(from),
    to: iso(to),
    stepSeconds: 60,
    sampleIntervalSeconds: 15,
    retentionSeconds: 604_800,
    earliest: iso(now - 86_400_000 * 6),
    gpus: [card(gpus[0].id, gpus[0].name, 55, 13, 58), card(gpus[1].id, gpus[1].name, 4, 0.25, 33)],
  }
}

/** Over `mockHost`: the live frame carries the two cards, and the record has a week of them. */
export async function mockGpuHost(page: Page) {
  await page.routeWebSocket("**/api/v1/system/stream**", (socket) => {
    socket.send(JSON.stringify({ type: "host", data: host }))
    socket.send(JSON.stringify({ type: "metrics", data: gpuSnapshot }))
  })
  await page.route("**/api/v1/system/metrics?*", (route) => json(route, gpuSnapshot))
  await page.route("**/api/v1/system/metrics", (route) => json(route, gpuSnapshot))
  await page.route("**/api/v1/system/metrics/gpus*", (route) => {
    const w = windowOf(new URL(route.request().url()))
    return json(route, gpuHistory(w.from, w.to))
  })
  await page.route("**/api/v1/processes/2841", (route) => json(route, gpuProcess))
  // The rest of the process page's reads: what it hangs from, and the table
  // its rail lists. Inspect is not answered, which the page reads as not yet.
  await page.route("**/api/v1/processes/2841/tree", (route) =>
    json(route, { ancestors: [], children: [] }),
  )
  await page.route("**/api/v1/processes/2841/inspect", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
  )
  await page.route("**/api/v1/processes/inventory*", (route) =>
    json(route, {
      processes: [gpuProcess],
      total: 1,
      available: 1,
      truncated: false,
      ratesReady: true,
      users: [],
      states: [],
      managers: [],
      groups: [],
    }),
  )
}
