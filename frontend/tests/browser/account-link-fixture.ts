import { type Page, type Route } from "@playwright/test"

/**
 * Settings → Connect, answered as the small state machine it is: not linked, waiting for approval,
 * linked, and switched off.
 */

export const now = Date.now()
export const iso = (ms: number) => new Date(ms).toISOString()

const user = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: iso(now),
    createdAt: iso(now),
  },
}

type Scope = "observe" | "operate" | "maintain"

const base = {
  enabled: true,
  siteUrl: "https://just-dashboard.com",
  fingerprint: "21fe:31df:a154:a261",
}

export const unlinked = { ...base, state: "unlinked" }

export const pending = (scope: Scope) => ({
  ...base,
  state: "pending",
  request: {
    userCode: "ABCD-1234",
    approveUrl: "https://just-dashboard.com/link?code=ABCD-1234",
    expiresAt: iso(Date.now() + 14 * 60_000 + 30_000),
    scope,
  },
})

// What the dashboard last sent, as docs/server-linking-plan.md §4.4 describes it.
const lastSnapshot = {
  protocol: 1,
  sentAt: Math.floor((now - 20_000) / 1000),
  server: {
    name: "atlas",
    version: "0.8.2",
    updateAvailable: false,
    scope: "operate",
    uptimeSeconds: 864_000,
    os: "Ubuntu 24.04",
    kernel: "6.14.0-37-generic",
    arch: "amd64",
  },
  access: {
    kind: "tailscale",
    endpoint: "https://atlas.tail1234.ts.net:8443",
    tailscale: { hostname: "atlas.tail1234.ts.net", ip4: "100.64.0.7", running: true },
  },
  metrics: { cpuPercent: 23.4, memPercent: 61, diskMount: "/", diskPercent: 71.2 },
  containers: {
    running: 12,
    list: [
      { id: "3f2", name: "shop-web", image: "ghcr.io/acme/shop", state: "running" },
      ...Array.from({ length: 11 }, (_, n) => ({
        id: `c${n}`,
        name: `worker-${n}`,
        image: `sha256:${"0123456789abcdef".repeat(4)}`,
        state: "running",
      })),
    ],
  },
  stacks: [{ name: "shop", services: 2, running: 2, managed: true }],
  alerts: [],
}

export const linked = (scope: Scope, extra: Record<string, unknown> = {}) => ({
  ...base,
  state: "linked",
  link: {
    serverId: "srv_01",
    owner: "alice@example.com",
    scope,
    linkedAt: iso(now - 3 * 86_400_000),
    linkedBy: "operator",
    lastHeartbeatAt: iso(now - 20_000),
    lastCommand: {
      id: "cmd_1",
      kind: "container.restart",
      status: "succeeded",
      issuedBy: "account:alice@example.com",
      at: iso(now - 120_000),
    },
    siteKeys: [
      { kid: "k1", fingerprint: "9a0c:77b2:0e41:d5f3", notAfter: iso(now + 90 * 86_400_000) },
    ],
    updatePolicy: { auto: "patch", window: { start: "03:00", end: "05:00" } },
    lastSnapshot,
    ...extra,
  },
})

type Calls = { method: string; path: string; body?: unknown; csrf?: string }[]

/**
 * `link` is the state the dashboard reports and is replaced by the mutations, as the real routes
 * replace it; a test sets it directly to play the other tab approving the request.
 */
export async function mock(page: Page, initial: Record<string, unknown>) {
  const world = { link: initial, calls: [] as Calls, startRefusal: undefined as undefined | object }
  const respond = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    const method = request.method()
    if (path === "/auth/session") return respond(route, user)
    if (path === "/dashboard/update") {
      return respond(route, {
        version: "0.8.2",
        latest: "0.8.2",
        available: false,
        releases: [],
        history: [],
        breaking: false,
        check: { enabled: true, checkedAt: iso(now), repo: "operator/just-dashboard", ref: "main" },
        install: { supported: true, dir: "/opt/just-dashboard", dirty: [] },
      })
    }
    if (!path.startsWith("/dashboard/link")) return respond(route, [])

    if (method !== "GET") {
      world.calls.push({
        method,
        path,
        body: request.postDataJSON() ?? undefined,
        csrf: request.headers()["x-jd-csrf"],
      })
    }
    const current = world.link as { link?: Record<string, unknown> }

    if (path === "/dashboard/link" && method === "GET") return respond(route, world.link)
    if (path === "/dashboard/link" && method === "POST") {
      if (world.startRefusal) return respond(route, world.startRefusal, 502)
      world.link = pending(request.postDataJSON().scope)
      return respond(route, world.link)
    }
    if (path === "/dashboard/link/request" && method === "DELETE") {
      world.link = unlinked
      return route.fulfill({ status: 204 })
    }
    if (path === "/dashboard/link/scope" && method === "PUT") {
      world.link = linked(request.postDataJSON().scope)
      return respond(route, world.link)
    }
    if (path === "/dashboard/link/sync" && method === "POST") return respond(route, current)
    if (path === "/dashboard/link" && method === "DELETE") {
      world.link = unlinked
      return route.fulfill({ status: 204 })
    }
    return respond(route, { error: { code: "not_found", message: "no such route" } }, 404)
  })
  return world
}
