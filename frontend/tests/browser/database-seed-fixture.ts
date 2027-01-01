import { type Page, type Route } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"

/**
 * Three tables of a shop and the seed data planned for them, from what each request carries.
 */

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

const TARGETS = {
  targets: [
    {
      id: "prisma",
      label: "Prisma",
      filename: "schema.prisma",
      description: "A schema.prisma to drop into an existing Prisma project.",
      language: "prisma",
      group: "ORM",
      engines: ["postgres", "mysql", "sqlite", "sqlserver"],
      unsupported: {},
      options: [],
    },
    {
      id: "diesel",
      label: "Diesel",
      filename: "schema.rs",
      description: "Diesel's table! schema.",
      language: "rust",
      group: "ORM",
      engines: ["mysql"],
      unsupported: { postgres: "Diesel is not written for this server in this mock." },
      options: [],
    },
  ],
}

type MockColumn = {
  name: string
  type: string
  generator: string
  label: string
  choices?: { id: string; label: string; group: string }[]
  later?: string
  unique?: boolean
  reference?: { schema: string; table: string; columns: string[]; seeded: boolean }
  value?: (n: number, seed: number) => string | null
}

const PERSON = [
  { id: "email", label: "Email address", group: "Person" },
  { id: "fullName", label: "Full name", group: "Person" },
  { id: "word", label: "Word", group: "Text" },
  { id: "text", label: "Text", group: "Text" },
]

/** The tables the mock server knows, in the order it writes them. */
const SCHEMA: Record<
  string,
  { after: string[]; existing: number; problem?: string; columns: MockColumn[] }
> = {
  customers: {
    after: [],
    existing: 3,
    columns: [
      {
        name: "id",
        type: "integer",
        generator: "auto",
        label: "Numbered by the server",
        later: "numbered by the server",
      },
      {
        name: "email",
        type: "character varying(120)",
        generator: "email",
        label: "Email address",
        unique: true,
        choices: PERSON,
        value: (n, seed) => `ann.${seed % 100}.${n + 4}@example.com`,
      },
      {
        name: "tier",
        type: "text",
        generator: "choice",
        label: "One of its values",
        choices: [
          { id: "choice", label: "One of its values", group: "Other" },
          { id: "null", label: "Left empty", group: "Server" },
        ],
        value: (n) => (n % 3 === 2 ? null : ["free", "pro"][n % 2]),
      },
    ],
  },
  orders: {
    after: ["customers"],
    existing: 0,
    columns: [
      {
        name: "id",
        type: "integer",
        generator: "auto",
        label: "Numbered by the server",
        later: "numbered by the server",
      },
      {
        name: "customer_id",
        type: "integer",
        generator: "reference",
        label: "A row of customers",
        later: "a new customers row",
        reference: { schema: "public", table: "customers", columns: ["id"], seeded: true },
      },
      {
        name: "status",
        type: "text",
        generator: "word",
        label: "Word",
        choices: PERSON,
        value: (n) => `status ${n}`,
      },
      {
        name: "total_cents",
        type: "integer",
        generator: "integer",
        label: "Whole number",
        value: (n) => String(100 + n),
      },
    ],
  },
  "Mixed Case Table": {
    after: [],
    existing: 0,
    problem:
      "select is point, which no generator writes; it has no default and cannot be left empty",
    columns: [{ name: "select", type: "point", generator: "", label: "" }],
  },
}

const ORDER = ["customers", "orders", "Mixed Case Table"]

const OUTLINE = [
  { name: "customers", type: "table" },
  { name: "orders", type: "table" },
  { name: "Mixed Case Table", type: "table" },
  { name: "order_summary", type: "view" },
]

type SeedBody = {
  seed: number
  tables: { schema: string; name: string; rows: number; columns?: Record<string, string> }[]
}

/** What the mock server plans for a request: the shape the real one answers with. */
/** Columns the mock server's tables have lost since the page was opened. */
export const dropped = new Set<string>()

function planFor(body: SeedBody) {
  const asked = new Map(body.tables.map((t) => [t.name, t]))
  const warnings: string[] = []
  const tables = ORDER.filter((name) => asked.has(name)).map((name) => {
    const want = asked.get(name)!
    const table = SCHEMA[name]
    for (const column of Object.keys(want.columns ?? {})) {
      if (dropped.has(`${name}.${column}`)) {
        warnings.push(`${name} has no column ${column} now; what was chosen for it is set aside`)
      }
    }
    const columns = table.columns
      .filter((c) => !dropped.has(`${name}.${c.name}`))
      .map((c) => {
        const generator = want.columns?.[c.name] ?? c.generator
        const choice = c.choices?.find((x) => x.id === generator)
        return {
          name: c.name,
          type: c.type,
          generator,
          inferred: c.generator,
          label: choice?.label ?? c.label,
          choices: c.choices ?? [],
          nullable: c.name === "tier",
          unique: c.unique ?? false,
          reference: c.reference,
          later: c.later,
        }
      })
    const rows = table.problem ? 0 : want.rows
    return {
      schema: "public",
      name,
      rows,
      asked: want.rows,
      existing: table.existing,
      after: table.after.filter((parent) => asked.has(parent)),
      columns,
      preview: table.problem
        ? []
        : Array.from({ length: Math.min(rows, 8) }, (_, n) =>
            columns.map((column) => {
              const c = table.columns.find((x) => x.name === column.name)!
              return column.generator === "null" ? null : (c.value?.(n, body.seed) ?? null)
            }),
          ),
      statement: table.problem
        ? ""
        : `INSERT INTO "public"."${name}" (${columns
            .filter((c) => c.generator !== "auto")
            .map((c) => `"${c.name}"`)
            .join(", ")}) VALUES ($1)`,
      problem: table.problem,
      notes: [],
    }
  })
  return {
    seed: body.seed,
    tables,
    rows: tables.reduce((sum, t) => sum + t.rows, 0),
    atomic: true,
    warnings,
  }
}

export async function mockSeed(
  page: Page,
  options: DatabaseMock & { capabilities?: string[] } = {},
) {
  await mockDatabases(page, options)
  dropped.clear()
  const sent = { plans: [] as SeedBody[], writes: [] as SeedBody[] }
  if (options.capabilities) {
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, {
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: options.capabilities,
        user: { id: 1, username: "operator", displayName: "Operator", role: "limited" },
      }),
    )
  }
  await page.route("**/api/v1/databases/orm/targets", (route) => json(route, TARGETS))
  await page.route(/\/api\/v1\/databases\/1\/.+/, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const rest = url.pathname.replace(/^\/api\/v1\/databases\/1/, "")
    if (rest === "/catalog") {
      return json(route, {
        schema: "public",
        defaultSchema: "public",
        schemas: [{ name: "public", default: true, tables: 3 }],
        objects: {},
        truncated: [],
        limit: 5000,
      })
    }
    if (rest === "/outline") {
      const entries = OUTLINE.map((e) => ({ id: `public.${e.name}`, schema: "public", ...e }))
      return json(route, {
        schema: "public",
        tables: {},
        entries,
        truncated: false,
        total: entries.length,
        limit: 5000,
      })
    }
    if (rest === "/seed/plan") {
      const body = request.postDataJSON() as SeedBody
      sent.plans.push(body)
      return json(route, planFor(body))
    }
    if (rest === "/seed") {
      const body = request.postDataJSON() as SeedBody
      sent.writes.push(body)
      const plan = planFor(body)
      return json(route, {
        seed: body.seed,
        atomic: true,
        warnings: [],
        inserted: plan.rows - 1,
        skipped: 1,
        duration: "40ms",
        tables: plan.tables.map((t) => ({
          schema: t.schema,
          name: t.name,
          rows: t.rows,
          inserted: t.name === "orders" ? t.rows - 1 : t.rows,
          skipped: t.name === "orders" ? 1 : 0,
          errors:
            t.name === "orders" ? [{ row: 4, line: 4, message: "violates check constraint" }] : [],
          problem: t.problem,
          notes: [],
          statement: t.statement,
        })),
      })
    }
    return route.fallback()
  })
  return sent
}
