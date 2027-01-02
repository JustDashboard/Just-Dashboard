"use client"

import type { ReactNode } from "react"
import { ActivityLines } from "@/components/database/home/activity-lines"
import type { ChartView } from "@/components/database/home/charts"
import { ReadBy } from "@/components/database/home/readers"
import { ServerLines, useBackups } from "@/components/database/home/reference"
import { ServerLog } from "@/components/database/home/server-log"
import { StateRegion } from "@/components/database/home/state-region"
import type { useSamples } from "@/components/database/home/use-samples"
import { useDatabase } from "@/components/database/shell/database-context"
import { ErrorState } from "@/components/state"

/**
 * A running server keeps the same reading order while each block loads or
 * retries. An error with history belongs beside that history. Without any
 * samples it belongs up front, with the way to read both sources again.
 * Each engine supplies its own rankings, final inventory and chart vocabulary.
 */
export function HomeSections({
  stats,
  views,
  waiting,
  uptimeSeconds,
  warning,
  inventory,
  children,
}: {
  stats: ReturnType<typeof useSamples>
  views?: readonly ChartView[]
  waiting?: boolean
  uptimeSeconds?: number
  warning?: ReactNode
  inventory?: ReactNode
  children: ReactNode
}) {
  const { engine } = useDatabase()
  const canDump = engine.can("dump")
  const backups = useBackups(canDump)

  return (
    <>
      <StateRegion />
      {warning}
      {stats.error && stats.samples.length === 0 && (
        <ErrorState what="the server's statistics" error={stats.error} onRetry={stats.refresh} />
      )}
      <ServerLines backups={canDump ? backups : undefined} uptimeSeconds={uptimeSeconds} />
      <ReadBy />
      {views && (
        <ActivityLines
          hours={stats.hours}
          onHours={stats.setHours}
          retentionHours={stats.retentionHours}
          views={views}
          samples={stats.samples}
          loading={stats.loading || !!waiting}
          error={stats.error}
        />
      )}
      {engine.has("logs") && <ServerLog />}
      <div className="grid items-start gap-8 @4xl/db:grid-cols-2 [&>*]:min-w-0">{children}</div>
      {inventory}
    </>
  )
}
