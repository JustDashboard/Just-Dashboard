import { expect, test } from "bun:test"
import {
  gpuHistoryRows,
  gpuMeasures,
  gpuMeta,
  gpuProcessRanking,
  gpuTile,
  gpuTileShown,
  gpuTrend,
  liveGpuRows,
  withGpuColumns,
} from "./gpu"
import { gpuMemoryPercent } from "./store"

const T0 = Date.parse("2026-11-10T12:00:00Z")
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString()
const GiB = 1024 ** 3

const card = (id, name, over = {}) => ({
  id,
  name,
  vendor: "nvidia",
  utilizationPercent: 10,
  memoryUsed: 4 * GiB,
  memoryTotal: 24 * GiB,
  tempC: 50,
  powerW: 60,
  powerLimitW: 150,
  ...over,
})

test("two cards of one model are numbered, one card keeps its name", () => {
  const two = gpuMeta([
    { id: "GPU-a", name: "NVIDIA A10" },
    { id: "GPU-b", name: "NVIDIA A10" },
  ])
  expect(two.map((m) => m.label)).toEqual(["NVIDIA A10 1", "NVIDIA A10 2"])
  expect(two.map((m) => m.key)).toEqual(["g0", "g1"])
  expect(two[0].color).not.toBe(two[1].color)
  expect(gpuMeta([{ id: "x", name: "Arc A380" }])[0].label).toBe("Arc A380")
})

test("recorded rows meet on the bucket, keep nulls and leave a gap for a missing bucket", () => {
  const point = (s, util, over = {}) => ({
    ts: at(s),
    samples: 4,
    utilization: util,
    utilizationPeak: util === null ? null : util + 5,
    memoryUsed: 6 * GiB,
    memoryUsedPeak: 12 * GiB,
    memoryTotal: 24 * GiB,
    tempC: null,
    tempCPeak: null,
    ...over,
  })
  const { rows, series } = gpuHistoryRows({
    from: at(0),
    to: at(600),
    stepSeconds: 60,
    sampleIntervalSeconds: 15,
    retentionSeconds: 604800,
    earliest: at(0),
    gpus: [
      { id: "GPU-a", name: "NVIDIA A10", points: [point(0, 20), point(60, 30), point(240, 40)] },
      { id: "GPU-b", name: "NVIDIA A10", points: [point(0, null)] },
    ],
  })
  expect(series).toHaveLength(2)
  expect(rows[0].g0u).toBe(20)
  expect(rows[0].g0uPeak).toBe(25)
  expect(rows[0].g0m).toBe(25)
  expect(rows[0].g0mPeak).toBe(50)
  // Not measured is null, never zero.
  expect(rows[0].g1u).toBeNull()
  expect(rows[0].g0t).toBeNull()
  // 60 → 240 skips two buckets: a gap row sits between them.
  expect(rows.map((r) => r.t === "")).toEqual([false, false, true, false])
})

test("live rows take each frame's cards by id", () => {
  const series = gpuMeta([{ id: "GPU-a", name: "A" }])
  const { rows } = liveGpuRows(
    [
      { t: "12:00", ts: T0, gpus: [{ id: "GPU-a", util: 12, mem: 40, temp: 55 }] },
      { t: "12:01", ts: T0 + 2000 },
      { t: "12:02", ts: T0 + 4000, gpus: [{ id: "GPU-gone", util: 99, mem: 1, temp: 1 }] },
    ],
    series,
  )
  expect(rows[0]).toMatchObject({ g0u: 12, g0m: 40, g0t: 55 })
  expect(rows[1].g0u).toBeUndefined()
  expect(rows[2].g0u).toBeUndefined()
})

test("a card's memory share is null unless both figures are read", () => {
  expect(gpuMemoryPercent({ memoryUsed: 6 * GiB, memoryTotal: 24 * GiB })).toBe(25)
  expect(gpuMemoryPercent({ memoryUsed: null, memoryTotal: 24 * GiB })).toBeNull()
  expect(gpuMemoryPercent({ memoryUsed: 1, memoryTotal: 0 })).toBeNull()
})

test("measures say which charts any card can fill", () => {
  const intel = card("0000:00:02.0", "Intel GPU", {
    utilizationPercent: null,
    memoryUsed: null,
    memoryTotal: null,
    tempC: null,
    powerW: null,
  })
  expect(gpuMeasures([intel])).toEqual({
    utilization: false,
    memory: false,
    temperature: false,
    power: false,
  })
  expect(gpuMeasures([intel, card("GPU-a", "A10")]).utilization).toBe(true)
})

test("a tile only where a card has a figure or a driver that gives one", () => {
  const unread = { utilizationPercent: null, memoryUsed: null, memoryTotal: null }
  expect(gpuTileShown([card("0000:00:02.0", "Intel GPU", { ...unread, driver: "i915" })])).toBe(
    false,
  )
  expect(gpuTileShown([card("0000:01:00.0", "GK104", { ...unread, driver: "nouveau" })])).toBe(
    false,
  )
  // NVIDIA's driver not answering this moment: the tile stays and says so.
  expect(gpuTileShown([card("0000:17:00.0", "NVIDIA A10", { ...unread, driver: "nvidia" })])).toBe(
    true,
  )
  expect(gpuTileShown([card("0000:03:00.0", "Navi 21", { ...unread, driver: "amdgpu" })])).toBe(
    true,
  )
  expect(gpuTileShown([card("0000:00:02.0", "Intel GPU", { driver: "i915" })])).toBe(true)
  expect(gpuTileShown([])).toBe(false)
})

test("the process ranking sums a process across cards and names the cards only when several", () => {
  const cards = [card("GPU-a", "NVIDIA A10"), card("GPU-b", "NVIDIA A10")]
  const ranked = gpuProcessRanking(
    [
      { pid: 9910, name: "ollama", gpu: "GPU-a", memoryUsed: 512 },
      { pid: 2841, name: "python3", gpu: "GPU-a", memoryUsed: 3000 },
      { pid: 2841, name: "python3", gpu: "GPU-b", memoryUsed: 256 },
    ],
    cards,
  )
  expect(ranked).toEqual([
    { pid: 2841, name: "python3", memory: 3256, card: "NVIDIA A10 1, NVIDIA A10 2" },
    { pid: 9910, name: "ollama", memory: 512, card: "NVIDIA A10 1" },
  ])
  const single = gpuProcessRanking([{ pid: 1, gpu: "GPU-a", memoryUsed: 5 }], [cards[0]])
  expect(single[0].card).toBeUndefined()
  expect(single[0].name).toBe("")
})

test("the tile reads the busiest card and the memory of all of them", () => {
  const tile = gpuTile([
    card("GPU-a", "A10", { utilizationPercent: 37 }),
    card("GPU-b", "A10", { utilizationPercent: 0 }),
  ])
  expect(tile.busy).toBe(37)
  expect(tile.memoryTotal).toBe(48 * GiB)
  expect(tile.hint).toStartWith("2 GPUs · ")
  const unread = gpuTile([card("i", "Intel GPU", { utilizationPercent: null, memoryUsed: null })])
  expect(unread.busy).toBeNull()
  expect(unread.hint).toBe("Intel GPU")
})

test("the trend is the busiest card per row and skips rows with none", () => {
  const series = gpuMeta([
    { id: "a", name: "A" },
    { id: "b", name: "B" },
  ])
  const rows = [
    { t: "", ts: 1, at: "", g0u: 10, g1u: 70 },
    { t: "", ts: 2, at: "" },
    { t: "", ts: 3, at: "", g0u: 5, g1u: null },
  ]
  expect(gpuTrend(rows, series)).toEqual([70, 5])
})

test("the export puts each card's figures beside the host rows, empty where it has none", () => {
  const series = gpuMeta([{ id: "a", name: "A10" }])
  const host = [
    { ts: 1, cpu: 5 },
    { ts: 2, cpu: 6 },
  ]
  const { rows, columns } = withGpuColumns(
    host,
    { rows: [{ t: "", ts: 1, at: "", g0u: 33, g0m: 10, g0t: 50 }], series },
    [{ key: "cpu", label: "cpu" }],
  )
  expect(columns.map((c) => c.label)).toEqual([
    "cpu",
    "gpu A10 busy %",
    "gpu A10 memory %",
    "gpu A10 temperature C",
  ])
  expect(rows[0]).toMatchObject({ cpu: 5, g0u: 33, g0m: 10, g0t: 50 })
  expect(rows[1].g0u).toBeUndefined()
  // Without a card the export is the host's alone, as it was.
  const none = withGpuColumns(host, { rows: [], series: [] }, [{ key: "cpu", label: "cpu" }])
  expect(none.rows).toBe(host)
  expect(none.columns).toEqual([{ key: "cpu", label: "cpu" }])
})

test("an answer without a list of cards is no rows rather than a throw", () => {
  expect(gpuHistoryRows([])).toEqual({ rows: [], series: [] })
  expect(gpuHistoryRows({ stepSeconds: 60 })).toEqual({ rows: [], series: [] })
})
