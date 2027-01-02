import { type Page } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"

/**
 * What a database's Access, Backups and Settings pages read: the accounts of
 * each engine that has them, one account's grants, the dumps, the server's
 * parameters and extensions.
 */

export const NOW = "2026-10-01T09:00:00Z"
const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString()

type Reply = { status: number; body: unknown }
export const refusal = (code: string, message: string, status = 400, extra = {}): Reply => ({
  status,
  body: { error: { code, message, ...extra } },
})
const isReply = (value: unknown): value is Reply =>
  typeof value === "object" && value !== null && "status" in value && "body" in value

/** What a route answers: a value, or one made from how often it was asked and what it was sent. */
type Answer = unknown | ((call: number, url: URL, body: unknown) => unknown)

// ---- backups --------------------------------------------------------------

export const DUMP_OPTIONS = {
  schemaOnly: true,
  dataOnly: true,
  tables: true,
  compression: true,
  databases: false,
  newDatabase: true,
}

export const dump = (file: string, over: Record<string, unknown> = {}) => ({
  file,
  size: 1_090_017,
  takenAt: ago(2),
  format: "pg_dump archive",
  durationMs: 388,
  database: "shop_main",
  tool: "pg_dump",
  toolVersion: "16.12",
  summary: "written by pg_dump",
  contents: {},
  origin: "dump",
  by: "operator",
  ...over,
})

export const BACKUPS = {
  dir: "/var/backups/jd/databases/shop",
  options: DUMP_OPTIONS,
  files: [
    dump("shop_main-new.dump", { note: "before the migration" }),
    dump("shop_main-safety.dump", { takenAt: ago(30), origin: "safety" }),
    dump("categories.sql", {
      takenAt: ago(50),
      origin: "upload",
      format: "SQL",
      tool: undefined,
      toolVersion: undefined,
      durationMs: undefined,
      summary: undefined,
      size: 3_317,
    }),
    dump("shop_main-tables.dump", {
      takenAt: ago(80),
      contents: { tables: ["orders", "customers"] },
      size: 251_000,
    }),
  ],
}

export const job = (
  id: string,
  kind: string,
  status: string,
  over: Record<string, unknown> = {},
) => ({
  id,
  kind: `database.transfer.1.${kind}`,
  title:
    kind === "backup" ? "Dump shop" : kind === "restore" ? "Restore shop" : "Copy shop to shop2",
  target: "shop",
  status,
  exitCode: 0,
  startedAt: NOW,
  startedBy: "operator",
  lines: 3,
  ...over,
})

export const line = (seq: number, stream: string, text: string) => ({ seq, stream, text, at: NOW })

/** A job that is running the first time it is read and has ended the second. */
export const jobThatEnds =
  (id: string, kind: string, result: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  (call: number) => ({
    job: job(id, kind, call === 0 ? "running" : "succeeded", {
      endedAt: call === 0 ? undefined : NOW,
      ...over,
    }),
    lines: [
      line(1, "status", kind === "backup" ? "Dumping shop" : "Restoring shop"),
      line(2, "stdout", "pg_dump: reading schemas"),
      ...(call === 0 ? [] : [line(3, "result", JSON.stringify(result))]),
    ],
  })

// ---- settings -------------------------------------------------------------

export const STORED_URL =
  "postgres://app:s3cret@127.0.0.1:5432/shop_main?sslmode=verify-full&connect_timeout=5"

export const setting = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  value: "1",
  editable: true,
  ...over,
})

export const SETTINGS = {
  supported: true,
  all: true,
  writable: true,
  settings: [
    setting("work_mem", {
      value: "4096",
      unit: "kB",
      category: "Resource Usage / Memory",
      description: "Sets the maximum memory to be used for query workspaces.",
      type: "integer",
      default: "4096",
      min: "64",
      max: "2147483647",
      context: "user",
    }),
    setting("shared_buffers", {
      value: "32768",
      unit: "8kB",
      category: "Resource Usage / Memory",
      description: "Sets the number of shared memory buffers used by the server.",
      type: "integer",
      default: "16384",
      min: "16",
      max: "1073741823",
      context: "postmaster",
      restartRequired: true,
      pendingRestart: true,
      configured: "512MB",
      changed: true,
    }),
    setting("bgwriter_delay", {
      value: "210",
      unit: "ms",
      category: "Resource Usage / Background Writer",
      description: "Background writer sleep time between rounds.",
      type: "integer",
      default: "200",
      min: "10",
      max: "10000",
      context: "sighup",
      changed: true,
    }),
    setting("wal_level", {
      value: "replica",
      category: "Write-Ahead Log / Settings",
      type: "enum",
      enum: ["minimal", "replica", "logical"],
      default: "replica",
      context: "postmaster",
      restartRequired: true,
    }),
    setting("fsync", {
      value: "on",
      category: "Write-Ahead Log / Settings",
      type: "bool",
      default: "on",
      context: "sighup",
    }),
    setting("server_version", {
      value: "16.4",
      category: "Preset Options",
      type: "string",
      context: "internal",
      editable: false,
    }),
    setting("primary_conninfo", {
      value: "",
      category: "Replication / Standby Servers",
      type: "string",
      redacted: true,
      editable: false,
    }),
  ],
}

const REDIS_CONFIG = {
  supported: true,
  rewritable: true,
  configFile: "/etc/redis/redis.conf",
  groups: [
    {
      name: "memory",
      params: [
        { name: "maxmemory", value: "0" },
        { name: "maxmemory-policy", value: "noeviction" },
      ],
    },
    { name: "security", params: [{ name: "requirepass", value: "", secret: true, set: true }] },
    { name: "logging", params: [{ name: "slowlog-max-len", value: "128" }] },
  ],
}

const EXTENSIONS = {
  supported: true,
  editable: true,
  extensions: [
    {
      name: "pg_stat_statements",
      version: "1.10",
      availableVersion: "1.10",
      installed: true,
      schema: "public",
      comment: "track planning and execution statistics of all SQL statements executed",
    },
    {
      name: "pgcrypto",
      availableVersion: "1.3",
      installed: false,
      comment: "cryptographic functions",
    },
  ],
}

const SERVER_DATABASES = [
  { name: "shop_main", size: 24_000_000, owner: "app", encoding: "UTF8" },
  { name: "shop_staging", size: 8_000_000, owner: "app", encoding: "UTF8" },
]

export const ACCESS = {
  detected: true,
  container: "shop-db",
  managed: true,
  exposure: "local",
  port: 5432,
  publicAddresses: ["203.0.113.7"],
  firewall: { backend: "ufw", active: true, open: false, allowed: [], editable: true },
  allow: [],
  gateway: { available: true, alsoAdmitted: [], enforced: false, refused: 0 },
  addresses: [],
}

const CONSUMERS = {
  checkedAt: NOW,
  nodes: [
    { id: "db:1", kind: "database", name: "shop", connId: 1 },
    { id: "deploy:7", kind: "deployment", name: "storefront", href: "/deploy/7" },
  ],
  edges: [
    { from: "deploy:7", to: "db:1", via: ["binding", "network"], sessions: 2, status: "connected" },
  ],
}

// ---- access ---------------------------------------------------------------

export const role = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  login: true,
  superuser: false,
  createDb: false,
  createRole: false,
  connectionLimit: -1,
  connections: 0,
  ...over,
})

export const ROLES = {
  supported: true,
  roles: [
    role("app", { superuser: true, createDb: true, createRole: true, connections: 3 }),
    role("reporting", { connections: 1 }),
    role("readers", { login: false }),
    role("pg_monitor", { login: false, system: true }),
  ],
}

export const PRIVILEGES = {
  supported: true,
  editable: [
    "password",
    "login",
    "superuser",
    "createDb",
    "createRole",
    "connectionLimit",
    "validUntil",
    "inherit",
    "replication",
    "bypassRls",
  ],
  levels: [
    {
      level: "database",
      privileges: ["CONNECT", "CREATE", "TEMPORARY", "ALL"],
      needs: ["database"],
      grantOption: true,
    },
    {
      level: "table",
      privileges: ["SELECT", "INSERT", "UPDATE", "DELETE", "ALL"],
      needs: ["schema", "table"],
      allObjects: true,
      future: true,
      grantOption: true,
    },
    { level: "role", privileges: [], needs: ["memberOf"] },
  ],
}

const tableGrant = (table: string, privileges: string[], over: Record<string, unknown> = {}) => ({
  grantee: "reporting",
  level: "table",
  database: "shop_main",
  schema: "public",
  table,
  privileges,
  grantor: "app",
  ...over,
})

export const REPORTING_GRANTS = [
  {
    grantee: "reporting",
    level: "database",
    database: "shop_main",
    privileges: ["CONNECT"],
    grantor: "app",
  },
  tableGrant("customers", ["SELECT"]),
  tableGrant("orders", ["SELECT"]),
]

export const detail = (name: string, over: Record<string, unknown> = {}) => ({
  ...(ROLES.roles.find((one) => one.name === name) ?? role(name)),
  attributes: { inherit: true, replication: false, bypassRls: false },
  members: [],
  config: [],
  grants: [],
  grantsTruncated: false,
  editable: PRIVILEGES.editable,
  ...over,
})

export const CATALOG = {
  schema: "public",
  defaultSchema: "public",
  schemas: [
    { name: "public", default: true },
    { name: "pg_catalog", system: true },
  ],
  objects: {
    tables: [
      { kind: "table", schema: "public", name: "customers" },
      { kind: "table", schema: "public", name: "orders" },
      { kind: "table", schema: "public", name: "products" },
    ],
    views: [],
    sequences: [],
  },
}

export const ACL = {
  supported: true,
  users: [
    {
      name: "default",
      enabled: true,
      noPassword: true,
      passwords: 0,
      keys: ["~*"],
      channels: ["&*"],
      commands: ["+@all"],
      unrestricted: true,
      system: true,
      self: true,
      rule: "on nopass ~* &* +@all",
    },
    {
      name: "worker",
      enabled: true,
      noPassword: false,
      passwords: 1,
      keys: ["~jobs:*"],
      channels: ["resetchannels"],
      commands: ["-@all", "+@read", "+@write"],
      unrestricted: false,
      system: false,
      self: false,
      rule: "on ~jobs:* resetchannels -@all +@read +@write",
    },
  ],
}

export const MONGO_USERS = {
  users: [
    {
      user: "root",
      db: "admin",
      roles: [{ role: "root", db: "admin" }],
      mechanisms: ["SCRAM-SHA-256"],
      superuser: true,
      self: true,
    },
    {
      user: "api",
      db: "app_main",
      roles: [{ role: "readWrite", db: "app_main" }],
      mechanisms: ["SCRAM-SHA-256"],
      superuser: false,
      self: false,
    },
  ],
}

const mongoRoles = (_call: number, url: URL) => ({
  database: url.searchParams.get("database"),
  roles: [
    {
      role: "auditors",
      db: url.searchParams.get("database"),
      builtin: false,
      roles: [{ role: "read", db: "app_main" }],
      privileges: [{ resource: '{"db":"app_main","collection":"audit"}', actions: ["find"] }],
    },
    ...["dbAdmin", "dbOwner", "read", "readWrite"].map((name) => ({
      role: name,
      db: url.searchParams.get("database"),
      builtin: true,
      roles: [],
      privileges: [],
    })),
  ],
})

/** What every route of the three pages answers unless a test says otherwise. */
const ANSWERS: Record<string, Answer> = {
  "GET 1/backups": BACKUPS,
  "GET 1/access": ACCESS,
  "GET 1/url": { id: 1, name: "shop", driver: "postgres", reference: "", url: STORED_URL },
  "GET 1/settings": SETTINGS,
  "GET 1/server/extensions": EXTENSIONS,
  "GET 1/schemas": SERVER_DATABASES,
  "GET 1/consumers": CONSUMERS,
  "GET 1/server/roles": ROLES,
  "GET 1/server/privileges": PRIVILEGES,
  "GET 1/server/grants": { supported: true, truncated: false, grants: REPORTING_GRANTS },
  "GET 1/server/roles/reporting": detail("reporting", { grants: REPORTING_GRANTS }),
  "GET 1/server/roles/app": detail("app"),
  "GET 1/server/roles/readers": detail("readers"),
  "GET 1/server/roles/pg_monitor": detail("pg_monitor"),
  "GET 1/catalog": CATALOG,
  "GET 4/backups": {
    dir: "/var/backups/jd/databases/cache",
    files: [],
    options: {
      ...DUMP_OPTIONS,
      schemaOnly: false,
      dataOnly: false,
      tables: false,
      compression: false,
      databases: true,
    },
  },
  "GET 4/access": { ...ACCESS, container: "cache-db", port: 6379 },
  "GET 4/redis/config": REDIS_CONFIG,
  "GET 4/redis/server": { modules: [{ name: "ReJSON", version: 20609 }] },
  "GET 4/redis/acl": ACL,
  "GET 4/schemas": [{ name: "0", size: 12 }, { name: "1" }, { name: "3", size: 4 }],
  "GET 5/backups": {
    dir: "/var/backups/jd/databases/app",
    files: [],
    options: { ...DUMP_OPTIONS, schemaOnly: false, dataOnly: false },
  },
  "GET 5/access": { ...ACCESS, container: "app-db", port: 27017 },
  "GET 5/settings": {
    supported: true,
    settings: [
      { name: "connections.current", value: "4", category: "connections", editable: false },
    ],
  },
  "GET 5/schemas": [
    { name: "admin", size: 100 },
    { name: "app_main", size: 2000 },
  ],
  "GET 5/mongo/users": MONGO_USERS,
  "GET 5/mongo/roles": mongoRoles,
  "GET 7/backups": {
    dir: "/var/backups/jd/databases/notes",
    files: [
      dump("notes.sqlite", {
        format: "SQLite file",
        tool: "built-in",
        database: "/srv/notes/notes.db",
      }),
    ],
    options: { ...DUMP_OPTIONS, newDatabase: false },
  },
  "GET 7/settings": {
    supported: true,
    all: true,
    writable: true,
    settings: [
      setting("journal_mode", {
        value: "delete",
        category: "Durability",
        type: "enum",
        enum: ["delete", "truncate", "persist", "wal"],
        context: "file",
      }),
    ],
  },
}

type Sent = { request: string; body: unknown; query: string; confirm: string | null }

/**
 * The section's fixture, with the routes of the three pages answered over it.
 * `seen` is every request made about one database, in order; `sent` the ones
 * that were not reads, with what they carried. Routes outside a database —
 * the jobs, the scheduled backups, the connection test — are answered from
 * the same table, keyed by their path.
 */
export async function mockOperate(
  page: Page,
  options: DatabaseMock & { answers?: Record<string, Answer>; capabilities?: string[] } = {},
) {
  const mock = await mockDatabases(page, options)
  const answers: Record<string, Answer> = {
    "GET /jobs/": [],
    "GET /backups/": [],
    ...ANSWERS,
    ...options.answers,
  }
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
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = route.request().method()
    const within = /^\/databases\/(\d+)(\/.+)?$/.exec(path)
    // One database's own row is the fixture's to read; what is written to it is this spec's.
    if (within && !within[2] && method === "GET") return route.fallback()
    const key = within ? `${method} ${within[1]}${within[2] ?? ""}` : `${method} ${path}`
    if (within) seen.push(key)
    let body: unknown
    if (method !== "GET") {
      try {
        body = route.request().postDataJSON()
      } catch {
        // A multipart upload has no JSON body.
        body = undefined
      }
      sent.push({
        request: key,
        body,
        query: url.search,
        confirm: route.request().headers()["x-confirm"] ?? null,
      })
    }
    if (!Object.hasOwn(answers, key)) return route.fallback()
    const call = calls.get(key) ?? 0
    calls.set(key, call + 1)
    const answer = answers[key]
    const value = await (typeof answer === "function"
      ? (answer as (call: number, url: URL, body: unknown) => unknown)(call, url, body)
      : answer)
    if (isReply(value)) return route.fulfill({ status: value.status, json: value.body })
    return route.fulfill({ json: value }).catch(() => undefined)
  })
  return { ...mock, seen, sent, calls }
}
