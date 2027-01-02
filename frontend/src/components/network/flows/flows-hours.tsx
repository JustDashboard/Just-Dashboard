"use client"

import { useState } from "react"
import { Bone } from "@/components/bone"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import type { FlowReport } from "@/lib/network/flows"
import { plural } from "@/lib/format"
import { hasStorage, RetainedSize } from "@/components/network/flows/flows-kept"
import { ObserverQualityReading } from "@/components/network/kernel-observer"
import { UTCTime, dayWords } from "@/components/network/flows/marks"
import { incompleteHour } from "@/components/network/flows/views"

// Use whole rows of the day. A single row fits much sooner with a mouse.
const HOUR = "block h-11 w-full rounded-sm @2xl/hours:pointer-fine:h-7"

/**
 * The twenty-four hours of the day being read, a block each: recorded,
 * recorded with a source that failed, was capped or was left out, or not
 * recorded. The line under the strip reads the chosen hour, at one height
 * whichever it is. Capped coverage cannot tell us whether a missing hour
 * was sampled.
 */
export function FlowsHours({ day, data }: { day: string; data?: FlowReport }) {
  const loading = !data
  const hours = data?.coverageHours ?? []
  const truncated = Boolean(data?.coverageTruncated)
  const byHour = new Map(hours.map((hour) => [new Date(hour.hour).getUTCHours(), hour]))
  const latest = hours.length ? Math.max(...byHour.keys()) : 0
  const [picked, setPicked] = useState<{ day: string; hour: number }>()
  const chosen = picked?.day === day ? picked.hour : latest
  const reading = byHour.get(chosen)
  const stamp = `${day}T${String(chosen).padStart(2, "0")}:00:00Z`
  return (
    <Panel id="flow-hours" aria-label="Recorded hours" className="scroll-mt-6">
      <PanelHeader
        title="Recorded hours"
        count={
          loading ? (
            <Bone className="w-72" />
          ) : hasStorage(data) ? (
            <span data-slot="flow-storage">
              Retained across all days · {plural(data.retainedRows, "row")} ·{" "}
              <RetainedSize data={data} />
            </span>
          ) : undefined
        }
      />
      <PanelBody flush className="@container/hours space-y-2">
        <ol
          aria-hidden={loading || undefined}
          aria-label={`Hours of ${dayWords(day)}, UTC`}
          className="grid grid-cols-4 gap-1 @xs/hours:grid-cols-6 @xl/hours:grid-cols-12 @6xl/hours:grid-cols-24 @2xl/hours:pointer-fine:grid-cols-24"
        >
          {Array.from({ length: 24 }, (_, hour) => {
            if (loading)
              return (
                <li key={hour}>
                  <Skeleton className={HOUR} />
                </li>
              )
            const recorded = byHour.get(hour)
            const label = `${String(hour).padStart(2, "0")}:00`
            return (
              <li key={hour}>
                <button
                  type="button"
                  aria-pressed={chosen === hour}
                  aria-label={
                    recorded
                      ? `${label} UTC, ${recorded.samples} samples${incompleteHour(recorded) ? ", incomplete" : ""}`
                      : `${label} UTC, ${truncated ? "coverage unknown" : "not recorded"}`
                  }
                  title={`${label} UTC`}
                  onClick={() => setPicked({ day, hour })}
                  className={cn(
                    HOUR,
                    "focus-ring transition-opacity hover:opacity-80",
                    !recorded && "bg-meter-track",
                    recorded && !incompleteHour(recorded) && "bg-success/70",
                    recorded && incompleteHour(recorded) && "bg-warning/80",
                    chosen === hour && "outline-2 outline-offset-2 outline-foreground/60",
                  )}
                />
              </li>
            )
          })}
        </ol>
        <div
          data-slot="flow-hour-reading"
          className="flex h-[4.75rem] min-w-0 flex-wrap content-start items-center gap-x-4 text-hint text-muted-foreground sm:h-8 sm:flex-nowrap"
        >
          {loading ? (
            <Skeleton className="h-3 w-72" />
          ) : truncated && !reading ? (
            <span className="sm:truncate">
              Coverage was capped. This hour’s recording is unknown.
            </span>
          ) : hours.length === 0 ? (
            <span className="sm:truncate">
              No retained samples for this period. Recorder downtime and missing hours remain
              unknown.
            </span>
          ) : (
            <>
              <span className="shrink-0 font-mono text-foreground">
                <UTCTime value={stamp} form="hour" /> UTC
              </span>
              {reading ? (
                <>
                  <span className="numeric min-w-0 max-sm:order-last max-sm:basis-full sm:truncate">
                    {reading.samples} samples · {reading.failedSources} failed source reads ·{" "}
                    {reading.truncatedSources} capped · {reading.omittedSources} omitted sources ·{" "}
                    {reading.discardedIntervals} skipped intervals
                  </span>
                  <Popover phoneTitle="Retained observer gaps">
                    <PopoverTrigger asChild>
                      <Button size="xs" variant="ghost" className="ml-auto shrink-0">
                        Retained observer gaps
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-[min(34rem,calc(100vw-2rem))]">
                      <ObserverQualityReading quality={reading.observerQuality} />
                    </PopoverContent>
                  </Popover>
                </>
              ) : (
                <span className="max-sm:basis-full sm:truncate">
                  not recorded; what happened in it remains unknown
                </span>
              )}
            </>
          )}
        </div>
      </PanelBody>
    </Panel>
  )
}
