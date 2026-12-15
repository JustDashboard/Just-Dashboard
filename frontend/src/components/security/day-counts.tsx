"use client"

import { readingLook, readingShown } from "@/components/logs/logs-model"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import type { LensReading } from "@/lib/log/lenses"
import { Bone } from "@/components/bone"
import { PanelHeader } from "@/components/panel"
import { TileTrend } from "@/components/sparkline"
import { StatButton, StatGrid, StatTile, TileBand } from "@/components/stat-tile"

/**
 * A log's counts over its window, as the page's headline: each reading's
 * figure at the figure's size in its own hue, the window's shape under it,
 * and what it counts. A press opens the log on the lines the figure counts;
 * where the page passes `pressed` and toggles it (sshd), pressed again lets
 * the narrowing go. A log lens's counts, which is where a row of tiles stays
 * (`stat-tile.tsx`).
 *
 * They were a table of four rows of 13px text under the ways a login gets in
 * (0.9.22), and before that `ReadingLine`s two across. The operator, 13 Dec
 * 2026, on the SSH page: "more important stuff larger and more up top". What
 * the last day made of the ways in is what the page is opened to see, so it
 * stands under what needs attention, as four figures read in one sweep.
 *
 * Every state is the tile's one height: a reading that has not landed is a
 * dash over an empty band, so a figure arriving moves nothing.
 *
 * A section, a title and a hairline over the tiles, with no box around them
 * (D6): a frame is a table's, and `StatGrid`'s own rule is that a run of
 * figures reads as readings on the page, not as a box of them.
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
  /** The reading the log is narrowed to now, read from the log's own filter. */
  pressed?: string
  /** Opens the log on the lines a reading counts. */
  onPick?: (reading: LensReading) => void
  actions?: React.ReactNode
  slot?: string
}) {
  return (
    <section data-slot={slot} className="flex min-w-0 flex-col gap-4">
      <PanelHeader plain title={title} actions={actions} />
      <StatGrid columns={4} dense role="group" aria-label={title}>
        {readings.tiles.map(({ reading, figure }) => {
          const { value, text } = readingShown(reading, figure, readings.window)
          const hue = hues?.[reading.id] ?? readingLook(reading, figure ? value : 0).hue
          const on = pressed === reading.id
          const hint =
            figure && value === 0 && reading.requires
              ? `Logged only with ${reading.requires} set`
              : reading.hint
          // The press is named by the words the tile shows, in their order,
          // then what it does (label in name, WCAG 2.5.3): a tile named only
          // "Show the lines behind failed attempts" is not found by a person
          // who says "Failed attempts 8".
          const said = [reading.label, figure ? text : undefined, hint].filter(Boolean).join(" ")
          const tile = (
            <StatTile
              label={reading.label}
              value={
                figure ? (
                  <span data-slot="day-count-figure" style={value > 0 ? { color: hue } : undefined}>
                    {text}
                  </span>
                ) : (
                  <span
                    data-slot="day-count-figure"
                    className="text-muted-foreground"
                    title="No reading yet"
                  >
                    —
                  </span>
                )
              }
              trend={
                <TileBand>
                  {/* A count of nothing draws no flat line in its hue. */}
                  {figure?.series && value > 0 && (
                    <TileTrend
                      values={figure.series}
                      color={hue}
                      label={`${reading.label} over ${readings.window.long}`}
                    />
                  )}
                </TileBand>
              }
              // A lone space draws no line box: the hint's line would go.
              hint={hint ?? "\u00a0"}
            />
          )
          return (
            <div
              key={reading.id}
              data-slot="day-count"
              data-reading={reading.id}
              className="h-full"
            >
              {onPick ? (
                <StatButton
                  label={on ? `${said}, show every line again` : `${said}, show only its lines`}
                  pressed={on}
                  onClick={() => onPick(reading)}
                >
                  {tile}
                </StatButton>
              ) : (
                tile
              )}
            </div>
          )
        })}
      </StatGrid>
    </section>
  )
}

/**
 * The figures while their log is still being found: the same tiles, held,
 * under the same head. `actions` is the head's own command drawn as it will
 * be (disabled), so a head that holds a button on a touch screen is as tall
 * before the figures land as after.
 */
export function DayCountsWaiting({
  title = "Last 24 hours",
  rows = 4,
  actions,
}: {
  title?: string
  rows?: number
  actions?: React.ReactNode
}) {
  return (
    <section aria-hidden data-slot="day-counts" className="flex min-w-0 flex-col gap-4">
      <PanelHeader plain title={title} actions={actions} />
      <StatGrid columns={4} dense>
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="h-full">
            <StatTile
              label={<Bone className="w-24" />}
              value={<span className="text-muted-foreground">—</span>}
              trend={<TileBand />}
              hint={"\u00a0"}
            />
          </div>
        ))}
      </StatGrid>
    </section>
  )
}
