"use client"

import { BusiestCommands } from "@/components/database/home/busiest"
import { REDIS_VIEWS } from "@/components/database/home/charts"
import { LargestNamespacesBlock } from "@/components/database/home/largest"
import { HomeSections } from "@/components/database/home/layout"
import { read, record } from "@/components/database/home/read"
import { Keyspaces } from "@/components/database/home/reference"
import { gauge, redisSample } from "@/components/database/home/samples"
import type { RedisServer, RedisStats, RedisTree } from "@/components/database/home/types"
import { useSamples } from "@/components/database/home/use-samples"
import { useDatabase } from "@/components/database/shell/database-context"
import { usePoll } from "@/hooks/use-poll"

export function KeyValueHome() {
  const { id, engine } = useDatabase()
  // One bounded walk of the keyspace when the page opens. Never on a timer:
  // it costs the server a SCAN and a TYPE for every key it covers.
  const walks = engine.can("keyTree")
  const tree = usePoll(
    (signal) =>
      read<RedisTree>(
        `/databases/${id}/keys/tree`,
        (answer) => Array.isArray(answer.folders),
        { limit: WALK },
        signal,
      ),
    0,
    [id],
    { enabled: walks },
  )
  const walked = !walks || !tree.loading || tree.data !== undefined
  const stats = useSamples<RedisStats>(id, redisSample, engine.can("stats"))
  const server = usePoll(
    (signal) =>
      read<RedisServer>(
        `/databases/${id}/redis/server`,
        (answer) =>
          Array.isArray(answer.keyspace) &&
          record(answer.memory) &&
          record(answer.replication) &&
          record(answer.persistence) &&
          record(answer.persistence.rdb) &&
          record(answer.persistence.aof),
        undefined,
        signal,
      ),
    15_000,
    [id],
    { enabled: engine.can("serverInfo") },
  )

  return (
    <HomeSections
      stats={stats}
      views={REDIS_VIEWS}
      waiting={!walked}
      uptimeSeconds={gauge(stats.samples, "uptime_in_seconds")}
      inventory={engine.can("serverInfo") && <Keyspaces server={server} />}
    >
      {engine.can("commandStats") && <BusiestCommands />}
      {walks && <LargestNamespacesBlock poll={tree} />}
    </HomeSections>
  )
}

/**
 * How many keys the walk covers. Enough to rank the namespaces of a store of
 * ordinary size whole, and a bounded cost on one of any size: the block says
 * what share of the keyspace it saw when that is not all of it.
 */
const WALK = 5_000
