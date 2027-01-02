import { answers } from "@/lib/answers"
import { get, post, type Query } from "@/lib/api"
import { writes } from "@/lib/in-turn"
import type { DbConnection } from "@/lib/types"
import { read, record } from "@/components/database/home/read"
import { restartTarget } from "@/components/database/ops/settings-pending-model"
import type { DbConnectionSummary } from "@/components/database/shell/types"
import type {
  ChMerge,
  ChMutation,
  ChParts,
  ChQuery,
  DbActivityResponse,
  DbExplainResponse,
  DbIndexStats,
  DbLocks,
  DbMaintenanceList,
  DbMaintenanceRequest,
  DbMaintenanceResult,
  DbReplication,
  DbStatementHistory,
  DbStatementHistoryDetail,
  DbStatementHistorySort,
  DbStatementSort,
  DbStatements,
  DbTableStats,
  SqliteFile,
} from "@/components/database/ops/performance-types"
import type { DbSettingChange } from "@/components/database/ops/settings-parameters-model"

/**
 * The operations routes of one SQL server, each read in the shape its
 * contract states.
 *
 * Every read is checked before a view is handed it (`read`): a view maps the
 * list it was promised, and an answer in another shape — a server a release
 * behind — is that view's "could not be read" rather than a thrown render.
 */

const base = (id: number) => `/databases/${id}`

/** A new reading ruled out this question. Retrying it can no longer be safe. */
export class ChangedPerformanceTarget extends Error {}

/**
 * A saved connection can move without changing its id. Check the server and
 * the subject of a press together, even inside a poll's usual freshness
 * window. A stop must not queue behind the long-running query it could end.
 */
export function beforePerformanceWrite<T>(
  conn: DbConnection,
  target: string | undefined,
  area: "activity" | "maintenance",
  check: (signal: AbortSignal, server: DbConnectionSummary) => Promise<T>,
  abort?: AbortSignal,
) {
  const path = base(conn.id)
  const session = abort ? AbortSignal.any([answers.session(), abort]) : answers.session()
  return writes.inTurn(
    [`${path}/${area}`],
    async (signal) => {
      const server = await get<DbConnectionSummary>(path, undefined, signal)
      if (
        !target ||
        !server?.ok ||
        conn.name !== server.name ||
        conn.createdAt !== server.createdAt ||
        restartTarget(conn, server, null) !== target
      ) {
        throw new ChangedPerformanceTarget(
          "The database connection has changed. Check the server and try again.",
        )
      }
      return check(signal, server)
    },
    { session, mark: answers.mark },
  )
}

/**
 * A read whose failure says how long it had been waiting. A read queued
 * behind a lock does not fail: it is given up, half a minute later, by
 * whatever stands between the page and the server — and the page says that
 * differently from a refusal (`ViewRead`).
 */
export async function timed<T>(work: Promise<T>): Promise<T> {
  const since = Date.now()
  try {
    return await work
  } catch (error) {
    if (error instanceof Error) Object.assign(error, { waitedMs: Date.now() - since })
    throw error
  }
}

export const readActivity = (id: number, signal?: AbortSignal) =>
  read<DbActivityResponse>(
    `${base(id)}/activity`,
    (answer) => Array.isArray(answer.sessions),
    undefined,
    signal,
  )

export const cancelStatement = (id: number, pid: string) =>
  post<{ cancelled: string }>(`${base(id)}/activity/cancel`, { pid })

export const endSession = (id: number, pid: string) =>
  post<{ killed: string }>(`${base(id)}/activity/kill`, { pid })

export const readLocks = (id: number, signal?: AbortSignal) =>
  read<DbLocks>(`${base(id)}/locks`, (answer) => Array.isArray(answer.waits), undefined, signal)

export const readReplication = (id: number, signal?: AbortSignal) =>
  timed(
    read<DbReplication>(
      `${base(id)}/replication`,
      (answer) => Array.isArray(answer.replicas),
      undefined,
      signal,
    ),
  )

/** How many tables or indexes one read asks for; the server's cap is 1000. */
export const STORAGE_LIMIT = 500

export const readTableStats = (id: number, signal?: AbortSignal) =>
  timed(
    read<DbTableStats>(
      `${base(id)}/tablestats`,
      (answer) => Array.isArray(answer.tables),
      { limit: STORAGE_LIMIT },
      signal,
    ),
  )

export const readIndexStats = (id: number, signal?: AbortSignal) =>
  timed(
    read<DbIndexStats>(
      `${base(id)}/indexstats`,
      (answer) => Array.isArray(answer.indexes),
      { limit: STORAGE_LIMIT },
      signal,
    ),
  )

export const readMaintenance = (id: number, signal?: AbortSignal) =>
  read<DbMaintenanceList>(
    `${base(id)}/maintenance`,
    (answer) => Array.isArray(answer.actions),
    undefined,
    signal,
  )

/**
 * Held open until the command finishes, up to half an hour. Aborting the
 * signal stops it on the server. The answer is checked like a read's: the run
 * dialog prints its statements and its output, and one in another shape is a
 * failure said in the dialog rather than a render that throws.
 */
export async function runMaintenance(
  id: number,
  request: DbMaintenanceRequest,
  signal?: AbortSignal,
): Promise<DbMaintenanceResult> {
  const result = await post<DbMaintenanceResult>(`${base(id)}/maintenance`, request, { signal })
  if (!record(result) || !Array.isArray(result.statements) || !Array.isArray(result.output)) {
    throw new Error("The server answered in a form this page does not read.")
  }
  return result
}

export const readStatements = (
  id: number,
  query: { sort: DbStatementSort; limit: number },
  signal?: AbortSignal,
) =>
  read<DbStatements>(
    `${base(id)}/statements`,
    (answer) => Array.isArray(answer.statements),
    query satisfies Query,
    signal,
  )

/** What each statement cost over a recorded window. Read from the dashboard's own store: the server is not asked. */
export const readStatementHistory = (
  id: number,
  query: { hours: number; sort: DbStatementHistorySort; limit: number },
  signal?: AbortSignal,
) =>
  read<DbStatementHistory>(
    `${base(id)}/statements/history`,
    (answer) => Array.isArray(answer.statements) && Array.isArray(answer.buckets),
    query satisfies Query,
    signal,
  )

export const readStatementHistoryOf = (
  id: number,
  statement: string,
  query: { hours: number },
  signal?: AbortSignal,
) =>
  read<DbStatementHistoryDetail>(
    `${base(id)}/statements/history/${encodeURIComponent(statement)}`,
    (answer) => Array.isArray(answer.points) && record(answer.statement),
    query satisfies Query,
    signal,
  )

export const resetStatements = (id: number) =>
  post<{ ok: boolean; statement: string }>(`${base(id)}/statements/reset`, {})

export const enableExtension = (id: number, name: string) =>
  post<unknown>(`${base(id)}/server/extensions`, { name })

/**
 * Adds pg_stat_statements to the server's shared_preload_libraries, after the
 * libraries already listed. Nothing is loaded until the server restarts.
 */
export const preloadStatements = (id: number) =>
  post<DbSettingChange>(`${base(id)}/statements/preload`, {})

/** The plan of a statement, as the engine prints it. Nothing is executed. */
export const explainStatement = (id: number, query: string, signal?: AbortSignal) =>
  post<DbExplainResponse>(`${base(id)}/explain`, { query, format: "text" }, { signal })

export const readChParts = (id: number, query: { table?: string }, signal?: AbortSignal) =>
  read<ChParts>(
    `${base(id)}/clickhouse/parts`,
    (answer) => Array.isArray(answer.partitions),
    query,
    signal,
  )

export const readChMerges = (id: number, signal?: AbortSignal) =>
  read<{ merges: ChMerge[] }>(
    `${base(id)}/clickhouse/merges`,
    (answer) => Array.isArray(answer.merges),
    undefined,
    signal,
  )

export const readChMutations = (id: number, signal?: AbortSignal) =>
  read<{ mutations: ChMutation[] }>(
    `${base(id)}/clickhouse/mutations`,
    (answer) => Array.isArray(answer.mutations),
    undefined,
    signal,
  )

export const readChQueries = (id: number, signal?: AbortSignal) =>
  read<{ queries: ChQuery[] }>(
    `${base(id)}/clickhouse/queries`,
    (answer) => Array.isArray(answer.queries),
    undefined,
    signal,
  )

export const readSqliteFile = (id: number, signal?: AbortSignal) =>
  read<SqliteFile>(`${base(id)}/sqlite/file`, (answer) => record(answer.objects), undefined, signal)
