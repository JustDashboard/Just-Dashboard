"use client"

import { Bone } from "@/components/bone"
import { ChipCount, FilterChip } from "@/components/chips"
import { Check } from "@/components/icons"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import { readingShown } from "@/components/logs/logs-model"
import { PanelHeader } from "@/components/panel"
import type { LensReading } from "@/lib/log/lenses"
import { cn } from "@/lib/utils"

// All four filters stay visible, including the last one when there is no room
// for a scrolling strip. At large text sizes the figure can take its own line.
const filters =
  "grid min-w-0 max-w-2xl grid-cols-1 gap-2 @3xs/counts:grid-cols-2 @2xl/counts:grid-cols-4"
const size = "min-h-9 min-w-0 pointer-coarse:min-h-11"
const title = "Last 24 hours"

type Props = {
  readings: LensReadingsState
  /** Omit for an action. A toggle with no active filter passes null. */
  pressed?: string | null
  onPick: (reading: LensReading) => void
  actions: React.ReactNode
}

/** Each count opens its log lines. Press the selected SSH filter to clear it. */
export function DayCounts({ readings, pressed, onPick, actions }: Props) {
  return (
    <section data-slot="day-counts" className="@container/counts flex min-w-0 flex-col">
      <PanelHeader plain title={title} actions={actions} />
      <div role="group" aria-label={title}>
        <ul data-slot="day-filters" className={filters}>
          {readings.tiles.map(({ reading, figure }) => {
            const { value, text } = readingShown(reading, figure, readings.window)
            const count = figure ? text : "—"
            const selected = pressed === reading.id
            const action = selected ? "show every line again" : "show only its lines"
            return (
              <li
                key={reading.id}
                data-slot="day-count"
                data-reading={reading.id}
                className="min-w-0"
              >
                <FilterChip
                  className={cn(
                    size,
                    "h-full w-full flex-wrap justify-between gap-y-0.5 py-1.5 text-left whitespace-normal pointer-coarse:justify-between",
                  )}
                  aria-label={`${reading.label} ${count}, ${action}`}
                  title={figure ? reading.hint : "No reading yet"}
                  selected={pressed === undefined ? undefined : selected}
                  onClick={() => onPick(reading)}
                >
                  <span className="min-w-0 wrap-anywhere">{reading.label}</span>{" "}
                  {selected && <Check aria-hidden className="size-3.5 shrink-0 text-current" />}
                  <ChipCount
                    className={cn(
                      "ml-auto min-w-0 text-body font-semibold wrap-anywhere",
                      !selected && figure && value > 0 ? "text-foreground" : "text-current",
                    )}
                  >
                    <span data-slot="day-count-figure">{count}</span>
                  </ChipCount>
                </FilterChip>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}

export function DayCountsWaiting({ actions }: Pick<Props, "actions">) {
  return (
    <section aria-hidden data-slot="day-counts" className="@container/counts flex min-w-0 flex-col">
      <PanelHeader plain title={title} actions={actions} />
      <ul data-slot="day-filters" className={filters}>
        {Array.from({ length: 4 }, (_, index) => (
          <li key={index} className={cn(size, "flex items-center gap-3 rounded-lg border px-2.5")}>
            <Bone className="w-20 max-w-2/3" />
            <Bone className="ml-auto w-4" />
          </li>
        ))}
      </ul>
    </section>
  )
}
