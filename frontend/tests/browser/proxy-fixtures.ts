import { currentDashboard } from "./current-dashboard"
import type { Page, Route } from "@playwright/test"
import * as certTools from "./fixtures/proxy/cert-tools"
import * as certs from "./fixtures/proxy/certs"
import * as engine from "./fixtures/proxy/engine"
import * as insights from "./fixtures/proxy/insights"
import { overview } from "./fixtures/proxy/overview"
import * as ports from "./fixtures/proxy/ports"
import * as portsHistory from "./fixtures/proxy/ports-history"
import { json, user, type ProxyMockOptions, type ProxyRoutes } from "./fixtures/proxy/shared"
import * as siteform from "./fixtures/proxy/siteform"
import * as sites from "./fixtures/proxy/sites"
import * as sitesTools from "./fixtures/proxy/sites-tools"
import * as streams from "./fixtures/proxy/streams"
import * as tls from "./fixtures/proxy/tls"
import * as tlsMonitor from "./fixtures/proxy/tls-monitor"
import * as tunnel from "./fixtures/proxy/tunnel"

/**
 * One mocked host for the proxy pages, assembled from a route table per area
 * under fixtures/proxy/ so each area adds its endpoints in its own file.
 * Anything no table answers is a 503, which the pages render as an error —
 * a new endpoint left unmocked shows up as a broken page, not a quiet pass.
 */

export { json, user } from "./fixtures/proxy/shared"
export { now, inThirtyDays, yesterday } from "./fixtures/proxy/shared"
export { availability, ingressOnly } from "./fixtures/proxy/engine"
export { vhosts } from "./fixtures/proxy/sites"
export { snippet } from "./fixtures/proxy/streams"
export { ports } from "./fixtures/proxy/ports"
export { certs } from "./fixtures/proxy/certs"
export { scan } from "./fixtures/proxy/tls"

/** Every proxy page, for the checks each of them has to pass at every width. */
export const PROXY_PAGES = [
  "/proxy",
  "/proxy/sites",
  "/proxy/certificates",
  "/proxy/tls?domain=app.example.com",
  "/proxy/streams",
  "/proxy/ports",
  "/proxy/config",
  "/proxy/tunnel",
]

const areas = [
  engine,
  sites,
  siteform,
  streams,
  ports,
  portsHistory,
  certs,
  certTools,
  tls,
  tlsMonitor,
  sitesTools,
  insights,
  tunnel,
]

/** One table from several, refusing a path two areas both claim. */
function merge(tables: ProxyRoutes[]): ProxyRoutes {
  const out: ProxyRoutes = {}
  for (const table of tables) {
    for (const [path, handler] of Object.entries(table)) {
      if (out[path]) throw new Error(`${path} is mocked by two proxy fixture tables`)
      out[path] = handler
    }
  }
  return out
}

const ROUTES = merge(areas.map((area) => area.routes))
const SHOWCASE = merge(areas.map((area) => area.showcase))

async function serve(page: Page, options: ProxyMockOptions, tables: ProxyRoutes[]) {
  await page.routeWebSocket("**/api/v1/system/stream**", () => {})
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, user)
    if (path === "/dashboard/update") return json(route, currentDashboard("0.6.7"))
    for (const table of tables) {
      const handler = table[path]
      if (handler) return handler(route, options)
    }
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_available", message: "Not mocked" } }),
    })
  })
}

/**
 * The showcase's answer for one API path, or `undefined` where it has none —
 * for a spec that mocks the rest of the server itself and needs the proxy
 * pages to be the showcase's when a link from elsewhere lands on them.
 */
export function showcaseHandler(path: string) {
  const handler = SHOWCASE[path] ?? ROUTES[path]
  return handler && ((route: Route) => handler(route, { included: true }))
}

/** A host with three sites, two certificates, three sockets and no streams. */
export async function mockProxy(page: Page, options: ProxyMockOptions) {
  await serve(page, options, [ROUTES])
}

/** The same host with every section populated, for the layout and phone checks. */
export async function mockShowcase(page: Page) {
  await serve(page, { included: true }, [SHOWCASE, ROUTES])
}

/**
 * The showcase with the overview's own host over it (`fixtures/proxy/overview.ts`):
 * nine sites, most of them deployment routes, their hour, the upstream check,
 * every error log and the request record read across them, and the recent
 * changes. For the overview's own specs: the other proxy pages keep the
 * three-site host their assertions were written against.
 */
export async function mockOverview(page: Page) {
  await serve(page, { included: true }, [overview, SHOWCASE, ROUTES])
}

/** The overview's host on the Sites page: its copies, its page for unknown hosts and its history answer too. */
export async function mockSitesPage(page: Page) {
  await serve(page, { included: true }, [sitesTools.sitesPage, overview, SHOWCASE, ROUTES])
}
