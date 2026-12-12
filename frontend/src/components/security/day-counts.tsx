"use client"

import { readingLook, readingShown } from "@/components/logs/logs-model"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import type { LensReading } from "@/lib/log/lenses"
import { Bone } from "@/components/bone"
import { Panel, PanelHeader } from "@/components/panel"
import { TileTrend } from "@/components/sparkline"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cn } from "@/lib/utils"

/**
 * A log's counts over its window, a row per reading: its name, the figure in
 * the reading's own hue, the window's shape beside the figure, and what it
 * counts. The name is the row's button: it opens the log on the lines the
 * figure counts.
 *
 * These were `ReadingLine`s two across, each with its words at one end and
 * its trend at the other: on a wide sheet the shape stood half a screen from
 * the figure it drew. In a table the three are neighbours at every width,
 * and the block is as wide as the tables it stands among.
 *
 * Every state is the row's one height: a reading that has not landed is a
 * dash with no trend, so a figure arriving moves nothing.
 */
export function DayCounts({
  title = "Last 24 hours",
  readings,
  hues,
  pressed,
  onPick,
  actions,
  slot = "day-counts",
}: {
  title?: string
  /** From `useLensReadings`: the lens's readings, with or without figures yet. */
  readings: LensReadingsState
  /** A reading's own hue (§10), by id; without one it takes its tone's. */
  hues?: Record<string, string>
  /** The reading the log is narrowed to now. */
  pressed?: string
  /** Opens the log on the lines a reading counts. */
  onPick?: (reading: LensReading) => void
  actions?: React.ReactNode
  slot?: string
}) {
  return (
    // Its columns follow the panel's width, not the window's: beside the
    // sidebar on a tablet the panel is a phone's width, and the window's
    // breakpoints left the last column cut at its edge.
    <Panel framed data-slot={slot} className="@container">
      <PanelHeader title={title} actions={actions} />
      <Table aria-label={title}>
        <TableHeader>
          <TableRow>
            <TableHead className="w-44 pl-5 @2xl:w-56">Counted</TableHead>
            <TableHead className="w-24 text-right">Lines</TableHead>
            <TableHead className="w-36 @2xl:w-56">
              <span className="sr-only">Trend</span>
            </TableHead>
            <TableHead className="hidden pr-5 @3xl:table-cell">
              <span className="sr-only">What it counts</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {readings.tiles.map(({ reading, figure }) => {
            const { value, text } = readingShown(reading, figure, readings.window)
            const hue = hues?.[reading.id] ?? readingLook(reading, figure ? value : 0).hue
            const name = reading.label.toLowerCase()
            const on = pressed === reading.id
            return (
              <TableRow key={reading.id} data-slot="day-count" data-reading={reading.id}>
                <TableCell className="pl-5 font-medium">
                  {onPick ? (
                    <button
                      type="button"
                      onClick={() => onPick(reading)}
                      aria-pressed={on}
                      aria-label={
                        on
                          ? `Show every line again, not only the ${name}`
                          : `Show the lines behind ${name}`
                      }
                      className={cn(
                        "rounded-sm text-left focus-ring hover:underline",
                        on && "underline",
                      )}
                    >
                      {reading.label}
                    </button>
                  ) : (
                    reading.label
                  )}
                </TableCell>
                <TableCell
                  className="numeric text-right font-medium"
                  style={figure && value > 0 ? { color: hue } : undefined}
                >
                  {figure ? (
                    text
                  ) : (
                    <span className="text-muted-foreground" title="No reading yet">
                      —
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  {/* The trend's box is held without one, so a row is one height;
                      a count of nothing draws no flat line in its hue. */}
                  <span className="block h-9 w-full">
                    {figure?.series && value > 0 && (
                      <TileTrend
                        values={figure.series}
                        color={hue}
                        label={`${reading.label} over ${readings.window.long}`}
                      />
                    )}
                  </span>
                </TableCell>
                <TableCell className="hidden max-w-0 truncate pr-5 text-muted-foreground @3xl:table-cell">
                  {figure && value === 0 && reading.requires
                    ? `Logged only with ${reading.requires} set`
                    : reading.hint}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Panel>
  )
}

/** The table while its log is still being found: the same rows, held. */
export function DayCountsWaiting({
  title = "Last 24 hours",
  rows = 4,
}: {
  title?: string
  rows?: number
}) {
  return (
    <Panel framed aria-hidden data-slot="day-counts" className="@container">
      <PanelHeader title={title} />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-44 pl-5 @2xl:w-56">Counted</TableHead>
            <TableHead className="w-24 text-right">Lines</TableHead>
            <TableHead className="w-36 @2xl:w-56" />
            <TableHead className="hidden pr-5 @3xl:table-cell" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: rows }, (_, index) => (
            <TableRow key={index}>
              <TableCell className="pl-5">
                <Bone className="w-28" />
              </TableCell>
              <TableCell className="text-right text-muted-foreground">—</TableCell>
              <TableCell>
                <span className="block h-9 w-full" />
              </TableCell>
              <TableCell className="hidden pr-5 @3xl:table-cell" />
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  )
}
