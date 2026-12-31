"use client"

import { Bone } from "@/components/bone"
import { ChipCount, FilterChip } from "@/components/chips"
import { Check } from "@/components/icons"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import { readingShown } from "@/components/logs/logs-model"
import { PanelHeader } from "@/components/panel"
import type { LensReading } from "@/lib/log/lenses"
import { cn } from "@/lib/utils"

// One group of label and figure rather than four chips: the counts are one
// reading of the day, and a face under each drew them as four controls louder
// than the tables they lead to. All four stay visible, on one, two or four
// columns of a set width, so a figure landing moves no other. The wash of a
// pressed or hovered count reaches past the words, which keep the page's edge.
const filters =
  "-ml-2 grid min-w-0 max-w-2xl grid-cols-1 gap-x-2 @3xs/counts:grid-cols-2 @2xl/counts:grid-cols-4"
const size = "min-h-9 min-w-0 px-2 pointer-coarse:min-h-11"
const title = "Last 24 hours"

type Props = {
  readings: LensReadingsState
  /** Omit for an action. A toggle with no active filter passes null. */
  pressed?: string | null
  onPick: (reading: LensReading) => void
  actions: React.ReactNode
}

/** Each count opens its log lines, as its underline says. Press the selected SSH filter to clear it. */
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
                    "h-full w-full flex-wrap content-center items-baseline gap-y-0.5 rounded-lg border-0 py-1.5 text-left whitespace-normal pointer-coarse:justify-start",
                    !selected && "bg-transparent hover:bg-fill",
                  )}
                  aria-label={`${reading.label} ${count}, ${action}`}
                  title={figure ? reading.hint : "No reading yet"}
                  selected={pressed === undefined ? undefined : selected}
                  onClick={() => onPick(reading)}
                >
                  <span className="min-w-0 wrap-anywhere">{reading.label}</span>{" "}
                  <ChipCount
                    className={cn(
                      "min-w-0 text-body font-semibold wrap-anywhere",
                      !selected && figure && value > 0 ? "text-foreground" : "text-current",
                    )}
                  >
                    <span
                      data-slot="day-count-figure"
                      className={cn(figure && "underline decoration-1 underline-offset-2")}
                    >
                      {count}
                    </span>
                  </ChipCount>
                  {selected && (
                    <Check aria-hidden className="size-3.5 shrink-0 self-center text-current" />
                  )}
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
          <li key={index} className={cn(size, "flex items-center gap-1.5")}>
            <Bone className="w-20 max-w-2/3" />
            <Bone className="w-4" />
          </li>
        ))}
      </ul>
    </section>
  )
}
