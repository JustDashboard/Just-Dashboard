import { bytes, clock, dayMinuteAt, timestamp } from "@/lib/format"
import type { GPU, GPUHistory, GPUProcess } from "@/lib/types"
import type { MetricsPoint } from "@/lib/metrics/store"
import type { CsvColumn } from "@/lib/metrics/export"

/*
 * The Graphics section's data, from the live frames or the record.
 *
 * Rows are keyed by a synthetic `g0`, `g1`… per card, as the storage rows are
 * by `m0`: an id such as a PCI address has dots and colons in it, and
 * Recharts reads a dataKey as a path. Each card has three figures, so a row
 * carries `g0u` (busy %), `g0m` (memory in use as % of its own) and `g0t`
 * (°C), with `…Peak` beside each on a recorded range. A figure the driver did
 * not measure is null, which the charts draw as a gap and never as a zero.
 */

export type GPURow = { t: string; ts: number; at: string } & Record<string, number | string | null>

export type GPUSeriesMeta = {
  key: string
  id: string
  /** The card's name, numbered where two cards share one. */
  label: string
  color: string
}

/**
 * The chart palette, cycled per card as the disks' is per mount. There are five
 * hues and the Resources row already gives each one to a measurement, so a
 * card cannot have one of its own: the first card starts on load's pink rather
 * than the processor's pale line, which the GPU tile stands next to.
 */
const GPU_COLORS = [
  "var(--chart-3)",
  "var(--chart-5)",
  "var(--chart-4)",
  "var(--chart-2)",
  "var(--chart-1)",
]

/**
 * One series per card, in the order given. Two cards of the same model are
 * the usual multi-GPU server, so a repeated name is numbered — "NVIDIA A10 1",
 * "NVIDIA A10 2" — in that order.
 */
export function gpuMeta(cards: { id: string; name: string }[]): GPUSeriesMeta[] {
  const counts = new Map<string, number>()
  for (const c of cards) counts.set(c.name, (counts.get(c.name) ?? 0) + 1)
  const seen = new Map<string, number>()
  return cards.map((c, i) => {
    const n = (seen.get(c.name) ?? 0) + 1
    seen.set(c.name, n)
    const name = c.name || "GPU"
    return {
      key: `g${i}`,
      id: c.id,
      label: (counts.get(c.name) ?? 0) > 1 ? `${name} ${n}` : name,
      color: GPU_COLORS[i % GPU_COLORS.length],
    }
  })
}

const percentOf = (used: number | null, total: number | null) =>
  used === null || !total ? null : Math.round((used / total) * 1000) / 10

/** Chart rows from the record, assembled by bucket across the cards. */
export function gpuHistoryRows(history: GPUHistory): { rows: GPURow[]; series: GPUSeriesMeta[] } {
  // An older backend answers the route with something else, or not at all.
  const cards = Array.isArray(history?.gpus) ? history.gpus : []
  const series = gpuMeta(cards)
  const step = Math.max(history?.stepSeconds ?? 60, 1) * 1000
  const byTs = new Map<number, GPURow>()
  for (const [i, card] of cards.entries()) {
    const key = series[i].key
    for (const p of card.points) {
      const ts = new Date(p.ts).getTime()
      if (Number.isNaN(ts)) continue
      let row = byTs.get(ts)
      if (!row) {
        row = { t: step >= 3_600_000 ? dayMinuteAt(ts) : clock(p.ts), ts, at: timestamp(p.ts) }
        byTs.set(ts, row)
      }
      row[`${key}u`] = p.utilization
      row[`${key}uPeak`] = p.utilizationPeak
      row[`${key}m`] = percentOf(p.memoryUsed, p.memoryTotal)
      row[`${key}mPeak`] = percentOf(p.memoryUsedPeak, p.memoryTotal)
      row[`${key}t`] = p.tempC
      row[`${key}tPeak`] = p.tempCPeak
    }
  }
  // A bucket with no sample in it is a break in the record, drawn as a gap
  // rather than a line joining the two sides of an outage.
  const ordered = [...byTs.values()].sort((a, b) => a.ts - b.ts)
  const rows: GPURow[] = []
  let previous = 0
  for (const row of ordered) {
    if (previous !== 0 && row.ts - previous > step * 1.5) {
      rows.push({ t: "", ts: previous + step, at: "" })
    }
    rows.push(row)
    previous = row.ts
  }
  return { rows, series }
}

/** The same rows from the live frames, for the cards on the newest one. */
export function liveGpuRows(
  history: MetricsPoint[],
  series: GPUSeriesMeta[],
): { rows: GPURow[]; series: GPUSeriesMeta[] } {
  const keyOf = new Map(series.map((s) => [s.id, s.key]))
  const rows = history.map<GPURow>((p) => {
    const row: GPURow = { t: p.t, ts: p.ts, at: new Date(p.ts).toLocaleString() }
    for (const g of p.gpus ?? []) {
      const key = keyOf.get(g.id)
      if (!key) continue
      row[`${key}u`] = g.util
      row[`${key}m`] = g.mem
      row[`${key}t`] = g.temp
    }
    return row
  })
  return { rows, series }
}

/** Which figures any card reports at all, so a chart nobody can fill is not drawn. */
export function gpuMeasures(cards: GPU[]) {
  return {
    utilization: cards.some((g) => g.utilizationPercent !== null),
    memory: cards.some((g) => g.memoryUsed !== null && !!g.memoryTotal),
    temperature: cards.some((g) => g.tempC !== null),
    power: cards.some((g) => g.powerW !== null),
  }
}

/**
 * Whether the Resources row carries a GPU tile. A tile is a figure, so it is
 * drawn where a card has one now, or has a driver that gives one (NVIDIA's
 * own, AMD's amdgpu) and is only not answering this moment, which the tile
 * then says. A card whose driver never gives a busy or memory figure (Intel's,
 * nouveau, the old radeon) would put a tile reading "not measured" on the row
 * for as long as the server runs; it is named in the section's list instead.
 */
export function gpuTileShown(cards: GPU[]): boolean {
  return cards.some(
    (g) =>
      g.driver === "nvidia" ||
      g.driver === "amdgpu" ||
      g.utilizationPercent !== null ||
      (g.memoryUsed !== null && !!g.memoryTotal),
  )
}

export type GPUProcessItem = {
  pid: number
  name: string
  memory: number
  /** The card's label, where there is more than one card to tell apart. */
  card?: string
}

/**
 * The processes on the cards, by the memory they hold, one row per process:
 * a process on two cards is one program, and its memory is summed.
 */
export function gpuProcessRanking(
  processes: GPUProcess[],
  cards: GPU[],
  limit = 6,
): GPUProcessItem[] {
  const labels = new Map(gpuMeta(cards).map((m) => [m.id, m.label]))
  const byPid = new Map<number, { name: string; memory: number; cards: Set<string> }>()
  for (const p of processes) {
    const entry = byPid.get(p.pid) ?? { name: p.name ?? "", memory: 0, cards: new Set<string>() }
    entry.memory += p.memoryUsed
    entry.cards.add(labels.get(p.gpu) ?? p.gpu)
    byPid.set(p.pid, entry)
  }
  return [...byPid.entries()]
    .map(([pid, e]) => ({
      pid,
      name: e.name,
      memory: e.memory,
      card: cards.length > 1 ? [...e.cards].join(", ") : undefined,
    }))
    .sort((a, b) => b.memory - a.memory || a.pid - b.pid)
    .slice(0, limit)
}

/** What the Resources row says of the cards in one tile. */
export type GPUTile = {
  /** The busiest card's utilisation, or null where no card reports one. */
  busy: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  hint: string
}

export function gpuTile(cards: GPU[]): GPUTile {
  let busy: number | null = null
  let used: number | null = null
  let total: number | null = null
  for (const g of cards) {
    if (g.utilizationPercent !== null) busy = Math.max(busy ?? 0, g.utilizationPercent)
    if (g.memoryUsed !== null && g.memoryTotal) {
      used = (used ?? 0) + g.memoryUsed
      total = (total ?? 0) + g.memoryTotal
    }
  }
  const parts: string[] = [cards.length === 1 ? cards[0].name : `${cards.length} GPUs`]
  if (used !== null && total !== null) parts.push(`${bytes(used)} of ${bytes(total)} memory`)
  return { busy, memoryUsed: used, memoryTotal: total, hint: parts.join(" · ") }
}

/** The busiest card on each row, for the tile's trend. */
export function gpuTrend(rows: GPURow[], series: GPUSeriesMeta[]): number[] {
  const out: number[] = []
  for (const row of rows) {
    let top: number | null = null
    for (const s of series) {
      const v = row[`${s.key}u`]
      if (typeof v === "number") top = Math.max(top ?? 0, v)
    }
    if (top !== null) out.push(top)
  }
  return out
}

/**
 * The host rows with each card's figures beside them, for the CSV export.
 * Both are bucketed from the same window at the same step, so they meet on
 * `ts`; a host row with no card reading gets empty cells, not zeros.
 */
export function withGpuColumns<R extends { ts: number }>(
  rows: R[],
  gpu: { rows: GPURow[]; series: GPUSeriesMeta[] },
  base: CsvColumn[],
): { rows: (R & Record<string, unknown>)[]; columns: CsvColumn[] } {
  if (gpu.series.length === 0) return { rows, columns: base }
  const byTs = new Map(gpu.rows.map((r) => [r.ts, r]))
  const columns: CsvColumn[] = [...base]
  for (const s of gpu.series) {
    columns.push(
      { key: `${s.key}u`, label: `gpu ${s.label} busy %` },
      { key: `${s.key}m`, label: `gpu ${s.label} memory %` },
      { key: `${s.key}t`, label: `gpu ${s.label} temperature C` },
    )
  }
  const merged = rows.map((row) => {
    const g = byTs.get(row.ts)
    if (!g) return row
    const extra: Record<string, unknown> = {}
    for (const s of gpu.series) {
      for (const suffix of ["u", "m", "t"]) extra[`${s.key}${suffix}`] = g[`${s.key}${suffix}`]
    }
    return { ...row, ...extra }
  })
  return { rows: merged, columns }
}
