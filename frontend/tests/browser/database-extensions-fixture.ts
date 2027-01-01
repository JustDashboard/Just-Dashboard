import { type Page, type Route } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"

/**
 * What a PostgreSQL database's Extensions page reads: the catalogue of its
 * image, what is enabled in it, and what one extension brings.
 */

type Ext = Record<string, unknown> & { name: string; installed: boolean }

export const EXTENSIONS: Ext[] = [
  {
    name: "hstore",
    version: "1.4",
    availableVersion: "1.8",
    installed: true,
    schema: "public",
    category: "Data types",
    about: "Sets of key–value pairs in one column.",
  },
  {
    name: "pg_stat_statements",
    version: "1.11",
    availableVersion: "1.11",
    installed: true,
    schema: "public",
    category: "Monitoring",
    library: "pg_stat_statements",
    about: "How often each statement runs and what it costs. The Performance page reads it.",
  },
  {
    name: "plpgsql",
    version: "1.0",
    availableVersion: "1.0",
    installed: true,
    schema: "pg_catalog",
    category: "Languages",
    about: "PostgreSQL's own procedural language. Installed in every database.",
  },
  {
    name: "auto_explain",
    installed: false,
    module: true,
    library: "auto_explain",
    category: "Monitoring",
    about: "Writes the plan of every statement slower than a threshold to the server log.",
  },
  {
    name: "citext",
    availableVersion: "1.6",
    installed: false,
    category: "Data types",
    about: "A text type that compares without regard to case, for email addresses and user names.",
  },
  {
    name: "cube",
    availableVersion: "1.5",
    installed: false,
    category: "Data types",
    about: "Points and boxes in many dimensions.",
  },
  {
    name: "earthdistance",
    availableVersion: "1.2",
    installed: false,
    category: "Geospatial",
    about: "Great-circle distances between points on the Earth, built on cube.",
  },
  {
    name: "pg_cron",
    availableVersion: "1.6",
    installed: false,
    category: "Scheduling",
    library: "pg_cron",
    about: "Runs SQL on a cron schedule, from inside the database.",
  },
  {
    name: "pg_trgm",
    availableVersion: "1.6",
    installed: false,
    category: "Search",
    about: "Trigram similarity between strings, and indexes that speed up LIKE and ILIKE.",
  },
  {
    name: "pgcrypto",
    availableVersion: "1.3",
    installed: false,
    category: "Security",
    about: "Hashing, encryption and random bytes in SQL.",
  },
  {
    name: "postgres_fdw",
    availableVersion: "1.1",
    installed: false,
    category: "Foreign data",
    about: "Queries the tables of another PostgreSQL server as if they were here.",
  },
  {
    name: "uuid-ossp",
    availableVersion: "1.1",
    installed: false,
    category: "Data types",
    about: "Functions that generate UUIDs; gen_random_uuid() is built in since 13.",
  },
  {
    name: "postgis",
    installed: false,
    unavailable: true,
    category: "Geospatial",
    about: "Geometry and geography types, spatial indexes and hundreds of spatial functions.",
  },
  {
    name: "vector",
    installed: false,
    unavailable: true,
    category: "Vectors",
    about: "A vector type with nearest-neighbour indexes (HNSW and IVFFlat), for embeddings.",
  },
]

type Preload = {
  loaded: string[]
  configured: string[]
  pendingRestart: boolean
  settable: boolean
  reason?: string
}

const version = (v: string, over: Record<string, unknown> = {}) => ({
  version: v,
  superuser: true,
  trusted: true,
  relocatable: true,
  requires: [],
  missing: [],
  ...over,
})

const detailOf = (extension: Ext, over: Record<string, unknown> = {}) => ({
  ...extension,
  versions: [version(String(extension.availableVersion ?? "1.0"))],
  updates: [],
  schemas: ["extensions", "public"],
  defaultSchema: "public",
  members: [],
  dependents: [],
  dependentsTotal: 0,
  superuser: true,
  ...over,
})

const DETAILS: Record<string, unknown> = {
  earthdistance: detailOf(EXTENSIONS[6], {
    versions: [
      version("1.2", { trusted: false, requires: ["cube"], missing: ["cube"] }),
      version("1.1", { trusted: false, requires: ["cube"], missing: ["cube"] }),
    ],
  }),
  hstore: detailOf(EXTENSIONS[0], {
    versions: ["1.8", "1.7", "1.6", "1.5", "1.4"].map((v) => version(v)),
    updates: ["1.8", "1.7", "1.6", "1.5"],
    members: [
      { kind: "function", count: 57 },
      { kind: "operator", count: 22 },
      { kind: "operator class", count: 4 },
      { kind: "type", count: 2 },
    ],
    dependents: [
      {
        kind: "table column",
        object: "column attributes of table catalog.products",
        via: "type hstore",
      },
      {
        kind: "view",
        object: "view catalog.product_attributes",
        via: "column attributes of table catalog.products",
      },
    ],
    dependentsTotal: 2,
    drop: 'DROP EXTENSION "hstore"',
    dropCascade: 'DROP EXTENSION "hstore" CASCADE',
  }),
  pg_trgm: detailOf(EXTENSIONS[8]),
}

type Sent = { method: string; path: string; query: string; body: unknown }

/** What the create route writes for a body, as the server would: the preview's answer and the run's. */
function createStatement(body: Record<string, unknown>) {
  let stmt = `CREATE EXTENSION IF NOT EXISTS "${body.name}"`
  if (body.schema) stmt += ` WITH SCHEMA "${body.schema}"`
  if (body.version) stmt += ` VERSION '${body.version}'`
  if (body.cascade) stmt += " CASCADE"
  return stmt
}

const planned = (statements: string[], preview: boolean, extra: Record<string, unknown> = {}) => ({
  statement: statements.join(";\n"),
  statements,
  ...(preview ? { preview: true } : {}),
  ...extra,
})

/**
 * The extension routes of connection 1, over the shared fixture. The preload
 * state is the server's: a preload adds to what the files name, and a restart
 * makes that what is loaded.
 */
export async function mockExtensions(
  page: Page,
  options: DatabaseMock & {
    extensions?: Ext[]
    preload?: Partial<Preload>
    /** The list's answer instead, for a read that fails. */
    list?: (call: number) => { status: number; body: unknown } | undefined
  } = {},
) {
  await mockDatabases(page, {
    ...options,
    summaries: {
      1: {
        container: { id: "c1", name: "shop-db", image: "postgres:17", state: "running" },
        ...options.summaries?.[1],
      },
    },
  })
  const sent: Sent[] = []
  const state = {
    preload: {
      loaded: ["pg_stat_statements"],
      configured: ["pg_stat_statements"],
      pendingRestart: false,
      settable: true,
      ...options.preload,
    } as Preload,
    extensions: (options.extensions ?? EXTENSIONS).map((one) => ({ ...one })),
  }
  let listed = 0
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })

  await page.route("**/api/v1/databases/1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1\/databases\/1/, "")
    const method = route.request().method()
    const preview = url.searchParams.get("preview") === "1"
    let body: Record<string, unknown> = {}
    if (method !== "GET") {
      try {
        body = route.request().postDataJSON() ?? {}
      } catch {
        body = {}
      }
      sent.push({ method, path, query: url.search, body })
    }
    const named = /^\/server\/extensions\/([^/]+)$/.exec(path)
    const name = named ? decodeURIComponent(named[1]) : ""

    if (method === "GET" && path === "/server/extensions") {
      const failed = options.list?.(listed++)
      if (failed) return json(route, failed.body, failed.status)
      return json(route, {
        supported: true,
        editable: true,
        preload: {
          ...state.preload,
          pendingRestart:
            state.preload.configured.join() !== state.preload.loaded.join() ||
            state.preload.pendingRestart,
        },
        extensions: state.extensions.map((one) =>
          one.module
            ? { ...one, installed: state.preload.loaded.includes(String(one.library)) }
            : one,
        ),
      })
    }
    if (method === "GET" && named) {
      const detail = DETAILS[name] ?? detailOf(state.extensions.find((one) => one.name === name)!)
      return json(route, detail)
    }
    if (method === "POST" && path === "/server/extensions") {
      const stmt = createStatement(body)
      if (!preview) {
        const one = state.extensions.find((e) => e.name === body.name)
        if (one)
          Object.assign(one, { installed: true, version: one.availableVersion, schema: "public" })
      }
      return json(route, planned([stmt], preview))
    }
    if (method === "PATCH" && named) {
      const stmt = `ALTER EXTENSION "${name}" UPDATE TO '${body.version}'`
      return json(route, planned([stmt], preview))
    }
    if (method === "DELETE" && named) {
      const cascade = url.searchParams.get("cascade") === "1"
      return json(route, planned([`DROP EXTENSION "${name}"${cascade ? " CASCADE" : ""}`], false))
    }
    if (method === "POST" && path === "/server/preload") {
      const library = String(body.library)
      const libraries = [...state.preload.configured, library]
      const statements = [
        `ALTER SYSTEM SET shared_preload_libraries = ${libraries.map((one) => `'${one}'`).join(", ")}`,
        ...(library === "pg_cron" ? [`ALTER SYSTEM SET "cron"."database_name" = 'shop_main'`] : []),
        "SELECT pg_reload_conf()",
      ]
      if (!preview) state.preload.configured = libraries
      return json(
        route,
        planned(statements, preview, {
          library,
          libraries,
          restartRequired: true,
          notes:
            library === "pg_cron"
              ? [
                  "cron.database_name is set to shop_main: pg_cron keeps its jobs in that database and can only be created there.",
                ]
              : [],
        }),
      )
    }
    if (method === "POST" && path === "/power") {
      state.preload.loaded = [...state.preload.configured]
      state.preload.pendingRestart = false
      return json(route, { action: "restart", via: "docker", target: "shop-db", state: "running" })
    }
    return route.fallback()
  })
  return { sent, state }
}
