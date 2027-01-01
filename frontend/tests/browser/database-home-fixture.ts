import { type Page } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"

/**
 * What a database's home reads, answered for the five connections of
 * `database-fixture.ts`: each engine family's own figures, taken off two
 * readings, its findings, its busiest statements, what uses it and its dumps.
 */

export const NOW = "2026-10-01T09:00:00Z"
export const at = (step: number) => new Date(Date.parse(NOW) + step * 5_000).toISOString()

/** A reply that is not a 200. */
type Reply = { status: number; body: unknown }
export const failing = (message: string): Reply => ({
  status: 502,
  body: { error: { code: "query_failed", message } },
})
const isReply = (value: unknown): value is Reply =>
  typeof value === "object" && value !== null && "status" in value && "body" in value

/** What a route answers: a value, or one made from how many times it has been asked. */
type Answer = unknown | ((call: number) => unknown)

// ---- PostgreSQL ------------------------------------------------------------

export const sqlStats = (call: number) => ({
  supported: true,
  at: at(call),
  driver: "postgres",
  version: "PostgreSQL 16.4",
  // Held still: the page's clock runs on while an assertion waits, and the
  // facts read off a sample should not depend on which sample it was.
  uptimeSeconds: 46_000,
  role: "standalone",
  database: "shop_main",
  databaseBytes: 24_517_655,
  connections: { total: 12, active: 2, idle: 10, idleInTransaction: 0, waiting: 0, max: 100 },
  counters: {
    transactionsCommitted: 1_000 + call * 50,
    transactionsRolledBack: 0,
    blocksHit: 900_000 + call * 990,
    blocksRead: 2_700 + call * 10,
    rowsRead: 400_000 + call * 5_000,
    rowsWritten: 90_000 + call * 50,
  },
  gauges: { replicas: 0 },
  pool: null,
})

const ADVISOR = {
  checkedAt: NOW,
  silences: [],
  tablesOmitted: 0,
  tablesChecked: 7,
  engineChecks: true,
  truncated: false,
  findings: [
    {
      id: "no-backup",
      level: "warning",
      category: "reliability",
      title: "No backup of this database has been taken from here",
      detail: "Nothing in this dashboard's backup directory would bring the database back.",
      advice: "Take one now, and schedule them under Backups.",
      targets: [{ kind: "database", name: "shop" }],
      link: "/databases/1/backups",
    },
    {
      id: "unindexed-foreign-key",
      level: "warning",
      category: "performance",
      title: "1 foreign key with no index",
      detail: "Every delete of the referenced row scans the whole referencing table.",
      advice: "Create an index on the referencing columns.",
      objects: ["orders(customer_id)"],
      sql: 'CREATE INDEX "orders_customer_id_idx" ON "public"."orders" ("customer_id");',
    },
  ],
}

export const STATEMENTS = {
  supported: true,
  sort: "total",
  resettable: true,
  totalMs: 100,
  since: "2026-10-01T08:00:00Z",
  statements: [
    {
      id: "1",
      query: "SELECT *\n  FROM orders\n WHERE customer_id = $1",
      calls: 1_200,
      totalMs: 60,
      meanMs: 0.05,
      rows: 1_200,
      hitRatio: 1,
      share: 0.6,
    },
    {
      id: "2",
      query: "UPDATE carts SET total = $1 WHERE id = $2",
      calls: 40,
      totalMs: 20,
      meanMs: 0.5,
      rows: 40,
      hitRatio: 1,
      share: 0.2,
    },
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
    sql: "CREATE EXTENSION pg_stat_statements;",
    available: true,
    preloaded: true,
    note: "The module is loaded; the extension has to be created in this database.",
  },
}

export const TABLESTATS = {
  supported: true,
  schema: "",
  truncated: false,
  tables: [
    { schema: "analytics", table: "events", rows: 60_000, totalBytes: 9_863_168 },
    { schema: "public", table: "orders", rows: 9_000, totalBytes: 3_399_680 },
  ],
}

export const CONSUMERS = {
  checkedAt: NOW,
  nodes: [
    { id: "db:1", kind: "database", name: "shop", product: "postgres", connId: 1 },
    {
      id: "deploy:7",
      kind: "deployment",
      name: "shop-api",
      product: "nodejs",
      detail: "production",
      href: "/deploy/7",
      projectId: 7,
    },
    { id: "host", kind: "host", name: "This server", detail: "processes on the machine" },
  ],
  edges: [
    { from: "db:1", to: "host", via: ["session"], sessions: 1, status: "observed" },
    { from: "db:1", to: "deploy:7", via: ["binding", "session"], sessions: 8, status: "connected" },
  ],
}

export const DUMP = {
  file: "shop-20261001-060000.dump",
  size: 420_000,
  takenAt: "2026-10-01T06:00:00Z",
  format: "pg_dump archive",
  durationMs: 900,
  tool: "pg_dump",
  summary: "written by pg_dump",
  origin: "dump",
}
export const BACKUPS = {
  dir: "/var/lib/just-dashboard/backups/databases/shop",
  files: [DUMP, { ...DUMP, file: "shop-20260930-060000.dump", takenAt: "2026-09-30T06:00:00Z" }],
  options: {},
}
export const NO_BACKUPS = { dir: BACKUPS.dir, files: [], options: {} }

export const SCHEMAS = [
  { name: "shop_main", size: 24_517_655, owner: "app" },
  { name: "shop_staging", size: 1_048_576, owner: "app" },
]

// ---- Redis -----------------------------------------------------------------

const redisStats = (call: number) => ({
  server: {
    redis_version: "7.4.1",
    flavor: "redis",
    version: "7.4.1",
    role: "primary",
    mode: "standalone",
    sampledAtMs: Date.parse(NOW) + call * 5_000,
    counters: {
      uptime_in_seconds: 14_800 + call * 5,
      connected_clients: 4,
      blocked_clients: 0,
      used_memory: 8_437_360,
      used_memory_rss: 13_590_528,
      maxmemory: 0,
      total_commands_processed: 92_000 + call * 500,
      total_net_input_bytes: 12_000_000 + call * 5_000,
      total_net_output_bytes: 480_000 + call * 1_000,
      keyspace_hits: 300 + call * 30,
      keyspace_misses: 100 + call * 10,
      evicted_keys: 0,
      rejected_connections: 0,
      keys: 28_600,
      expires: 20_500,
      rdb_last_save_time: Date.parse(NOW) / 1000 - 590,
      rdb_changes_since_last_save: 12,
    },
  },
})

const REDIS_SERVER = {
  flavor: "redis",
  version: "7.4.1",
  redisVersion: "7.4.1",
  mode: "standalone",
  role: "primary",
  db: 0,
  databases: 16,
  uptimeSeconds: 14_800,
  sampledAtMs: Date.parse(NOW),
  keyspace: [
    { db: 0, keys: 2_860, expires: 2_050, avgTtlMs: 147_000_000 },
    { db: 3, keys: 40, expires: 0, avgTtlMs: 0 },
  ],
  memory: { used: 8_486_736, rss: 13_590_528, peak: 8_568_056, max: 0, policy: "noeviction" },
  persistence: {
    loading: false,
    rdb: { schedule: "3600 1", changesSinceSave: 12, inProgress: false, lastStatus: "ok" },
    aof: { supported: true, enabled: false, lastWriteStatus: "ok" },
  },
  replication: { role: "primary", offset: 0, replicas: [] },
  sections: [],
}

const COMMANDSTATS = {
  commands: [
    { command: "SET", calls: 63_090, usec: 86_609, usecPerCall: 1.37 },
    // The dashboard's own reads, and whatever else asks the server about itself.
    { command: "INFO", calls: 2_400, usec: 60_000, usecPerCall: 25 },
    { command: "HSET", calls: 12_030, usec: 38_265, usecPerCall: 3.18 },
    { command: "CONFIG|GET", calls: 1, usec: 126, usecPerCall: 126 },
  ],
  totalCalls: 77_521,
  totalUsec: 185_000,
  sampledAtMs: Date.parse(NOW),
}

const TREE = {
  db: 0,
  delimiter: ":",
  prefix: "",
  folders: [
    {
      name: "session",
      prefix: "session:",
      pattern: "session:*",
      count: 1_500,
      keyCount: 1_500,
      folders: 0,
      types: { string: 1_500 },
    },
    {
      name: "user",
      prefix: "user:",
      pattern: "user:*",
      count: 800,
      keyCount: 0,
      folders: 400,
      types: { hash: 400, set: 400 },
    },
  ],
  keys: [],
  keyCount: 0,
  count: 2_300,
  types: { string: 1_500, hash: 400, set: 400 },
  scanned: 2_300,
  cursor: "0",
  complete: true,
  total: 2_300,
  elapsedMs: 4,
}

// ---- MongoDB ---------------------------------------------------------------

const mongoStats = (call: number) => ({
  server: {
    host: "mongo",
    version: "8.0.4",
    uptime: 46_000 + call * 5,
    timestamp: Date.parse(NOW) + call * 5_000,
    role: "standalone",
    storageEngine: "wiredTiger",
    connections: { current: 3, available: 97, active: 1 },
    network: { bytesIn: 1_000 + call * 500, bytesOut: 2_000 + call * 900, numRequests: 70 },
    opcounters: {
      insert: 100 + call * 10,
      query: 50 + call * 20,
      update: 5,
      delete: 1,
      getmore: 0,
      command: 600 + call * 20,
    },
    mem: { resident: 297, virtual: 902 },
    documents: { inserted: 100, returned: 500, updated: 5, deleted: 1 },
    scanned: { keys: 100, documents: 600 },
    queue: { activeReaders: 0, activeWriters: 0, queuedReaders: 0, queuedWriters: 0 },
    cache: { bytes: 67_108_864, maxBytes: 268_435_456, dirtyBytes: 0 },
  },
})

const collection = (name: string, count: number, size: number, over = {}) => ({
  name,
  type: "collection",
  system: false,
  readOnly: false,
  statsKnown: true,
  count,
  size,
  avgObjSize: 170,
  storageSize: size / 2,
  indexCount: 1,
  indexSize: 20_480,
  capped: false,
  clustered: false,
  ...over,
})
const COLLECTIONS = {
  database: "app_main",
  statsTruncated: false,
  collections: [collection("orders", 6_000, 1_048_576), collection("users", 1_500, 349_184)],
}
const PROFILER_OFF = { database: "app_main", level: 0, slowMs: 100, sampleRate: 1, entries: [] }

// ---- SQLite ----------------------------------------------------------------

const sqliteStats = (call: number) => ({
  supported: true,
  at: at(call),
  driver: "sqlite",
  version: "SQLite 3.46.0",
  role: "standalone",
  database: "/srv/notes/notes.db",
  databaseBytes: 319_488,
  counters: {},
  gauges: {
    fileBytes: 319_488,
    walBytes: 0,
    pageSize: 4_096,
    pageCount: 78,
    freelistPages: 0,
    reclaimableBytes: 0,
    tables: 3,
    indexes: 1,
  },
  facts: { journalMode: "delete", synchronous: "full", encoding: "UTF-8", foreignKeys: "true" },
  pool: null,
})
const SQLITE_FILE = {
  path: "/srv/notes/notes.db",
  fileBytes: 319_488,
  walBytes: 0,
  shmBytes: 0,
  modified: "2026-10-01T08:00:00Z",
  pageSize: 4_096,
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
  objects: { table: 3, index: 1, view: 1 },
  attached: [],
  compileOptions: [],
  sizesKnown: true,
}

/** What the home's reads answer unless a test says otherwise, by `METHOD <id><path>`. */
const ANSWERS: Record<string, Answer> = {
  "GET 1/stats": sqlStats,
  "GET 1/advisor": ADVISOR,
  "GET 1/statements": STATEMENTS,
  "GET 1/tablestats": TABLESTATS,
  "GET 1/consumers": CONSUMERS,
  "GET 1/backups": BACKUPS,
  "GET 1/schemas": SCHEMAS,
  "GET 4/stats": redisStats,
  "GET 4/redis/server": REDIS_SERVER,
  "GET 4/redis/commandstats": COMMANDSTATS,
  "GET 4/keys/tree": TREE,
  "GET 4/consumers": { ...CONSUMERS, nodes: [], edges: [] },
  "GET 4/backups": NO_BACKUPS,
  "GET 5/stats": mongoStats,
  "GET 5/mongo/collections": COLLECTIONS,
  "GET 5/mongo/profiler": PROFILER_OFF,
  "GET 5/consumers": { ...CONSUMERS, nodes: [], edges: [] },
  "GET 5/backups": NO_BACKUPS,
  "GET 5/schemas": [{ name: "app_main", size: 778_240 }],
  "GET 7/stats": sqliteStats,
  "GET 7/advisor": { ...ADVISOR, findings: [] },
  "GET 7/sqlite/file": SQLITE_FILE,
  "GET 7/tablestats": {
    ...TABLESTATS,
    tables: [{ schema: "main", table: "notes", rows: 2_000, totalBytes: 307_200 }],
  },
  "GET 7/consumers": { ...CONSUMERS, nodes: [], edges: [] },
  "GET 7/backups": NO_BACKUPS,
}

type Sent = { request: string; body: unknown }

/**
 * The section's fixture, with the home's own reads answered over it. `seen`
 * is every request made about one database's contents, in order; `sent` the
 * ones that were not reads, with what they carried.
 */
export async function mockHome(
  page: Page,
  options: DatabaseMock & {
    answers?: Record<string, Answer>
    capabilities?: string[]
    /** How long the recorder keeps its history, in hours; a week unless given. */
    retentionHours?: number
  } = {},
) {
  const mock = await mockDatabases(page, options)
  const table = { ...ANSWERS, ...options.answers }
  const calls = new Map<string, number>()
  const seen: string[] = []
  const sent: Sent[] = []

  if (options.capabilities) {
    const capabilities = options.capabilities
    // A role between the fixture's two: it controls services and destroys nothing.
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
  await page.route("**/api/v1/docker/containers/*", (route) => route.fulfill({ json: CONTAINER }))
  await page.route("**/api/v1/databases/*/**", async (route) => {
    const url = new URL(route.request().url())
    const match = /^\/api\/v1\/databases\/(\d+)(\/.+)$/.exec(url.pathname)
    if (!match) return route.fallback()
    const method = route.request().method()
    const key = `${method} ${match[1]}${match[2]}`
    seen.push(key)
    if (method !== "GET") sent.push({ request: key, body: route.request().postDataJSON() })
    if (method === "GET" && match[2] === "/stats/history" && !Object.hasOwn(table, key)) {
      const saved = table[`GET ${match[1]}/stats`]
      if (saved === undefined) return route.fulfill({ json: { samples: [] } })
      const samples = []
      const call = calls.get(key) ?? 0
      calls.set(key, call + 1)
      for (let index = 0; index < 3; index++) {
        const value = await (typeof saved === "function"
          ? (saved as (call: number) => unknown)(call * 3 + index)
          : saved)
        if (isReply(value)) return route.fulfill({ status: value.status, json: value.body })
        samples.push({ at: Date.parse(NOW) - 60_000 + index * 5_000, stats: value, gap: false })
      }
      return route.fulfill({
        json: { samples, everySeconds: 30, retentionHours: options.retentionHours ?? 168 },
      })
    }
    if (!Object.hasOwn(table, key)) return route.fallback()
    const call = calls.get(key) ?? 0
    calls.set(key, call + 1)
    const answer = table[key]
    const value =
      typeof answer === "function" ? (answer as (call: number) => unknown)(call) : answer
    if (isReply(value)) return route.fulfill({ status: value.status, json: value.body })
    return route.fulfill({ json: value })
  })
  return { ...mock, seen, sent, calls }
}

/** What Docker says of the container a database runs in: its limits, and how it restarts. */
const CONTAINER = {
  id: "abc123",
  name: "shop-db",
  names: ["shop-db"],
  image: "postgres:16-alpine",
  state: "running",
  status: "Up 3 hours",
  inspected: true,
  memoryLimit: 536_870_912,
  cpuLimit: 1.5,
  restartPolicy: "unless-stopped",
  hasHealthcheck: true,
}
