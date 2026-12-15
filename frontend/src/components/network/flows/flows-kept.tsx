"use client"

import { Clock, Cpu, Layers } from "@/components/icons"
import { plural } from "@/lib/format"
import { flowBytes, observerReading, type FlowReport } from "@/lib/network/flows"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { UTCTime, dayWords } from "@/components/network/flows/marks"
import type { FlowAnchor } from "@/components/network/flows/views"

/**
 * What the recorder keeps, as three lines: the socket-hour rows with their
 * size and how far back they go, the hours of the day that were sampled, and
 * the kernel observer, which is opt-in. Each opens the view it stands for at
 * its block; with recording off, each says what it would keep. The recorder
 * itself (how often it samples, how long it keeps, since when) is the
 * identity line's, and what the latest sample read is its own view.
 *
 * A wiring picture of the sources, the recorder and what it keeps opened
 * every view until 0.9.22 (#721). The three names are known before anything
 * is read, so the lines wait under them at their own height.
 */
export function FlowsKept({
  data,
  day,
  loading,
  onJump,
}: {
  data?: FlowReport
  /** The UTC day the page is reading, `2026-10-07`. */
  day: string
  loading?: boolean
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
      <ReadingLine
        {...press("flow-hours", "Go to the recorded hours", hours > 0)}
        mark={<ReadingMark glyph={Clock} hue={hours > 0 ? "var(--chart-2)" : undefined} />}
        name="Recorded hours"
        hint={hours > 0 || settings?.enabled ? dayWords(day) : "which hours were sampled"}
      >
        {waiting ? (
          <NoReading>Reading…</NoReading>
        ) : hours > 0 ? (
          <span className="numeric">{hours} of 24</span>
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
