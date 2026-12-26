"use client"

import { Clock, Cpu, Layers } from "@/components/icons"
import { plural } from "@/lib/format"
import { flowBytes, observerReading, type FlowReport } from "@/lib/network/flows"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { UTCTime, dayWords } from "@/components/network/flows/marks"
import { coverageGaps, type FlowAnchor } from "@/components/network/flows/views"

/**
 * The socket table already counts the rows on the open day. The other
 * views link back to it with the storage totals across the whole record.
 */
export function FlowsKept({
  data,
  day,
  loading,
  showStorage,
  onJump,
}: {
  data?: FlowReport
  /** The UTC day the page is reading, `2026-10-07`. */
  day: string
  loading?: boolean
  showStorage: boolean
  /** Open the view a line stands for, at its block. */
  onJump: (anchor: FlowAnchor) => void
}) {
  const waiting = loading && !data
  const settings = data?.settings
  const rows = data?.retainedRows ?? 0
  const hours = data?.coverageHours.length ?? 0
  const observer = data ? observerReading(data.kernelObserver.status) : undefined
  const press = (anchor: FlowAnchor, label: string, when: boolean) =>
    when ? { onPress: () => onJump(anchor), label } : {}
  return (
    <ReadingLines data-slot="flows-kept" data-loading={waiting || undefined}>
      {showStorage && (
        <ReadingLine
          {...press("flow-rows", "Go to the socket hours", rows > 0)}
          mark={<ReadingMark glyph={Layers} hue={rows > 0 ? "var(--chart-1)" : undefined} />}
          name="Socket hours"
          hint={
            rows > 0 && data ? (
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
            ) : (
              "a row for each socket and hour"
            )
          }
        >
          {waiting ? (
            <NoReading>Reading…</NoReading>
          ) : rows > 0 ? (
            <span className="numeric">{plural(rows, "row")}</span>
          ) : (
            <NoReading>{settings?.enabled ? "Nothing kept yet" : "None kept"}</NoReading>
          )}
        </ReadingLine>
      )}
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
      <ReadingLine
        {...press("flow-observer", "Go to the kernel observer", Boolean(data))}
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
    </ReadingLines>
  )
}
