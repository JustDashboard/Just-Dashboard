"use client"

import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { cn } from "@/lib/utils"
import { getCrosshair, getServerCrosshair, subscribeCrosshair } from "@/lib/metrics/crosshair"
import { seriesFormat, type ChartRowLike, type Series } from "@/components/metrics/metric-chart"

/**
 * The numbers under a chart.
 *
 * A legend that only names its colours wastes the row. Grafana's answer — min,
 * mean, max and last per series — is the right one, because those four figures
 * answer most of what anyone asks a chart: how bad did it get, is that normal
 * for this window, and where is it now.
 *
 * The column that makes it more than a copy is **At cursor**: while the
 * pointer is over any chart on the page, every legend on the page switches to
 * the value its series held at that instant. So reading "what was memory doing
 * during that CPU spike" is a matter of hovering the spike and looking down,
 * rather than aligning two graphs by eye.
 *
 * Memoised with the plot it sits under (`MetricChart`): a panel re-rendered
 * for the live figure in its head has no new rows, and no new legend.
 */
export const SeriesLegend = memo(function SeriesLegend({
  rows,
  series,
  format,
  unit,
  lastLabel = "Now",
  className,
}: {
  rows: ChartRowLike[]
  series: Series[]
  format?: (value: number) => string
  unit?: string
  lastLabel?: string
  className?: string
}) {
  const { ts: hovered } = useSyncExternalStore(subscribeCrosshair, getCrosshair, getServerCrosshair)

  const stats = useMemo(() => summarise(rows, series), [rows, series])
  // The nearest row rather than an exact match: the charts on a page are
  // bucketed independently, so the instant the pointer is over in one of them
  // rarely lands exactly on another's bucket boundary.
  const cursor = useMemo(
    () => (hovered === null ? null : nearestRow(rows, hovered)),
    [rows, hovered],
  )

  // A long series name or larger text can still need a sideways scroll.
  // Only then does the legend need its own keyboard stop. A new reading
  // can change the table's width without changing the plot's.
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollable, setScrollable] = useState(false)
  const hasRows = rows.length > 0
  useEffect(() => {
    const node = scroller.current
    if (!hasRows || !node || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() =>
      setScrollable(node.scrollWidth > node.clientWidth + 1),
    )
    observer.observe(node)
    if (node.firstElementChild) observer.observe(node.firstElementChild)
    return () => observer.disconnect()
  }, [hasRows])

  if (!hasRows) return null

  // Keep the current reading at the plot's right edge even when the
  // history needs more room. What marks it off, a hairline before it and the
  // ground out to the edge after it, is painted: a border or a padding would
  // widen the table, which then stayed scrolling at a width it fits.
  const latest = cn(
    "sticky right-0",
    scrollable && "bg-card shadow-[inset_1px_0_0_var(--hairline),0.5rem_0_0_var(--card)]",
  )

  return (
    <div
      ref={scroller}
      data-slot="series-legend"
      role={scrollable ? "group" : undefined}
      aria-label={scrollable ? "Chart readings, scroll horizontally" : undefined}
      tabIndex={scrollable ? 0 : undefined}
      className={cn(
        "@container/legend min-w-0 overflow-x-auto",
        // The figures slide under the current reading, so it is painted, and
        // the edges fade into the same paint. On the page's own ground, a soft
        // light rather than a colour, any paint shows as a block: a legend that
        // scrolls has a ground of its own, which in a group is the group's. It
        // hangs over both edges by what it pads, so the words stay on the
        // plot's and the table keeps the width it was measured in.
        scrollable &&
          "scroll-affordance -mx-2 rounded-choice bg-card px-2 focus-ring-inset [--panel-ground:var(--card)]",
        className,
      )}
    >
      <table
        className={cn(
          "w-full border-separate border-spacing-0 text-hint whitespace-nowrap",
          // Four rates with units, and In / Out, fit a phone when the label
          // and figures share smaller gaps, a 360px one a step down in size,
          // and a 320px one at the smallest the type goes with a thin space
          // before each unit.
          "@max-sm/legend:[&_tr>:first-child]:pr-0 @max-sm/legend:[&_tr>:not(:first-child)]:pl-1.5",
          "@max-[21.5rem]/legend:text-micro",
          "@max-2xs/legend:text-[0.6875rem] @max-2xs/legend:[word-spacing:-0.1em] @max-2xs/legend:[&_tr>:not(:first-child)]:pl-1",
        )}
      >
        <thead>
          {/* Micro, and with no rule under it. The header is a key to four
              columns of two-digit numbers, not a table heading — at hint size
              with a border below it, it read as the panel's second title. */}
          <tr className="text-micro text-muted-foreground">
            <th className="pb-1 text-left font-normal">
              <span className="sr-only">Series</span>
            </th>
            <th className="pb-1 pl-3 text-right font-normal">Min</th>
            <th className="pb-1 pl-3 text-right font-normal">Mean</th>
            <th className="pb-1 pl-3 text-right font-normal">Max</th>
            {/* The header changes with the pointer rather than a column
                appearing and disappearing, which would shift the other three
                sideways every time the mouse crossed a chart. */}
            <th
              className={cn(
                "pb-1 pl-3 text-right font-normal",
                latest,
                cursor && "text-foreground",
              )}
            >
              {cursor ? "At cursor" : lastLabel}
            </th>
          </tr>
        </thead>
        <tbody>
          {series.map((s) => {
            const stat = stats[s.key]
            if (!stat) return null
            const render = seriesFormat(s.format, format, unit)
            const trailing = cursor ? numberAt(cursor, s.key) : stat.last
            return (
              <tr key={s.key} className="group/legend">
                <td className="py-px pr-2 @max-sm/legend:whitespace-normal">
                  <span className="flex min-w-0 items-center gap-1.5 @max-2xs/legend:gap-1">
                    <span
                      aria-hidden
                      className="size-2 shrink-0 rounded-full @max-2xs/legend:size-1.5"
                      style={{ background: s.color }}
                    />
                    <span className="text-muted-foreground group-hover/legend:text-foreground">
                      {s.label}
                    </span>
                  </span>
                </td>
                <td className="numeric py-px pl-3 text-right text-faint">{render(stat.min)}</td>
                <td className="numeric py-px pl-3 text-right text-muted-foreground">
                  {render(stat.mean)}
                </td>
                {/* The max is the figure the whole peaks apparatus exists to
                    preserve, so it is the one drawn at full contrast. */}
                <td className="numeric py-px pl-3 text-right font-medium">{render(stat.max)}</td>
                <td
                  className={cn(
                    "numeric py-px pl-3 text-right",
                    latest,
                    cursor ? "font-medium text-foreground" : "text-muted-foreground",
                  )}
                >
                  {trailing === null ? "—" : render(trailing)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
})

type Stat = { min: number; mean: number; max: number; last: number | null }

/**
 * Min, mean and max per series.
 *
 * The max reads the peak column where a series has one: on a downsampled
 * window the mean column's own maximum is the largest *average*, which is
 * exactly the figure that hides a spike. Reporting that as "Max" would undo
 * the reason the backend stores peaks at all.
 */
function summarise(rows: ChartRowLike[], series: Series[]): Record<string, Stat> {
  const out: Record<string, Stat> = {}
  for (const s of series) {
    let min = Infinity
    let max = -Infinity
    let sum = 0
    let count = 0
    let last: number | null = null

    for (const row of rows) {
      const value = numberAt(row, s.key)
      if (value === null) continue
      if (value < min) min = value
      sum += value
      count++
      last = value
      const peak = s.peakKey ? numberAt(row, s.peakKey) : null
      const high = peak !== null && peak > value ? peak : value
      if (high > max) max = high
    }
    if (count === 0) continue
    out[s.key] = { min, mean: sum / count, max, last }
  }
  return out
}

function numberAt(row: ChartRowLike, key: string): number | null {
  const value = row[key]
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function nearestRow(rows: ChartRowLike[], ts: number): ChartRowLike | null {
  if (rows.length === 0) return null

  // Binary search, not a scan: this runs for every legend on the page every
  // time the pointer moves to a new bucket, and a linear pass over ten
  // legends' worth of 240 rows is work done sixty times a second to find a
  // number that is already sorted.
  let lo = 0
  let hi = rows.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].ts < ts) lo = mid + 1
    else hi = mid
  }
  // The search lands on the first row at or after ts; its predecessor may be
  // closer.
  let best = rows[lo]
  let bestGap = Math.abs(best.ts - ts)
  if (lo > 0) {
    const before = rows[lo - 1]
    const gap = Math.abs(before.ts - ts)
    if (gap < bestGap) {
      best = before
      bestGap = gap
    }
  }
  // Tolerance is one bucket, not a share of the window. A seven-day chart's
  // window is 168 hours wide, so any fraction of it large enough to be useful
  // on a one-hour chart would here accept a row from the middle of yesterday
  // and print it as the value under the cursor. A bucket is the resolution
  // this series actually has, and beyond it there is nothing honest to show.
  return bestGap <= bucketOf(rows) ? best : null
}

function bucketOf(rows: ChartRowLike[]): number {
  if (rows.length < 2) return 60_000
  const span = rows[rows.length - 1].ts - rows[0].ts
  // A little over one bucket: the charts on a page are bucketed independently,
  // so the hovered instant rarely lands exactly on this series' boundary.
  return Math.max((span / (rows.length - 1)) * 1.5, 2_000)
}
