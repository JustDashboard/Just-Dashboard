import type { Page, Route } from "@playwright/test"
import catalogue from "../../../backend/internal/api/testdata/database-drivers.json"

/**
 * The Databases section's API, mocked far enough to draw its shell: the
 * connection list, the driver catalogue, the fleet, one connection's summary,
 * and the reads the strip's controls make. Everything else under
 * `/databases/…` answers an empty list, which is what a page that has not
 * been built yet asks for and gets.
 *
 * Five connections stand for the engines the shell treats differently: a
 * PostgreSQL server, a MariaDB server behind the `mysql` driver (only its
 * summary says so), a Redis server, a MongoDB server and a SQLite file. A
 * spec changes what the server says through `options` rather than by routing
 * over this, so the order in which Playwright consults routes never decides
 * a test.
 */

const now = "2026-10-01T09:00:00Z"

export type MockConnection = {
  id: number
  name: string
  driver: string
  host: string
  port: string
  user: string
  database: string
  createdAt: string
  environment?: string
  readOnly?: boolean
  notes?: string
  origin?: string
  broken?: true
  brokenReason?: string
}

function connection(
  id: number,
  name: string,
  driver: string,
  port: string,
  database: string,
  user = "app",
): MockConnection {
  return {
    id,
    name,
    driver,
    host: port ? "127.0.0.1" : "localhost",
    port,
    user,
    database,
    createdAt: "2026-09-01T00:00:00Z",
    environment: "",
    readOnly: false,
    notes: "",
    origin: "",
  }
}

export const SHOP = connection(1, "shop", "postgres", "5432", "shop_main")
export const BLOG = connection(2, "blog", "mysql", "3306", "blog_main")
export const CACHE = connection(4, "cache", "redis", "6379", "0", "")
export const APP = connection(5, "app", "mongodb", "27017", "app_main", "")
export const NOTES = connection(7, "notes", "sqlite", "", "/srv/notes/notes.db", "")

export const CONNECTIONS = [APP, BLOG, CACHE, NOTES, SHOP]

/** What the server behind each connection says it is. */
const ANSWERS: Record<number, { flavor: string; flavorLabel: string; versionNumber: string }> = {
  1: { flavor: "postgres", flavorLabel: "PostgreSQL", versionNumber: "16.4" },
  2: { flavor: "mariadb", flavorLabel: "MariaDB", versionNumber: "11.8.9" },
  4: { flavor: "redis", flavorLabel: "Redis", versionNumber: "7.4.1" },
  5: { flavor: "mongodb", flavorLabel: "MongoDB", versionNumber: "8.0.4" },
  7: { flavor: "sqlite", flavorLabel: "SQLite", versionNumber: "3.46.0" },
}

/**
 * The driver catalogue, as the server serves it. The file is the backend's
 * own record of `GET /databases/drivers`, held to the route by its tests
 * (`TestTheDriverCatalogueSnapshotIsCurrent`), so the pages drawn here are
 * the pages the real capability table opens and not a copy of it kept by hand.
 */
const DRIVERS = catalogue

/** What the server says a product can do: the catalogue's reading for the flavour. */
function capabilitiesOf(driver: string, flavor: string | undefined) {
  const info = DRIVERS.find((d) => d.id === driver)
  return info?.flavors.find((f) => f.id === flavor)?.capabilities ?? info?.capabilities ?? {}
}

function session(admin: boolean) {
  return {
    authenticated: true,
    needsTotp: false,
    needsEnrollment: false,
    require2fa: false,
    capabilities: admin
      ? ["read", "service.control", "file.write", "terminal", "destructive", "system.admin"]
      : ["read"],
    user: {
      id: 1,
      username: "operator",
      displayName: "Operator",
      avatarVersion: 0,
      role: admin ? "admin" : "viewer",
      totpEnabled: true,
      disabled: false,
      mustChangePassword: false,
      lastLoginAt: now,
      createdAt: now,
    },
  }
}

/**
 * `GET /databases/{id}` for one connection. `capabilities` in `over` are laid
 * over the server's reading for the flavour, flag by flag.
 */
export function summaryOf(conn: MockConnection, over: Record<string, unknown> = {}) {
  const file = conn.driver === "sqlite"
  const flavor = (over.flavor as string | undefined) ?? ANSWERS[conn.id]?.flavor
  return {
    ...conn,
    ...ANSWERS[conn.id],
    version: `${ANSWERS[conn.id]?.flavorLabel} ${ANSWERS[conn.id]?.versionNumber}`,
    state: conn.broken ? "broken" : "running",
    ok: !conn.broken,
    error: conn.brokenReason,
    latencyMs: 3,
    source: file ? "file" : "docker",
    power: file
      ? { via: "", start: false, stop: false, restart: false, reason: "A file has no server." }
      : { via: "docker", start: false, stop: true, restart: true },
    exposure: "local",
    managed: !file,
    consumers: 0,
    checkedAt: now,
    ...over,
    capabilities: {
      ...capabilitiesOf(conn.driver, flavor),
      ...(over.capabilities as Record<string, unknown> | undefined),
    },
  }
}

function fleetEntry(conn: MockConnection, over: Record<string, unknown> = {}) {
  const words: Record<string, string> = { mongodb: "collections", redis: "keys" }
  return {
    ...conn,
    ...ANSWERS[conn.id],
    ok: !conn.broken,
    state: conn.broken ? "broken" : "running",
    error: conn.brokenReason,
    latencyMs: 3,
    bytes: 4_200_000,
    sizesKnown: true,
    objects: 12,
    objectWord: words[conn.driver] ?? "tables",
    sessions: 2,
    source: conn.driver === "sqlite" ? "file" : "docker",
    exposure: "local",
    consumers: 0,
    lastBackup: now,
    ...over,
  }
}

export type DatabaseMock = {
  /** Sign in without `system.admin`. */
  viewer?: boolean
  /** Fields laid over a connection's saved row, by id. */
  rows?: Record<number, Partial<MockConnection>>
  /** Fields laid over a connection's summary, by id. */
  summaries?: Record<number, Record<string, unknown>>
  /** Every summary answers only once this settles (`hold()`). */
  summaryHeld?: Promise<unknown>
  /** Fields laid over a connection's fleet entry, by id. */
  fleet?: Record<number, Record<string, unknown>>
  /** The audited connection-string read answers only once this settles (`hold()`). */
  urlHeld?: Promise<unknown>
  /** What `GET /databases/{id}/logs/sources` answers. */
  logSources?: unknown
  /** What `GET /databases/{id}/querylog` answers. */
  queryLog?: unknown
  /** What `GET /databases/alerts` answers; no rule at all when absent. */
  alerts?: unknown
  /** The lines `GET /logs/search` answers with, for every question. */
  logLines?: { text: string; level?: string; timestamp?: string; [key: string]: unknown }[]
  /** What `GET /databases/{id}/pitr` answers, by id. */
  pitr?: Record<number, unknown>
  /** What `GET /databases/{id}/resources` answers, by id; `resourcesOf` unless given. */
  resources?: Record<number, unknown>
}

/**
 * `GET /databases/{id}/pitr` for a server this dashboard runs and has not set
 * up for point-in-time recovery: what the Backups page reads under the dumps
 * of every PostgreSQL connection.
 */
export function pitrOff(conn: MockConnection, over: Record<string, unknown> = {}) {
  return {
    available: true,
    container: `${conn.name}-db`,
    running: true,
    earlier: [],
    window: {},
    restorePoints: [],
    restores: [],
    defaults: {
      schedule: "0 3 * * *",
      retentionDays: 7,
      directory: "/var/backups/just-dashboard/wal",
    },
    ...over,
  }
}

const MIB = 1024 * 1024

/** The buffer each engine keeps for itself, as a fresh server of it has it. */
const BUFFERS: Record<string, { setting: string; bytes: number }> = {
  postgres: { setting: "shared_buffers", bytes: 128 * MIB },
  mysql: { setting: "innodb_buffer_pool_size", bytes: 128 * MIB },
  redis: { setting: "maxmemory", bytes: 0 },
  mongodb: { setting: "wiredTigerCacheSizeGB", bytes: 256 * MIB },
}

/**
 * `GET /databases/{id}/resources` for one connection: a container the
 * dashboard may change, limited to 1 GiB and one and a half cores, on a
 * machine of 16 GiB and eight; a file has no server to limit.
 */
export function resourcesOf(conn: MockConnection, over: Record<string, unknown> = {}) {
  const host = { memoryBytes: 16 * 1024 * MIB, cpus: 8 }
  if (conn.driver === "sqlite") {
    return {
      editable: false,
      refusal: "A SQLite database is a file; there is no server to limit.",
      running: false,
      limits: { memoryBytes: 0, cpus: 0 },
      host,
      ...over,
    }
  }
  return {
    container: `${conn.name}-db`,
    editable: true,
    running: true,
    limits: { memoryBytes: 1024 * MIB, cpus: 1.5 },
    usedBytes: 412 * MIB,
    host,
    buffer: BUFFERS[conn.driver],
    ...over,
  }
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

/**
 * A read the spec answers when it chooses: the fixture waits on `until` and
 * `release` ends the wait. "Before the answer" is then a state the spec is in
 * for as long as it likes, where a timer made it a race against the machine —
 * lost whenever the page took longer to load than the answer took to come.
 */
export function hold() {
  let release = () => {}
  const until = new Promise<void>((resolve) => {
    release = resolve
  })
  return { until, release }
}

/**
 * Routes the API for one page. Hands back every path under `/databases` the
 * page asked for, in order, with its method — which is how a spec says "no
 * SQL request was sent at a key–value store".
 */
export async function mockDatabases(page: Page, options: DatabaseMock = {}) {
  const asked: string[] = []
  const list = () => CONNECTIONS.map((conn) => ({ ...conn, ...options.rows?.[conn.id] }))

  // A live tail that opens and has nothing to say.
  await page.routeWebSocket("**/api/v1/logs/stream**", (socket) => {
    const source = new URL(socket.url()).searchParams.get("source")
    socket.send(JSON.stringify({ type: "meta", data: { label: source }, ts: Date.now() }))
  })
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = route.request().method()
    if (path.startsWith("/databases")) asked.push(`${method} ${path}`)

    if (path === "/auth/session") return json(route, session(!options.viewer))
    if (path === "/updates/self") return json(route, { current: "0.7.1", latest: "0.7.1" })
    // A server log read on a database's page: described, and with no lines.
    if (path === "/logs/source" || path === "/logs/retention") return json(route, {})
    if (path === "/logs/search") {
      const lines = options.logLines ?? []
      const levels: Record<string, number> = {}
      for (const line of lines) {
        if (!line.cont && line.level) levels[line.level] = (levels[line.level] ?? 0) + 1
      }
      const matched = lines.filter((line) => !line.cont).length
      return json(route, {
        lines,
        scanned: lines.length,
        matched,
        facets: {
          level: {
            values: Object.entries(levels).map(([value, count]) => ({ value, count })),
            distinct: Object.keys(levels).length,
          },
        },
        histogram: matched ? [{ start: lines[0].timestamp, total: matched, counts: levels }] : [],
        bucketSeconds: 60,
        truncated: false,
        complete: true,
        files: [],
        tookMillis: 1,
      })
    }
    if (path === "/databases/") return json(route, list())
    if (path === "/databases/drivers") return json(route, DRIVERS)
    if (path === "/databases/alerts") {
      return json(
        route,
        options.alerts ?? { rules: [], subjects: [], events: [], everySeconds: 30 },
      )
    }
    if (path === "/databases/fleet") {
      return json(route, {
        connections: list().map((conn) => fleetEntry(conn, options.fleet?.[conn.id])),
        unreachable: [],
        needsCredentials: [],
        checkedAt: now,
      })
    }

    const one = /^\/databases\/(\d+)(\/.*)?$/.exec(path)
    const conn = one && list().find((c) => c.id === Number(one[1]))
    if (!one || !conn) {
      return path.startsWith("/databases/") && one
        ? json(route, { error: { code: "not_found", message: "no such connection" } }, 404)
        : json(route, [])
    }
    const rest = one[2] ?? ""
    if (rest === "") {
      await options.summaryHeld
      return json(route, summaryOf(conn, options.summaries?.[conn.id]))
    }
    if (rest === "/ping") return json(route, { ok: true })
    // Every SQL settings page checks for parameters awaiting a restart. Its
    // own fixture can supply pending values when that is what the test covers.
    if (rest === "/settings" && route.request().method() === "GET") {
      return json(route, {
        supported: conn.driver === "postgres" || conn.driver === "mysql",
        settings: [],
      })
    }
    if (rest === "/resources" && route.request().method() === "GET") {
      return json(route, options.resources?.[conn.id] ?? resourcesOf(conn))
    }
    if (rest === "/stats/history")
      return json(route, { samples: [], everySeconds: 30, retentionHours: 168 })
    if (rest === "/access") {
      return json(route, {
        detected: true,
        container: `${conn.name}-db`,
        managed: true,
        exposure: "local",
        port: Number(conn.port),
        publicAddresses: ["203.0.113.7"],
        firewall: { active: true, open: false, allowed: [], editable: true },
        allow: [],
        gateway: { available: true, alsoAdmitted: [], enforced: false, refused: 0 },
        addresses: [],
      })
    }
    if (rest === "/url") {
      await options.urlHeld
      return json(route, {
        id: conn.id,
        name: conn.name,
        driver: conn.driver,
        reference: "",
        url: `postgres://${conn.user}:s3cret@${conn.host}:${conn.port}/${conn.database}?sslmode=disable`,
      })
    }
    if (rest === "/logs/sources") {
      return json(
        route,
        options.logSources ?? {
          sources: [],
          reason: "No log source was found for this connection.",
        },
      )
    }
    if (rest === "/querylog") {
      return json(
        route,
        options.queryLog ?? { supported: true, source: "log", entries: [], truncated: false },
      )
    }
    if (rest === "/graph") {
      return json(route, { schema: "public", tables: [], edges: [], truncated: false })
    }
    if (rest === "/diagram") return json(route, { layout: null })
    if (rest === "/pitr") return json(route, options.pitr?.[conn.id] ?? pitrOff(conn))
    return json(route, [])
  })

  return { asked }
}

/** A database's pages, by the kind of engine, for a walk over all of them. */
export const DATABASE_SURFACES = [
  "/databases",
  "/databases/map",
  "/databases/new",
  "/databases/1",
  "/databases/1/assistant",
  "/databases/1/data",
  "/databases/1/query",
  "/databases/1/search",
  "/databases/1/schema",
  "/databases/1/diagram",
  "/databases/1/generate",
  "/databases/1/performance",
  "/databases/1/advisor",
  "/databases/1/logs",
  "/databases/1/access",
  "/databases/1/backups",
  "/databases/1/import",
  "/databases/1/alerts",
  "/databases/1/settings",
  "/databases/1/settings/resources",
  "/databases/4",
  "/databases/4/assistant",
  "/databases/4/data",
  "/databases/4/query",
  "/databases/4/schema",
  "/databases/5/data",
  "/databases/5/schema",
  "/databases/7/access",
  "/databases/1/no-such-page",
  "/databases/999",
] as const
