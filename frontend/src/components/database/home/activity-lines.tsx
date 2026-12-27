"use client"

import { memo, useMemo } from "react"
import { ArrowUpDown, Cpu, Layers, Lightning, Table, Users, type Icon } from "@/components/icons"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { NoReading, ReadingLine, ReadingLines } from "@/components/reading-line"
import { WireMark } from "@/components/wire/wire"
import { HistoryFact, HistoryRange } from "@/components/database/home/activity"
import { offeredViews, type ChartView } from "@/components/database/home/charts"
import { lineReading } from "@/components/database/home/lines"
import type { Sample } from "@/components/database/home/samples"
import { useDatabase } from "@/components/database/shell/database-context"
import { Stale } from "@/components/stale"
import { SectionLink } from "@/components/section-link"

/** What a view measures, drawn on its mark. One that is new takes the layers. */
const GLYPH: Record<string, Icon> = {
  sessions: Users,
  clients: Users,
  connections: Users,
  throughput: Lightning,
  commands: Lightning,
  operations: Lightning,
  queries: Lightning,
  rows: Table,
  cache: Layers,
  memory: Cpu,
  network: ArrowUpDown,
}

/**
 * Read the newest figures here. The Performance link and each reading open
 * the full charts, with axes, summary figures and events on the time axis.
 *
 * Every line is one height whether or not it has a reading, so the page under
 * the block does not move when the recorder's first answer lands. "Now" is
 * the newest recorded reading, at most one interval old: the record is
 * polled, not a socket, so nothing here says Live (§11).
 */
export const ActivityLines = memo(function ActivityLines({
  views,
  samples,
  loading,
  error,
  hours,
  onHours,
  retentionHours,
}: {
  views: readonly ChartView[]
  /** The recorded readings of the chosen window, oldest first. */
  samples: readonly Sample[]
  hours: number
  onHours: (hours: number) => void
  retentionHours: number
  /** No sample has landed yet. */
  loading: boolean
  /** Why the latest poll failed. The samples before it are still read. */
  error?: Error
}) {
  const { engine, href } = useDatabase()
  const newest = samples[samples.length - 1]
  const offered = useMemo(() => offeredViews(views, newest), [views, newest])
  const readings = useMemo(
    () => offered.map((entry) => ({ view: entry, reading: lineReading(entry, samples) })),
    [offered, samples],
  )
  if (offered.length === 0) return null

  const performance = engine.has("performance") ? href("performance") : undefined
  const waiting = loading
    ? "Reading the server…"
    : error && samples.length === 0
      ? `The server's statistics could not be read: ${error.message}`
      : "Rates need two recorded readings"
  return (
    // The block is found by its name, as the page's other blocks are.
    <Panel plain aria-label="Activity" className="min-w-0">
      <PanelHeader
        title="Activity"
        actions={
          <>
            {error && samples.length > 0 && <Stale error={error} />}
            {performance && <SectionLink href={performance}>Performance</SectionLink>}
            <HistoryRange hours={hours} onHours={onHours} retentionHours={retentionHours} />
          </>
        }
      >
        <HistoryFact samples={samples} retentionHours={retentionHours} />
      </PanelHeader>
      <PanelBody>
        <ReadingLines reflow>
          {readings.map(({ view, reading }) => {
            const first = view.series[0]
            const Glyph = GLYPH[view.id] ?? Layers
            return (
              <ReadingLine
                key={view.id}
                href={performance}
                label={`${view.label} on Performance`}
                mark={
                  <WireMark size="md" hue={first.color}>
                    <Glyph aria-hidden />
                  </WireMark>
                }
                name={view.label}
                hint={reading.words ? reading.rest : waiting}
              >
                {reading.words ? (
                  <span className="numeric inline-block animate-rise">{reading.words}</span>
                ) : (
                  <NoReading>No reading yet</NoReading>
                )}
              </ReadingLine>
            )
          })}
        </ReadingLines>
      </PanelBody>
    </Panel>
  )
})
