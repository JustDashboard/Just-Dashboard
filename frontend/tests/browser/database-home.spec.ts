import { expectPressBoxes } from "./press-box"
import { expect as baseExpect, test, type Page } from "@playwright/test"
import {
  CONNECTIONS,
  SHOP,
  hold,
  mockDatabases,
  summaryOf,
  type DatabaseMock,
} from "./database-fixture"
import { risen, stillFrame } from "./risen"

/**
 * A database's home: this engine's control panel, and the verbs that start,
 * stop, restart and protect the server behind it.
 *
 * The claims here are the ones the page makes to its reader. Its figures are
 * read off the server and a rate is two readings apart; each engine family
 * has its own home, and no route of another family is asked; a block that
 * could not be read says so and can be tried again, and one that stops
 * updating keeps what it had; a server that is not answering keeps its home
 * and is asked nothing; a verb is drawn only where the server offers it and
 * the role may use it, and a change in flight is said until it lands.
 */

// The home draws a dozen reads on arrival, and on a machine that is busy with
// other work the last of them can land after an assertion's five seconds. An
// assertion that holds is no slower for the longer wait.
const expect = baseExpect.configure({ timeout: 15_000 })
test.describe.configure({ timeout: 60_000 })

const NOW = "2026-10-01T09:00:00Z"
const at = (step: number) => new Date(Date.parse(NOW) + step * 5_000).toISOString()

/** A reply that is not a 200. */
type Reply = { status: number; body: unknown }
const failing = (message: string): Reply => ({
  status: 502,
  body: { error: { code: "query_failed", message } },
})
const isReply = (value: unknown): value is Reply =>
  typeof value === "object" && value !== null && "status" in value && "body" in value

/** What a route answers: a value, or one made from how many times it has been asked. */
type Answer = unknown | ((call: number) => unknown)

// ---- PostgreSQL ------------------------------------------------------------

const sqlStats = (call: number) => ({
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

const STATEMENTS = {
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

const STATEMENTS_OFF = {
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

const TABLESTATS = {
  supported: true,
  schema: "",
  truncated: false,
  tables: [
    { schema: "analytics", table: "events", rows: 60_000, totalBytes: 9_863_168 },
    { schema: "public", table: "orders", rows: 9_000, totalBytes: 3_399_680 },
  ],
}

const CONSUMERS = {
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

const DUMP = {
  file: "shop-20261001-060000.dump",
  size: 420_000,
  takenAt: "2026-10-01T06:00:00Z",
  format: "pg_dump archive",
  durationMs: 900,
  tool: "pg_dump",
  summary: "written by pg_dump",
  origin: "dump",
}
const BACKUPS = {
  dir: "/var/lib/just-dashboard/backups/databases/shop",
  files: [DUMP, { ...DUMP, file: "shop-20260930-060000.dump", takenAt: "2026-09-30T06:00:00Z" }],
  options: {},
}
const NO_BACKUPS = { dir: BACKUPS.dir, files: [], options: {} }

const SCHEMAS = [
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
async function mockHome(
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

/**
 * A clock the test moves. The page's timers fire only when the test says so,
 * so "one reading" and "two readings" are states a test stays in for as long
 * as its assertions take, not moments it has to catch between two polls.
 */
async function holdTime(page: Page) {
  await page.clock.install({ time: new Date(NOW) })
  await page.clock.pauseAt(new Date(Date.parse(NOW) + 1_000))
}

/** Lets time pass on the page: by default, as far as the next reading. */
const tick = (page: Page, ms = 30_000) => page.clock.runFor(ms)

const block = (page: Page, name: string) => page.getByRole("region", { name, exact: true })
const chart = (page: Page, name: string) =>
  block(page, "Activity").getByRole("group", { name, exact: true })
/** One line of an answering home's Activity: a view read in words, a way to Performance. */
const reading = (page: Page, name: string) =>
  block(page, "Activity")
    .locator("[data-slot=reading-line]")
    .filter({ has: page.locator(".eyebrow", { hasText: new RegExp(`^${name}$`) }) })

const names = (scope: ReturnType<typeof block>) =>
  scope
    .locator("[data-slot=rank-row] > :is(a, button), [data-slot=rank-press]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")))
const where = (page: Page) => new URL(page.url()).pathname + new URL(page.url()).search
const menu = (page: Page, name = "shop") =>
  page.getByRole("button", { name: `Actions for ${name}` })
const menuWords = (page: Page) =>
  page.getByRole("menuitem").evaluateAll((items) => items.map((item) => item.textContent?.trim()))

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

/**
 * Opens a page of the section and waits for the list of connections to have
 * answered: the assertions after it then measure the page, not how long a
 * busy machine took to serve the application.
 */
async function visit(page: Page, path: string) {
  const listed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/databases/",
    { timeout: 45_000 },
  )
  await page.goto(path)
  await listed
}

/** The connection's summary with its server in a container, for the verbs that act on one. */
const IN_DOCKER = {
  source: "docker",
  container: {
    id: "abc123",
    name: "shop-db",
    image: "postgres:16-alpine",
    state: "running",
    status: "Up 3 hours",
    health: "healthy",
  },
  power: { via: "docker", start: false, stop: true, restart: true },
  managed: true,
}
const STOPPED = {
  ...IN_DOCKER,
  state: "stopped",
  ok: false,
  latencyMs: 0,
  container: { ...IN_DOCKER.container, state: "exited", status: "Exited (0) 2 days ago" },
  power: { via: "docker", start: true, stop: false, restart: false },
}

// ---------------------------------------------------------------------------

test("a SQL database's home keeps its identity and actions without metric cards", async ({
  page,
}) => {
  await holdTime(page)
  const home = await mockHome(page, {
    summaries: { 1: { ...IN_DOCKER, lastBackup: DUMP.takenAt } },
  })
  await visit(page, "/databases/1")

  // What it is, in one line: the engine, where it runs, how to reach it.
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("PostgreSQL 16.4")
  await expect(identity).toContainText("shop-db")
  await expect(identity).toContainText("127.0.0.1:5432")
  await expect(identity).toContainText("answers in 3 ms")
  await expect(identity.getByRole("link", { name: "Open data" })).toHaveAttribute(
    "href",
    "/databases/1/data",
  )
  // One command wears the brand, Connect is the one outline verb, and the page statements
  // are written on is a word in the menu: it was a third button beside them.
  await expect(identity.getByRole("link")).toHaveCount(1)
  await expect(identity.getByRole("button", { name: "Connect" })).toBeVisible()
  await expect(identity.getByRole("link", { name: "Query" })).toHaveCount(0)
  await menu(page).click()
  expect(await menuWords(page)).toEqual([
    "Query",
    "Check connection",
    "Restart",
    "Stop",
    "Protect",
    "Back up now",
    "Settings",
    "Forget this connection",
  ])
  await page.getByRole("menuitem", { name: "Query" }).click()
  await expect.poll(() => where(page)).toBe("/databases/1/query")
  await page.goBack()
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await tick(page)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  // How long it has been up is a fact of what it runs as, where it does not move the line.
  await expect(block(page, "Runs as")).toContainText("up 12h 46m")
  await expect(identity).not.toContainText("up 12h")

  // The page reads this database, not every database.
  expect(home.asked).not.toContain("GET /databases/fleet")
})

test("every view of saved activity is a line of words and the range is kept after reload", async ({
  page,
}) => {
  await holdTime(page)
  await mockHome(page)
  await visit(page, "/databases/1")

  const activity = block(page, "Activity")
  await expect(activity).toContainText("kept for 7 days")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  // Sessions, throughput, rows and the cache are read at once, not one behind a strip of tabs,
  // and as lines: the charts are Performance's, which the block and every line open.
  await expect(activity.getByRole("tablist")).toHaveCount(0)
  await expect(activity.locator(".recharts-wrapper")).toHaveCount(0)
  const lines = activity.locator("[data-slot=reading-line]")
  await expect(lines).toHaveCount(4)
  await expect(lines.locator("svg[role=img]")).toHaveCount(0)
  await expect(activity.locator(".eyebrow")).toHaveText(["Sessions", "Throughput", "Rows", "Cache"])
  await expect(activity.getByRole("link", { name: "Performance", exact: true })).toHaveAttribute(
    "href",
    "/databases/1/performance",
  )
  await expect(reading(page, "Sessions").getByRole("link")).toHaveAttribute(
    "href",
    "/databases/1/performance",
  )
  await expect(reading(page, "Sessions").getByRole("link")).toHaveAccessibleName(
    "Sessions on Performance",
  )

  // Each line says its newest reading in words, and the view's other measures after it.
  await expect(reading(page, "Sessions")).toContainText("12 open of 100")
  await expect(reading(page, "Sessions")).toContainText("2 active · 0 waiting on a lock")
  await expect(reading(page, "Throughput")).toContainText("10 transactions a second")
  await expect(reading(page, "Rows")).toContainText("1,000 read a second")
  await expect(reading(page, "Rows")).toContainText("10 written")
  await expect(reading(page, "Cache")).toContainText("99.0% hit rate")
  // The footnote under the charts is gone; how the record is kept is on the title's line.
  await expect(activity).not.toContainText(/Recorded activity over/)
  // The record's words are Performance's, and they stay at every width.
  await expect(activity.locator("[data-slot=history-fact]")).toContainText("kept for 7 days")
  await expect(activity.locator("[data-slot=history-fact]")).toHaveAttribute(
    "title",
    "Collected every 30 seconds, including while this page is closed.",
  )

  const range = activity.getByRole("radiogroup", { name: "Activity history range" })
  await expect(range.getByRole("radio")).toHaveText(["1h", "6h", "24h", "7d"])
  await range.getByRole("radio", { name: "24 hours" }).click()
  await expect(range.getByRole("radio", { name: "24 hours" })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  // Pressing the range that is on keeps it on.
  await range.getByRole("radio", { name: "24 hours" }).click()
  await expect(range.getByRole("radio", { name: "24 hours" })).toHaveAttribute(
    "aria-checked",
    "true",
  )

  // The range is the reader's arrangement of this database's home: it is there on return.
  await tick(page, 1_000)
  await page.reload()
  await expect(
    block(page, "Activity")
      .getByRole("radiogroup", { name: "Activity history range" })
      .getByRole("radio", { name: "24 hours" }),
  ).toHaveAttribute("aria-checked", "true")
})

test("a line is one height with a reading and without, and nothing under the block moves when the record lands", async ({
  page,
}) => {
  for (const width of [1280, 390]) {
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await page.setViewportSize({ width, height: 900 })
    const record = hold()
    await mockHome(page)
    // Routed after the fixture, so this is the answer: the record, when the test says.
    await page.route("**/api/v1/databases/1/stats/history**", async (route) => {
      await record.until
      await route.fulfill({
        json: {
          samples: [0, 1, 2].map((index) => ({
            at: Date.parse(NOW) - 90_000 + index * 30_000,
            stats: sqlStats(index),
            gap: false,
          })),
          everySeconds: 30,
          retentionHours: 168,
        },
      })
    })
    await visit(page, "/databases/1")
    const lines = block(page, "Activity").locator("[data-slot=reading-line]")
    await expect(lines).toHaveCount(4)
    await expect(lines.first()).toContainText("No reading yet")
    await expect(block(page, "Largest tables")).toContainText("analytics.events")
    await risen(page)
    const before = {
      lines: await lines.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height)),
      next: (await block(page, "Server log").boundingBox())!.y,
    }
    expect(new Set(before.lines).size, `one height while waiting at ${width}`).toBe(1)

    record.release()
    await expect(reading(page, "Sessions")).toContainText("12 open of 100")
    await risen(page)
    const after = {
      lines: await lines.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height)),
      next: (await block(page, "Server log").boundingBox())!.y,
    }
    expect(after.lines, `the lines keep their height at ${width}`).toEqual(before.lines)
    expect(after.next, `the block under Activity stays at ${width}`).toBe(before.next)
  }
})

test("a longer retention offers the longer ranges and says how long activity is kept", async ({
  page,
}) => {
  await holdTime(page)
  await mockHome(page, { retentionHours: 2160 })
  await visit(page, "/databases/1")

  const activity = block(page, "Activity")
  await expect(activity).toContainText("kept for 90 days")
  const range = activity.getByRole("radiogroup", { name: "Activity history range" })
  await expect(range.getByRole("radio")).toHaveText(["1h", "6h", "24h", "7d", "14d", "30d", "90d"])
  const asked = page.waitForRequest((request) => request.url().includes("stats/history?hours=2160"))
  await range.getByRole("radio", { name: "90 days" }).click()
  await asked
  await expect(range.getByRole("radio", { name: "90 days" })).toHaveAttribute(
    "aria-checked",
    "true",
  )
})

test.describe("Activity range touch targets", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  const track = (page: Page) =>
    block(page, "Activity").getByRole("radiogroup", { name: "Activity history range" })

  async function revealRange(page: Page) {
    const viewport = block(page, "Activity").locator("[data-slot=toggle-group-scroll]")
    await viewport.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expect(viewport).toBeInViewport({ ratio: 1 })
    expect(await viewport.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
    return viewport
  }

  test("every edge of a 44px press belongs to its own range", async ({ page }) => {
    await mockHome(page)
    await visit(page, "/databases/1")
    const radios = track(page).getByRole("radio")
    await expect(radios).toHaveCount(4)
    await risen(page)
    for (const size of [
      { width: 390, height: 844 },
      { width: 320, height: 640 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(size)
      await revealRange(page)
      await expectPressBoxes(radios)
    }

    // Press right up to either side of the same divider.
    for (const hours of [6, 24]) {
      const choice = track(page).getByRole("radio", { name: `${hours} hours` })
      const asked = page.waitForRequest((request) =>
        request.url().includes(`stats/history?hours=${hours}`),
      )
      const box = (await choice.boundingBox())!
      const x = hours === 6 ? box.x + box.width - 2 : box.x + 2
      await page.touchscreen.tap(x, box.y + box.height / 2)
      await asked
      await expect(choice).toHaveAttribute("aria-checked", "true")
    }
  })

  test("a long record keeps the selection and keyboard focus clear of the scrolling edge", async ({
    page,
  }) => {
    await mockHome(page, { retentionHours: 2160 })
    await visit(page, "/databases/1")
    const range = track(page)
    const first = range.getByRole("radio", { name: "1 hour" })
    const last = range.getByRole("radio", { name: "90 days" })
    await last.tap()
    await expect(last).toHaveAttribute("aria-checked", "true")
    await page.setViewportSize({ width: 320, height: 640 })
    const viewport = await revealRange(page)
    await expect(viewport).toHaveCSS("mask-image", /linear-gradient/)
    await expect(last).toBeInViewport({ ratio: 1 })
    const aligned = () =>
      expect
        .poll(() =>
          range.evaluate((el) => {
            const selected = el.querySelector('[aria-checked="true"]')?.getBoundingClientRect()
            const face = el.querySelector("[data-slot=toggle-group-face]")?.getBoundingClientRect()
            return (
              selected &&
              face &&
              Math.abs(selected.left - face.left) < 1 &&
              Math.abs(selected.right - face.right) < 1
            )
          }),
        )
        .toBe(true)
    await aligned()
    await last.press("Home")
    await expect(first).toBeFocused()
    await expect(first).toBeInViewport({ ratio: 1 })
    await page.keyboard.press("Space")
    await expect(first).toHaveAttribute("aria-checked", "true")
    await aligned()
    await page.setViewportSize({ width: 844, height: 390 })
    await revealRange(page)
    await expect(viewport).toHaveCSS("mask-image", "none")
    await aligned()
  })
})

test("a saved long range falls back to the longest one still kept after retention is shortened", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("jd.view.state.entry.databases.1.history.hours", "2160"),
  )
  await holdTime(page)
  await mockHome(page)
  const longer = page.waitForRequest((request) =>
    request.url().includes("stats/history?hours=2160"),
  )
  const fallback = page.waitForRequest((request) =>
    request.url().includes("stats/history?hours=168"),
  )
  await visit(page, "/databases/1")
  await longer
  await fallback

  const activity = block(page, "Activity")
  const range = activity.getByRole("radiogroup", { name: "Activity history range" })
  await expect(range.getByRole("radio")).toHaveText(["1h", "6h", "24h", "7d"])
  await expect(range.getByRole("radio", { name: "7 days" })).toHaveAttribute("aria-checked", "true")
  await expect(activity).toContainText("kept for 7 days")
  await expect(reading(page, "Sessions")).toBeVisible()
})

test("a few sessions are said as they are, and a stopped server's chart counts them in ones", async ({
  page,
}) => {
  await holdTime(page)
  const few = (call: number) => ({
    ...sqlStats(call),
    connections: { total: 3, active: 1, idle: 2, idleInTransaction: 0, waiting: 0, max: 100 },
  })
  await mockHome(page, {
    summaries: { 2: STOPPED },
    answers: { "GET 1/stats": few, "GET 2/stats": few },
  })
  await visit(page, "/databases/1")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await tick(page)
  await expect(reading(page, "Sessions")).toContainText("3 open of 100")

  // A server that is down has no reading of now: what it recorded stays a chart.
  await visit(page, "/databases/2")
  await expect(page.getByText("blog is stopped")).toBeVisible()
  // A scale fitted to three put ticks at 2.25 and 1.5 and printed "3, 2, 2, 1, 0".
  await expect
    .poll(() =>
      chart(page, "Sessions")
        .locator(".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value")
        .allTextContents(),
    )
    .toEqual(["0", "1", "2", "3"])
})

test("a server that lists no session to the account says so, and charts none", async ({ page }) => {
  await holdTime(page)
  await mockHome(page, {
    answers: {
      // MySQL without PROCESS: the list comes back empty while the dashboard is on it.
      "GET 1/stats": (call: number) => ({
        ...sqlStats(call),
        connections: { total: 0, active: 0, idle: 0, idleInTransaction: 0, waiting: 0, max: 151 },
        gauges: { threadsRunning: 2 },
      }),
    },
  })
  await visit(page, "/databases/1")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(reading(page, "Throughput")).toBeVisible()
  await expect(reading(page, "Cache")).toBeVisible()
  await expect(reading(page, "Sessions")).toHaveCount(0)
})

test("the busiest statements are shapes on one line, and the largest tables are ways into Data", async ({
  page,
}) => {
  await mockHome(page)
  await visit(page, "/databases/1")

  const busiest = block(page, "Busiest statements")
  await expect(busiest).toContainText("SELECT * FROM orders WHERE customer_id = $1")
  await expect(busiest).toContainText("60%")
  await expect(busiest).toContainText("1,200 calls · 0.05 ms each")
  // A row is named by its opening and its share, not by four hundred characters of text.
  await expect
    .poll(() => names(busiest))
    .toEqual([
      "SELECT * FROM orders WHERE customer_id = $1 — 60% of runtime. Open the statement",
      "UPDATE carts SET total = $1 WHERE id = $2 — 20% of runtime. Open the statement",
    ])
  // A row opens the statement's own page, as the Queries view's rows do.
  await expect(
    busiest.getByRole("link", { name: /^SELECT \* FROM orders WHERE customer_id/ }),
  ).toHaveAttribute("href", /^\/databases\/1\/performance\/statements\//)
  await expect(busiest.getByRole("link", { name: "Performance" })).toHaveAttribute(
    "href",
    "/databases/1/performance?view=statements",
  )

  // What reads it is a list, not a picture; what it holds is the blocks' own.
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.getByRole("region", { name: "How it is used" })).toHaveCount(0)
  const readers = block(page, "Read by").locator("[data-slot=rank-row]")
  await expect(block(page, "Read by").getByRole("link", { name: "Open shop-api" })).toHaveAttribute(
    "href",
    "/deploy/7",
  )
  // The busiest reader first; the database itself is not one of its readers.
  await expect(readers).toHaveCount(2)
  await expect(readers.first()).toContainText("linked by its deployment · 8 open sessions")
  await expect(readers.first()).toContainText("Deployment · production")
  // The machine itself is nowhere to go: it keeps its row and has no link.
  await expect(readers.last()).toContainText("This server")
  await expect(readers.last().getByRole("link")).toHaveCount(0)
  await expect(block(page, "Read by").getByRole("link", { name: "Map" })).toBeVisible()

  const largest = block(page, "Largest tables")
  await expect(largest).toContainText("analytics.events")
  await expect(largest).toContainText("9.4 MB")
  // Two schemas can hold a table of one name: the row's name says which.
  await largest.getByRole("button", { name: "Open public.orders in Data" }).click()
  await expect.poll(() => where(page)).toBe("/databases/1/data?schema=public&table=orders")
})

for (const [id, verb, first, second, example] of [
  [1, "Open data", "Busiest statements", "Largest tables", "analytics.events"],
  [4, "Browse keys", "Busiest commands", "Largest namespaces", "session"],
  [5, "Open documents", "Slowest operations", "Largest collections", "orders"],
  [7, "Open data", "The file", "Largest tables", "notes"],
] as const) {
  test(`a phone keeps ${first} and ${second} in order when a reader count fails`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 })
    await holdTime(page)
    const home = await mockHome(page, {
      viewer: true,
      answers: {
        [`GET ${id}/consumers`]: (call: number) =>
          call === 0
            ? failing("permission denied for readers")
            : call === 1
              ? { ...CONSUMERS, nodes: [], edges: [] }
              : failing("connection reset"),
      },
    })
    await visit(page, `/databases/${id}`)
    const header = page.locator("[data-slot=host-identity]")
    await expect(header.getByRole("link", { name: verb })).toHaveAttribute(
      "href",
      `/databases/${id}/data`,
    )
    await expect(header.getByRole("button", { name: "Connect" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Record slow operations" })).toHaveCount(0)
    const readers = block(page, "Read by")
    await expect(
      readers.getByRole("alert").getByText("Permission denied for readers.", { exact: true }),
    ).toBeVisible()
    await expect(block(page, second)).toContainText(example)
    await readers.getByRole("button", { name: "Try again" }).click()
    await expect(readers).toContainText("Nothing reads it yet")
    await tick(page, 46_000)
    await expect(readers).toContainText("Not updating")
    await expect(readers).toContainText("Nothing reads it yet")
    await expect(block(page, second)).toContainText(example)
    // Every pair follows its engine's readings in one column, even with stale data.
    const order = ["Read by", ...(id === 7 ? [] : ["Activity"]), "Server log", first, second]
    let bottom = -Infinity
    for (const title of order) {
      const section = block(page, title)
      await expect(section).toBeVisible()
      const box = (await section.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(bottom - 1)
      expect(box.x + box.width).toBeLessThanOrEqual(391)
      bottom = box.y + box.height
    }
    if (id === 4) expect(home.calls.get("GET 4/keys/tree")).toBe(1)
    expect(home.sent).toEqual([])
  })
}

test("a reader keeps its association and session count below its name on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await mockHome(page)
  await visit(page, "/databases/1")
  const readers = block(page, "Read by")
  const hint = readers.getByText(/linked by its deployment · 8 open sessions/)
  await expect(hint).toBeVisible()
  await expect(readers.getByRole("link", { name: "Open shop-api" })).toHaveAttribute(
    "href",
    "/deploy/7",
  )
  expect(
    await hint.evaluate((element) => {
      const row = element.closest("[data-slot=rank-row]")!.getBoundingClientRect()
      const text = element.getBoundingClientRect()
      return (
        element.scrollWidth <= element.clientWidth &&
        text.right <= row.right &&
        text.bottom <= row.bottom
      )
    }),
  ).toBe(true)
})

test("a deployment that reads it is drawn by its website's own icon", async ({ page }) => {
  await mockHome(page)
  await page.route(
    (url) => url.pathname === "/api/v1/deploy/" && url.searchParams.get("view") === "fleet",
    (route) =>
      route.fulfill({
        json: {
          deployments: [
            { id: 7, name: "shop-api", endpoint: "https://shop.example.com", liveReleaseId: 3 },
          ],
          activeWork: [],
        },
      }),
  )
  await page.route("**/api/v1/deploy/7/favicon", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#e11d48"/></svg>',
    }),
  )
  await visit(page, "/databases/1")

  const readers = block(page, "Read by").locator("[data-slot=rank-row]")
  const reader = readers.filter({ hasText: "shop-api" })
  // The project's icon, where a cloud glyph or its framework's logo was drawn.
  await expect(reader.locator('img[src$="/deploy/7/favicon"]')).toBeVisible()
  await expect
    .poll(() =>
      reader
        .locator('img[src$="/deploy/7/favicon"]')
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0)
  // The machine itself is no project, and keeps its glyph.
  await expect(readers.filter({ hasText: "This server" }).locator("img")).toHaveCount(0)
})

test("the server's own log is followed live on its home, its failures counted and coloured", async ({
  page,
}) => {
  await mockHome(page, {
    logSources: {
      sources: [
        { id: "docker:shop-db", kind: "docker", label: "shop-db", rotated: false, primary: true },
      ],
    },
  })
  await page.routeWebSocket("**/api/v1/logs/stream**", (socket) => {
    socket.send(JSON.stringify({ type: "meta", data: { label: "shop-db" }, ts: Date.now() }))
    socket.send(
      JSON.stringify({
        type: "logs",
        ts: Date.now(),
        data: [
          { text: "LOG:  checkpoint starting: time", level: "info", timestamp: NOW },
          {
            text: 'FATAL:  password authentication failed for user "reporting"',
            level: "critical",
            timestamp: NOW,
          },
          { text: "WARNING:  there is no transaction in progress", level: "warn", timestamp: NOW },
        ],
      }),
    )
  })
  await visit(page, "/databases/1")

  const log = block(page, "Server log")
  await expect(log.getByRole("log", { name: "Server log" })).toContainText(
    "password authentication failed",
  )
  await expect(log.getByRole("log").getByRole("listitem")).toHaveCount(3)
  await expect(log).toContainText("1 error")
  await expect(log).toContainText("1 warning")
  // The dot is the truth about the socket the lines arrive on.
  await expect(log).toContainText("Live")
  await expect(log.getByRole("link", { name: "Logs" })).toHaveAttribute("href", "/databases/1/logs")
})

test("a server whose log is not on this machine says why, where the log would be", async ({
  page,
}) => {
  const reason = "This server runs on another machine, so its log is not here."
  await mockHome(page, {
    rows: { 1: { host: "shop.remote.example" } },
    summaries: {
      1: {
        source: "remote",
        managed: false,
        exposure: "unknown",
        power: { via: "", start: false, stop: false, restart: false, reason },
      },
    },
    logSources: { sources: [], reason },
  })
  await visit(page, "/databases/1")
  await expect(page.locator("[data-slot=host-identity]")).toContainText("shop.remote.example")
  const log = block(page, "Server log")
  await expect(log).toContainText(reason)
  await expect(log.getByRole("link")).toHaveCount(1)
  await expect(log.getByRole("link", { name: "Logs" })).toHaveAttribute("href", "/databases/1/logs")
  await expect(log.getByRole("log")).toHaveCount(0)
})

test("statement statistics that are off say how to turn them on, to the role that may", async ({
  page,
}) => {
  const home = await mockHome(page, {
    answers: {
      "GET 1/statements": (call: number) => (call === 0 ? STATEMENTS_OFF : STATEMENTS),
      "POST 1/server/extensions": { ok: true },
    },
  })
  await visit(page, "/databases/1")

  const busiest = block(page, "Busiest statements")
  await expect(busiest).toContainText("This server is not counting its statements")
  await expect(busiest).toContainText("the extension has to be created in this database")
  await busiest.getByRole("button", { name: "Turn on statement statistics" }).click()
  await expect(busiest).toContainText("SELECT * FROM orders")
  expect(home.sent).toEqual([
    { request: "POST 1/server/extensions", body: { name: "pg_stat_statements" } },
  ])
})

for (const [who, options] of [
  ["a role that does not administer", { viewer: true }],
  ["a protected connection", { rows: { 1: { readOnly: true } } }],
] as const) {
  test(`${who} is told the statistics are off and is offered no switch`, async ({ page }) => {
    await mockHome(page, {
      ...options,
      summaries: { 1: IN_DOCKER },
      answers: { "GET 1/statements": STATEMENTS_OFF, "GET 1/backups": NO_BACKUPS },
    })
    await visit(page, "/databases/1")

    await expect(block(page, "Busiest statements")).toContainText("is not counting its statements")
    await expect(page.getByRole("button", { name: "Turn on statement statistics" })).toHaveCount(0)
    // Nor any other control that writes to the server or adds to the list.
    await expect(block(page, "Databases on this server")).toContainText("shop_staging")
    await expect(page.getByRole("button", { name: /^Connect shop_staging/ })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "New database" })).toHaveCount(0)
  })
}

test("a block that could not be read says so, is tried again, and the rest stays", async ({
  page,
}) => {
  const failure = failing("pq: canceling statement due to statement timeout")
  const home = await mockHome(page, {
    answers: {
      "GET 1/tablestats": (call: number) => (call === 0 ? failure : TABLESTATS),
      "GET 1/consumers": failure,
    },
  })
  await visit(page, "/databases/1")

  // The failure is not an empty list, and not a skeleton that never ends.
  const largest = block(page, "Largest tables")
  await expect(largest).toContainText("Could not read the tables")
  await expect(largest).toContainText("statement timeout")
  await expect(largest).not.toContainText("No tables yet")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(block(page, "Read by")).toContainText("Could not read what uses it")
  // Every other block read what it asked for.
  await expect(block(page, "Busiest statements")).toContainText("SELECT * FROM orders")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

  await largest.getByRole("button", { name: "Try again" }).click()
  await expect(largest).toContainText("analytics.events")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  expect(home.calls.get("GET 1/tablestats")).toBe(2)
})

test("statistics that cannot be read are dashes, never zeros, with the way to try again", async ({
  page,
}) => {
  await mockHome(page, {
    answers: {
      "GET 1/stats": (call: number) =>
        call === 0 ? failing("pq: permission denied for view pg_stat_database") : sqlStats(call),
    },
  })
  await visit(page, "/databases/1")

  await expect(page.getByText("Could not read the server's statistics")).toBeVisible()
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(block(page, "Activity")).toContainText("permission denied")

  await page
    .getByRole("alert")
    .filter({ hasText: "the server's statistics" })
    .getByRole("button", { name: "Try again" })
    .click()
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.getByText("Could not read the server's statistics")).toHaveCount(0)
})

test("saved activity stays visible when the live statistics become unavailable", async ({
  page,
}) => {
  await holdTime(page)
  await mockHome(page, {
    answers: {
      "GET 1/stats": (call: number) => (call === 0 ? sqlStats(call) : failing("connection reset")),
      "GET 1/stats/history": {
        samples: [0, 1, 2].map((index) => ({
          at: Date.parse(NOW) - 90_000 + index * 30_000,
          stats: sqlStats(index),
          gap: false,
        })),
      },
    },
  })
  await visit(page, "/databases/1")
  const activity = block(page, "Activity")
  // Fifty transactions between two readings thirty seconds apart.
  await expect(reading(page, "Throughput")).toContainText("1.7 transactions a second")
  // The history can render before the live poll has settled and scheduled its next read.
  await expect(block(page, "Runs as")).toContainText("up 12h 46m")
  await tick(page)
  await expect(activity.getByText("Not updating")).toBeVisible()
  await expect(reading(page, "Throughput")).toContainText("1.7 transactions a second")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.getByText("Could not read the server's statistics")).toHaveCount(0)
})

test("a snapshot the engine refuses is said in its words, and the home goes on", async ({
  page,
}) => {
  await mockHome(page, {
    answers: {
      "GET 1/stats": {
        supported: false,
        reason: "permission denied for view pg_stat_database",
        at: NOW,
        driver: "postgres",
        databaseBytes: 0,
        counters: {},
        gauges: {},
        pool: null,
      },
    },
  })
  await visit(page, "/databases/1")
  await expect(page.getByText("This server's statistics are not available")).toBeVisible()
  await expect(page.getByText("permission denied for view pg_stat_database")).toBeVisible()
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(block(page, "Largest tables")).toContainText("analytics.events")
})

test("a document database has its own home, and its profiler is switched on by an administrator", async ({
  page,
}) => {
  await holdTime(page)
  const home = await mockHome(page, {
    answers: {
      "PUT 5/mongo/profiler": { database: "app_main", level: 1, slowMs: 100, sampleRate: 1 },
    },
  })
  await visit(page, "/databases/5")

  await expect(
    page.locator("[data-slot=host-identity]").getByRole("link", { name: "Open documents" }),
  ).toHaveAttribute("href", "/databases/5/data")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(block(page, "Databases on this server")).toContainText("760.0 KB on disk")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await tick(page)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

  const slow = block(page, "Slowest operations")
  await expect(slow).toContainText("The profiler of app_main is off")
  await slow.getByRole("button", { name: "Record slow operations" }).click()
  await expect
    .poll(() => home.sent)
    .toEqual([{ request: "PUT 5/mongo/profiler", body: { database: "app_main", level: 1 } }])

  await block(page, "Largest collections")
    .getByRole("button", { name: /Open orders in/ })
    .click()
  await expect.poll(() => where(page)).toBe("/databases/5/data?db=app_main&collection=orders")
  expect(home.seen.filter((request) => /\/(advisor|statements|tablestats)$/.test(request))).toEqual(
    [],
  )
})

test("a MongoDB started with the kernel mitigation says so where it runs", async ({ page }) => {
  const app = CONNECTIONS.find((conn) => conn.id === 5)!
  const said =
    "Started with GLIBC_TUNABLES=glibc.pthread.rseq=1, without which MongoDB 8 does not start on Linux 7.0.0-1017-azure (MongoDB SERVER-121912). mongod warns that it costs performance; Linux 7.0.14 and later do not need it."
  await mockHome(page)
  await page.route("**/api/v1/databases/5", (route) =>
    route.fulfill({
      json: summaryOf(app, {
        ...IN_DOCKER,
        container: {
          ...IN_DOCKER.container,
          name: "app-db",
          image: "mongo:8.0",
          kernelMitigation: said,
        },
      }),
    }),
  )
  await visit(page, "/databases/5")
  await expect(block(page, "Runs as")).toContainText("mongo:8.0")
  await expect(block(page, "Runs as")).toContainText(said)
})

test("a stopped database keeps its home, is asked nothing, and Start brings it back", async ({
  page,
}) => {
  let summary = summaryOf(SHOP, STOPPED)
  const home = await mockHome(page, { answers: { "GET 1/backups": NO_BACKUPS } })
  await page.route("**/api/v1/databases/1", (route) => route.fulfill({ json: summary }))
  const starting = hold()
  await page.route("**/api/v1/databases/1/power", async (route) => {
    home.sent.push({ request: "POST 1/power", body: route.request().postDataJSON() })
    await starting.until
    summary = summaryOf(SHOP, IN_DOCKER)
    await route.fulfill({
      json: { action: "start", via: "docker", target: "shop-db", state: "running" },
    })
  })
  await visit(page, "/databases/1")

  await expect(page.getByText("shop is stopped")).toBeVisible()
  await expect(page.getByText("Docker says “Exited (0) 2 days ago”")).toBeVisible()
  await expect(page.locator("[data-slot=database-status]")).toHaveText("stopped")
  // Its home is still its own: where it runs, where it listens, what it kept.
  await expect(block(page, "Runs as")).toContainText("postgres:16-alpine")
  await expect(block(page, "Reachable from")).toContainText("This server only")
  await expect(block(page, "Backups")).toContainText("one can be taken once the server answers")
  await expect(block(page, "Activity")).toContainText(/recorded, kept for 7 days/)
  await expect(block(page, "Activity").locator(".recharts-area-curve").first()).toHaveAttribute(
    "d",
    /^M/,
  )
  // Nothing opens what cannot be opened, or dumps what cannot be dialled.
  await expect(page.getByRole("link", { name: "Open data" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Back up now" })).toHaveCount(0)
  await page.waitForLoadState("networkidle")
  // Its log is read from Docker, not from the engine: the lines it wrote before it stopped.
  expect(
    home.seen.filter(
      (request) => !/\/(backups|access|stats\/history|logs\/sources)$/.test(request),
    ),
  ).toEqual([])

  // What Docker lets the container use is read from Docker, not from the engine.
  await expect(block(page, "Runs as")).toContainText("512 MB of memory · 1.5 cores")
  await expect(block(page, "Runs as")).toContainText("unless-stopped")
  await expect(
    block(page, "Runs as").getByRole("link", { name: "Open container" }),
  ).toHaveAttribute("href", "/docker/containers/shop-db")

  await page.getByRole("button", { name: "Start", exact: true }).click()
  // The change is said once, in the notice under the line, until it lands.
  const state = page.locator("[data-slot=database-state]")
  await expect(state).toHaveAttribute("role", "status")
  await expect(page.locator("[data-slot=database-changing]")).toHaveText("Starting…")
  await expect(page.locator("[data-slot=database-changing]")).toHaveCount(1)
  await expect(page.locator("[data-slot=database-status]")).toHaveCount(0)
  // The button that was pressed is gone: the keyboard is on what the press did.
  await expect(state).toBeFocused()
  // The notice is the change now, not the state it is leaving, and its command is gone.
  await expect(page.getByText("Its container shop-db is coming up")).toBeVisible()
  await expect(page.getByText("shop is stopped")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0)
  await menu(page).click()
  await expect(page.getByRole("menuitem", { name: "Starting…" })).toBeDisabled()
  await page.keyboard.press("Escape")
  expect(home.sent).toEqual([
    {
      request: "POST 1/power",
      body: { action: "start", expectedTarget: { containerId: "abc123" } },
    },
  ])

  starting.release()
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.locator("[data-slot=database-changing]")).toHaveCount(0)
  await expect(page.locator("[data-slot=database-status]")).toHaveText("connected")
})

test("Stop is confirmed with the server named, and the home follows it down", async ({ page }) => {
  let summary = summaryOf(SHOP, { ...IN_DOCKER, consumers: 2 })
  const home = await mockHome(page)
  await page.route("**/api/v1/databases/1", (route) => route.fulfill({ json: summary }))
  const stopping = hold()
  await page.route("**/api/v1/databases/1/power", async (route) => {
    home.sent.push({ request: "POST 1/power", body: route.request().postDataJSON() })
    await stopping.until
    summary = summaryOf(SHOP, { ...STOPPED, consumers: 2 })
    await route.fulfill({
      json: { action: "stop", via: "docker", target: "shop-db", state: "exited" },
    })
  })
  await visit(page, "/databases/1")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

  await menu(page).click()
  expect(await menuWords(page)).toEqual([
    "Query",
    "Check connection",
    "Restart",
    "Stop",
    "Protect",
    "Back up now",
    "Settings",
    "Forget this connection",
  ])
  await page.getByRole("menuitem", { name: "Stop", exact: true }).click()

  const dialog = page.getByRole("dialog", { name: "Stop shop" })
  await expect(dialog).toContainText("PostgreSQL 16.4")
  await expect(dialog).toContainText("shop-db")
  await expect(dialog).toContainText("2 deployment environments are bound to this database")
  // Thinking better of it hands the keyboard back to the menu it came from.
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(menu(page)).toBeFocused()
  // Nothing has been asked of the server yet.
  expect(home.sent).toEqual([])

  await menu(page).click()
  await page.getByRole("menuitem", { name: "Stop", exact: true }).click()
  await dialog.getByRole("button", { name: "Stop", exact: true }).click()

  // A home that is still answering says the change as plainly as one that is
  // not: the notice under the line, and nothing offered to open what is going.
  const state = page.locator("[data-slot=database-state]")
  await expect(state).toContainText("Stopping…")
  await expect(state).toContainText("Its container shop-db is being given time to shut down")
  await expect(page.locator("[data-slot=database-status]")).toHaveCount(0)
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByRole("button", { name: "Open data" })).toBeDisabled()
  await expect(identity.getByRole("link", { name: "Open data" })).toHaveCount(0)
  await menu(page).click()
  await expect(page.getByRole("menuitem", { name: "Query" })).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

  stopping.release()
  await expect(page.getByText("shop is stopped")).toBeVisible()
  await expect(state).toContainText("2 deployment environments are bound to it")
  expect(home.sent).toEqual([
    {
      request: "POST 1/power",
      body: { action: "stop", expectedTarget: { containerId: "abc123" } },
    },
  ])
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible()
})

test("a start whose engine never answers is not reported as a start", async ({ page }) => {
  await holdTime(page)
  let summary = summaryOf(SHOP, STOPPED)
  let reads = 0
  await mockHome(page, { answers: { "GET 1/backups": NO_BACKUPS } })
  await page.route("**/api/v1/databases/1", (route) => {
    reads++
    return route.fulfill({ json: summary })
  })
  await page.route("**/api/v1/databases/1/power", (route) => {
    // The container starts; the engine inside it refuses for good.
    summary = summaryOf(SHOP, {
      ...IN_DOCKER,
      state: "unreachable",
      ok: false,
      error: "dial tcp 127.0.0.1:5432: connect: connection refused",
    })
    return route.fulfill({
      json: { action: "start", via: "docker", target: "shop-db", state: "running" },
    })
  })
  await visit(page, "/databases/1")
  await page.getByRole("button", { name: "Start", exact: true }).click()
  await expect(page.locator("[data-slot=database-changing]")).toHaveText("Starting…")

  // A minute of asking, two seconds apart, each answer read before the next
  // wait — until the page stops waiting, which is what is being measured.
  const changing = page.locator("[data-slot=database-changing]")
  for (let waited = 0; waited < 90_000 && (await changing.count()) > 0; waited += 2_000) {
    const before = reads
    await tick(page, 2_000)
    await expect.poll(async () => reads > before || (await changing.count()) === 0).toBe(true)
  }
  await tick(page, 1_000)
  await expect(page.getByText("shop is not answering yet")).toBeVisible()
  await expect(
    page.getByText("Container shop-db was started, but the engine is not accepting connections."),
  ).toBeVisible()
  await expect(page.getByText("shop started")).toHaveCount(0)
  await expect(page.locator("[data-slot=database-changing]")).toHaveCount(0)
  await expect(page.locator("[data-slot=database-state]")).toContainText("shop is not answering")
})

test("a change in flight is still said after a reload, and Start is not offered twice", async ({
  page,
}) => {
  let summary = summaryOf(SHOP, STOPPED)
  const posts: unknown[] = []
  await mockHome(page, { answers: { "GET 1/backups": NO_BACKUPS } })
  await page.route("**/api/v1/databases/1", (route) => route.fulfill({ json: summary }))
  // The request outlives the page that sent it: the reload cuts it off, the server goes on.
  await page.route("**/api/v1/databases/1/power", (route) => {
    posts.push(route.request().postDataJSON())
  })
  await visit(page, "/databases/1")
  await page.getByRole("button", { name: "Start", exact: true }).click()
  await expect(page.locator("[data-slot=database-changing]")).toHaveText("Starting…")

  await page.reload()
  await expect(page.locator("[data-slot=database-changing]")).toHaveText("Starting…")
  await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0)
  await menu(page).click()
  await expect(page.getByRole("menuitem", { name: "Starting…" })).toBeDisabled()
  await page.keyboard.press("Escape")
  expect(posts).toEqual([{ action: "start", expectedTarget: { containerId: "abc123" } }])

  // Nobody here is waiting on the request any more: the change ends when the
  // server reads the state a start settles in.
  summary = summaryOf(SHOP, IN_DOCKER)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.locator("[data-slot=database-changing]")).toHaveCount(0)
  await expect(page.locator("[data-slot=database-status]")).toHaveText("connected")
})

test("a refused change is said in the server's words and leaves the page as it was", async ({
  page,
}) => {
  await mockHome(page, { summaries: { 1: STOPPED }, answers: { "GET 1/backups": NO_BACKUPS } })
  await page.route("**/api/v1/databases/1/power", (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: {
          code: "power_unavailable",
          message: "the container shop-db was removed, so there is nothing to start.",
        },
      },
    }),
  )
  await visit(page, "/databases/1")
  await page.getByRole("button", { name: "Start", exact: true }).click()

  await expect(page.getByText("Could not start shop")).toBeVisible()
  await expect(page.getByText("the container shop-db was removed")).toBeVisible()
  await expect(page.locator("[data-slot=database-changing]")).toHaveCount(0)
  await expect(page.getByText("shop is stopped")).toBeVisible()
})

test("a verb is drawn only for the role that may use it", async ({ page }) => {
  // Reading only: no verb that changes anything, started or stopped.
  await mockHome(page, { viewer: true, summaries: { 1: IN_DOCKER, 2: STOPPED } })
  await visit(page, "/databases/1")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await menu(page).click()
  // Settings is a page a reader may open; nothing on it writes for them.
  expect(await menuWords(page)).toEqual(["Query", "Check connection", "Settings"])
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Back up now" })).toHaveCount(0)

  await visit(page, "/databases/2")
  await expect(page.getByText("blog is stopped")).toBeVisible()
  await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0)
})

test("starting is service control; stopping, restarting and protecting ask for more", async ({
  page,
}) => {
  await mockHome(page, {
    capabilities: ["read", "service.control"],
    summaries: { 1: IN_DOCKER, 2: STOPPED },
  })
  await visit(page, "/databases/1")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await menu(page).click()
  expect(await menuWords(page)).toEqual(["Query", "Check connection", "Back up now", "Settings"])
  await page.keyboard.press("Escape")
  // A dump is the same capability as a start.
  await expect(page.getByRole("button", { name: "Back up now" })).toBeVisible()

  await visit(page, "/databases/2")
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible()
  await menu(page, "blog").click()
  expect(await menuWords(page)).toEqual(["Check connection", "Start", "Back up now", "Settings"])
})

test("a server nothing here can start offers no verb, and says why", async ({ page }) => {
  await mockHome(page, {
    summaries: {
      1: {
        state: "stopped",
        ok: false,
        source: "host",
        container: undefined,
        power: {
          via: "",
          start: false,
          stop: false,
          restart: false,
          reason: "Several units could run this server: postgresql@15-main, postgresql@16-main.",
        },
      },
    },
    answers: { "GET 1/backups": NO_BACKUPS },
  })
  await visit(page, "/databases/1")
  await expect(page.getByText("shop is stopped")).toBeVisible()
  await expect(page.getByText("Several units could run this server").first()).toBeVisible()
  await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0)
  await menu(page).click()
  expect(await menuWords(page)).toEqual([
    "Check connection",
    "Protect",
    "Back up now",
    "Settings",
    "Forget this connection",
  ])
})

test("Protect is a property of the connection: one press, and the write controls go", async ({
  page,
}) => {
  let readOnly = false
  const puts: unknown[] = []
  await mockHome(page, { answers: { "GET 1/statements": STATEMENTS_OFF } })
  await page.route("**/api/v1/databases/", (route) =>
    route.fulfill({
      json: CONNECTIONS.map((conn) => (conn.id === 1 ? { ...conn, readOnly } : conn)),
    }),
  )
  await page.route("**/api/v1/databases/1", async (route) => {
    if (route.request().method() === "PUT") {
      puts.push(route.request().postDataJSON())
      readOnly = true
      return route.fulfill({ json: { ...SHOP, readOnly } })
    }
    return route.fulfill({ json: summaryOf({ ...SHOP, readOnly }, IN_DOCKER) })
  })
  await visit(page, "/databases/1")
  await expect(page.getByRole("button", { name: "New database" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Turn on statement statistics" })).toBeVisible()

  await menu(page).click()
  await page.getByRole("menuitem", { name: "Protect", exact: true }).click()
  await expect(page.getByText("shop is protected")).toBeVisible()
  expect(puts).toEqual([{ readOnly: true }])

  // No confirmation stood in the way: it destroys nothing and is undone the same way.
  await expect(page.locator("[data-slot=host-identity] [data-slot=tag]")).toHaveText("protected")
  await expect(page.getByRole("button", { name: "New database" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Turn on statement statistics" })).toHaveCount(0)
  await menu(page).click()
  expect(await menuWords(page)).toEqual([
    "Query",
    "Check connection",
    "Restart",
    "Stop",
    "Stop protecting",
    "Back up now",
    "Settings",
    "Forget this connection",
  ])
})

test("a database that refuses, and a connection that cannot be opened, each say what to do", async ({
  page,
}) => {
  const home = await mockHome(page, {
    rows: { 4: { broken: true, brokenReason: "The stored connection string no longer opens." } },
    summaries: {
      1: {
        state: "unreachable",
        ok: false,
        error: "dial tcp 127.0.0.1:5432: connect: connection refused",
        source: "host",
        power: { via: "", start: false, stop: false, restart: false },
      },
      4: {
        state: "broken",
        ok: false,
        error: "The stored connection string no longer opens.",
        source: "unknown",
        exposure: "unknown",
        power: { via: "", start: false, stop: false, restart: false },
      },
    },
    answers: { "GET 1/backups": NO_BACKUPS },
  })
  await visit(page, "/databases/1")
  await expect(page.getByText("shop is not answering")).toBeVisible()
  await expect(page.getByText("connect: connection refused")).toBeVisible()
  await expect(
    page
      .locator("p", { hasText: "The address and the password" })
      .getByRole("link", { name: "Settings" }),
  ).toHaveAttribute("href", "/databases/1/settings")
  const before = home.asked.filter((request) => request === "GET /databases/1").length
  await page.getByRole("button", { name: "Check again" }).click()
  await expect
    .poll(() => home.asked.filter((request) => request === "GET /databases/1").length)
    .toBeGreaterThan(before)
  expect(home.seen.filter((request) => request.endsWith("/stats"))).toEqual([])

  await visit(page, "/databases/4")
  await expect(page.getByText("This connection cannot be opened")).toBeVisible()
  await expect(page.getByText("The stored connection string no longer opens.")).toBeVisible()
  // Nothing is known about where it runs, so nothing is said about it.
  await expect(page.getByRole("region", { name: "Runs as" })).toHaveCount(0)
  expect(
    home.seen.filter(
      (request) => request.startsWith("GET 4/") && !request.endsWith("/stats/history"),
    ),
  ).toEqual([])
})

test("Home keeps the newest dump and Back up now before Read by and leaves file details on Backups", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(NOW))
  await mockHome(page)
  await visit(page, "/databases/1")
  const backups = block(page, "Backups")
  const readers = block(page, "Read by")
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(backups).toContainText("2 dumps · 820.3 KB")
    const newest = backups.getByText("newest 3h ago · 410.2 KB", { exact: true })
    const take = backups.getByRole("button", { name: "Back up now" })
    await expect(newest).toBeVisible()
    await expect(take).toBeVisible()
    await expect(backups).not.toContainText(/pg_dump|\/var\/lib\//)
    await expect(backups.locator('[title*="pg_dump"]')).toHaveCount(0)
    await expect(readers).toBeVisible()
    const below = (await readers.boundingBox())!.y
    expect((await newest.boundingBox())!.y).toBeLessThan(below)
    expect((await take.boundingBox())!.y).toBeLessThan(below)
  }
})

test("Back up now starts a dump, shows it running, and lists it when it ends", async ({ page }) => {
  await holdTime(page)
  const job = {
    id: "job-1",
    kind: "database.transfer.1.backup",
    title: "Dump shop",
    status: "running",
    startedAt: NOW,
  }
  let state: "idle" | "running" | "done" = "idle"
  const home = await mockHome(page, {
    summaries: { 1: IN_DOCKER },
    answers: {
      "GET 1/backups": () =>
        state === "running" ? { ...NO_BACKUPS, job } : state === "done" ? BACKUPS : NO_BACKUPS,
      "POST 1/backup": () => {
        state = "running"
        return job
      },
    },
  })
  await page.route("**/api/v1/jobs/job-1", (route) =>
    route.fulfill({ json: { job: { ...job, status: "succeeded" }, lines: [] } }),
  )
  await visit(page, "/databases/1")

  const backups = block(page, "Backups")
  await expect(backups).toContainText("No dump of shop has been taken here")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await backups.getByRole("button", { name: "Back up now" }).click()

  await expect(backups.locator("[data-slot=backup-running]")).toHaveText("Dump shop…")
  await expect(backups.getByRole("button", { name: "Back up now" })).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  expect(home.sent).toEqual([{ request: "POST 1/backup", body: {} }])

  // A dump in flight is watched every two seconds, not every thirty.
  state = "done"
  const ended = page.waitForResponse("**/api/v1/jobs/job-1")
  await tick(page, 2_000)
  await expect(backups).toContainText("2 dumps")
  // How it ended is asked of the job, and said in a toast that draws on a timer of its own.
  await ended
  await tick(page, 1_000)
  await expect(page.getByText("Backup of shop taken")).toBeVisible()
  await expect(backups.getByRole("img", { name: "The last 2 dumps" })).toBeVisible()
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(backups.getByRole("button", { name: "Back up now" })).toBeVisible()
})

test("another database of the same server is opened, connected, or made", async ({ page }) => {
  const STAGING = { ...SHOP, id: 9, name: "shop.shop_staging", database: "shop_staging" }
  const SCRATCH = { ...SHOP, id: 10, name: "shop.scratch", database: "scratch" }
  let saved = [...CONNECTIONS]
  const home = await mockHome(page, {
    answers: {
      "GET 1/schemas": [...SCHEMAS, { name: "analytics", size: 512, owner: "app" }],
      "POST 1/server/databases/connect": () => {
        saved = [...saved, STAGING]
        return STAGING
      },
      "POST 1/server/databases": () => {
        saved = [...saved, SCRATCH]
        return SCRATCH
      },
    },
  })
  await page.route("**/api/v1/databases/", (route) => route.fulfill({ json: saved }))
  for (const sibling of [STAGING, SCRATCH]) {
    await page.route(`**/api/v1/databases/${sibling.id}`, (route) =>
      route.fulfill({
        json: summaryOf(sibling, {
          flavor: "postgres",
          flavorLabel: "PostgreSQL",
          versionNumber: "16.4",
          version: "PostgreSQL 16.4",
        }),
      }),
    )
  }
  await visit(page, "/databases/1")

  const others = block(page, "Databases on this server")
  const cards = others.locator("[data-slot=choice-row]")
  await expect(cards.first()).toContainText("shop_main")
  await expect(cards.first()).toContainText("this one")
  await expect(cards.first()).toContainText("23.4 MB on disk · owned by app")
  // Every card carries the engine's mark, so the names start on one line.
  await expect(cards).toHaveCount(3)
  expect(
    new Set(
      await cards.evaluateAll((rows) =>
        rows.map((row) =>
          Math.round(
            row.querySelector("span.font-mono")!.getBoundingClientRect().x -
              row.getBoundingClientRect().x,
          ),
        ),
      ),
    ).size,
  ).toBe(1)
  expect(
    await cards.evaluateAll((rows) =>
      rows.map((row) => row.querySelectorAll("img, svg").length > 0),
    ),
  ).toEqual([true, true, true])
  await others.getByRole("button", { name: "Connect shop_staging" }).click()
  await expect(page).toHaveURL(/\/databases\/9$/)
  expect(home.sent).toEqual([
    { request: "POST 1/server/databases/connect", body: { database: "shop_staging" } },
  ])

  // Once saved, the same row is a way to it rather than a button.
  await visit(page, "/databases/1")
  await expect(
    block(page, "Databases on this server").getByRole("link", { name: /shop_staging/ }),
  ).toHaveAttribute("href", "/databases/9")

  await block(page, "Databases on this server")
    .getByRole("button", { name: "New database" })
    .click()
  const dialog = page.getByRole("dialog", { name: "New database" })
  // Closed without creating, the dialog hands the keyboard back to its button.
  await page.keyboard.press("Escape")
  await expect(
    block(page, "Databases on this server").getByRole("button", { name: "New database" }),
  ).toBeFocused()
  await block(page, "Databases on this server")
    .getByRole("button", { name: "New database" })
    .click()
  await expect(dialog).toContainText("PostgreSQL 16.4")
  await expect(dialog).toContainText("127.0.0.1:5432")
  await dialog.getByLabel("Name").fill("not a name")
  await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled()
  await dialog.getByLabel("Name").fill("scratch")
  await dialog.getByRole("button", { name: "Create" }).click()
  await expect(page).toHaveURL(/\/databases\/10$/)
  expect(home.sent.at(-1)).toEqual({
    request: "POST 1/server/databases",
    body: { name: "scratch", connect: true },
  })
})

test("where the database is reachable from is read by anyone; the firewall by an administrator", async ({
  page,
}) => {
  const home = await mockHome(page, {
    viewer: true,
    summaries: { 1: { ...IN_DOCKER, exposure: "public" } },
  })
  await visit(page, "/databases/1")
  const reach = block(page, "Reachable from")
  await expect(reach).toContainText("Anywhere")
  await expect(reach).toContainText("changed from Settings: the dashboard owns the binding")
  await expect(reach).not.toContainText(/firewall/i)
  // What the word means in full is behind the ⓘ beside it, not a sentence in the line.
  await reach.getByRole("button", { name: "What “Anywhere” means" }).hover()
  await expect(page.getByRole("tooltip")).toContainText(
    "It listens on every interface, so anything that can reach this machine can try it.",
  )
  await page.waitForLoadState("networkidle")
  // The administrator's read is not attempted for a role it would refuse.
  expect(home.asked).not.toContain("GET /databases/1/access")
})

// ---- the design system's rules, on these pages ------------------------------

/** Every visible button with no text of its own and no name from anywhere else. */
function unnamedControls(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("button, [role='button']")) {
      if (el.offsetParent === null && el.getAttribute("aria-hidden") !== "true") continue
      const text = (el.textContent ?? "").trim()
      if (text.length > 0) continue
      const named =
        el.getAttribute("aria-label") ||
        el.getAttribute("aria-labelledby") ||
        el.querySelector(".sr-only")
      if (!named) bad.push(el.outerHTML.slice(0, 160))
    }
    return bad
  })
}

/** Fully rounded, filled labels; a person's avatar is the one identity exception. */
function filledPills(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("span, div")) {
      if (el.dataset.slot === "user-avatar") continue
      const s = getComputedStyle(el)
      const r = parseFloat(s.borderTopLeftRadius)
      const h = el.getBoundingClientRect().height
      if (!h || h > 32 || r < h / 2) continue
      const filled = s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent"
      const text = (el.textContent ?? "").trim()
      if (filled && text.length > 0) bad.push(el.outerHTML.slice(0, 140))
    }
    return bad
  })
}

/** Text a centred row sets off its own centre line. */
function offCentreText(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const item of document.querySelectorAll<HTMLElement>("body *")) {
      const row = item.parentElement
      if (!row) continue
      const rowStyle = getComputedStyle(row)
      if (!rowStyle.display.endsWith("flex") || !rowStyle.flexDirection.startsWith("row")) continue
      const style = getComputedStyle(item)
      const align = ["auto", "normal"].includes(style.alignSelf)
        ? rowStyle.alignItems
        : style.alignSelf
      if (align !== "center" || style.display !== "block" || style.position === "absolute") continue
      // A glyph that turns has no centre line to be off: its ink is wherever the
      // turn has it at that instant, and under load this caught a spinner mid-turn.
      if (style.animationName !== "none" && style.animationIterationCount === "infinite") continue
      const box = item.getBoundingClientRect()
      if (box.height < 2 || box.width < 2) continue
      const blocks = [...item.children].some((child) => {
        const display = getComputedStyle(child).display
        return display !== "none" && !display.startsWith("inline")
      })
      if (blocks) continue
      const range = document.createRange()
      range.selectNodeContents(item)
      const ink = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
      if (ink.length === 0) continue
      const top = Math.min(...ink.map((r) => r.top))
      const bottom = Math.max(...ink.map((r) => r.bottom))
      const offset = (top + bottom) / 2 - (box.top + box.bottom) / 2
      if (Math.abs(offset) >= 1.5) {
        bad.push(`${offset.toFixed(1)}px ${item.outerHTML.slice(0, 140)}`)
      }
    }
    return bad
  })
}

async function keepsTheRules(page: Page, what: string, overlay = false) {
  expect(await unnamedControls(page), `unlabelled icon-only controls on ${what}`).toEqual([])
  expect(await offCentreText(page), `text off its row's centre line on ${what}`).toEqual([])
  expect(await filledPills(page), `fully rounded filled chips on ${what}`).toEqual([])
  const registers = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-slot='page']")].map(
      (el) => el.dataset.register ?? "(unset)",
    ),
  )
  expect(registers, `${what} declares one reading page`).toEqual(["reading"])
  expect(
    await page.locator("[data-slot='flow-panel']").count(),
    `${what} has no foreground surface`,
  ).toBe(0)
  const sideways = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll("[data-slot=page]")]
      .map((el) => el.parentElement ?? el)
      .some((el) => el.scrollWidth > el.clientWidth + 1),
  )
  expect(sideways, `${what} scrolls sideways`).toBe(false)
  // A menu drawn over the page takes the page out of the accessibility tree.
  if (overlay) return
  // The page's name is said once, to assistive technology; the rail shows where this is.
  const names = page.locator("[data-slot=page]").getByRole("heading", { level: 1 })
  await expect(names).toHaveCount(1)
  await expect(names).toHaveClass(/sr-only/)
}

/** Every label the identity line can carry, at their longest. */
const LABELLED: DatabaseMock = {
  rows: {
    1: { environment: "production-eu-west", readOnly: true },
    4: { environment: "staging" },
  },
  summaries: { 1: { ...IN_DOCKER, exposure: "public", consumers: 3 } },
}

/**
 * The identity line at whatever width it has: the name whole, and its facts
 * in lines of several, not a word to a line beside the commands.
 */
async function identityHolds(page: Page, what: string) {
  const line = page.locator("[data-slot=host-identity]")
  const name = line.getByRole("button", { name: /^Database: / })
  expect(
    await name.evaluate((title) => title.scrollWidth > title.clientWidth + 1),
    `the name is cut short on ${what}`,
  ).toBe(false)
  // The facts are the line's last part, after the tile, the name and the commands.
  const facts = await line.evaluate((identity) => {
    const run = identity.lastElementChild!
    const box = run.getBoundingClientRect()
    return { width: box.width, lines: Math.round(box.height / 18) }
  })
  expect(facts.lines, `the facts run in lines on ${what}`).toBeLessThanOrEqual(3)
  // Facts that wrap do so because the line is full, not because the commands
  // left them a column a word wide.
  if (facts.lines > 1) {
    expect(facts.width, `the facts have room on ${what}`).toBeGreaterThan(280)
  }
  // The facts are a FactLine: each dot is drawn in the gap before its fact and
  // clipped where a fact starts a line, so none is left hanging where a line
  // ends. No other dot is written into the facts.
  const run = await line.evaluate((identity) => {
    const facts = identity.lastElementChild!
    const copy = facts.cloneNode(true) as HTMLElement
    for (const dot of copy.querySelectorAll("[data-slot=fact] > [aria-hidden]")) dot.remove()
    return { lined: facts.querySelector("[data-slot=fact-line]") !== null, text: copy.textContent }
  })
  expect(run.lined, `the facts are a FactLine on ${what}`).toBe(true)
  expect(run.text, `a separator in the facts on ${what}`).not.toContain("·")
}

for (const [label, viewport] of [
  ["", { width: 1280, height: 900 }],
  [" at a wide window", { width: 1720, height: 1000 }],
  [" at a small laptop's width", { width: 1024, height: 800 }],
  [" at a tablet's width", { width: 768, height: 1000 }],
  [" at a phone's width", { width: 390, height: 844 }],
] as const) {
  test(`a home that could not read, and one that is stopped, keep the rules${label}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    const failure = failing("pq: canceling statement due to statement timeout")
    await mockHome(page, {
      ...LABELLED,
      summaries: { ...LABELLED.summaries, 2: STOPPED },
      answers: Object.fromEntries(
        ["stats", "advisor", "statements", "tablestats", "consumers", "backups", "schemas"].map(
          (name) => [`GET 1/${name}`, failure],
        ),
      ),
    })
    await visit(page, "/databases/1")
    await expect(page.getByText("Could not read the server's statistics")).toBeVisible()
    await page.waitForLoadState("networkidle")
    await keepsTheRules(page, "a home whose reads all failed")

    await visit(page, "/databases/2")
    await expect(page.getByText("blog is stopped")).toBeVisible()
    await page.waitForLoadState("networkidle")
    await keepsTheRules(page, "a stopped database's home")
  })
}

test("a long name with every label keeps its line where the rail leaves it little room", async ({
  page,
}) => {
  await mockHome(page, {
    rows: {
      1: {
        name: "orders-production-primary-eu",
        environment: "production-eu-west",
        readOnly: true,
      },
    },
    summaries: { 1: { ...IN_DOCKER, exposure: "public", consumers: 3 } },
  })
  for (const width of [768, 834, 900, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await visit(page, "/databases/1")
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
    await identityHolds(page, `a ${width}px window`)
    // Its commands are all there, and none is pushed off the line's end.
    const line = page.locator("[data-slot=host-identity]")
    await expect(line.getByRole("link", { name: "Open data" })).toBeVisible()
    await expect(line.getByRole("button", { name: /^Actions for/ })).toBeVisible()
    const edge = await line.evaluate((identity) => {
      const box = identity.getBoundingClientRect()
      return [...identity.querySelectorAll("a, button")].every((control) => {
        const at = control.getBoundingClientRect()
        return at.left >= box.left - 1 && at.right <= box.right + 1
      })
    })
    expect(edge, `a command leaves the line at ${width}px`).toBe(true)
  }
})

for (const width of [390, 1280, 1720]) {
  test(`activity and its range remain usable without metric cards at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockHome(page)
    await visit(page, "/databases/1")
    await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
    await expect(
      block(page, "Activity").getByRole("radiogroup", { name: "Activity history range" }),
    ).toBeVisible()
    await expect(block(page, "Largest tables")).toBeVisible()
    expect(
      await page.locator("[data-slot=page]").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true)
  })
}

test("an empty database says so in words that fit what the reader may do", async ({ page }) => {
  const empty = { ...TABLESTATS, tables: [] }
  await mockHome(page, { answers: { "GET 1/tablestats": empty } })
  await visit(page, "/databases/1")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(block(page, "Largest tables")).toContainText("Create one in Schema")

  // A protected connection is not told to do what would be refused.
  await mockHome(page, { rows: { 1: { readOnly: true } }, answers: { "GET 1/tablestats": empty } })
  await visit(page, "/databases/1")
  await expect(block(page, "Largest tables")).toContainText(
    "The connection is protected, so none can be made from here.",
  )
  await expect(block(page, "Largest tables")).not.toContainText("Create one")
})

test("an engine that reports no statistics has the figures it can read, and no chart", async ({
  page,
}) => {
  // A flavour whose catalogue offers no snapshot — the path Oracle and the
  // smaller PostgreSQL-compatible servers take.
  const home = await mockHome(page, {
    summaries: { 1: { ...IN_DOCKER, capabilities: { stats: false, statements: false } } },
  })
  await visit(page, "/databases/1")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Activity" })).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Busiest statements" })).toHaveCount(0)
  await expect(block(page, "Largest tables")).toContainText("analytics.events")
  await page.waitForLoadState("networkidle")
  expect(home.seen.filter((request) => /\/(stats|statements)$/.test(request))).toEqual([])
})

/** A recorded hour whose measures move, so the lines have a shape to draw. */
function movingHour() {
  const now = Date.parse(NOW)
  return {
    samples: Array.from({ length: 60 }, (_, index) => {
      const base = sqlStats(index)
      return {
        at: now - (60 - index) * 60_000,
        gap: false,
        stats: {
          ...base,
          connections: {
            ...base.connections,
            total: 9 + Math.round(3 * Math.sin(index / 5)) + (index % 7 === 0 ? 2 : 0),
          },
          counters: {
            transactionsCommitted: 1_000 + index * (600 + 40 * (index % 5)),
            transactionsRolledBack: 0,
            blocksHit: 900_000 + index * 59_400,
            blocksRead: 2_700 + index * (600 + (index % 4) * 150),
            rowsRead: 400_000 + index * (60_000 + 900 * (index % 9)),
            rowsWritten: 90_000 + index * (600 + 30 * (index % 6)),
          },
        },
      }
    }),
    everySeconds: 30,
    retentionHours: 168,
  }
}

test("the home, state by state, for the pull request @shots", async ({ page }) => {
  test.skip(!process.env.JD_SHOTS, "set JD_SHOTS to a directory to save the screenshots")
  test.setTimeout(600_000)
  const dir = process.env.JD_SHOTS
  const widths = (process.env.JD_SHOTS_WIDTHS ?? "1280,390").split(",").map(Number)
  // The shell scrolls its pages in a region of its own: the view is grown to
  // the region's content for the picture, and put back.
  const shot = async (name: string, width: number) => {
    // Bounded: a state whose reads are held never goes idle.
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined)
    await stillFrame(page)
    const view = page.viewportSize()!
    const more = await page.evaluate(() => {
      let most = 0
      for (const el of document.querySelectorAll("body *")) {
        if (!/(auto|scroll)/.test(getComputedStyle(el).overflowY) || el.clientHeight < 300) continue
        most = Math.max(most, el.scrollHeight - el.clientHeight)
      }
      return most
    })
    if (more > 0) {
      await page.setViewportSize({ width, height: Math.min(view.height + more, 6000) })
      await stillFrame(page)
    }
    await page.screenshot({ path: `${dir}/after-home-${name}-${width}.png`, fullPage: true })
    if (more > 0) await page.setViewportSize(view)
  }
  const fresh = async (width: number) => {
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 })
  }
  const hour = () =>
    page.route("**/api/v1/databases/*/stats/history**", (route) =>
      route.fulfill({ json: movingHour() }),
    )

  for (const width of widths) {
    await fresh(width)
    await mockHome(page, {
      rows: { 1: { environment: "production" } },
      summaries: { 1: { ...IN_DOCKER, lastBackup: DUMP.takenAt } },
    })
    await hour()
    await visit(page, "/databases/1")
    await expect(block(page, "Largest tables")).toContainText("analytics.events")
    await shot("full", width)
    await menu(page).click()
    await expect(page.getByRole("menuitem", { name: "Query" })).toBeVisible()
    await page.screenshot({ path: `${dir}/after-home-menu-${width}.png` })
    await page.keyboard.press("Escape")

    // Every read of the page's own still on its way.
    await fresh(width)
    await mockHome(page, { summaries: { 1: IN_DOCKER } })
    const reads = hold()
    await page.route(/\/api\/v1\/(databases\/1\/.+|docker\/containers\/.+)/, async (route) => {
      await reads.until
      await route.fallback()
    })
    await visit(page, "/databases/1")
    await expect(block(page, "Activity")).toContainText("No reading yet")
    await shot("loading", width)
    reads.release()

    // Every read failed.
    await fresh(width)
    const failure = failing("pq: canceling statement due to statement timeout")
    await mockHome(page, {
      summaries: { 1: IN_DOCKER },
      answers: Object.fromEntries(
        ["stats", "statements", "tablestats", "consumers", "backups", "schemas"].map((name) => [
          `GET 1/${name}`,
          failure,
        ]),
      ),
    })
    await visit(page, "/databases/1")
    await expect(page.getByText("Could not read the server's statistics")).toBeVisible()
    await shot("failed", width)

    // Stopped: asked nothing, with what it recorded before it went.
    await fresh(width)
    await mockHome(page, { summaries: { 1: STOPPED }, answers: { "GET 1/backups": NO_BACKUPS } })
    await hour()
    await visit(page, "/databases/1")
    await expect(page.getByText("shop is stopped")).toBeVisible()
    await shot("stopped", width)

    // A role that only reads, on a protected connection.
    await fresh(width)
    await mockHome(page, {
      viewer: true,
      rows: { 1: { environment: "production", readOnly: true } },
      summaries: { 1: IN_DOCKER },
    })
    await hour()
    await visit(page, "/databases/1")
    await expect(block(page, "Largest tables")).toContainText("analytics.events")
    await shot("readonly", width)

    // The other two families, and a file.
    for (const [name, id] of [
      ["redis", 4],
      ["mongodb", 5],
      ["sqlite", 7],
    ] as const) {
      await fresh(width)
      await mockHome(page)
      await visit(page, `/databases/${id}`)
      await expect(block(page, "Read by")).toBeVisible()
      await shot(name, width)
    }
  }
})
