"use client"

import { SlowOperations } from "@/components/database/home/busiest"
import { MONGO_VIEWS } from "@/components/database/home/charts"
import { LargestCollectionsBlock } from "@/components/database/home/largest"
import { HomeSections } from "@/components/database/home/layout"
import { read } from "@/components/database/home/read"
import { ServerDatabases } from "@/components/database/home/reference"
import { gauge, mongoSample } from "@/components/database/home/samples"
import type { MongoCollections, MongoStats } from "@/components/database/home/types"
import { useSamples } from "@/components/database/home/use-samples"
import { useDatabase } from "@/components/database/shell/database-context"
import { usePoll } from "@/hooks/use-poll"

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

  return (
    <HomeSections
      stats={stats}
      views={MONGO_VIEWS}
      uptimeSeconds={gauge(stats.samples, "uptimeSeconds")}
      inventory={engine.can("server") && <ServerDatabases />}
    >
      {engine.can("profiler") && <SlowOperations />}
      {engine.can("collections") && <LargestCollectionsBlock poll={collections} />}
    </HomeSections>
  )
}
