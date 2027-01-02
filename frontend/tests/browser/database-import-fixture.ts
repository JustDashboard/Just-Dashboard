import { type Page } from "@playwright/test"
import { CONNECTIONS, SHOP, mockDatabases, type DatabaseMock } from "./database-fixture"

/**
 * What a database's Import page reads: the imports that were begun, how far
 * one is, and what a look at the source found.
 */

export const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
export const PASSWORD = "s3cret-pass"

export type Json = Record<string, unknown>

export const record = (over: Json = {}): Json => ({
  id: 7,
  name: "jd_import_shop",
  mode: "replication",
  status: "replicating",
  database: "shop_copy",
  source: { address: "db.example.com:5432", user: "reader", database: "shop" },
  structureOnly: false,
  publicationMade: true,
  startedBy: "operator",
  createdAt: minutesAgo(95),
  updatedAt: minutesAgo(1),
  ...over,
})

const table = (name: string, state: string, rowsCopied = -1) => ({
  schema: "public",
  name,
  state,
  rowsCopied,
})

const subscription = (tables: ReturnType<typeof table>[], over: Json = {}) => ({
  exists: true,
  enabled: true,
  applying: true,
  errors: 0,
  ready: tables.filter((one) => one.state === "ready").length,
  tables,
  ...over,
})

const COPYING = [
  table("customers", "ready"),
  table("orders", "copying", 1_204_000),
  table("order_items", "waiting"),
  table("audit_log", "ready"),
  table("sessions", "synchronizing"),
]
const COPIED = [
  table("customers", "ready"),
  table("orders", "ready"),
  table("order_items", "ready"),
  table("audit_log", "ready"),
  table("sessions", "ready"),
]

export const copying = (over: Json = {}) => ({
  import: record(),
  subscription: subscription(COPYING),
  lag: { exists: true, active: true, bytes: 2_516_582 },
  ...over,
})
export const caughtUp = (over: Json = {}) => ({
  import: record(),
  subscription: subscription(COPIED),
  lag: { exists: true, active: true, bytes: 0 },
  ...over,
})

export const inspection = (over: Json = {}) => ({
  reachable: true,
  forms: ["replication", "stream"],
  source: {
    address: "db.example.com:5432",
    user: "reader",
    database: "shop",
    version: "PostgreSQL 16.4",
    flavor: "postgres",
    flavorLabel: "PostgreSQL",
  },
  name: "jd_import_shop",
  ready: true,
  blockers: [],
  warnings: [],
  replicationReady: true,
  replication: {
    version: "PostgreSQL 16.4",
    versionNumber: 160004,
    database: "shop",
    walLevel: "logical",
    tables: [
      {
        schema: "public",
        name: "orders",
        estimatedRows: 2_400_000,
        size: 640_000_000,
        identity: "key",
      },
      {
        schema: "public",
        name: "customers",
        estimatedRows: 180_000,
        size: 42_000_000,
        identity: "key",
      },
      { schema: "public", name: "audit_log", estimatedRows: -1, size: 9_000_000, identity: "full" },
    ],
    sequences: 3,
    blockers: [],
    warnings: [
      "3 sequence(s) are not replicated; the cutover sets them to the source's positions.",
    ],
  },
  publicationSql:
    'CREATE PUBLICATION "jd_import_shop" FOR TABLE "public"."orders", "public"."customers", "public"."audit_log";',
  ...over,
})

export const job = (id: string, kind: string, status: string, over: Json = {}) => ({
  id,
  kind: `database.transfer.1.${kind}`,
  title: kind === "import-cutover" ? "Cut over shop_copy" : "Import shop_copy",
  target: "shop",
  status,
  exitCode: 0,
  startedAt: minutesAgo(1),
  startedBy: "operator",
  lines: 2,
  ...over,
})
export const line = (seq: number, stream: string, text: string) => ({
  seq,
  stream,
  text,
  at: minutesAgo(1),
})

export type Mock = DatabaseMock & {
  imports?: Json[]
  /** What `GET /imports/{n}` answers, by id. */
  live?: Record<number, unknown>
  inspected?: unknown
  /** What `POST /imports` answers. */
  started?: Json
  jobs?: Record<string, unknown>
  /** A second PostgreSQL server the copy can go to. */
  replica?: boolean
  reads?: { list?: { status: number; body: unknown } }
}

type Sent = { request: string; body: unknown }

export async function mockImports(page: Page, options: Mock = {}) {
  await mockDatabases(page, options)
  const sent: Sent[] = []
  const imports = options.imports ?? []
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const method = route.request().method()
    const answer = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    const write = () => {
      let body: unknown
      try {
        body = route.request().postDataJSON()
      } catch {
        body = undefined
      }
      sent.push({ request: `${method} ${path}`, body })
    }

    if (path === "/databases/" && options.replica) {
      return answer([
        ...CONNECTIONS,
        {
          ...SHOP,
          id: 8,
          name: "shop-replica",
          host: "10.0.0.8",
          database: "replica_main",
        },
      ])
    }
    if (path === "/databases/1/imports" && method === "GET") {
      return options.reads?.list
        ? answer(options.reads.list.body, options.reads.list.status)
        : answer({ imports })
    }
    if (path === "/databases/1/imports/inspect") {
      write()
      return answer((await options.inspected) ?? inspection())
    }
    if (path === "/databases/1/imports" && method === "POST") {
      write()
      const started = options.started ?? {
        import: record({ status: "running" }),
        job: job("j7", "import", "running"),
      }
      imports.push(started.import as Json)
      return answer(started, 202)
    }
    const one = /^\/databases\/1\/imports\/(\d+)(\/cutover)?$/.exec(path)
    if (one) {
      const id = Number(one[1])
      if (method === "GET") {
        const found = options.live?.[id] ?? { import: imports.find((entry) => entry.id === id) }
        return answer(found)
      }
      write()
      if (one[2]) return answer(job("j8", "import-cutover", "running"), 202)
      return answer({ warnings: [] })
    }
    const read = /^\/jobs\/(\w+)$/.exec(path)
    if (read && method === "GET") {
      return answer(
        options.jobs?.[read[1]] ?? { job: job(read[1], "import", "running"), lines: [] },
      )
    }
    if (/^\/databases\/\d+\/server\/databases\/connect$/.test(path)) {
      write()
      return answer({ ...SHOP, id: 9, name: "shop_copy", database: "shop_copy" })
    }
    if (path === "/databases/1/copy") {
      write()
      return answer(job("j9", "copy", "running", { title: "Copy shop to shop-replica" }), 202)
    }
    if (path === "/databases/1/backups") {
      return answer({
        dir: "/var/backups/jd/databases/shop",
        files: [],
        options: {
          schemaOnly: true,
          dataOnly: true,
          tables: true,
          compression: true,
          databases: false,
          newDatabase: true,
        },
      })
    }
    return route.fallback()
  })
  return { sent }
}
