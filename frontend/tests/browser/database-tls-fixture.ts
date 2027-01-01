import { type Page } from "@playwright/test"
import { mockDatabases, type DatabaseMock } from "./database-fixture"

/**
 * What the TLS section of a database's Network settings reads: whether the
 * server speaks TLS, and the certificate it has from the dashboard's own
 * authority.
 */

const NOW = Date.now()
const DAY = 24 * 60
/** Minutes from now, so a fixture never falls on an exact hour. */
const minutes = (n: number) => new Date(NOW + n * 60_000).toISOString()

export const TLS_OFF = {
  supported: true,
  enabled: false,
  require: false,
  canOptional: true,
  verified: false,
  container: "shop-db",
  port: 5432,
  exposure: "local",
  names: [],
  linked: 1,
  authority: null,
}

const AUTHORITY = {
  subject: "Just Dashboard database CA",
  fingerprint: "9f3ac2d1e47b08a6c5d9e2f1b3a47c8d0e6f1a2b3c4d5e6f708192a3b4c5d6e7",
  notAfter: minutes(3650 * DAY + 11),
  createdAt: minutes(-(40 * DAY + 37)),
}

export const TLS_ON = {
  ...TLS_OFF,
  enabled: true,
  verified: true,
  names: ["127.0.0.1", "::1", "db-1.jd.internal", "localhost", "shop-db"],
  serial: "4F2A81C07B93D5E61A",
  issuedAt: minutes(-(40 * DAY + 37)),
  // Half a day over, so it is still 325 days in a run that has been going for long.
  notAfter: minutes(325 * DAY + DAY / 2),
  renewAt: minutes(295 * DAY + DAY / 2),
  authority: AUTHORITY,
  applications: "plain",
  client: {
    host: "127.0.0.1",
    port: 5432,
    url: "postgres://jd:<password>@127.0.0.1:5432/shop_main?sslmode=verify-full&sslrootcert=ca.pem",
    command:
      'psql "postgres://jd:<password>@127.0.0.1:5432/shop_main?sslmode=verify-full&sslrootcert=ca.pem"',
    caFile: "ca.pem",
  },
}

const TLS_REDIS = {
  ...TLS_OFF,
  container: "cache-db",
  port: 6379,
  canOptional: false,
  linked: 0,
}

const REDIS_ON = {
  ...TLS_REDIS,
  enabled: true,
  require: true,
  verified: true,
  names: ["127.0.0.1", "::1", "cache-db", "db-4.jd.internal", "localhost"],
  serial: "A6C01E55D2B7",
  issuedAt: minutes(-(3 * DAY + 14)),
  notAfter: minutes(362 * DAY + 3),
  renewAt: minutes(332 * DAY + 3),
  authority: AUTHORITY,
  applications: "needsCA",
  client: {
    host: "127.0.0.1",
    port: 6379,
    url: "rediss://:<password>@127.0.0.1:6379/0",
    command: "redis-cli --tls --cacert ca.pem -h 127.0.0.1 -p 6379 -a '<password>'",
    caFile: "ca.pem",
  },
}

type Sent = { request: string; body: unknown }

/**
 * The TLS routes of every connection, answered from a table that a write
 * changes: what the server reports is what the last change left, as the real
 * one's is.
 */
export async function mockTLS(
  page: Page,
  options: DatabaseMock & {
    state?: Record<number, Record<string, unknown>>
    /** Reading TLS fails with this status. */
    readFails?: number
    /** Capabilities of a role that is not the full administrator. */
    capabilities?: string[]
  } = {},
) {
  const mock = await mockDatabases(page, options)
  const state: Record<number, Record<string, unknown>> = {
    1: TLS_OFF,
    4: TLS_REDIS,
    ...options.state,
  }
  const sent: Sent[] = []
  const seen: string[] = []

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
            lastLoginAt: minutes(-90),
            createdAt: minutes(-(60 * DAY)),
          },
        },
      }),
    )
  }
  await page.route("**/api/v1/databases/tls/authority", (route) =>
    route.fulfill({
      status: 200,
      headers: {
        "content-type": "application/x-pem-file",
        "content-disposition": 'attachment; filename="just-dashboard-database-ca.pem"',
      },
      body: "-----BEGIN CERTIFICATE-----\nMIIBjzCCATWgAwIBAgIQ\n-----END CERTIFICATE-----\n",
    }),
  )
  await page.route(/\/api\/v1\/databases\/(\d+)\/tls(\/renew)?$/, async (route) => {
    const url = new URL(route.request().url())
    const [, id, renew] = /\/databases\/(\d+)\/tls(\/renew)?$/.exec(url.pathname) ?? []
    const method = route.request().method()
    seen.push(`${method} ${id}/tls${renew ?? ""}`)
    if (method === "GET") {
      if (options.readFails) {
        return route.fulfill({
          status: options.readFails,
          json: { error: { code: "internal", message: "the Docker daemon did not answer" } },
        })
      }
      return route.fulfill({ json: state[Number(id)] })
    }
    const body = route.request().postDataJSON() as { enabled?: boolean; require?: boolean } | null
    sent.push({ request: `${method} ${id}/tls${renew ?? ""}`, body })
    const current = state[Number(id)]
    if (renew) {
      state[Number(id)] = { ...current, serial: "C91D3E7A5560B2F4", renewedAt: minutes(-1) }
    } else if (body?.enabled === false) {
      state[Number(id)] = Number(id) === 4 ? TLS_REDIS : TLS_OFF
    } else {
      const base = Number(id) === 4 ? REDIS_ON : TLS_ON
      const require = Boolean(body?.require) || !base.canOptional
      state[Number(id)] = {
        ...base,
        require,
        applications: base.canOptional ? (require ? "unverified" : "plain") : "needsCA",
      }
    }
    return route.fulfill({ json: state[Number(id)] })
  })
  return { ...mock, sent, seen }
}
