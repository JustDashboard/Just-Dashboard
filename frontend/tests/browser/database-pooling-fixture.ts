import { type Page, type Route } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"

/** What a PostgreSQL database's Pooling page reads: its pooler, off or on, and what that counts. */

export const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const SETTINGS = { poolMode: "transaction", poolSize: 20, maxClientConn: 200, authMode: "userlist" }

const OFF = {
  available: true,
  enabled: false,
  settings: SETTINGS,
  defaults: SETTINGS,
  limits: { poolSize: 500, maxClientConn: 10000 },
  image: "edoburu/pgbouncer:v1.25.2-p0",
  linkedHost: "db-1-pool.jd.internal",
  linkedPort: 6432,
  reference: "${{database.1.pooled}}",
  inSync: false,
}

export const ON = {
  ...OFF,
  enabled: true,
  inSync: true,
  state: "running",
  container: "shop-db-pgbouncer",
  network: "jd-pool-1",
  exposure: "local",
  port: 6433,
  createdAt: minutesAgo(190),
}

const POOLS = [
  {
    database: "shop_main",
    user: "app",
    poolMode: "transaction",
    clActive: 14,
    clWaiting: 2,
    svActive: 6,
    svIdle: 3,
    svUsed: 1,
    svTested: 0,
    svLogin: 0,
    maxWaitSec: 1,
  },
  {
    database: "shop_main",
    user: "reports",
    poolMode: "transaction",
    clActive: 1,
    clWaiting: 0,
    svActive: 1,
    svIdle: 2,
    svUsed: 0,
    svTested: 0,
    svLogin: 0,
    maxWaitSec: 0,
  },
]

export const STATS = {
  version: "1.25.2",
  at: minutesAgo(0),
  pools: POOLS,
  stats: [
    {
      database: "shop_main",
      totalXactCount: 482_113,
      totalQueryCount: 1_204_551,
      totalReceived: 91_204_113,
      totalSent: 640_113_552,
      totalXactTime: 1_020_000_000,
      totalQueryTime: 980_000_000,
      totalWaitTime: 190_000_000,
      avgXactCount: 38,
      avgQueryCount: 96,
      avgRecv: 12_400,
      avgSent: 88_100,
      avgXactTime: 2100,
      avgQueryTime: 1450,
      avgWaitTime: 380,
    },
  ],
}

export const IDLE = { version: "1.25.2", at: minutesAgo(0), pools: [], stats: [] }

type Sent = { method: string; path: string; body: unknown }

type PoolingMock = DatabaseMock & {
  pooler?: Record<string, unknown>
  /** What `GET …/pooler/stats` answers, or a refusal. */
  stats?: unknown | { status: number; body: unknown }
  /** What `PUT …/pooler` answers about the firewall. */
  putExtras?: Record<string, unknown>
}

/**
 * The database fixture and the pooler's four routes, which keep their state:
 * a PUT turns it on or changes it, a DELETE turns it off, and each is
 * recorded with what it carried.
 */
export async function mockPooling(page: Page, options: PoolingMock = {}) {
  const mock = await mockDatabases(page, options)
  let pooler: Record<string, unknown> = options.pooler ?? OFF
  const sent: Sent[] = []
  const stats: string[] = []
  await page.route("**/api/v1/databases/1/pooler**", async (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1\/databases\/1/, "")
    const method = request.method()
    if (path === "/pooler/stats") {
      stats.push(method)
      const answer = options.stats ?? STATS
      if (typeof answer === "object" && answer !== null && "status" in answer && "body" in answer) {
        const reply = answer as { status: number; body: unknown }
        return route.fulfill({ status: reply.status, json: reply.body })
      }
      return route.fulfill({ json: answer })
    }
    if (method === "GET") return route.fulfill({ json: pooler })
    const body = request.postDataJSON?.() ?? undefined
    sent.push({ method, path, body })
    if (method === "PUT") {
      const created = !pooler.enabled
      pooler = { ...ON, ...pooler, enabled: true, state: "running", inSync: true, settings: body }
      return route.fulfill({
        status: created ? 201 : 200,
        json: { pooler, warnings: [], ...options.putExtras },
      })
    }
    pooler = OFF
    return route.fulfill({ json: { removed: "shop-db-pgbouncer", warnings: [] } })
  })
  return {
    ...mock,
    sent,
    stats,
    /** Puts the pooler in another state without a request: what changed on the machine. */
    set: (next: Record<string, unknown>) => {
      pooler = next
    },
  }
}
