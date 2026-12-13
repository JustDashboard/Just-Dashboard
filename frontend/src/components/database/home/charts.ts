import { bytes, compactCount, rate } from "@/lib/format"
import type { Series } from "@/components/metrics/metric-chart"
import { perSecond } from "@/components/database/home/readings"
import { TRANSACTIONS, sourced, type Sample, type Source } from "@/components/database/home/samples"
// The product's one pair of traffic colours: received in RX, sent in TX.
import { RX, TX } from "@/components/in-out"

/**
 * What the home's activity charts show, per engine family.
 *
 * A view is a group of lines that share a unit — sessions, throughput, the
 * cache — drawn as one chart of its own, and a family is a short list of
 * them. A line takes its measurement's hue (§10), so the charts of one home
 * read apart before a title is: sessions blue, work done violet, rows green
 * against magenta, the cache in the brand's pale blue. Each line names where its
 * numbers come from in a sample, so adding a measurement is naming a series
 * (§10) and the chart itself is `ChartPanel`, untouched.
 *
 * Everything here is a module constant on purpose: `ChartPanel` is memoised
 * on its props, and a series list or a formatter made during render would
 * redraw the plot on every poll of the page around it.
 */
export type ChartUnit = "count" | "rate" | "bytes" | "bytesRate" | "percent"

export type ChartView = {
  id: string
  label: string
  unit: ChartUnit
  series: Series[]
  sources: Source[]
  /** The gauge the first line is a share of, where the server states one: sessions of the most it accepts. */
  ceiling?: string
}

type Line = Series & { from: Omit<Source, "key"> }

function view(
  id: string,
  label: string,
  unit: ChartUnit,
  lines: Line[],
  ceiling?: string,
): ChartView {
  return {
    id,
    label,
    unit,
    ceiling,
    series: lines.map(({ key, label: name, color, kind }) =>
      kind ? { key, label: name, color, kind } : { key, label: name, color },
    ),
    sources: lines.map((line) => ({ key: line.key, ...line.from }) as Source),
  }
}

// A line rather than an area: a cache that hits 99% of the time filled the
// plot to its top rule with one grey slab, and the dip worth seeing was a
// notch in its edge.
const CACHE_HIT = (hits: string, misses: string): Line => ({
  key: "hit",
  label: "Hit rate",
  color: "var(--chart-1)",
  from: { share: [hits, misses] },
})

export const SQL_VIEWS: ChartView[] = [
  view(
    "sessions",
    "Sessions",
    "count",
    [
      {
        key: "open",
        label: "Open",
        color: "var(--chart-2)",
        kind: "area",
        from: { gauge: "sessions" },
      },
      {
        key: "active",
        label: "Active",
        color: "var(--chart-5)",
        from: { gauge: "sessionsActive" },
      },
      {
        key: "waiting",
        label: "Waiting on a lock",
        color: "var(--chart-3)",
        from: { gauge: "sessionsWaiting" },
      },
    ],
    "sessionsMax",
  ),
  view("throughput", "Throughput", "rate", [
    {
      key: "transactions",
      label: "Transactions",
      color: "var(--chart-4)",
      kind: "area",
      from: { rate: TRANSACTIONS },
    },
    { key: "queries", label: "Statements", color: "var(--chart-2)", from: { rate: "queries" } },
  ]),
  view("rows", "Rows", "rate", [
    {
      key: "read",
      label: "Read",
      color: "var(--chart-5)",
      kind: "area",
      from: { rate: "rowsRead" },
    },
    { key: "written", label: "Written", color: "var(--chart-3)", from: { rate: "rowsWritten" } },
  ]),
  view("cache", "Cache", "percent", [CACHE_HIT("blocksHit", "blocksRead")]),
]

export const CLICKHOUSE_VIEWS: ChartView[] = [
  view("queries", "Queries", "rate", [
    {
      key: "select",
      label: "Selects",
      color: "var(--chart-2)",
      kind: "area",
      from: { rate: "selectQueries" },
    },
    { key: "insert", label: "Inserts", color: "var(--chart-5)", from: { rate: "insertQueries" } },
    { key: "failed", label: "Failed", color: "var(--chart-3)", from: { rate: "failedQueries" } },
  ]),
  view("rows", "Rows", "rate", [
    {
      key: "inserted",
      label: "Inserted",
      color: "var(--chart-5)",
      kind: "area",
      from: { rate: "insertedRows" },
    },
    { key: "read", label: "Read", color: "var(--chart-2)", from: { rate: "selectedRows" } },
  ]),
  view("memory", "Memory", "bytes", [
    {
      key: "resident",
      label: "Resident",
      color: "var(--chart-4)",
      kind: "area",
      from: { gauge: "memoryResident" },
    },
    {
      key: "tracked",
      label: "Tracked",
      color: "var(--chart-2)",
      from: { gauge: "memoryTracking" },
    },
  ]),
  view("sessions", "Sessions", "count", [
    {
      key: "open",
      label: "Open",
      color: "var(--chart-1)",
      kind: "area",
      from: { gauge: "sessions" },
    },
    {
      key: "running",
      label: "Running queries",
      color: "var(--chart-5)",
      from: { gauge: "runningQueries" },
    },
  ]),
]

export const REDIS_VIEWS: ChartView[] = [
  view("commands", "Commands", "rate", [
    {
      key: "commands",
      label: "Commands",
      color: "var(--chart-2)",
      kind: "area",
      from: { rate: "total_commands_processed" },
    },
  ]),
  view("memory", "Memory", "bytes", [
    {
      key: "used",
      label: "Used",
      color: "var(--chart-4)",
      kind: "area",
      from: { gauge: "used_memory" },
    },
    {
      key: "resident",
      label: "Resident",
      color: "var(--chart-1)",
      from: { gauge: "used_memory_rss" },
    },
  ]),
  view("clients", "Clients", "count", [
    {
      key: "connected",
      label: "Connected",
      color: "var(--chart-5)",
      kind: "area",
      from: { gauge: "connected_clients" },
    },
    {
      key: "blocked",
      label: "Blocked",
      color: "var(--chart-3)",
      from: { gauge: "blocked_clients" },
    },
  ]),
  view("network", "Network", "bytesRate", [
    {
      key: "in",
      label: "Received",
      color: RX,
      kind: "area",
      from: { rate: "total_net_input_bytes" },
    },
    {
      key: "out",
      label: "Sent",
      color: TX,
      from: { rate: "total_net_output_bytes" },
    },
  ]),
  view("cache", "Cache", "percent", [CACHE_HIT("keyspace_hits", "keyspace_misses")]),
]

export const MONGO_VIEWS: ChartView[] = [
  view("operations", "Operations", "rate", [
    { key: "query", label: "Queries", color: "var(--chart-1)", from: { rate: "ops.query" } },
    { key: "insert", label: "Inserts", color: "var(--chart-5)", from: { rate: "ops.insert" } },
    { key: "update", label: "Updates", color: "var(--chart-2)", from: { rate: "ops.update" } },
    { key: "delete", label: "Deletes", color: "var(--chart-3)", from: { rate: "ops.delete" } },
    { key: "command", label: "Commands", color: "var(--chart-4)", from: { rate: "ops.command" } },
  ]),
  view("connections", "Connections", "count", [
    {
      key: "open",
      label: "Open",
      color: "var(--chart-2)",
      kind: "area",
      from: { gauge: "connections" },
    },
    {
      key: "active",
      label: "Active",
      color: "var(--chart-5)",
      from: { gauge: "connectionsActive" },
    },
  ]),
  view("cache", "Cache", "percent", [
    {
      key: "used",
      label: "Cache used",
      color: "var(--chart-4)",
      kind: "area",
      from: { gauge: "cachePercent" },
    },
  ]),
  view("network", "Network", "bytesRate", [
    {
      key: "in",
      label: "Received",
      color: RX,
      kind: "area",
      from: { rate: "network.in" },
    },
    { key: "out", label: "Sent", color: TX, from: { rate: "network.out" } },
  ]),
]

/**
 * The views an engine can fill: one whose every line is missing from the
 * newest sample — rows on a server that does not count them, the cache on a
 * storage engine without one — is not offered, rather than drawn empty.
 */
export function offeredViews(views: readonly ChartView[], newest: Sample | undefined): ChartView[] {
  if (!newest) return [...views]
  return views.filter((entry) => entry.sources.some((source) => sourced(newest, source)))
}

const PERCENT_DOMAIN: [number, number] = [0, 100]
const PERCENT_TICKS = [0, 25, 50, 75, 100]

/** A rate on the axis: as many decimals as tell two ticks apart, and no more. */
function rateTick(value: number): string {
  if (value >= 10 || value === 0) return `${perSecond(value)}/s`
  return `${Number(value.toFixed(value < 1 ? 2 : 1))}/s`
}

/** How a unit's numbers are printed: in the tooltip and the legend, and shorter on the axis. */
export const CHART_UNITS: Record<
  ChartUnit,
  {
    unit?: string
    format?: (value: number) => string
    axisFormat?: (value: number) => string
    domain?: [number, number]
    yTicks?: number[]
    /**
     * The axis is stepped by the page (`roundTicks`) rather than fitted by
     * the chart: `whole` for a unit that has no fractions. A scale fitted to
     * three sessions put its ticks at 2.25 and 1.5 and printed "3, 2, 2, 1".
     */
    stepped?: "whole" | "round"
  }
> = {
  count: { format: (value) => compactCount(value, { exactBelow: 10_000 }), stepped: "whole" },
  rate: { format: (value) => `${perSecond(value)}/s`, axisFormat: rateTick, stepped: "round" },
  bytes: { format: (value) => bytes(value), axisFormat: (value) => bytes(value, 0) },
  bytesRate: { format: (value) => rate(value), axisFormat: (value) => `${bytes(value, 0)}/s` },
  percent: { unit: "%", domain: PERCENT_DOMAIN, yTicks: PERCENT_TICKS },
}

/**
 * The ticks of an axis that starts at zero and ends on a round figure at or
 * past `max`: at most five of them, a step of one, two or five times a power
 * of ten apart (and never less than one where the unit has no fractions).
 * A window with nothing above zero still gets an axis: zero to one.
 */
export function roundTicks(max: number, whole: boolean): number[] {
  if (!(max > 0)) return [0, 1]
  const rough = max / 4
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = Math.max(
    whole ? 1 : 0,
    [1, 2, 5, 10].map((times) => times * power).find((size) => size >= rough) ?? rough,
  )
  const count = Math.ceil(max / step - 1e-9)
  // Multiplied out, not added up: 0.1 three times over is not 0.3.
  return Array.from({ length: count + 1 }, (_, index) => Number((index * step).toPrecision(12)))
}

/** The largest figure any of the drawn lines reaches in the rows on screen. */
export function highest(
  rows: readonly Record<string, unknown>[],
  series: readonly { key: string }[],
): number {
  let top = 0
  for (const row of rows) {
    for (const line of series) {
      const value = row[line.key]
      if (typeof value === "number" && value > top) top = value
    }
  }
  return top
}

/**
 * The rows a view has something to draw in. A rate belongs to the interval
 * that ends at a sample, so the first row of a view made only of rates is
 * empty — and a line with one value and an empty row before it is a line of
 * one point the chart does not draw. Without that row the one point is the
 * whole plot, and is drawn as the dot it is.
 */
export function drawnRows<Row extends Record<string, unknown>>(
  rows: readonly Row[],
  series: readonly { key: string }[],
): Row[] {
  return rows.filter((row) => series.some((line) => typeof row[line.key] === "number"))
}
