import type { Page, Route } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"

async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

/**
 * The database fixture with each workbench's own reads answered, where the
 * fixture answers them with nothing: a PostgreSQL schema with two tables and
 * the key between them, a Redis keyspace with its command reference, and a
 * MongoDB database with a collection. Without them the Redis and MongoDB
 * pages drew their error state, and the diagram an empty schema.
 */
export async function mockLoadedDatabases(page: Page, options: DatabaseMock = {}) {
  await mockDatabases(page, options)
  const column = (name: string, over: Record<string, unknown> = {}) => ({
    name,
    type: "bigint",
    nullable: false,
    primaryKey: false,
    ...over,
  })
  const ordersColumns = [
    column("id", { primaryKey: true }),
    column("customer_id", { foreignKey: "customers", foreignKeyId: "public.customers" }),
  ]
  const graph = {
    schema: "public",
    tables: [
      {
        id: "public.orders",
        schema: "public",
        name: "orders",
        type: "table",
        rows: 2,
        columns: ordersColumns,
      },
      {
        id: "public.customers",
        schema: "public",
        name: "customers",
        type: "table",
        rows: 1,
        columns: [column("id", { primaryKey: true })],
      },
    ],
    edges: [
      {
        name: "orders_customer_id_fkey",
        from: "public.orders",
        to: "public.customers",
        fromSchema: "public",
        fromTable: "orders",
        fromColumn: "customer_id",
        toSchema: "public",
        toTable: "customers",
        toColumn: "id",
        onDelete: "CASCADE",
        cardinality: "many-to-one",
      },
    ],
    truncated: false,
    total: 2,
    limit: 120,
  }
  await page.route("**/api/v1/databases/1/**", async (route) => {
    const url = new URL(route.request().url())
    const rest = url.pathname.replace(/^\/api\/v1\/databases\/1/, "")
    if (rest === "/catalog")
      return json(route, {
        schema: "public",
        defaultSchema: "public",
        schemas: [{ name: "public", default: true, tables: 2 }],
        objects: {
          tables: [
            { kind: "table", schema: "public", name: "customers", estimatedRows: 1 },
            { kind: "table", schema: "public", name: "orders", estimatedRows: 2 },
          ],
          views: [],
          materializedViews: [],
        },
        truncated: [],
        limit: 5000,
      })
    if (rest === "/table")
      return json(route, {
        schema: "public",
        name: url.searchParams.get("table") ?? "orders",
        type: "table",
        owner: "app",
        columns: [
          { name: "id", type: "bigint", nullable: false, position: 1 },
          { name: "customer_id", type: "bigint", nullable: false, position: 2 },
        ],
        primaryKey: ["id"],
        indexes: [],
        foreignKeys: [],
      })
    if (rest === "/browse")
      return json(route, {
        columns: ["id", "customer_id"],
        types: ["INT8", "INT8"],
        kinds: ["integer", "integer"],
        rows: [
          ["1", "7"],
          ["2", "7"],
        ],
        rowCount: 2,
        rowsAffected: 0,
        duration: "1ms",
        truncated: false,
        statement: 'SELECT * FROM "public"."orders" ORDER BY "id" ASC LIMIT $1 OFFSET $2',
        primaryKey: ["id"],
        estimatedRows: 2,
        sort: [{ column: "id", desc: false }],
        limit: 100,
        offset: 0,
      })
    if (rest === "/graph") return json(route, graph)
    return route.fallback()
  })
  await page.route("**/api/v1/databases/4/**", async (route) => {
    const rest = new URL(route.request().url()).pathname.replace(/^\/api\/v1\/databases\/4/, "")
    if (rest === "/redis/server")
      return json(route, {
        flavor: "redis",
        version: "7.4.1",
        redisVersion: "7.4.1",
        mode: "standalone",
        features: { databases: true, scanType: true, commandDocs: true },
        modules: [],
        role: "primary",
        db: 0,
        databases: 16,
        uptimeSeconds: 86_400,
        sampledAtMs: Date.now(),
        keyspace: [{ db: 0, keys: 2, expires: 0, avgTtlMs: 0 }],
        memory: { used: 8_000_000, rss: 12_000_000, peak: 9_000_000, max: 0, policy: "noeviction" },
        replication: { role: "primary", offset: 0, replicas: [] },
        sections: [],
      })
    if (rest === "/keys/tree")
      return json(route, {
        db: 0,
        delimiter: ":",
        prefix: "",
        folders: [
          {
            name: "session",
            prefix: "session:",
            pattern: "session:*",
            count: 1,
            keyCount: 1,
            folders: 0,
            types: { hash: 1 },
          },
        ],
        keys: [{ key: "greeting", type: "string", ttl: -1, size: 5 }],
        keyCount: 1,
        count: 2,
        types: { string: 1, hash: 1 },
        scanned: 2,
        cursor: "0",
        complete: true,
        total: 2,
        elapsedMs: 2,
      })
    if (rest === "/redis/commands")
      return json(route, {
        flavor: "redis",
        version: "7.4.1",
        documented: true,
        commands: [
          {
            name: "GET",
            group: "string",
            summary: "Returns the string value of a key.",
            syntax: "key",
            since: "1.0.0",
            arity: 2,
            flags: [],
            categories: [],
            class: "read",
            admin: false,
          },
        ],
      })
    return route.fallback()
  })
  await page.route("**/api/v1/databases/5/**", async (route) => {
    const rest = new URL(route.request().url()).pathname.replace(/^\/api\/v1\/databases\/5/, "")
    if (rest === "/mongo/databases")
      return json(route, {
        databases: [
          {
            name: "app_main",
            collections: 1,
            views: 0,
            objects: 2,
            avgObjSize: 100,
            dataSize: 200,
            storageSize: 4096,
            indexes: 1,
            indexSize: 4096,
            sizeOnDisk: 8192,
            empty: false,
            statsKnown: true,
          },
        ],
      })
    if (rest === "/mongo/collections")
      return json(route, {
        database: "app_main",
        collections: [
          {
            name: "orders",
            type: "collection",
            system: false,
            readOnly: false,
            statsKnown: true,
            count: 2,
            size: 200,
            avgObjSize: 100,
            storageSize: 4096,
            indexCount: 1,
            indexSize: 4096,
            capped: false,
            clustered: false,
          },
        ],
        statsTruncated: false,
      })
    return route.fallback()
  })
}
