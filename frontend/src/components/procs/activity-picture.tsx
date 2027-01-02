"use client"

import { useMemo } from "react"
import type { ChartConfig } from "@/components/ui/chart"
import { ChipStrip } from "@/components/chips"
import { MetricChart, type Series } from "@/components/metrics/metric-chart"
import { MomentInspector } from "@/components/metrics/moment-inspector"
import { RangePicker } from "@/components/metrics/range-picker"
import { SeriesLegend } from "@/components/metrics/series-legend"
import { Segments } from "@/components/segments"
import { TextShimmer } from "@/components/ui/text-shimmer"
import type { WindowControls } from "@/hooks/use-metrics-window"
import { useIsPhone } from "@/hooks/use-mobile"
import { useWorkloadHistory, type WorkloadWindow } from "@/hooks/use-workloads"
import { RANGES, type RangeKey } from "@/lib/metrics/range"
import {
  LAYER_COLORS,
  liveStack,
  liveWindow,
  NETWORK_COVERS,
  offeredResources,
  REST_COLOR,
  REST_KEY,
  recordedStack,
  stackTotals,
  seriesPoints,
  SHOWN_LAYERS,
  workloadName,
  type Layer,
  type LivePoint,
  type ResourceChoice,
  type ResourceSpec,
  type Stack,
} from "@/lib/metrics/workloads"
import type { NetCoverage, Snapshot } from "@/lib/types"
import { cn } from "@/lib/utils"

/** The windows the Processes page offers: the Metrics page's, less its 6h. */
export type ActivityRange = "live" | "1h" | "24h" | "7d"
export const ACTIVITY_RANGES = RANGES.filter((r) => r.key !== "6h")

/** The chart's series, heaviest first and the rest last, whatever is drawn yet. */
const STACK_SLOTS = [
  ...LAYER_COLORS.slice(0, SHOWN_LAYERS).map((color, i) => ({ id: `w${i}`, color })),
  { id: REST_KEY, color: REST_COLOR },
]

/** The stack's total, as the legend under the chart names it. */
const TOTAL_SERIES: Series = {
  key: "total",
  label: "Total",
  color: "var(--muted-foreground)",
}

/** What each window asks the recorder for; Live asks for the minutes it opens on. */
const WINDOWS: Record<ActivityRange, WorkloadWindow> = {
  live: { range: "15m", points: 15, refreshMs: 0 },
  "1h": { range: "1h", points: 60, refreshMs: 60_000 },
  "24h": { range: "24h", points: 288, refreshMs: 120_000 },
  "7d": { range: "7d", points: 336, refreshMs: 300_000 },
}

export function parseActivityRange(value: unknown): ActivityRange {
  return ACTIVITY_RANGES.some((r) => r.key === value) ? (value as ActivityRange) : "live"
}

/**
 * Who is using the machine, over time: the heaviest workloads stacked, with
 * everything else as the last layer, against the machine's size where it has
 * one. It replaced the Processor / Memory band (`BarReading`, since retired): the
 * band said who was heavy now, and nobody could ask it about 03:00.
 *
 * One control picks the resource, and the same choice ranks the table under
 * it, so there is no second ranking to disagree with the picture. Automatic
 * picks what the host is short of and says why. The range beside it is the
 * Metrics page's picker. Live opens on the minutes the recorder kept and
 * carries on from the table's polls, so it never opens empty on a server
 * that records; with recording off it is the polls alone, and one sentence
 * says the past is not kept.
 *
 * The key is the workloads by name: a press narrows the table to that one
 * (the `group=` filter the band's buttons were). A press on the chart pins a
 * moment, as on Metrics, and the table's place then holds who was heavy then.
 *
 * The frame is drawn at its height from the first render, and the key holds
 * one line while the first read is out, so the table under it never moves.
 */
export function ActivityPicture({
  choice,
  onChoice,
  spec,
  reason,
  networkOffered,
  coverage,
  range,
  onRange,
  polls,
  pinned,
  snapshot,
  selected,
  onSelect,
}: {
  choice: ResourceChoice
  onChoice: (choice: ResourceChoice) => void
  /** The resource in force: the choice, or Automatic's. */
  spec: ResourceSpec
  /** Why Automatic chose it; absent when the reader chose. */
  reason?: string
  /** Whether the server reads the network, so the control may offer it. */
  networkOffered: boolean
  /** What the live network figures cover, from the last poll. */
  coverage?: NetCoverage
  range: ActivityRange
  onRange: (range: ActivityRange) => void
  /** The table's polls as moments of the live picture, oldest first. */
  polls: LivePoint[]
  /** The instant pinned on the chart, epoch ms. */
  pinned: number | null
  snapshot: Snapshot | undefined
  selected: string
  onSelect: (key: string) => void
}) {
  const phone = useIsPhone()
  const history = useWorkloadHistory(WINDOWS[range], spec.measure)
  const series = history.data
  const recording = series?.recording ?? true
  const live = range === "live" || !recording
  const stack: Stack = useMemo(() => {
    if (live) return liveStack(liveWindow(series ? seriesPoints(series) : [], polls))
    return series ? recordedStack(series) : { rows: [], layers: [] }
  }, [live, series, polls])

  const capacity = spec.capacity(snapshot)
  const { chartSeries, config } = useMemo(() => {
    // Every slot from the first render, in stack order. Recharts stacks its
    // areas in the order they first mounted, not the order they are written:
    // Live mounts on the rest alone before its seed lands, and the rest then
    // stayed the floor. An empty slot draws nothing; the key lists layers.
    const byId = new Map(stack.layers.map((layer) => [layer.id, layer]))
    const chartSeries: Series[] = STACK_SLOTS.map((slot) => {
      const layer = byId.get(slot.id)
      return {
        key: slot.id,
        label: layer ? (layer.other ? layer.name : workloadName(layer)) : "",
        color: layer?.color ?? slot.color,
        stack: "workloads",
      }
    })
    const config: ChartConfig = Object.fromEntries(
      chartSeries.map((s) => [s.key, { label: s.label, color: s.color }]),
    )
    return { chartSeries, config }
  }, [stack.layers])
  const peak = useMemo(
    () =>
      stack.rows.reduce(
        (top, row) =>
          Math.max(
            top,
            stack.layers.reduce((sum, layer) => sum + (row[layer.id] ?? 0), 0),
          ),
        0,
      ),
    [stack],
  )
  const reading = !series && history.loading
  // D10's Min / Mean / Max / Now, for what the layers add up to. Each layer's
  // mean is on the key already; a row for each layer would add six lines whose
  // names change with the ranking.
  const totals = useMemo(() => stackTotals(stack), [stack])

  return (
    <div data-slot="activity" className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <Segments
          label="Resource"
          scrollable
          fill={phone}
          value={choice}
          onChange={onChoice}
          options={[
            { value: "auto", label: "Automatic" },
            ...offeredResources(networkOffered).map((r) => ({ value: r.key, label: r.label })),
          ]}
        />
        {reason ? (
          <span className="min-w-0 text-hint wrap-anywhere text-muted-foreground max-sm:order-last">
            {spec.label}, {reason}
          </span>
        ) : (
          spec.key === "network" && (
            // Said once, where the figure is chosen: what counting per
            // connection can see. The reason a reading is missing, when
            // the server gave one, is its title. It wraps on a phone rather
            // than lose its second half, which is the part that warns.
            <span
              data-slot="network-covers"
              className="min-w-0 text-hint text-pretty text-muted-foreground max-sm:order-last sm:flex-[1_1_16rem] sm:leading-tight"
              title={coverage?.reason ?? NETWORK_COVERS}
            >
              {NETWORK_COVERS}
            </span>
          )
        )}
        {/* On a phone the two bars take a line each, and what they answer
            stands last, over the chart. */}
        <span className="max-w-full min-w-0 max-sm:w-full sm:ml-auto">
          {recording ? (
            <RangePicker
              controls={rangeControls(range, onRange)}
              ranges={ACTIVITY_RANGES}
              fill={phone}
            />
          ) : (
            <span className="text-hint text-muted-foreground">
              History is not kept on this server.
            </span>
          )}
        </span>
      </div>
      {/* Reserve the plot before hydration. On a phone the first PID and
          its filters share the screen with the plot. */}
      <div className="flex h-28 min-w-0 flex-col sm:h-45">
        <MetricChart
          rows={stack.rows}
          series={chartSeries}
          config={config}
          height={0}
          stacked
          stackStyle="edge"
          showPeaks={false}
          format={spec.format}
          axisFormat={spec.axisFormat}
          domain={capacity && peak <= capacity.value ? [0, capacity.value] : [0, "auto"]}
          thresholds={capacity ? [{ value: capacity.value, label: capacity.label }] : undefined}
        />
      </div>
      <WorkloadKey
        layers={stack.layers}
        spec={spec}
        selected={selected}
        onSelect={onSelect}
        note={
          reading ? (
            <TextShimmer>Reading the workloads…</TextShimmer>
          ) : history.error && !series ? (
            "The workload history could not be read."
          ) : stack.rows.length === 0 ? (
            live ? (
              spec.key === "network" ? (
                "Measuring the network's first interval…"
              ) : (
                "Measuring the first interval…"
              )
            ) : (
              "Nothing was recorded in this window."
            )
          ) : undefined
        }
      />
      {/* Its height held while there is nothing to sum, so nothing under
          it moves when the first read lands. */}
      <div data-slot="activity-totals" className="min-h-[2.8125rem]">
        <SeriesLegend rows={totals} series={[TOTAL_SERIES]} format={spec.format} />
      </div>
      {/* The Metrics page's moment strip: when, the samples either side, the
          logs around it, and the one press back to now. */}
      {pinned !== null && <MomentInspector samples={stack.rows} release="Back to now" />}
    </div>
  )
}

/**
 * The key: each layer by name, its colour as a dot and its mean over the
 * window. A press narrows the table to that workload and a second press lets
 * it go. On a phone it shares the filters' one scrolling line, so more
 * workloads never push the process list down.
 */
function WorkloadKey({
  layers,
  spec,
  selected,
  onSelect,
  note,
}: {
  layers: Layer[]
  spec: ResourceSpec
  selected: string
  onSelect: (key: string) => void
  note?: React.ReactNode
}) {
  if (note) {
    return (
      <p className="flex min-h-7 items-center text-hint text-muted-foreground sm:min-h-6">{note}</p>
    )
  }
  return (
    <ChipStrip role="list" aria-label="Workloads on the chart" className="min-h-7 sm:min-h-6">
      {layers.map((layer) => {
        const name = layer.other ? layer.name : workloadName(layer)
        const body = (
          <>
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ background: layer.color }}
            />
            <span className="truncate">{name}</span>
            {layer.mean !== null && (
              <span className="numeric text-muted-foreground">{spec.format(layer.mean)}</span>
            )}
          </>
        )
        const pressed = selected === layer.key
        return (
          <div key={layer.id} role="listitem" className="shrink-0">
            {layer.other ? (
              <span className="flex h-7 items-center gap-1.5 px-2 text-hint text-muted-foreground sm:h-6">
                {body}
              </span>
            ) : (
              <button
                type="button"
                aria-pressed={pressed}
                title={pressed ? "Show every workload" : `Only ${name}'s processes`}
                onClick={() => onSelect(pressed ? "" : layer.key)}
                className={cn(
                  "hit-area flex h-7 max-w-56 min-w-0 items-center gap-1.5 rounded-full px-2 text-hint focus-ring transition-colors sm:h-6",
                  pressed
                    ? "bg-chosen text-foreground [--muted-foreground:var(--chosen-note)] forced-colors:outline-2 forced-colors:outline-[Highlight]"
                    : "hover:bg-row-hover",
                )}
              >
                {body}
              </button>
            )}
          </div>
        )
      })}
    </ChipStrip>
  )
}

/** The Metrics page's range picker over a range this page keeps itself: no zoom here. */
function rangeControls(
  range: ActivityRange,
  onRange: (range: ActivityRange) => void,
): WindowControls {
  const none = () => {}
  return {
    window: { key: range },
    zoomed: false,
    depth: 0,
    setRange: (key: RangeKey) => onRange(parseActivityRange(key)),
    zoomTo: none,
    zoomOut: none,
    reset: none,
    pan: none,
  }
}
