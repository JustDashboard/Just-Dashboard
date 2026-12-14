"use client"

import { ActivityLines } from "@/components/database/home/activity-lines"
import { SlowOperations } from "@/components/database/home/busiest"
import { MONGO_VIEWS } from "@/components/database/home/charts"
import { LargestCollectionsBlock } from "@/components/database/home/largest"
import { Pair } from "@/components/database/home/layout"
import { read } from "@/components/database/home/read"
import { ServerDatabases, ServerLines, useBackups } from "@/components/database/home/reference"
import { ReadBy } from "@/components/database/home/readers"
import { gauge, mongoSample } from "@/components/database/home/samples"
import { ServerLog } from "@/components/database/home/server-log"
import { StateRegion } from "@/components/database/home/state-region"
import type { MongoCollections, MongoStats } from "@/components/database/home/types"
import { useSamples } from "@/components/database/home/use-samples"
import { useDatabase } from "@/components/database/shell/database-context"
import { usePoll } from "@/hooks/use-poll"
import { ErrorState } from "@/components/state"

export function DocumentHome() {
  const { id, conn, engine } = useDatabase()
  const stats = useSamples<MongoStats>(id, mongoSample, engine.can("stats"))
  const collections = usePoll(
    (signal) =>
      read<MongoCollections>(
        `/databases/${id}/mongo/collections`,
        (answer) => Array.isArray(answer.collections),
        { database: conn.database || undefined },
        signal,
      ),
    60_000,
    [id],
    { enabled: engine.can("collections") },
  )
  const backups = useBackups(engine.can("dump"))

  const samples = stats.samples
  const unread = stats.error && samples.length === 0 ? stats.error : undefined

  return (
    <>
      <StateRegion />
      {unread && (
        <ErrorState what="the server's statistics" error={unread} onRetry={stats.refresh} />
      )}
      <ServerLines
        backups={engine.can("dump") ? backups : undefined}
        uptimeSeconds={gauge(samples, "uptimeSeconds")}
      />
      <ReadBy />
      <ActivityLines
        hours={stats.hours}
        onHours={stats.setHours}
        retentionHours={stats.retentionHours}
        views={MONGO_VIEWS}
        samples={samples}
        loading={stats.loading}
        error={stats.error}
      />
      {engine.has("logs") && <ServerLog />}
      <Pair>
        {engine.can("profiler") && <SlowOperations />}
        {engine.can("collections") && <LargestCollectionsBlock poll={collections} />}
      </Pair>
      {engine.can("server") && <ServerDatabases />}
    </>
  )
}
