"use client"

import { memo, useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from "react"
import { clockAt, dateFormatter, dayAt, minuteAt, percent, timestamp } from "@/lib/format"
import {
  getCrosshair,
  getServerCrosshair,
  pinCrosshair,
  unpinCrosshair,
  subscribeCrosshair,
} from "@/lib/metrics/crosshair"
import type { MetricEvent } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useNearViewport } from "@/hooks/use-near-viewport"
import { MetricPlot, type PlotMark, type PlotThreshold } from "@/components/metrics/metric-plot"

/**
 * One measurement drawn on a chart.
 *
 * `peakKey` is the companion series holding the bucket's maximum. It is
 * declared here rather than drawn by the caller so that every chart in the
 * dashboard renders a peak the same way — behind its mean, in its mean's
 * colour, because it is the same measurement at a finer resolution and not a
 * second quantity.
 */
export type Series = {
  key: string
  label: string
  color: string
  /** Areas read as volume, lines as level. Default is a line. */
  kind?: "area" | "line"
  peakKey?: string
  /** Stack id. Series sharing one are drawn as a filled 100% breakdown. */
  stack?: string
  /** Overrides the chart-wide formatter for this series' numbers. */
  format?: (value: number) => string
}

export type ChartRowLike = { ts: number } & Record<string, unknown>

/**
 * How one series' numbers are printed, wherever they are printed.
 *
 * The y-axis gutter, the tooltip and the legend each need this, and each had
 * written its own `unit === "%" ? `${v}${unit}` : format(v)`. That fallback
 * concatenates the raw double: every percentage chart on /metrics that did not
 * pass an explicit `format` reported its minimum as "9.061558297024309%" and
 * its maximum as "91.25299841560013%", in a column headed by a mean that *was*
 * rounded — so the one number the reader could compare was the one that
 * disagreed with its neighbours.
 *
 * A percentage gets one decimal. Not zero: pressure and steal live between 0
 * and 5, where rounding to whole numbers reports every interesting value as
 * "0%". Not variable-by-magnitude either — a column whose precision changes
 * per row cannot be read down.
 */
export function seriesFormat(
  own: ((value: number) => string) | undefined,
  format: ((value: number) => string) | undefined,
  unit: string | undefined,
): (value: number) => string {
  if (own) return own
  if (format) return format
  if (unit === "%") return (v) => percent(v, 1)
  return (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2))
}

/**
 * The chart every metric on this dashboard is drawn with.
 *
 * It exists because the alternative — each panel assembling its own chart
 * — is how the four charts on the old Overview page ended up with three
 * different tooltip formats and no way to compare a moment across them. The
 * behaviours worth having are all cross-cutting:
 *
 *  - a **shared crosshair**, so hovering one chart marks the same instant on
 *    every other chart on the page;
 *  - **drag to zoom**, because a range picker with five fixed windows cannot
 *    answer "what happened between 03:10 and 03:25";
 *  - **event markers**, so a step in a line can be read next to the deploy
 *    that caused it;
 *  - a **time-scaled x-axis**, so a gap in the record is a gap of the right
 *    width rather than two points drawn side by side.
 *
 * The axis is numeric-over-time rather than a category axis of pre-formatted
 * labels. A category axis spaces every bucket equally, which quietly lies
 * whenever the record has a hole in it — four hours of downtime and four
 * seconds of it look identical.
 *
 * It is two parts, and the split is what a page of charts costs. This one is
 * the frame: the box at its height, the keyboard, the pinned reading and what
 * the readout says. `MetricPlot` is the drawing, and it is drawn only for a
 * chart the reader can see or is about to:
 *
 *  - **memoised**, so a panel re-rendered for the live figure in its head does
 *    not redraw a plot whose rows did not change. On Metrics five of the
 *    eleven charts carry such a head and were redrawn on every two-second
 *    frame of the socket;
 *  - **mounted when it comes near the view** (`useNearViewport`), so opening
 *    the page draws the charts of its first screen and a half rather than all
 *    eleven in one blocked second;
 *  - **held while it is away**: a plot scrolled out of reach keeps the frame
 *    it last drew and takes the current one when it comes back.
 *
 * The frame is in the page from the first render at the chart's full height,
 * so a plot arriving in it moves nothing.
 */
type MetricChartProps = {
  rows: ChartRowLike[]
  series: Series[]
  height?: number
  /** Y domain. Omit to fit the data from zero. */
  domain?: [number | string, number | string]
  /**
   * Y ticks, for a domain that would otherwise split into unround steps —
   * a scale fitted a little above a memory limit read "143 / 286 / 429 MB".
   */
  yTicks?: number[]
  unit?: string
  format?: (value: number) => string
  /**
   * Tick labels, when the full format is too wide for an axis.
   *
   * "585.9 KB/s" takes a gutter as wide as a tenth of the plot. The axis only
   * has to establish the scale — the legend and the tooltip are where an exact
   * figure with its units belongs — so it gets a shorter form of the same
   * number.
   */
  axisFormat?: (value: number) => string
  events?: MetricEvent[]
  /** Called with the dragged window. Absent disables zooming on this chart. */
  onZoom?: (from: number, to: number) => void
  showPeaks?: boolean
  /** True when the series stack into one 100% breakdown. */
  stacked?: boolean
  /**
   * How a stack is drawn. `solid` (the default) is blocks of each series'
   * colour, where the block is the quantity read. `edge` is a line along each
   * layer's top over a faint tint, for a stack that sits among other content
   * and should be told apart by its edges rather than shout in solid colour
   * (Processes' picture of workloads).
   */
  stackStyle?: "solid" | "edge"
  /** Horizontal lines marking where a value stops being acceptable. */
  thresholds?: PlotThreshold[]
  /**
   * A fixed y-axis gutter, for charts stacked in one column and read against
   * each other, whose plots then start on one line. Fitted to the labels when
   * absent.
   */
  axisWidth?: number
}

export const MetricChart = memo(function MetricChart({
  rows,
  series,
  height = 190,
  domain,
  yTicks,
  unit,
  format,
  axisFormat,
  events,
  onZoom,
  showPeaks = true,
  stacked = false,
  stackStyle = "solid",
  thresholds,
  axisWidth,
}: MetricChartProps) {
  const chartId = useId()
  const [nearRef, near] = useNearViewport<HTMLDivElement>()
  // Once drawn a plot stays: unmounting it on the way out would pay for the
  // whole drawing again on the way back, and it holds still while away.
  const [seen, setSeen] = useState(false)
  if (near && !seen) setSeen(true)
  useEffect(() => () => unpinCrosshair(), [])

  // An event outside the drawn window would stand at an edge and read as
  // something that happened at the start of the chart.
  const marks = useMemo<Mark[]>(() => {
    if (!events?.length || !rows.length) return NO_MARKS
    const [from, to] = [rows[0].ts, rows[rows.length - 1].ts]
    return events
      .map((event) => ({ event, ts: new Date(event.ts).getTime(), color: eventColor(event) }))
      .filter((m) => !Number.isNaN(m.ts) && m.ts >= from && m.ts <= to)
  }, [events, rows])
  const timeLabel = tickFormatterFor(rows)
  // No trailing zeros in the gutter: "25.0%" beside "50.0%" spends four
  // characters saying nothing the scale did not already say. Not rounded to
  // whole numbers either: on a 0–1% scale every tick read "0%".
  const valueLabel = useCallback(
    (value: number) =>
      unit === "%"
        ? `${Number(value.toFixed(2))}${unit}`
        : (axisFormat ?? seriesFormat(undefined, format, unit))(value),
    [unit, format, axisFormat],
  )
  const readout = useCallback(
    (row: ChartRowLike) => (
      <MetricTooltip
        row={row}
        series={series}
        showPeaks={showPeaks}
        format={format}
        unit={unit}
        events={marks}
      />
    ),
    [series, showPeaks, format, unit, marks],
  )

  return (
    // A floor, not a fixed height. Panels laid out side by side stretch to the
    // tallest in the row, and with `height` fixed the surplus fell between the
    // plot and its legend as a band of nothing — widest exactly where one panel
    // carries a footer strip and its neighbour does not. The surplus goes to
    // the plot instead, so the space a row is already occupying is spent on the
    // data rather than on a gap.
    <div
      ref={nearRef}
      tabIndex={0}
      role="group"
      data-slot="metric-chart"
      aria-label={`${series
        .map((series) => series.label)
        .filter(Boolean)
        .join(
          ", ",
        )} chart. Click or press Enter to pin a moment; arrow keys inspect samples; Escape releases it.`}
      className="relative w-full flex-1 focus-ring-inset"
      style={{ minHeight: height }}
      onKeyDown={(event) => {
        if (
          event.target !== event.currentTarget ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          !rows.length
        )
          return
        const current = getCrosshair().ts
        const at =
          current === null
            ? rows.length - 1
            : rows.reduce(
                (best, row, index) =>
                  Math.abs(row.ts - current) < Math.abs(rows[best].ts - current) ? index : best,
                0,
              )
        if (event.key === "Escape") {
          event.preventDefault()
          unpinCrosshair()
        } else if (["ArrowLeft", "ArrowRight", "Home", "End", "Enter", " "].includes(event.key)) {
          event.preventDefault()
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? rows.length - 1
                : Math.max(
                    0,
                    Math.min(
                      rows.length - 1,
                      at + (event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0),
                    ),
                  )
          pinCrosshair(rows[next].ts)
        }
      }}
    >
      <PinnedReading rows={rows} series={series} format={format} unit={unit} />
      {seen && (
        <MetricPlot
          chartId={chartId}
          rows={rows}
          series={series}
          showPeaks={showPeaks}
          stacked={stacked}
          stackStyle={stackStyle}
          domain={domain}
          yTicks={yTicks}
          axisWidth={axisWidth}
          timeLabel={timeLabel}
          valueLabel={valueLabel}
          marks={marks}
          thresholds={thresholds}
          onZoom={onZoom}
          readout={readout}
          near={near}
        />
      )}
    </div>
  )
})

type Mark = PlotMark & { event: MetricEvent }

const NO_MARKS: Mark[] = []

/**
 * The readout for one instant.
 *
 * Every series at that moment in one block, rather than whichever series the
 * pointer happens to be nearest. Comparing "memory was
 * high while the disk was idle" is the entire reason these charts sit on one
 * page, and it cannot be done from a tooltip that shows one line at a time.
 *
 * Peaks are folded into their mean's row as a second figure instead of taking
 * a row of their own: they are the same measurement, and listing them
 * separately doubles the height of the box for no extra fact.
 */
function MetricTooltip({
  row,
  series,
  showPeaks,
  format,
  unit,
  events,
}: {
  row: ChartRowLike
  series: Series[]
  showPeaks: boolean
  format?: (value: number) => string
  unit?: string
  events: Mark[]
}) {
  const label = row.ts
  const at = new Map<string, number>()
  for (const { key, peakKey } of series) {
    for (const drawn of showPeaks && peakKey ? [key, peakKey] : [key]) {
      const value = row[drawn]
      if (typeof value === "number") at.set(drawn, value)
    }
  }
  if (!at.size) return null
  // Every point is on the same bucket, so a marker within half a bucket of it
  // is the event that bucket contains.
  const near = events.filter((m) => Math.abs(m.ts - label) < 1000)
  const peakOf = (s: Series, value: number) => {
    const peak = s.peakKey ? at.get(s.peakKey) : undefined
    return peak !== undefined && peak > value ? peak : undefined
  }
  const peaks = series.some((s) => {
    const value = at.get(s.key)
    return value !== undefined && peakOf(s, value) !== undefined
  })

  return (
    <div className="min-w-[11rem] rounded-lg border border-border-strong bg-popover px-2.5 py-2 text-popover-foreground shadow-md">
      <p className="numeric mb-1.5 text-hint text-muted-foreground">{rowInstant(label)}</p>
      {/* One grid for the block, so the figures stand in columns as wide as
          the longest: a fixed column broke "↑2.4 MB/s" over two lines. */}
      <div
        className={cn(
          "grid items-center gap-x-2 gap-y-1 text-hint whitespace-nowrap",
          peaks
            ? "grid-cols-[auto_minmax(0,1fr)_auto_auto]"
            : "grid-cols-[auto_minmax(0,1fr)_auto]",
        )}
      >
        {series.map((s) => {
          const value = at.get(s.key)
          if (value === undefined) return null
          const peak = peakOf(s, value)
          const render = seriesFormat(s.format, format, unit)
          return (
            <div key={s.key} className="contents">
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-xs"
                style={{ background: s.color }}
              />
              <span className="truncate text-muted-foreground">{s.label}</span>
              <span className="numeric text-right font-medium">{render(value)}</span>
              {/* An empty cell keeps the next line's mark in its own column. */}
              {peaks && (
                <span className="numeric text-right text-muted-foreground">
                  {peak !== undefined && `↑${render(peak)}`}
                </span>
              )}
            </div>
          )
        })}
      </div>
      {near.length > 0 && (
        <div className="mt-2 space-y-0.5">
          {near.map((m, i) => (
            <p key={i} className="flex items-center gap-1.5 text-hint">
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: eventColor(m.event) }}
              />
              <span className="truncate">{m.event.title}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  )
}

/** "Wed 11:46": a tick on a chart of two or three days. */
const weekdayMinuteAt = dateFormatter({
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})

/**
 * How the x-axis labels itself, chosen from the span on screen.
 *
 * A bare clock is right for an hour and ambiguous for a week; a date is right
 * for a week and noise for a minute. Deciding per chart from the data it holds
 * is what lets the same component serve a two-second live feed and a
 * seven-day history without either being illegible.
 *
 * Each is a format built once (`dateFormatter`): every row is a candidate for a
 * label, and a format built per label was a quarter of what this page cost
 * while it sat open.
 */
function tickFormatterFor(rows: ChartRowLike[]): (ts: number) => string {
  if (rows.length < 2) return clockAt
  const span = rows[rows.length - 1].ts - rows[0].ts
  const day = 86_400_000
  if (span > 3 * day) return dayAt
  if (span > day) return weekdayMinuteAt
  if (span > 2 * 3_600_000) return minuteAt
  return clockAt
}

export function eventColor(event: MetricEvent): string {
  if (event.severity === "error") return "var(--destructive)"
  if (event.severity === "warning" || event.kind === "reboot") return "var(--warning)"
  if (event.kind === "deploy") return "var(--chart-3)"
  return "var(--muted-foreground)"
}

/** The full timestamp, which is what a tooltip heading has to say. */
export function rowInstant(ts: number): string {
  return timestamp(new Date(ts).toISOString())
}

function PinnedReading({
  rows,
  series,
  format,
  unit,
}: {
  rows: ChartRowLike[]
  series: Series[]
  format?: (value: number) => string
  unit?: string
}) {
  const moment = useSyncExternalStore(subscribeCrosshair, getCrosshair, getServerCrosshair)
  if (!moment.pinned || moment.ts === null || !rows.length) return null
  const row = rows.reduce((best, row) =>
    Math.abs(row.ts - moment.ts!) < Math.abs(best.ts - moment.ts!) ? row : best,
  )
  return (
    <div
      data-pinned-reading
      className="pointer-events-none absolute top-2 right-2 z-raised max-w-[85%] rounded-lg border border-border-strong bg-popover px-2.5 py-2 text-hint shadow-md"
    >
      <p className="numeric text-muted-foreground">{timestamp(new Date(row.ts).toISOString())}</p>
      {series
        .filter((series) => typeof row[series.key] === "number")
        .map((series) => (
          <p key={series.key} className="flex items-center gap-2">
            {/* The hovered readout's own marks: a pin holds that readout still. */}
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-xs"
              style={{ background: series.color }}
            />
            <span className="text-muted-foreground">{series.label}</span>
            <span className="numeric ml-auto pl-3 font-medium">
              {seriesFormat(series.format, format, unit)(row[series.key] as number)}
            </span>
          </p>
        ))}
    </div>
  )
}
