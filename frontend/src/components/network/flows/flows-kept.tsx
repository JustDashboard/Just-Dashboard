"use client"

import { Clock, Cpu, Layers } from "@/components/icons"
import { plural } from "@/lib/format"
import { Skeleton } from "@/components/ui/skeleton"
import { flowBytes, observerReading, type FlowReport } from "@/lib/network/flows"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { UTCTime, dayWords } from "@/components/network/flows/marks"
import { coverageGaps, type FlowAnchor } from "@/components/network/flows/views"

/** The coverage of the selected UTC day, independent of the filters on socket rows. */
export function FlowCoverage({
  data,
  onJump,
}: {
  data?: FlowReport
  onJump: (anchor: FlowAnchor) => void
}) {
  const hours = data?.coverageHours ?? []
  const truncated = Boolean(data?.coverageTruncated)
  return (
    <div
      data-slot="flow-coverage"
      data-loading={!data || undefined}
      className="flex min-h-6 min-w-0 items-center pointer-coarse:min-h-11"
    >
      {data ? (
        <button
          type="button"
          className="numeric hit-area flex min-w-0 flex-wrap items-center gap-x-2 rounded-sm text-left text-hint focus-ring hover:underline"
          onClick={() => onJump("flow-hours")}
        >
          <span className="sr-only">Go to the recorded hours · </span>
          <span>
            {truncated && "At least "}
            {hours.length} of 24 hours recorded
          </span>
          {(hours.length > 0 || truncated || data.settings.enabled) && (
            <span className="text-muted-foreground">{coverageGaps(hours, truncated)}</span>
          )}
        </button>
      ) : (
        <Skeleton className="h-3 w-60 max-w-full" />
      )}
    </div>
  )
}

/** Sampling cycles take space even without socket rows. Pruning can leave a count alone. */
export function hasStorage(data: FlowReport) {
  return data.retainedRows > 0 || data.retainedBytes > 0 || data.prunedRows > 0
}

/** Store-wide, independent of the selected day and row filters. */
export function RetainedSize({ data }: { data: FlowReport }) {
  return (
    <span className="numeric">
      {flowBytes(BigInt(data.retainedBytes))}
      {data.prunedRows > 0 && ` · ${data.prunedRows} pruned`}
      {data.retainedFrom && (
        <>
          {" "}
          · from <UTCTime value={data.retainedFrom} form="date" />
        </>
      )}
    </span>
  )
}

/** The record as a whole, omitting the observer when it is already in view. */
export function FlowsKept({
  data,
  day,
  loading,
  showObserver,
  onJump,
}: {
  data?: FlowReport
  /** The UTC day the page is reading, `2026-10-07`. */
  day: string
  loading?: boolean
  showObserver: boolean
  /** Open the view a line stands for, at its block. */
  onJump: (anchor: FlowAnchor) => void
}) {
  const waiting = loading && !data
  const settings = data?.settings
  const rows = data?.retainedRows ?? 0
  const storage = data && hasStorage(data) ? <RetainedSize data={data} /> : null
  const hours = data?.coverageHours.length ?? 0
  const observer = data ? observerReading(data.kernelObserver.status) : undefined
  const press = (anchor: FlowAnchor, label: string, when: boolean) =>
    when ? { onPress: () => onJump(anchor), label } : {}
  return (
    <ReadingLines data-slot="flows-kept" data-loading={waiting || undefined}>
      <ReadingLine
        {...press("flow-rows", "Go to the socket hours", rows > 0)}
        mark={<ReadingMark glyph={Layers} hue={rows > 0 ? "var(--chart-1)" : undefined} />}
        name="Socket hours"
        hint={storage ?? "a row for each socket and hour"}
      >
        {waiting ? (
          <NoReading>Reading…</NoReading>
        ) : storage ? (
          <span className="numeric">{plural(rows, "row")}</span>
        ) : (
          <NoReading>{settings?.enabled ? "Nothing kept yet" : "None kept"}</NoReading>
        )}
      </ReadingLine>
      <ReadingLine
        {...press(
          "flow-hours",
          "Go to the recorded hours",
          hours > 0 || Boolean(data?.coverageTruncated || settings?.enabled),
        )}
        mark={<ReadingMark glyph={Clock} hue={hours > 0 ? "var(--chart-2)" : undefined} />}
        name="Recorded hours"
        hint={
          data && (hours > 0 || settings?.enabled || data.coverageTruncated)
            ? coverageGaps(data.coverageHours, data.coverageTruncated)
            : "which hours were sampled"
        }
      >
        {waiting ? (
          <NoReading>Reading…</NoReading>
        ) : hours > 0 || data?.coverageTruncated || settings?.enabled ? (
          <span className="numeric">
            {data?.coverageTruncated && "At least "}
            {hours} of 24 · {dayWords(day)}
          </span>
        ) : (
          <NoReading>None</NoReading>
        )}
      </ReadingLine>
      {showObserver && (
        <ReadingLine
          {...press("flow-observer", "Go to the kernel observer · opt-in", Boolean(data))}
          mark={
            <ReadingMark
              glyph={Cpu}
              hue={data?.kernelObserver.status === "recording" ? "var(--chart-5)" : undefined}
            />
          }
          name="Kernel observer · opt-in"
          hint="payload bytes, when switched on"
        >
          {observer ? observer.label : <NoReading>Reading…</NoReading>}
        </ReadingLine>
      )}
    </ReadingLines>
  )
}
