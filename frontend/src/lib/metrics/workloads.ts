import { bytes, rate } from "@/lib/format"
import type {
  ProcessGroup,
  ProcessList,
  ProcessRow,
  ProcessSample,
  Snapshot,
  WorkloadMeasure,
  WorkloadName,
  WorkloadReading,
  WorkloadSeries,
} from "@/lib/types"

/**
 * Who is using the machine, over time: the pure half of the Processes page's
 * picture and of the Metrics page's answers about workloads.
 *
 * A workload is the process table's group (a systemd unit, a PM2 app, a
 * container, or the copies of one program), recorded by the backend every
 * minute and polled live with the table. Everything here is arithmetic on
 * those answers: which resource, which layers, what the rest is.
 */

/** The resources the picture and the table's ranking can be about. */
export type Resource = "cpu" | "memory" | "disk" | "network"

/** What the reader picked: a resource, or the one the host is short of. */
export type ResourceChoice = "auto" | Resource

export type ResourceSpec = {
  key: Resource
  /** The word on the control. */
  label: string
  /** What the workload history is asked to rank by. */
  measure: WorkloadMeasure
  /** What the process table is asked to sort by. */
  sort: ResourceSort
  /** The table's column whose header names it. */
  column: string
  ofGroup: (
    group: Pick<
      ProcessGroup,
      "cpuPercent" | "memory" | "ioRate" | "netRecvRate" | "netSendRate" | "netReady"
    >,
  ) => number
  /**
   * Whether a poll measured this resource at all. A rate needs a second
   * sample; network needs the socket reading too. Before it a poll is no
   * moment of the picture rather than an idle one.
   */
  measured: (list: Pick<ProcessList, "ratesReady" | "netCoverage">) => boolean
  ofReading: (reading: WorkloadReading) => number | null
  format: (value: number) => string
  /** A shorter form for the chart's axis. */
  axisFormat: (value: number) => string
  /** The machine's size in this resource, where it has one. */
  capacity: (snapshot: Snapshot | undefined) => { value: number; label: string } | undefined
}

/** The process table's orders that are resources. */
export type ResourceSort = "cpu" | "memory" | "io" | "network"

const rated = (list: Pick<ProcessList, "ratesReady">) => list.ratesReady

/** The resources in the order the control lists them. Adding one is one entry here. */
export const RESOURCES: ResourceSpec[] = [
  {
    key: "cpu",
    label: "CPU",
    measure: "cpu",
    sort: "cpu",
    column: "CPU",
    ofGroup: (g) => g.cpuPercent,
    ofReading: (w) => w.cpuPercent,
    measured: rated,
    format: coresWord,
    axisFormat: (v) => trimmed(v / 100),
    capacity: (snapshot) => {
      const count = snapshot?.cpu?.cores || snapshot?.cpu?.perCore?.length || 0
      return count > 0
        ? { value: count * 100, label: `${count} ${count === 1 ? "core" : "cores"}` }
        : undefined
    },
  },
  {
    key: "memory",
    label: "Memory",
    measure: "memory",
    sort: "memory",
    column: "Memory",
    ofGroup: (g) => g.memory,
    ofReading: (w) => w.memory,
    measured: () => true,
    format: (v) => bytes(v),
    axisFormat: (v) => bytes(v, 0),
    capacity: (snapshot) => {
      const total = snapshot?.memory?.total ?? 0
      return total > 0 ? { value: total, label: bytes(total, 0) } : undefined
    },
  },
  {
    key: "disk",
    label: "Disk",
    measure: "disk",
    sort: "io",
    column: "Disk I/O",
    ofGroup: (g) => g.ioRate,
    ofReading: (w) => w.diskRate,
    measured: rated,
    format: (v) => rate(v),
    axisFormat: (v) => rate(v),
    // A disk's ceiling is not one number: a sequential read and a random
    // write reach different ones, so no line is drawn for it.
    capacity: () => undefined,
  },
  {
    key: "network",
    label: "Network",
    measure: "network",
    sort: "network",
    column: "Network",
    // An unmeasured workload adds nothing here; the totals it is drawn
    // against carry only the measured ones too, so the rest stays honest.
    ofGroup: (g) => (g.netReady ? (g.netRecvRate ?? 0) + (g.netSendRate ?? 0) : 0),
    ofReading: (w) => (w.netRx === null || w.netTx === null ? null : w.netRx + w.netTx),
    measured: (list) => list.netCoverage?.status === "measured",
    format: (v) => rate(v),
    axisFormat: (v) => rate(v),
    // A link's speed is not what the machine can move end to end.
    capacity: () => undefined,
  },
]

/** The resources a page may offer: network only where the server reads it. */
export function offeredResources(networkOffered: boolean): ResourceSpec[] {
  return networkOffered ? RESOURCES : RESOURCES.filter((r) => r.key !== "network")
}

/**
 * Whether the network can be offered, from the inventory's coverage. Before
 * the first answer it is offered only if the reader had chosen it, so a
 * stored choice does not drop to Automatic and back, and a server without it
 * never shows the word; an answer that says it is unavailable, or carries no
 * coverage (an older server), takes it away.
 *
 * `readBefore` says the server measured it earlier in this page's life. Then
 * an unavailable answer is one socket read that failed or ran past its
 * deadline, and the next reading answers again: taking the choice away for
 * that poll would turn the picture and the table's order to Automatic and
 * back. It stays, and the coverage sentence's title says why the figure is
 * missing.
 */
export function networkOffered(
  list: Pick<ProcessList, "netCoverage"> | undefined,
  choice: ResourceChoice,
  readBefore = false,
): boolean {
  if (!list) return choice === "network"
  if (!list.netCoverage) return false
  return readBefore || list.netCoverage.status !== "unavailable"
}

/**
 * What the network figure covers, said once where Network is chosen: the
 * limits of counting per connection, not a warning.
 */
export const NETWORK_COVERS =
  "Open TCP connections only, so short ones read low; a container is measured at its network."

/**
 * Whether a process's page shows its network: once it has been measured,
 * now or in its recent history, so the reading does not come and go with a
 * read that missed one window. A process the readings cannot reach (in a
 * container's own network, or not readable) never shows it.
 */
export function showsNetwork(
  p: Pick<ProcessRow, "netReady"> & { history?: Pick<ProcessSample, "netReady">[] },
): boolean {
  return !!p.netReady || !!p.history?.some((h) => h.netReady)
}

/** A process's measured network over its history: the windows that measured it, and no others. */
export function networkTrend(history: ProcessSample[] | undefined): number[] {
  return (history ?? []).flatMap((h) => (h.netReady ? [(h.netRecv ?? 0) + (h.netSend ?? 0)] : []))
}

/** A process's network as one figure, and both directions where it was measured. */
export function networkFigure(
  p: Pick<ProcessRow, "netReady" | "netRecvRate" | "netSendRate" | "netNamespace">,
): { text: string; title: string; total: number | null } {
  if (!p.netReady) {
    return {
      text: "—",
      total: null,
      title:
        p.netNamespace === "separate"
          ? "In its container's own network: the container's figure carries it"
          : "Not measured",
    }
  }
  const recv = p.netRecvRate ?? 0
  const send = p.netSendRate ?? 0
  const total = recv + send
  return {
    text: total > 0 ? rate(total) : "—",
    total,
    title: `Received ${rate(recv)} · sent ${rate(send)}`,
  }
}

export function resourceSpec(key: Resource): ResourceSpec {
  return RESOURCES.find((r) => r.key === key) ?? RESOURCES[0]
}

/**
 * The time Automatic's picks are weighed over before the picture and the
 * table follow a new one. What it reads is instantaneous: one task in
 * uninterruptible sleep makes it Disk, and on a host doing any I/O that count
 * goes 0, 2, 0, 1 from one frame of the socket to the next. Followed at once,
 * the chart changed resource, axis and key every two seconds, and asked the
 * record again each time.
 */
export const FOCUS_SETTLE_MS = 30_000

/**
 * The share of the frames over `FOCUS_SETTLE_MS` a new pick needs to take
 * over. Not "every frame": on a host whose disk wait is held up most of the
 * time a single quiet frame in thirty seconds would keep the other pick
 * forever, so whichever pick the page opened on would stay. Not a bare
 * majority either: picks that come up about as often as each other would
 * then trade places every few frames, which is the flicker again.
 */
export const FOCUS_SHARE = 0.8

/**
 * Automatic's pick as held: what is in force, when this unbroken run of
 * frames began, and the picks of the frames over the settle time, oldest
 * first.
 */
export type HeldFocus<T> = { pick: T; since: number; frames: { pick: T; at: number }[] }

/**
 * The next held pick, given Automatic's pick in a frame stamped `now`. A new
 * pick takes over once it has been the pick in `FOCUS_SHARE` of the frames
 * over `settle`, and never in the first `settle` of a run, so a pick that
 * holds steadily takes over within that time and one that comes and goes
 * does not. A run starts again, on the frame's own pick, when nothing is
 * held, when the frames stopped for longer than `settle` (the page opened
 * again, a socket that was down: what was held then says nothing about now),
 * or when the clock went back. `same` compares two picks.
 */
export function settleFocus<T>(
  held: HeldFocus<T> | undefined,
  next: T,
  now: number,
  same: (a: T, b: T) => boolean,
  settle = FOCUS_SETTLE_MS,
): HeldFocus<T> {
  const last = held?.frames[held.frames.length - 1]?.at
  if (!held || last === undefined || !(now >= last) || now - last > settle) {
    return { pick: next, since: now, frames: [{ pick: next, at: now }] }
  }
  const frames = [...held.frames.filter((f) => now - f.at < settle), { pick: next, at: now }]
  if (same(next, held.pick) || now - held.since < settle) return { ...held, frames }
  const share = frames.filter((f) => same(f.pick, next)).length / frames.length
  return { pick: share >= FOCUS_SHARE ? next : held.pick, since: held.since, frames }
}

/** The resource a stored choice names, falling back to Automatic for an unknown one. */
export function parseResource(value: unknown): ResourceChoice {
  return value === "auto" || RESOURCES.some((r) => r.key === value)
    ? (value as ResourceChoice)
    : "auto"
}

/** The resource the table sorts by, as the table's sort names it. */
export function resourceOfSort(sort: ResourceSort): Resource {
  return RESOURCES.find((r) => r.sort === sort)?.key ?? "cpu"
}

/** A sum of shares of one core as cores: "2.4 cores", "0.35 cores", "idle". */
export function coresWord(percentOfOneCore: number): string {
  const n = percentOfOneCore / 100
  if (n < 0.005) return "idle"
  const figure = n >= 10 ? n.toFixed(0) : n >= 0.995 ? n.toFixed(1) : n.toFixed(2)
  return `${figure} ${figure === "1.0" ? "core" : "cores"}`
}

function trimmed(n: number): string {
  return String(Number(n.toFixed(n >= 10 ? 0 : 1)))
}

/** How many workloads are drawn as layers of their own; the rest is one. */
export const SHOWN_LAYERS = 5

/** The layers' colours, in rank order: the chart ramp, then the rest muted. */
export const LAYER_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
]
export const REST_COLOR = "var(--faint)"
export const REST_KEY = "rest"

/** One layer of the stacked picture. */
export type Layer = WorkloadName & {
  /** The row field the layer's values are under. */
  id: string
  color: string
  /** Over the window on screen, a sample it was not in counting as nothing. */
  mean: number | null
}

export type StackRow = { ts: number } & Record<string, number | null>

export type Stack = { rows: StackRow[]; layers: Layer[] }

/** The everything-else layer's names. */
export const REST_NAME: WorkloadName = {
  key: "other:",
  manager: "other",
  name: "Everything else",
  other: true,
}

/**
 * A recorded window as layers: the workloads the server ranked, in its
 * order, then everything else. Its buckets already sum to the machine.
 */
export function recordedStack(series: WorkloadSeries, shown = SHOWN_LAYERS): Stack {
  const ranked = series.workloads.filter((w) => !w.other).slice(0, shown)
  const rest = series.workloads.find((w) => w.other)
  const unshown = series.workloads.filter((w) => !w.other).slice(shown)
  const layers: Layer[] = ranked.map((w, i) => ({
    key: w.key,
    manager: w.manager,
    name: w.name,
    label: w.label,
    id: `w${i}`,
    color: LAYER_COLORS[i % LAYER_COLORS.length],
    mean: w.mean,
  }))
  const restMean =
    rest?.mean === null || rest?.mean === undefined
      ? null
      : rest.mean + unshown.reduce((sum, w) => sum + (w.mean ?? 0), 0)
  layers.push({ ...REST_NAME, id: REST_KEY, color: REST_COLOR, mean: restMean })
  const buckets = rest?.points ?? ranked[0]?.points ?? []
  const rows = buckets.map((point, b) => {
    const row: StackRow = { ts: Date.parse(point.ts) }
    ranked.forEach((w, i) => {
      row[`w${i}`] = w.points[b]?.value ?? null
    })
    let restValue = rest?.points[b]?.value ?? null
    for (const w of unshown) {
      const v = w.points[b]?.value
      if (v !== null && v !== undefined && restValue !== null) restValue += v
    }
    row[REST_KEY] = restValue
    return row
  })
  return { rows, layers }
}

/**
 * One moment of the live picture, already in one resource: each workload's
 * value, and what every workload together added up to.
 */
export type LivePoint = {
  ts: number
  values: Record<string, number>
  total: number
  names: Record<string, WorkloadName>
}

/**
 * A poll of the table as a moment of the picture. Rates need a second sample:
 * before it, CPU and disk are no reading at all, and the moment is skipped
 * rather than drawn as an idle machine.
 */
export function pollPoint(
  list: Pick<ProcessList, "groups" | "totals" | "ratesReady" | "netCoverage">,
  ts: number,
  spec: ResourceSpec,
): LivePoint | null {
  if (!list.groups || !list.totals) return null
  if (!spec.measured(list)) return null
  const values: Record<string, number> = {}
  const names: Record<string, WorkloadName> = {}
  for (const g of list.groups) {
    values[g.key] = spec.ofGroup(g)
    names[g.key] = { key: g.key, manager: g.manager, name: g.name, label: g.label }
  }
  return { ts, values, total: spec.ofGroup(list.totals), names }
}

/**
 * A recorded window as moments of the live picture, to seed it: the ranked
 * workloads by name and the rest folded into the total.
 */
export function seriesPoints(series: WorkloadSeries): LivePoint[] {
  const buckets = series.workloads.find((w) => w.other)?.points ?? []
  return buckets.flatMap((point, b) => {
    const values: Record<string, number> = {}
    const names: Record<string, WorkloadName> = {}
    let total = 0
    let measured = false
    for (const w of series.workloads) {
      const v = w.points[b]?.value
      if (v === null || v === undefined) continue
      measured = true
      total += v
      if (w.other) continue
      values[w.key] = v
      names[w.key] = { key: w.key, manager: w.manager, name: w.name, label: w.label }
    }
    return measured ? [{ ts: Date.parse(point.ts), values, total, names }] : []
  })
}

/**
 * The live picture: the workloads heaviest over the moments on screen, each a
 * layer, and the rest whatever the total leaves. A workload missing from a
 * moment was not among the heaviest then and is part of its rest.
 */
export function liveStack(points: LivePoint[], shown = SHOWN_LAYERS): Stack {
  const sums = new Map<string, number>()
  const names = new Map<string, WorkloadName>()
  for (const p of points) {
    for (const [key, v] of Object.entries(p.values)) {
      sums.set(key, (sums.get(key) ?? 0) + v)
      names.set(key, p.names[key])
    }
  }
  const ranked = [...sums.entries()]
    .filter(([, sum]) => sum > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, shown)
  const count = Math.max(points.length, 1)
  const layers: Layer[] = ranked.map(([key, sum], i) => ({
    ...names.get(key)!,
    id: `w${i}`,
    color: LAYER_COLORS[i % LAYER_COLORS.length],
    mean: sum / count,
  }))
  let restSum = 0
  const rows = points.map((p) => {
    const row: StackRow = { ts: p.ts }
    let drawn = 0
    ranked.forEach(([key], i) => {
      const v = p.values[key] ?? 0
      row[`w${i}`] = v
      drawn += v
    })
    const rest = Math.max(p.total - drawn, 0)
    row[REST_KEY] = rest
    restSum += rest
    return row
  })
  layers.push({
    ...REST_NAME,
    id: REST_KEY,
    color: REST_COLOR,
    mean: points.length ? restSum / count : null,
  })
  return { rows, layers }
}

/**
 * What the layers of each moment add up to, everything else included, for
 * the Min / Mean / Max / Now line under the picture. A moment none of them
 * measured is no reading (null, never zero), and a window with no reading at
 * all has no rows: the line's head alone would be four headings over nothing.
 */
export function stackTotals(stack: Stack): { ts: number; total: number | null }[] {
  const rows = stack.rows.map((row) => {
    let total: number | null = null
    for (const layer of stack.layers) {
      const v = row[layer.id]
      if (typeof v === "number") total = (total ?? 0) + v
    }
    return { ts: row.ts, total }
  })
  return rows.some((row) => row.total !== null) ? rows : []
}

/** How far back the Live range reaches: the recorded minutes it opens on, then the polls. */
export const LIVE_SPAN_MS = 15 * 60_000

/** The windows the Processes picture offers, narrowest first, each with how far back it reaches. */
const PICTURE_SPANS = [
  ["live", LIVE_SPAN_MS],
  ["1h", 3_600_000],
  ["24h", 86_400_000],
  ["7d", 7 * 86_400_000],
] as const

type PictureRange = (typeof PICTURE_SPANS)[number][0]

/**
 * The window for a moment `age` ms ago, so a pin that arrives in the address
 * is on the chart and its samples step around it: `keep` (the reader's own
 * window) where it holds the moment, else the narrowest that does. A
 * twentieth of each window is kept spare: the window is counted back from
 * when it is read, a little after this is asked. Past the widest, the widest.
 */
export function rangeHolding(age: number, keep?: PictureRange): PictureRange {
  const holds = ([, span]: (typeof PICTURE_SPANS)[number]) => !(age > span * 0.95)
  if (keep && PICTURE_SPANS.some((s) => s[0] === keep && holds(s))) return keep
  if (!(age >= 0)) return "live"
  return PICTURE_SPANS.find(holds)?.[0] ?? "7d"
}

/**
 * The live moments on screen: the recorded ones the picture opened on, then
 * the polls since the last of them, within the live span of the newest.
 */
export function liveWindow(seed: LivePoint[], polls: LivePoint[]): LivePoint[] {
  const lastSeed = seed.length ? seed[seed.length - 1].ts : -Infinity
  const all = [...seed, ...polls.filter((p) => p.ts > lastSeed)]
  if (all.length === 0) return all
  const from = all[all.length - 1].ts - LIVE_SPAN_MS
  return all.filter((p) => p.ts >= from)
}

/** The heaviest workload of a recorded moment by one resource, never the rest. */
export function heaviestReading(
  readings: WorkloadReading[],
  spec: ResourceSpec,
): WorkloadReading | undefined {
  let best: WorkloadReading | undefined
  let bestValue = 0
  for (const w of readings) {
    if (w.other) continue
    const v = spec.ofReading(w) ?? 0
    if (v > bestValue) {
      best = w
      bestValue = v
    }
  }
  return best
}

/**
 * The columns a recorded moment's table draws: every resource, network only
 * when it is the one chosen or some workload in the sample has it measured.
 */
export function momentColumns(readings: WorkloadReading[], spec: ResourceSpec): ResourceSpec[] {
  const network =
    spec.key === "network" || readings.some((w) => w.netRx !== null && w.netTx !== null)
  return RESOURCES.filter((r) => r.key !== "network" || network)
}

/** A recorded moment's workloads ranked by one resource, the rest last. */
export function rankReadings(readings: WorkloadReading[], spec: ResourceSpec): WorkloadReading[] {
  return [...readings].sort((a, b) => {
    if (!!a.other !== !!b.other) return a.other ? 1 : -1
    return (spec.ofReading(b) ?? -1) - (spec.ofReading(a) ?? -1) || a.key.localeCompare(b.key)
  })
}

/** A workload's name as the reader knows it: a container by its name, a unit without `.service`. */
export function workloadName(w: Pick<WorkloadName, "manager" | "name" | "label">): string {
  if (w.manager === "container") return w.label || w.name
  if (w.manager === "systemd") return w.name.replace(/\.service$/, "")
  return w.name
}
