import { expect, test } from "bun:test"
import { hostResourceValues } from "./host-resource-values"

const idle = {
  cpu: { totalPercent: 0, cores: 4, loadAvg1: 0, loadAvg5: 0 },
  memory: { total: 100, available: 100 },
  net: [{ recvRate: 0, sendRate: 0, isUp: true }],
  mounts: [{ readRate: 0, writeRate: 0, busyPercent: 0 }],
}

test("idle host counters report zero, absent counters and remote shares have no reading", () => {
  expect(hostResourceValues(idle)).toMatchObject({
    cpu: { value: 0, tone: "default" },
    memory: { available: 100, tone: "default" },
    load: { perCore: 0, tone: "default" },
    network: { tx: 0, rx: 0, up: 1 },
    disk: { read: 0, write: 0, busy: 0, tone: "default" },
  })
  expect(
    hostResourceValues({
      cpu: { totalPercent: null, cores: 0 },
      memory: { total: 0 },
      net: [],
      mounts: [{ remote: true }],
    }),
  ).toEqual({ cpu: null, memory: null, load: null, network: null, disk: null })
})

test("a host uses available memory, five-minute load per core and the busiest local disk", () => {
  const frame = {
    ...idle,
    cpu: { totalPercent: 90, cores: 4, loadAvg1: 1, loadAvg5: 3 },
    net: [...idle.net, { recvRate: 42, sendRate: 9, isUp: false }],
    mounts: [
      { readRate: 1, writeRate: 5, busyPercent: 85, readLatencyMs: 200, readOps: 42 },
      { readRate: 3, writeRate: 0, busyPercent: 0, writeLatencyMs: 5, writeOps: 1 },
      { remote: true, readRate: 1000, busyPercent: 100 },
    ],
  }
  for (const [available, tone] of [
    [0, "danger"],
    [5, "danger"],
    [10, "warning"],
    [11, "default"],
  ]) {
    expect(hostResourceValues({ ...frame, memory: { total: 100, available } })).toMatchObject({
      cpu: { value: 90, tone: "danger" },
      memory: { available, tone },
      load: { value: 1, perCore: 0.25, tone: "warning" },
      network: { tx: 9, rx: 42, up: 1 },
      disk: { read: 4, write: 5, reads: 42, writes: 1, busy: 85, await: 200, tone: "warning" },
    })
  }
})
