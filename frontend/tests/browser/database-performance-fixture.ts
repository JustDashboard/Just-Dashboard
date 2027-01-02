import { type Page } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"

/**
 * What a SQL server's Performance page, its Advisor and its Logs read: the
 * sessions and what blocks them, the statements and their history, the
 * figures of each table and index, and the findings.
 */

export const NOW = "2026-10-01T09:00:00Z"
export const at = (step: number) => new Date(Date.parse(NOW) + step * 5_000).toISOString()

export type Reply = { status: number; body: unknown }
export const failing = (message: string, status = 502): Reply => ({
  status,
  body: { error: { code: status === 502 ? "query_failed" : "bad_request", message } },
})
const isReply = (value: unknown): value is Reply =>
  typeof value === "object" && value !== null && "status" in value && "body" in value

/** What a route answers: a value, or one made from how many times it has been asked. */
type Answer = unknown | ((call: number, url: URL) => unknown)

// ---- what the server answers ----------------------------------------------

export const stats = (call: number) => ({
  supported: true,
  at: at(call),
  driver: "postgres",
  version: "PostgreSQL 16.4",
  uptimeSeconds: 46_000,
  role: "standalone",
  database: "shop_main",
  databaseBytes: 24_517_655,
  connections: { total: 12, active: 3, idle: 6, idleInTransaction: 1, waiting: 2, max: 100 },
  counters: {
    transactionsCommitted: 1_000 + call * 50,
    transactionsRolledBack: 0,
    blocksHit: 900_000 + call * 990,
    blocksRead: 2_700 + call * 10,
    rowsRead: 400_000 + call * 5_000,
    rowsWritten: 90_000 + call * 50,
    deadlocks: 2,
  },
  gauges: { longestQuerySeconds: 48, oldestTransactionSeconds: 300, replicas: 0 },
  pool: {
    open: 1,
    inUse: 0,
    idle: 1,
    waitCount: 0,
    waitDuration: "0s",
    maxOpen: 5,
    maxIdleClosed: 0,
    maxLifetimeClosed: 0,
  },
})

export const session = (pid: string, status: string, extra: Record<string, unknown> = {}) => ({
  pid,
  user: "app",
  database: "shop_main",
  state: status.replaceAll("_", " "),
  status,
  seconds: 0,
  ...extra,
})

/**
 * A pooled server: one connection idle for a day, one holding a transaction
 * open, a session waiting on it, a statement running, and the dashboard's own
 * read. The blocker's id has a comma in it, as Oracle's do.
 */
export const ACTIVITY = {
  supported: true,
  sessions: [
    session("900", "idle", { idleSeconds: 86_400, application: "pool", query: "COMMIT" }),
    session("12,3301", "idle_in_transaction", {
      user: "checkout",
      application: "checkout-api",
      idleSeconds: 95,
      transactionSeconds: 95,
      query: "UPDATE orders SET note = $1 WHERE id = $2",
    }),
    session("40,77", "blocked", {
      user: "billing",
      application: "billing-worker",
      seconds: 48,
      transactionSeconds: 48,
      wait: "Lock:transactionid",
      blockedBy: "12,3301",
      blockedByPids: ["12,3301"],
      query: "UPDATE orders SET status = 'paid' WHERE id = 1",
    }),
    session("52", "active", {
      user: "reports",
      application: "reports",
      seconds: 12,
      query: "SELECT count(*) FROM order_items",
    }),
    session("60", "active", { seconds: 0.01, self: true, query: "SELECT a.pid FROM activity a" }),
  ],
}

export const wait = (
  waitingPid: string,
  blockingPid: string,
  extra: Record<string, unknown> = {},
) => ({
  waitingPid,
  blockingPid,
  waitingUser: "app",
  blockingUser: "app",
  waitSeconds: 20,
  lockType: "relation",
  mode: "AccessShareLock",
  object: "public.orders",
  waitingQuery: `SELECT * FROM orders -- ${waitingPid}`,
  blockingQuery: `UPDATE orders SET note = 'x' -- ${blockingPid}`,
  ...extra,
})

const checkoutBlocker = {
  blockingState: "idle in transaction",
  blockingSeconds: 300,
  blockingUser: "checkout",
}

/** 201 waits on 101; 301 waits on 201 and — as the server reports a queue — on 101 too. */
export const LOCKS = {
  supported: true,
  truncated: false,
  waits: [
    wait("201", "101", {
      ...checkoutBlocker,
      mode: "ShareLock",
      lockType: "transactionid",
      object: "transaction 108448",
    }),
    wait("301", "201", {
      blockingState: "active",
      blockingQuery: "SELECT * FROM orders -- 201",
      mode: "AccessExclusiveLock",
    }),
    wait("301", "101", { ...checkoutBlocker, mode: "AccessExclusiveLock" }),
    wait("401", "301", { blockingState: "active", blockingQuery: "SELECT * FROM orders -- 301" }),
  ],
  locks: [
    {
      pid: "101",
      user: "checkout",
      lockType: "relation",
      mode: "RowExclusiveLock",
      granted: true,
      object: "public.orders",
    },
    {
      pid: "201",
      user: "app",
      lockType: "transactionid",
      mode: "ShareLock",
      granted: false,
      object: "transaction 108448",
    },
  ],
}

export const statement = (
  id: string,
  query: string,
  share: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  query,
  calls: 100,
  totalMs: share * 1000,
  meanMs: share * 10,
  maxMs: share * 40,
  rows: 300,
  hitRatio: 1,
  share,
  ...extra,
})

export const STATEMENTS = {
  supported: true,
  sort: "total",
  resettable: true,
  totalMs: 1000,
  since: "2026-10-01T08:00:00Z",
  statements: [
    statement("s1", "SELECT *\n  FROM orders\n WHERE customer_id = $1", 0.6, { hitRatio: 0.5 }),
    statement("s2", "UPDATE carts SET total = $1 WHERE id = $2", 0.3),
    statement("s3", "SELECT count(*) FROM order_items", 0.1),
  ],
}

export const STATEMENTS_OFF = {
  supported: false,
  reason: "pg_stat_statements is not installed in this database",
  sort: "total",
  resettable: false,
  totalMs: 0,
  statements: [],
  enable: {
    extension: "pg_stat_statements",
    sql: "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;",
    available: true,
    preloaded: true,
    note: "The library is loaded; creating the extension in this database turns the statistics on.",
  },
}

// ---- the statement history ------------------------------------------------

export const MINUTE = 60_000
export const iso = (ms: number) => new Date(ms).toISOString()

/** Where each point of a window ending now ends, cut as the server cuts it: on whole multiples of its width. */
function windowBuckets(now: number, hours: number, seconds: number) {
  const width = seconds * 1000
  const first = Math.floor((now - hours * 3_600_000) / width)
  const last = Math.floor(now / width)
  return Array.from({ length: last - first + 1 }, (_, index) =>
    Math.min((first + index + 1) * width, now),
  )
}

type Recorded = {
  id: string
  query: string
  calls: number
  totalMs: number
  rows: number
  rowsRead?: number
  p50Ms?: number
  p95Ms?: number
  p99Ms?: number
  /** Its time across the window, 0 to 1 of the way through. */
  curve: (x: number) => number
}

/** A web shop's PostgreSQL over the last hour: one lookup is half the work, and a stock update has just begun to cost. */
export const SHOP_HISTORY: Recorded[] = [
  {
    id: "-4520113301",
    query:
      "SELECT o.id, o.total, o.status FROM orders o WHERE o.customer_id = $1 ORDER BY o.created_at DESC LIMIT $2",
    calls: 18_412,
    totalMs: 22_094,
    rows: 183_920,
    curve: (x) => 0.6 + 0.8 * x,
  },
  {
    id: "7731904",
    query: "UPDATE inventory SET reserved = reserved + $1 WHERE sku = $2",
    calls: 2_911,
    totalMs: 12_540,
    rows: 2_911,
    curve: (x) => (x > 0.7 ? 2.6 : 0.35),
  },
  {
    id: "193377",
    query: "INSERT INTO page_views (path, referrer, viewed_at) VALUES ($1, $2, $3)",
    calls: 40_220,
    totalMs: 6_830,
    rows: 40_220,
    curve: (x) => 1 + 0.25 * Math.sin(x * 12),
  },
  {
    id: "-88120045",
    query: "SELECT count(*) FROM order_items WHERE order_id = ANY($1)",
    calls: 96,
    totalMs: 4_420,
    rows: 96,
    curve: (x) => (Math.round(x * 10) % 3 === 0 ? 1.8 : 0.3),
  },
  {
    id: "5501",
    query: "DELETE FROM sessions WHERE expires_at < $1",
    calls: 12,
    totalMs: 1_310,
    rows: 4_380,
    curve: (x) => (Math.round(x * 12) % 4 === 0 ? 1 : 0),
  },
]

/** An analytics ClickHouse: real run times, so percentiles, and the rows each query read. */
export const ANALYTICS_HISTORY: Recorded[] = [
  {
    id: "14227355820374926633",
    query:
      "SELECT path, count() AS views FROM page_views WHERE viewed_at > now() - INTERVAL ? HOUR GROUP BY path ORDER BY views DESC LIMIT ?",
    calls: 1_204,
    totalMs: 96_320,
    rows: 120_400,
    rowsRead: 4_816_000_000,
    p50Ms: 61,
    p95Ms: 212,
    p99Ms: 487,
    curve: (x) => 0.8 + 0.4 * x,
  },
  {
    id: "3390412281605321",
    query: "INSERT INTO page_views (path, referrer, viewed_at, session_id) VALUES",
    calls: 3_610,
    totalMs: 21_660,
    rows: 0,
    rowsRead: 0,
    p50Ms: 5,
    p95Ms: 13,
    p99Ms: 22.6,
    curve: () => 1,
  },
  {
    id: "902211873340115",
    query: "SELECT uniqExact(session_id) FROM events WHERE event_date = today() AND kind = ?",
    calls: 58,
    totalMs: 14_790,
    rows: 58,
    rowsRead: 812_000_000,
    p50Ms: 241,
    p95Ms: 402,
    p99Ms: 431,
    curve: (x) => (x > 0.5 ? 1.5 : 0.5),
  },
]

const historyBucket = (hours: number) =>
  hours === 1 ? 300 : hours === 6 ? 900 : hours === 24 ? 3600 : 25_200
const chartBucket = (hours: number) => (hours <= 6 ? 300 : hours === 24 ? 600 : 3600)
/** A longer window holds more of the same work. */
const scaleOf = (hours: number) => (hours === 1 ? 1 : hours * 0.8)

function historyFacts(hours: number, bucketSeconds: number, recorded: Recorded[], now: number) {
  const scale = scaleOf(hours)
  const intervals = hours * 12 - 1
  return {
    supported: true,
    hours,
    everySeconds: 300,
    retentionHours: 168,
    keptPerInterval: 50,
    bucketSeconds,
    from: iso(now - hours * 3_600_000),
    until: iso(now),
    intervals,
    recordedSeconds: intervals * 300,
    firstAt: iso(now - (hours * 60 - 3) * MINUTE),
    totalMs: Math.round(recorded.reduce((sum, r) => sum + r.totalMs, 0) * 1.02 * scale),
    rowsRead: recorded.some((r) => r.rowsRead !== undefined),
    percentiles: recorded.some((r) => r.p95Ms !== undefined),
    resets: [],
    reading: { at: iso(now - 2 * MINUTE - 13_000), supported: true },
    nextAt: iso(now + 2 * MINUTE + 47_000),
  }
}

function historyEntry(r: Recorded, hours: number, total: number) {
  const scale = scaleOf(hours)
  const { curve, ...figures } = r
  void curve
  return {
    ...figures,
    calls: Math.round(r.calls * scale),
    totalMs: r.totalMs * scale,
    meanMs: r.totalMs / r.calls,
    rows: Math.round(r.rows * scale),
    ...(r.rowsRead === undefined ? {} : { rowsRead: Math.round(r.rowsRead * scale) }),
    share: (r.totalMs * scale) / total,
  }
}

const HISTORY_ORDER: Record<string, (r: ReturnType<typeof historyEntry>) => number> = {
  total: (r) => r.totalMs,
  calls: (r) => r.calls,
  mean: (r) => r.meanMs,
  rows: (r) => r.rows,
  rowsRead: (r) => r.rowsRead ?? -1,
  p95: (r) => r.p95Ms ?? -1,
}

/** `GET /{id}/statements/history`, ordered as asked, over the window asked for. */
export const statementHistory =
  (recorded: Recorded[], over: Record<string, unknown> = {}) =>
  (_call: number, url: URL) => {
    const now = Date.now()
    const hours = Number(url.searchParams.get("hours") ?? 1)
    const sort = url.searchParams.get("sort") ?? "total"
    const facts = historyFacts(hours, historyBucket(hours), recorded, now)
    const buckets = windowBuckets(now, hours, facts.bucketSeconds)
    const statements = recorded
      .map((r) => ({
        ...historyEntry(r, hours, facts.totalMs),
        trend: buckets.map((_, index) =>
          index === 0
            ? null
            : Math.round(
                ((r.totalMs * scaleOf(hours)) / buckets.length) * r.curve(index / buckets.length),
              ),
        ),
      }))
      .sort((a, b) => HISTORY_ORDER[sort](b) - HISTORY_ORDER[sort](a))
    return { ...facts, sort, buckets, statements, ...over }
  }

/**
 * `GET /{id}/statements/history/{statement}`: its points, the first before
 * recording began. `gap` is a point a third of the way through that no
 * reading fell in, and `reset` the counters started again two thirds of the
 * way through.
 */
const statementHistoryOf =
  (recorded: Recorded[], r: Recorded, marks: { gap?: boolean; reset?: boolean } = {}) =>
  (_call: number, url: URL) => {
    const now = Date.now()
    const hours = Number(url.searchParams.get("hours") ?? 1)
    const facts = historyFacts(hours, chartBucket(hours), recorded, now)
    const at = windowBuckets(now, hours, facts.bucketSeconds)
    const entry = historyEntry(r, hours, facts.totalMs)
    const gap = marks.gap ? Math.round(at.length / 3) : -1
    const resets = marks.reset ? [iso(at[Math.round((at.length * 2) / 3)])] : []
    const points = at.map((ts, index) => {
      if (index === 0 || index === gap)
        return { at: ts, recorded: false, calls: 0, totalMs: 0, rows: 0 }
      const weight = r.curve(index / at.length) / at.length
      const calls = Math.max(1, Math.round(entry.calls * weight))
      const totalMs = entry.totalMs * weight
      return {
        at: ts,
        recorded: true,
        calls,
        totalMs,
        meanMs: totalMs / calls,
        rows: Math.round(entry.rows * weight),
        ...(r.rowsRead === undefined
          ? {}
          : { rowsRead: Math.round((entry.rowsRead ?? 0) * weight) }),
        ...(r.p95Ms === undefined
          ? {}
          : {
              p50Ms: r.p50Ms! * (0.9 + 0.2 * weight * at.length),
              p95Ms: r.p95Ms * (0.9 + 0.2 * weight * at.length),
              p99Ms: r.p99Ms! * (0.9 + 0.2 * weight * at.length),
            }),
      }
    })
    return { ...facts, resets, statement: entry, points }
  }

export const NO_HISTORY_YET = (_call: number, url: URL) => ({
  ...statementHistory(SHOP_HISTORY)(0, url),
  intervals: 0,
  recordedSeconds: 0,
  firstAt: undefined,
  totalMs: 0,
  statements: [],
})

export const table = (schema: string, name: string, extra: Record<string, unknown> = {}) => ({
  schema,
  table: name,
  kind: "table",
  rows: 9_000,
  deadRows: 0,
  totalBytes: 3_400_000,
  tableBytes: 2_300_000,
  indexBytes: 1_000_000,
  toastBytes: 8_192,
  bloatBytes: 120_000,
  seqScans: 4,
  seqRowsRead: 18_000,
  indexScans: 18_000,
  indexRowsRead: 18_000,
  inserts: 9_000,
  updates: 0,
  deletes: 0,
  modsSinceAnalyze: 0,
  lastAutovacuum: "2026-10-01T06:00:00Z",
  lastAnalyze: "2026-10-01T06:00:00Z",
  ...extra,
})

export const TABLESTATS = {
  supported: true,
  schema: "",
  truncated: false,
  tables: [
    table("public", "sessions_log", {
      rows: 20_000,
      deadRows: 40_000,
      totalBytes: 18_000_000,
      lastAutovacuum: undefined,
    }),
    table("analytics", "events", { rows: 60_000, totalBytes: 9_800_000 }),
    table("public", "orders"),
    table("public", "import_staging", {
      rows: 5_000,
      totalBytes: 256_000,
      bloatBytes: -1,
      lastAnalyze: undefined,
      lastAutovacuum: undefined,
    }),
  ],
}

const index = (name: string, extra: Record<string, unknown> = {}) => ({
  schema: "public",
  table: "orders",
  name,
  method: "btree",
  columns: ["status", "placed_at"],
  unique: false,
  primary: false,
  valid: true,
  bytes: 500_000,
  scans: 12,
  rowsRead: 40,
  unused: false,
  ...extra,
})

export const INDEXSTATS = {
  supported: true,
  schema: "",
  truncated: false,
  indexes: [
    index("orders_pkey", {
      primary: true,
      unique: true,
      constraint: true,
      columns: ["id"],
      scans: 18_000,
    }),
    index("orders_status_placed_idx", {
      scans: 0,
      unused: true,
      duplicateOf: "orders_status_placed_copy",
    }),
    index("orders_status_placed_copy"),
    index("orders_status_only", {
      columns: ["status"],
      bytes: 80_000,
      scans: 0,
      unused: true,
      coveredBy: "orders_status_placed_copy",
    }),
    index("events_occurred_idx", {
      schema: "analytics",
      table: "events",
      columns: ["occurred_at"],
      bytes: 2_400_000,
      scans: 0,
      unused: true,
    }),
  ],
}

export const POSTGRES_ACTIONS = {
  supported: true,
  actions: [
    {
      id: "vacuum",
      label: "Vacuum",
      description: "Reclaims the space dead rows hold. Runs alongside reads and writes.",
      scope: "either",
      requires: "service.control",
    },
    {
      id: "vacuum_analyze",
      label: "Vacuum and analyze",
      description: "Vacuums, then refreshes the planner's statistics in the same pass.",
      scope: "either",
      requires: "service.control",
    },
    {
      id: "analyze",
      label: "Analyze",
      description: "Refreshes the statistics the planner chooses plans from. Blocks nothing.",
      scope: "either",
      requires: "service.control",
    },
    {
      id: "vacuum_full",
      label: "Vacuum full",
      description:
        "Rewrites the table into a new file. Takes an exclusive lock: nothing can read or write the table until it finishes.",
      scope: "either",
      blocking: true,
      requires: "destructive",
    },
    {
      id: "reindex",
      label: "Reindex",
      description: "Rebuilds indexes from the table. Blocks writes unless run concurrently.",
      scope: "either",
      blocking: true,
      requires: "destructive",
      options: ["concurrently"],
    },
  ],
}

const SQLITE_ACTIONS = {
  supported: true,
  actions: [
    {
      id: "integrity_check",
      label: "Integrity check",
      description: "Reads every page looking for corruption. Changes nothing.",
      scope: "database",
      readOnly: true,
      requires: "service.control",
    },
    {
      id: "wal_checkpoint",
      label: "Checkpoint",
      description: "Moves what the write-ahead log holds into the database file.",
      scope: "database",
      requires: "service.control",
      options: ["mode"],
    },
    {
      id: "vacuum",
      label: "Vacuum",
      description: "Rebuilds the whole file. Nothing else can use the database while it runs.",
      scope: "database",
      blocking: true,
      requires: "destructive",
    },
  ],
}

const MAINTENANCE_RESULT = {
  action: "vacuum_analyze",
  statements: ['VACUUM (VERBOSE, ANALYZE) "public"."sessions_log"'],
  output: [
    'INFO: vacuuming "shop_main.public.sessions_log"',
    "tuples: 40000 removed, 20000 remain",
  ],
  outputTruncated: false,
  duration: "99ms",
  ok: true,
}

const REPLICATION = {
  supported: true,
  role: "primary",
  replicas: [
    {
      name: "replica-1",
      client: "10.0.0.7",
      state: "streaming",
      syncState: "async",
      lagBytes: 4096,
      lagSeconds: 2,
      replayLsn: "0/3000148",
      since: "2026-10-01T08:00:00Z",
    },
  ],
  slots: [
    { name: "replica_1", type: "physical", active: true, retainedBytes: 4096 },
    {
      name: "old_etl",
      type: "logical",
      plugin: "pgoutput",
      active: false,
      retainedBytes: 2_147_483_648,
      walStatus: "extended",
    },
  ],
  publications: [
    {
      name: "shop_feed",
      owner: "app",
      allTables: false,
      insert: true,
      update: true,
      delete: false,
      truncate: false,
      tables: 2,
    },
  ],
  subscriptions: [],
  sources: [],
  facts: { wal_level: "logical", max_wal_senders: "10" },
}

export const STANDALONE = {
  supported: true,
  role: "standalone",
  replicas: [],
  slots: [],
  publications: [],
  subscriptions: [],
  sources: [],
  facts: { wal_level: "replica" },
}

const SQLITE_STATS = {
  supported: true,
  at: NOW,
  driver: "sqlite",
  version: "SQLite 3.46.0",
  role: "standalone",
  database: "/srv/notes/notes.db",
  databaseBytes: 319_488,
  counters: {},
  gauges: {
    fileBytes: 319_488,
    walBytes: 0,
    pageSize: 4096,
    pageCount: 78,
    freelistPages: 0,
    reclaimableBytes: 0,
    tables: 3,
    indexes: 1,
  },
  facts: { journalMode: "delete", synchronous: "full", encoding: "UTF-8" },
  pool: null,
}

const SQLITE_FILE = {
  path: "/srv/notes/notes.db",
  fileBytes: 319_488,
  walBytes: 0,
  shmBytes: 0,
  modified: "2026-10-01T08:00:00Z",
  pageSize: 4096,
  pageCount: 78,
  freelistPages: 0,
  reclaimableBytes: 0,
  journalMode: "delete",
  autoVacuum: "none",
  synchronous: "full",
  encoding: "UTF-8",
  foreignKeys: true,
  userVersion: 0,
  applicationId: 0,
  schemaVersion: 5,
  version: "3.46.0",
  objects: { table: 3, index: 1 },
  attached: [{ name: "main", file: "/srv/notes/notes.db" }],
  compileOptions: ["ENABLE_DBSTAT_VTAB", "THREADSAFE=1"],
  sizesKnown: true,
}

const CLICKHOUSE_STATS = (call: number) => ({
  supported: true,
  at: at(call),
  driver: "clickhouse",
  version: "ClickHouse 24.8.14",
  database: "analytics",
  databaseBytes: 1_942_970,
  connections: { total: 1, active: 1, idle: 0, idleInTransaction: 0, waiting: 0, max: 4096 },
  counters: {
    queries: 27_000 + call * 10,
    selectQueries: 15_000 + call * 8,
    insertedRows: 23_000_000,
  },
  gauges: {
    runningQueries: 2,
    runningMerges: 1,
    runningMutations: 0,
    totalParts: 65,
    memoryResident: 691_314_688,
  },
  pool: null,
})

const CH_QUERIES = {
  queries: [
    {
      id: "ea49d737-ec04-4d1b-b280-0f8baa22366e",
      user: "etl",
      client: "10.0.0.9",
      clientName: "clickhouse-go",
      database: "analytics",
      kind: "Insert",
      elapsed: 42,
      rowsRead: 1_200_000,
      bytesRead: 48_000_000,
      totalRows: 2_400_000,
      progress: 0.5,
      rowsWritten: 0,
      memory: 64_000_000,
      peakMemory: 96_000_000,
      cancelled: false,
      query: "INSERT INTO page_views SELECT * FROM staging",
    },
    {
      id: "self",
      user: "dashboard",
      elapsed: 0.01,
      rowsRead: 0,
      bytesRead: 0,
      totalRows: 0,
      progress: -1,
      rowsWritten: 0,
      memory: 0,
      peakMemory: 0,
      cancelled: false,
      query: "SELECT query_id FROM system.processes",
      self: true,
    },
  ],
}

const CH_PARTS = {
  database: "analytics",
  truncated: false,
  partitions: [
    {
      database: "analytics",
      table: "page_views",
      partition: "202609",
      parts: 7,
      rows: 195_800,
      bytes: 1_900_000,
      uncompressedBytes: 4_800_000,
      modified: NOW,
    },
    {
      database: "analytics",
      table: "daily_totals",
      partition: "tuple()",
      parts: 1,
      rows: 31,
      bytes: 414,
      uncompressedBytes: 310,
      modified: NOW,
    },
  ],
  parts: [
    {
      database: "analytics",
      table: "page_views",
      partition: "202609",
      name: "202609_1_7_1",
      active: true,
      rows: 195_800,
      bytes: 1_900_000,
      compressedBytes: 1_900_000,
      uncompressedBytes: 4_800_000,
      marks: 25,
      level: 1,
      type: "Wide",
      disk: "default",
      modified: NOW,
    },
  ],
}

const CH_MERGES = {
  merges: [
    {
      database: "analytics",
      table: "page_views",
      elapsed: 12,
      progress: 0.25,
      parts: 6,
      resultPart: "202609_1_6_2",
      bytes: 12_000_000,
      rowsRead: 50_000,
      rowsWritten: 50_000,
      memory: 8_000_000,
      isMutation: false,
    },
  ],
}

const CH_MUTATIONS = {
  mutations: [
    {
      database: "analytics",
      table: "page_views",
      id: "mutation_9.txt",
      command: "DELETE WHERE is_bot = 1",
      created: NOW,
      partsToDo: 0,
      done: false,
      failReason: "Code: 341. Unfinished",
      failedAt: NOW,
    },
  ],
}

const advice = (
  id: string,
  level: string,
  category: string,
  extra: Record<string, unknown> = {},
): { id: string; sql?: string; [field: string]: unknown } => ({
  id,
  level,
  category,
  title: id,
  detail: `What was measured for ${id}.`,
  advice: `What to do about ${id}.`,
  ...extra,
})

const ADVISOR = {
  checkedAt: NOW,
  silences: ["Accounts could not be assessed: permission denied for table pg_authid"],
  tablesOmitted: 0,
  tablesChecked: 9,
  engineChecks: true,
  truncated: false,
  version: "PostgreSQL 16.4",
  endOfLife: {
    product: "PostgreSQL",
    release: "16",
    date: "2028-11-09T00:00:00Z",
    past: false,
    daysLeft: 768,
  },
  findings: [
    advice("connections-near-limit", "critical", "performance", {
      title: "92 of 100 connections are in use",
      targets: [{ kind: "setting", name: "max_connections" }],
      sql: "ALTER SYSTEM SET max_connections = '150';",
      link: "/databases/1/settings",
    }),
    advice("no-backup", "warning", "reliability", {
      title: "No backup of this database has been taken from here",
      targets: [{ kind: "database", name: "shop" }],
      link: "/databases/1/backups",
    }),
    advice("unindexed-foreign-key", "warning", "performance", {
      title: "2 foreign keys with no index",
      objects: ["orders(customer_id)", "order_items(product_id)"],
      targets: [
        {
          kind: "table",
          schema: "public",
          name: "orders",
          detail: "customer_id",
          sql: 'CREATE INDEX "orders_customer_id_idx" ON "public"."orders" ("customer_id");',
        },
        {
          kind: "table",
          schema: "public",
          name: "order_items",
          detail: "product_id",
          sql: 'CREATE INDEX "order_items_product_id_idx" ON "public"."order_items" ("product_id");',
        },
      ],
      sql: 'CREATE INDEX "orders_customer_id_idx" ON "public"."orders" ("customer_id");\nCREATE INDEX "order_items_product_id_idx" ON "public"."order_items" ("product_id");',
    }),
    advice("no-primary-key", "warning", "reliability", {
      title: "1 table with no primary key",
      targets: [
        {
          kind: "table",
          schema: "public",
          name: "audit_log",
          detail: "adds an identity column; the table is rewritten and locked while it is",
          sql: 'ALTER TABLE "public"."audit_log" ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;',
        },
      ],
      sql: 'ALTER TABLE "public"."audit_log" ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;',
    }),
    advice("dead-rows", "warning", "maintenance", {
      title: "1 table carrying dead rows",
      targets: [
        {
          kind: "table",
          schema: "public",
          name: "sessions_log",
          sql: 'VACUUM ANALYZE "public"."sessions_log";',
        },
      ],
      sql: 'VACUUM ANALYZE "public"."sessions_log";',
      link: "/databases/1/performance",
    }),
    advice("slow-log-off", "notice", "maintenance", {
      title: "Slow statements are not logged",
      targets: [{ kind: "setting", name: "log_min_duration_statement" }],
    }),
  ],
}

/** The server's verdict on a statement, as the Query page would run it under. */
const classify = (_call: number, _url: URL, body: unknown) => {
  const query = (body as { query?: string })?.query ?? ""
  const destructive = !/^\s*create\s+index/i.test(query) || /\b(alter|drop|vacuum)\b/i.test(query)
  return {
    destructive,
    level: destructive ? "high" : "medium",
    reasons: [destructive ? "alters a database object" : "creates a database object"],
    statements: [],
  }
}

const ANSWERS: Record<string, unknown> = {
  "GET 1/stats": stats,
  "GET 1/activity": ACTIVITY,
  "GET 1/locks": LOCKS,
  "GET 1/statements": STATEMENTS,
  "GET 1/statements/history": statementHistory(SHOP_HISTORY),
  ...Object.fromEntries(
    SHOP_HISTORY.map((r, index) => [
      `GET 1/statements/history/${r.id}`,
      // The stock update's history has a reading missed and a reset in it.
      statementHistoryOf(SHOP_HISTORY, r, index === 1 ? { gap: true, reset: true } : {}),
    ]),
  ),
  "GET 1/tablestats": TABLESTATS,
  "GET 1/indexstats": INDEXSTATS,
  "GET 1/maintenance": POSTGRES_ACTIONS,
  "GET 1/replication": REPLICATION,
  "GET 1/advisor": ADVISOR,
  "POST 1/classify": classify,
  "POST 1/activity/cancel": { cancelled: "x" },
  "POST 1/activity/kill": { killed: "x" },
  "POST 1/maintenance": MAINTENANCE_RESULT,
  "POST 7/maintenance": {
    action: "wal_checkpoint",
    statements: ["PRAGMA wal_checkpoint(PASSIVE)"],
    output: ["busy=0 log=0 checkpointed=0"],
    outputTruncated: false,
    duration: "1ms",
    ok: true,
  },
  "POST 1/statements/reset": { ok: true, statement: "SELECT pg_stat_statements_reset()" },
  "POST 1/server/extensions": { ok: true },
  "POST 1/script": { statements: [{ index: 0, sql: "", status: "ok" }], failed: -1 },
  "POST 1/explain": {
    result: {
      columns: ["QUERY PLAN"],
      rows: [
        ["Aggregate  (cost=289.50..289.51 rows=1 width=8)"],
        ["  ->  Seq Scan on order_items"],
      ],
    },
    format: "text",
    analyzed: false,
    rolledBack: false,
  },
  "GET 7/stats": SQLITE_STATS,
  "GET 7/sqlite/file": SQLITE_FILE,
  "GET 7/maintenance": SQLITE_ACTIONS,
  "GET 7/tablestats": {
    supported: true,
    schema: "main",
    truncated: false,
    tables: [
      {
        ...table("main", "notes"),
        deadRows: -1,
        seqScans: -1,
        indexScans: -1,
        seqRowsRead: -1,
        indexRowsRead: -1,
        inserts: -1,
        updates: -1,
        deletes: -1,
        modsSinceAnalyze: -1,
        lastAutovacuum: undefined,
        lastAnalyze: undefined,
      },
    ],
  },
  "GET 7/indexstats": {
    supported: true,
    schema: "main",
    truncated: false,
    indexes: [
      index("notes_notebook_idx", {
        schema: "main",
        table: "notes",
        columns: ["notebook_id"],
        scans: -1,
        rowsRead: -1,
      }),
    ],
    notes: ["SQLite keeps no index use counts, so no index can be called unused."],
  },
  "GET 7/advisor": { ...ADVISOR, silences: [], endOfLife: undefined, findings: [] },
  "GET 2/stats": CLICKHOUSE_STATS,
  "GET 2/clickhouse/queries": CH_QUERIES,
  "GET 2/statements/history": statementHistory(ANALYTICS_HISTORY),
  ...Object.fromEntries(
    ANALYTICS_HISTORY.map((r) => [
      `GET 2/statements/history/${r.id}`,
      statementHistoryOf(ANALYTICS_HISTORY, r),
    ]),
  ),
  "GET 2/clickhouse/parts": CH_PARTS,
  "GET 2/clickhouse/merges": CH_MERGES,
  "GET 2/clickhouse/mutations": CH_MUTATIONS,
  "POST 2/activity/kill": { killed: "x" },
}

/** The fixture's MariaDB connection, answering as a ClickHouse server. */
export const AS_CLICKHOUSE: DatabaseMock = {
  rows: { 2: { driver: "clickhouse", name: "analytics" } },
  summaries: {
    2: {
      flavor: "clickhouse",
      flavorLabel: "ClickHouse",
      versionNumber: "24.8.14",
      version: "ClickHouse 24.8.14",
    },
  },
}

type Sent = { request: string; body: unknown; query: string }

/**
 * The section's fixture, with the operations routes answered over it. `seen`
 * is every request made about one database, in order; `sent` the ones that
 * were not reads, with what they carried.
 */
export async function mockOps(
  page: Page,
  options: DatabaseMock & { answers?: Record<string, Answer>; capabilities?: string[] } = {},
) {
  const mock = await mockDatabases(page, options)
  const answers: Record<string, Answer> = { ...ANSWERS, ...options.answers }
  const calls = new Map<string, number>()
  const seen: string[] = []
  const sent: Sent[] = []

  if (options.capabilities) {
    const capabilities = options.capabilities
    await page.route("**/api/v1/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          needsTotp: false,
          needsEnrollment: false,
          require2fa: false,
          capabilities,
          user: {
            id: 2,
            username: "operator",
            displayName: "Operator",
            avatarVersion: 0,
            role: "limited",
            totpEnabled: true,
            disabled: false,
            mustChangePassword: false,
            lastLoginAt: NOW,
            createdAt: NOW,
          },
        },
      }),
    )
  }
  await page.route("**/api/v1/databases/*/**", async (route) => {
    const url = new URL(route.request().url())
    const match = /^\/api\/v1\/databases\/(\d+)(\/.+)$/.exec(url.pathname)
    if (!match) return route.fallback()
    const method = route.request().method()
    const key = `${method} ${match[1]}${match[2]}`
    seen.push(key)
    const body = method === "GET" ? undefined : route.request().postDataJSON()
    if (method !== "GET") sent.push({ request: key, body, query: url.search })
    if (method === "GET" && match[2] === "/stats/history" && !Object.hasOwn(answers, key)) {
      const saved = answers[`GET ${match[1]}/stats`]
      if (saved === undefined) return route.fulfill({ json: { samples: [] } })
      const samples = []
      for (let index = 0; index < 3; index++) {
        const value = await (typeof saved === "function" ? saved(index, url) : saved)
        if (isReply(value)) return route.fulfill({ status: value.status, json: value.body })
        samples.push({ at: Date.parse(NOW) - 60_000 + index * 5_000, stats: value, gap: false })
      }
      return route.fulfill({ json: { samples, everySeconds: 30, retentionHours: 168 } })
    }
    if (!Object.hasOwn(answers, key)) return route.fallback()
    const call = calls.get(key) ?? 0
    calls.set(key, call + 1)
    const answer = answers[key]
    // An answer may be a promise: a read held until the test lets it go.
    const value = await (typeof answer === "function"
      ? (answer as (call: number, url: URL, body: unknown) => unknown)(call, url, body)
      : answer)
    if (isReply(value)) return route.fulfill({ status: value.status, json: value.body })
    return route.fulfill({ json: value }).catch(() => undefined)
  })
  return { ...mock, seen, sent, calls }
}
