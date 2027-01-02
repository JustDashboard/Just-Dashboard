import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { json, mockHost, user } from "./host-fixture"
import { deploymentRequests } from "./deploy-fixture"
import { expectPressBox } from "./press-box"
import { expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"
import { POSTGRES_RUNS } from "./processes-logs-fixture"

/**
 * `/logs` with everything the service pages have, in one place: a source's
 * own page views — a container's Events, a unit's Runs, a saved database's
 * Queries, a site's Requests — in the same strip as Stream, History and
 * Insights, and the Requests group of deployment and site request records
 * in the rail, read in the workbench's own column. Each view's own rules are
 * the service pages' specs; this checks that `/logs` offers them, asks the
 * server the same questions, and that what they open lands on `/logs`.
 */

const now = Date.now()
const iso = (ms: number) => new Date(now - ms).toISOString()

const DB_ID = "3f2a9c1d0b7e5a6f7081928374655647382910abcdefabcdefabcdef012345"
const APP_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9"
const ACCESS_LOG = "/var/log/nginx/shop.access.log"
const ERROR_LOG = "/var/log/nginx/shop.error.log"

const index = {
  sources: [
    {
      id: "file:/var/log/syslog",
      label: "syslog",
      kind: "system",
      path: "/var/log/syslog",
      size: 90_112,
      lens: "syslog",
      rotated: true,
    },
    {
      id: `docker:${DB_ID}`,
      label: "shop-db",
      kind: "docker",
      status: "running",
      detail: "shop · postgres:16",
      lens: "postgres",
      rotated: false,
    },
    {
      id: `docker:${APP_ID}`,
      label: "api-production-r20",
      kind: "docker",
      status: "running",
      detail: "ghcr.io/acme/api:20",
      lens: "app",
      rotated: false,
    },
    {
      id: "journal:",
      label: "systemd journal",
      kind: "journal",
      lens: "syslog",
      rotated: false,
    },
    {
      id: `file:${ACCESS_LOG}`,
      label: "shop.access.log",
      kind: "nginx",
      path: ACCESS_LOG,
      size: 4096,
      lens: "http-access",
      rotated: false,
    },
    {
      id: `file:${ERROR_LOG}`,
      label: "shop.error.log",
      kind: "nginx",
      path: ERROR_LOG,
      size: 1024,
      lens: "nginx-error",
      rotated: false,
    },
  ],
  units: [
    { name: "postgresql.service", description: "PostgreSQL RDBMS", active: "failed", lens: "app" },
  ],
  roots: ["/var/log"],
  missing: {},
}

const result = (lines: object[], extra: object = {}) => ({
  lines,
  scanned: lines.length * 40,
  matched: lines.length,
  truncated: false,
  complete: true,
  files: [],
  histogram: [],
  tookMillis: 3,
  ...extra,
})

/** The database container's last exit, as the event record keeps it. */
const exited = {
  time: iso(5 * 60_000),
  type: "container",
  action: "die",
  name: "shop-db",
  id: DB_ID,
  image: "postgres:16",
  exitCode: "1",
  message: "shop-db exited with status 1",
  level: "error",
  source: "daemon",
}

const connection = {
  id: 1,
  name: "shop",
  driver: "postgres",
  host: "shop-db",
  port: "5432",
  user: "app",
  database: "shop",
  createdAt: iso(86_400_000),
  ok: true,
  latencyMs: 2,
  bytes: 0,
  sizesKnown: true,
  objects: 12,
  objectWord: "tables",
  sessions: 3,
  source: "docker",
  container: "shop-db",
  exposure: "internal",
  consumers: 1,
}

const SLOW_SQL = "SELECT o.id FROM orders o JOIN customers c ON c.id = o.customer_id"
const TOKEN = "test-literal-".repeat(32)
const OTHER_SQL = `${SLOW_SQL} WHERE c.name = '${TOKEN}'`

const deployment = {
  id: 7,
  name: "api-production",
  profile: "web",
  environmentId: 12,
  environmentName: "Production",
  environmentKind: "production",
  desiredRevision: 3,
  liveReleaseId: 20,
  strategy: "blue_green",
  expectedDowntime: false,
  sourceKind: "image",
  sourceRepository: "ghcr.io/acme/api",
  buildMethod: "none",
  endpoint: "api.example.com",
  health: "healthy",
  pendingChanges: false,
  updatedAt: iso(3_600_000),
}

const site = {
  name: "shop",
  kind: "nginx",
  path: "/etc/nginx/sites-available/shop",
  enabled: true,
  serverNames: ["shop.example.com"],
  listen: ["443 ssl"],
  upstreams: ["http://127.0.0.1:3000"],
  tls: true,
  accessLogPath: ACCESS_LOG,
  errorLogPath: ERROR_LOG,
  modified: iso(86_400_000),
  size: 900,
}

/** A site's window as nginx's combined format records it: no host, no duration. */
function siteWindow(url: URL) {
  const window = deploymentRequests(url)
  return {
    ...window,
    driver: "nginx",
    format: "nginx-combined",
    latency: false,
    ingress: undefined,
    entries: window.entries.map((entry) => ({
      ...entry,
      status: entry.status === 500 ? 502 : entry.status,
      durationMs: undefined,
    })),
  }
}

type Mocks = { searches: URL[]; asked: URL[] }

async function mockViews(page: Page, runs = POSTGRES_RUNS): Promise<Mocks> {
  const mocks: Mocks = { searches: [], asked: [] }
  await mockHost(page)
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    if (path.startsWith("/logs/")) {
      if (path === "/logs/sources") return json(route, index)
      if (path === "/logs/search") {
        mocks.searches.push(url)
        if (url.searchParams.get("lens") === "systemd") {
          return json(route, result(runs, { lens: "systemd" }))
        }
        if (url.searchParams.get("source") === `file:${ERROR_LOG}`) {
          return json(
            route,
            result(
              [
                {
                  text: '2026/09/03 11:59:31 [error] 812#812: *41 connect() failed (111: Connection refused) while connecting to upstream, client: 198.51.100.23, request: "POST /api/checkout HTTP/1.1"',
                  timestamp: "2026-09-03T11:59:31Z",
                  level: "error",
                  event: "upstream_refused",
                  attrs: { client: "198.51.100.23", method: "POST", path: "/api/checkout" },
                },
              ],
              { lens: "nginx-error" },
            ),
          )
        }
        return json(route, result([]))
      }
      return json(route, {})
    }
    mocks.asked.push(url)
    if (path === "/docker/events") {
      return json(route, { events: [exited], listening: true, since: iso(86_400_000), buffered: 1 })
    }
    if (path === `/docker/containers/${DB_ID}/raw`) return json(route, { State: {} })
    if (path === "/databases/fleet") {
      return json(route, {
        connections: [connection],
        unreachable: [],
        needsCredentials: [],
        checkedAt: iso(0),
      })
    }
    if (path === "/databases/1/querylog") {
      return json(route, {
        supported: true,
        source: "log",
        entries: [
          {
            at: iso(2 * 60_000),
            durationMs: 1843.221,
            query: SLOW_SQL,
            fp: "3f2a9c1d0b7e",
            user: "app",
            db: "shop",
          },
          {
            at: iso(2 * 60_000),
            durationMs: 2367,
            query: OTHER_SQL,
            fp: "1907adad8811",
            user: "reports",
            db: "shop",
          },
        ],
        truncated: false,
      })
    }
    if (path === "/deploy/" && url.searchParams.get("view") === "fleet") {
      return json(route, {
        deployments: [deployment],
        activeWork: [],
        slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
      })
    }
    if (path === "/deploy/traffic") {
      return json(route, {
        7: { status: "available", perMinute: 21.4, errorRate: 0.01, pages: 402, points: [] },
      })
    }
    if (path === "/proxy/vhosts") return json(route, [site])
    if (path === "/deploy/7/requests") return json(route, deploymentRequests(url))
    if (path === "/deploy/7") {
      return json(route, {
        project: { id: 7, name: "api-production" },
        running: true,
        deployment,
        runtime: {
          status: "available",
          observedAt: iso(0),
          services: [
            {
              containerId: APP_ID,
              name: "api-production-r20",
              releaseId: 20,
              liveRelease: true,
              state: "running",
              health: "healthy",
              imageId: "sha256:abc",
              image: "ghcr.io/acme/api:20",
            },
          ],
        },
      })
    }
    if (path === "/deploy/7/environments/12/releases") {
      return json(route, [
        {
          id: 20,
          projectId: 7,
          environmentId: 12,
          number: 20,
          runId: 84,
          state: "live",
          planRevision: 2,
          configDigest: "c",
          variablesDigest: "v",
          strategy: "blue_green",
          expectedDowntime: false,
          createdAt: "2026-09-03T09:00:00Z",
          activatedAt: "2026-09-03T10:00:00Z",
        },
      ])
    }
    if (path === "/proxy/sites/shop/requests") return json(route, siteWindow(url))
    if (path === "/proxy/sites/shop") {
      return json(route, {
        spec: {
          name: "shop",
          kind: "proxy",
          accessLog: true,
          accessLogPath: ACCESS_LOG,
          errorLogPath: ERROR_LOG,
        },
        managed: true,
        content: "",
        warnings: [],
      })
    }
    return route.fallback()
  })
  // Neither live stream has anything to say for these views.
  await page.routeWebSocket(
    /\/api\/v1\/(logs|docker\/events|deploy\/7\/requests|proxy\/sites\/shop\/requests)\/stream/,
    () => {},
  )
  return mocks
}

const strip = (page: Page) => page.getByRole("navigation", { name: "Log mode" })

test("/logs offers a container's Events and, for a saved database's server, its Queries", async ({
  page,
}) => {
  const mocks = await mockViews(page)
  await page.goto(`/logs?source=docker:${DB_ID}`)

  // The container's own views, in the strip the log's readings are in.
  const events = strip(page).getByRole("button", { name: "Events", exact: true })
  await expect(events).toBeVisible()
  await events.click()
  await expect(events).toHaveAttribute("aria-pressed", "true")
  const feed = page.getByRole("region", { name: "Container events" })
  // One container's feed: its name is the log's, not each sentence's.
  await expect(feed.getByText("Exited with status 1", { exact: true }).first()).toBeVisible()
  const asked = mocks.asked.find((url) => url.pathname.endsWith("/docker/events"))!
  expect(asked.searchParams.get("container")).toBe(DB_ID)
  await expect(page).toHaveURL(/[?&]mode=events/)

  // The fleet names the container as a saved connection's server, so its
  // statements are a view of the same log.
  const queries = strip(page).getByRole("button", { name: "Queries", exact: true })
  await queries.click()
  await expect(page.getByText(SLOW_SQL).first()).toBeVisible()
  expect(mocks.asked.some((url) => url.pathname.endsWith("/databases/1/querylog"))).toBe(true)
  await expect(page).toHaveURL(/[?&]mode=queries/)

  // A view is a place in the address like Stream and History are.
  await page.reload()
  await expect(strip(page).getByRole("button", { name: "Queries", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )

  // A source with no such view opens on its stream.
  await page
    .locator('[aria-label="Log sources"]')
    .getByRole("button", { name: /^syslog/ })
    .click()
  await expect(strip(page).getByRole("button", { name: "Stream", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(strip(page).getByRole("button", { name: "Queries", exact: true })).toHaveCount(0)
})

test("equal-time statements keep their identity across sort, shape, History and Back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const mocks = await mockViews(page)
  await page.goto(`/logs?source=docker:${DB_ID}&mode=queries`)
  const rows = page.locator("[data-inspect-row]")
  const inspector = page.locator("[data-slot=query-inspector]")
  await expect(rows).toHaveCount(2)
  await expect(page.getByRole("button", { name: "Top statements" })).toHaveCount(0)
  await page.getByRole("button", { name: "7d", exact: true }).click()
  await risen(page)
  const y = (await rows.nth(1).boundingBox())!.y
  await rows.first().click()
  await expect(inspector).toContainText(SLOW_SQL)
  await expect(inspector).not.toContainText(TOKEN)
  expect((await rows.nth(1).boundingBox())!.y).toBe(y)
  await page.keyboard.press("ArrowDown")
  await expect(inspector).toContainText(OTHER_SQL)
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true")
  await page.getByRole("button", { name: "Slowest", exact: true }).click()
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true")
  await expect(inspector).toContainText("reports")
  await inspector.getByRole("button", { name: /More actions for this/ }).click()
  await page.getByRole("menuitem", { name: "Every time this shape was slow" }).click()
  await expect
    .poll(() => mocks.searches.some((url) => url.search.includes("1907adad8811")))
    .toBe(true)
  const shape = mocks.searches.find((url) => url.search.includes("1907adad8811"))!
  const ms =
    Date.parse(shape.searchParams.get("until")!) - Date.parse(shape.searchParams.get("since")!)
  expect(Math.abs(ms - 7 * 86_400_000)).toBeLessThan(1000)
  expect(decodeURIComponent(page.url())).not.toContain(TOKEN)
  await page.getByRole("button", { name: "Back to Queries" }).click()
  await expect(inspector).toContainText(OTHER_SQL)
  await expect(inspector.getByRole("button", { name: /More actions for this/ })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(rows.first()).toBeFocused()
  await expect(page.getByRole("button", { name: "7d", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("/logs offers a unit's Runs, and a run opens its own lines in History", async ({ page }) => {
  const mocks = await mockViews(page)
  await page.goto("/logs?source=journal:postgresql.service&mode=runs")

  const runs = page.getByRole("list", { name: "Runs" })
  await expect(runs.locator(":scope > li")).toHaveCount(3)
  const read = mocks.searches.find((url) => url.searchParams.get("lens") === "systemd")!
  expect(read.searchParams.get("source")).toBe("journal:postgresql.service")
  await expect(runs.locator(":scope > li").first()).toContainText("start limit hit")

  const before = mocks.searches.length
  await runs.locator(":scope > li").first().getByRole("button").first().click()
  await expect(strip(page).getByRole("button", { name: "History", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect
    .poll(() =>
      mocks.searches
        .slice(before)
        .find((url) => url.searchParams.getAll("f").includes("invocation:c4")),
    )
    .toBeTruthy()
  await expect(page).toHaveURL(/source=journal%3Apostgresql\.service/)
  await page.getByRole("button", { name: "Back to Runs" }).click()
  await expect(page).toHaveURL(/[?&]mode=runs/)
  await expect(runs.locator(":scope > li").first().getByRole("button").first()).toBeFocused()
  const fold = runs.getByRole("button", { name: "List the 3 identical runs" })
  await fold.click()
  const sample = page.getByRole("dialog", { name: "3 identical runs" })
  await expect(sample).toHaveAttribute("data-slot", "popover-content")
  const second = sample.getByRole("listitem").nth(1).getByRole("button")
  await second.click()
  await expect(page).toHaveURL(/invocation%3Ac2/)
  await page.goBack()
  await expect(second).toBeFocused()
  await sample.getByRole("button", { name: "Back to runs" }).click()
  await expect(fold).toBeFocused()
})

test("the request chart opens beside its button on a short desktop", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 470 })
  await mockViews(page)
  await page.goto("/logs?requests=deploy:7")
  const show = page.getByRole("button", { name: "Show request chart" })
  await show.press("Enter")
  const chart = page.getByRole("dialog", { name: "Request chart" })
  await expect(chart).toHaveAttribute("data-slot", "popover-content")
  await expect(chart.locator("[data-slot=request-chart]")).toBeVisible()
  await chart.getByRole("button", { name: "Back to the requests" }).click()
  await expect(show).toBeFocused()
})

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("a read-only operator can inspect long SQL with the keyboard up and return", async ({
    page,
  }) => {
    await mockViews(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
    )
    await page.goto(`/logs?source=docker:${DB_ID}&mode=queries`)
    const row = page.locator("[data-inspect-row]").nth(1)
    await expectPressBox(page.getByRole("button", { name: "Latest", exact: true }))
    await expectPressBox(row)
    const y = (await row.boundingBox())!.y
    // Model a same-document visit so browser Back has a real previous entry.
    await page.evaluate(() => history.pushState(null, "", "#in-place"))
    await row.tap()
    const inspector = page.locator("[data-slot=query-inspector]")
    await expect(inspector).toContainText(OTHER_SQL)
    await expect(inspector.getByRole("button", { name: "Open in Query" })).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 430 })
    const body = inspector.locator("[data-inspection-body]")
    await expect.poll(() => body.evaluate((el) => el.clientHeight)).toBeGreaterThan(44)
    expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    const context = inspector.getByRole("button", { name: "Server log around this" })
    await context.scrollIntoViewIfNeeded()
    await expectPressBox(context)
    await expectPressBox(inspector.getByRole("button", { name: /More actions for this/ }))
    const back = inspector.getByRole("button", { name: "Back to Queries" })
    await expectPressBox(back)
    await back.tap()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(row).toBeFocused()
    await row.tap()
    await expect(back).toBeVisible()
    await page.evaluate(() => history.back())
    await expect(row).toBeFocused()
    await expect(page).toHaveURL(/#in-place$/)
    expect((await row.boundingBox())!.y).toBe(y)
    expect(decodeURIComponent(page.url())).not.toContain(TOKEN)
  })

  test("the request chart keeps one Back action across rotation", async ({ page }) => {
    await mockViews(page)
    await page.goto("/logs?requests=deploy:7")
    const show = page.getByRole("button", { name: "Show request chart" })
    await show.scrollIntoViewIfNeeded()
    await expectPressBox(show)
    await show.tap()
    const chart = page.getByRole("dialog", { name: "Request chart" })
    await expectPhoneScreen(chart, "task", 390, 844)
    await expect(chart.locator("[data-slot=request-chart]")).toBeVisible()
    const back = chart.getByRole("button", { name: "Back to the requests", exact: true })
    await expect(back).toHaveAttribute("data-screen-close", "")
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPhoneScreen(chart, "task", 844, 390)
    await expectPressBox(back)
    await back.tap()
    await expect(show).toBeFocused()

    await show.tap()
    await expectPhoneScreen(chart, "task", 844, 390)
    await page.keyboard.press("Escape")
    await expect(chart).toBeHidden()
    await expect(show).toBeFocused()
  })

  test("a long fold keeps 50 runs reachable and returns to the same offset in the sample", async ({
    page,
  }) => {
    const crash = POSTGRES_RUNS.filter((line) => line.attrs?.invocation === "c1")
    const runs = Array.from({ length: 54 }, (_, i) =>
      crash.map((line) => ({
        ...line,
        timestamp: new Date(Date.parse(line.timestamp!) - (54 - i) * 10_000).toISOString(),
        attrs: { ...line.attrs, invocation: `r${i}` },
      })),
    ).flat()
    await mockViews(page, runs)
    await page.goto("/logs?source=journal:postgresql.service&mode=runs")
    const fold = page.getByRole("button", { name: "List the 54 identical runs" })
    await fold.scrollIntoViewIfNeeded()
    await expectPressBox(fold)
    await fold.tap()
    const sample = page.getByRole("dialog", { name: "54 identical runs" })
    const list = sample.getByRole("list", { name: "Identical runs" })
    await expect(list.getByRole("button")).toHaveCount(50)
    await expect(list).toContainText("And 4 earlier, the same.")
    await expectPhoneScreen(sample, "task", 390, 844)
    const body = sample.locator("[data-screen-content]").locator("..")
    const run = list.getByRole("button").last()
    await run.scrollIntoViewIfNeeded()
    await expectPressBox(run)
    const offset = await body.evaluate((el) => el.scrollTop)
    expect(offset).toBeGreaterThan(0)
    await run.tap()
    await expect(page).toHaveURL(/invocation%3Ar4/)
    await page.getByRole("button", { name: "Back to Runs" }).tap()
    await expect(run).toBeFocused()
    await expect(run).toBeInViewport({ ratio: 0.99 })
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(offset)
    const back = sample.getByRole("button", { name: "Back to runs" })
    await expectPressBox(back)
    await back.tap()
    await expect(fold).toBeFocused()
  })
})

test("/logs lists the request records, and reads a deployment's in the workbench", async ({
  page,
}) => {
  const mocks = await mockViews(page)
  await page.goto("/logs?source=file:/var/log/syslog")

  const rail = page.locator('[aria-label="Log sources"]')
  await expect(rail.getByText("Requests", { exact: true })).toBeVisible()
  // A deployment by the address it answers at, a site by its name's.
  const record = rail.getByRole("button").filter({ hasText: "api.example.com" })
  await expect(record).toContainText("21.4/min")
  await expect(rail.getByRole("button").filter({ hasText: "shop.example.com" })).toBeVisible()
  await record.click()
  await expect(record).toHaveAttribute("aria-current", "true")

  // Its own column, in the workbench's strip: Requests and Insights.
  await expect(strip(page).getByRole("button", { name: "Requests" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByText("/api/checkout", { exact: true }).first()).toBeVisible()
  await expect(page).toHaveURL(/[?&]requests=deploy%3A7/)
  await expect(page).not.toHaveURL(/[?&]source=/)

  // A failed request opens on what its container and its proxy wrote.
  const list = page.locator("[data-slot=request-rows]")
  const selected = list.locator("[data-inspect-row]").first()
  const neighbour = list.locator("[data-inspect-row]").nth(1)
  const chart = page.locator("[data-slot=request-chart]")
  await expect(chart).toBeVisible()
  await risen(page)
  const position = await neighbour.boundingBox()
  const picture = await chart.boundingBox()
  await page.getByText("/api/checkout", { exact: true }).first().click()
  await expect(page.getByRole("region", { name: "Proxy said" })).toBeVisible()
  await expect(page.getByRole("region", { name: "Lines from this request" })).toBeVisible()
  await expect(selected).toHaveAttribute("aria-pressed", "true")
  expect((await neighbour.boundingBox())!.y).toBe(position!.y)
  expect(await chart.boundingBox()).toEqual(picture)
  const lines = mocks.searches.find((url) => url.searchParams.get("source") === `docker:${APP_ID}`)!
  expect(lines.searchParams.get("order")).toBe("asc")

  // And the container's log opens beside it, on History around the moment.
  const before = mocks.searches.length
  await page.getByRole("button", { name: "Open in Output" }).click()
  await expect(rail.getByRole("button", { name: /^api-production-r20/ })).toHaveAttribute(
    "aria-current",
    "true",
  )
  await expect(strip(page).getByRole("button", { name: "History", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect
    .poll(() =>
      mocks.searches
        .slice(before)
        .find((url) => url.searchParams.get("source") === `docker:${APP_ID}`),
    )
    .toBeTruthy()
  const around = mocks.searches
    .slice(before)
    .find((url) => url.searchParams.get("source") === `docker:${APP_ID}`)!
  const t = Date.parse("2026-09-03T11:59:31Z")
  expect(Date.parse(around.searchParams.get("since")!)).toBe(t - 60_000)
  expect(Date.parse(around.searchParams.get("until")!)).toBe(t + 60_000)
  // The record can arrive before the releases that identify its container.
  // Restore focus by action even when Output is missing on the first paint.
  let answer!: () => void
  const releases = new Promise<void>((resolve) => {
    answer = resolve
  })
  await page.route(
    "**/api/v1/deploy/7/environments/12/releases**",
    async (route) => {
      await releases
      await route.fallback()
    },
    { times: 1 },
  )
  await page.getByRole("button", { name: "Back to Requests" }).click()
  await expect(selected).toHaveAttribute("aria-pressed", "true")
  answer()
  await expect(page.getByRole("button", { name: "Open in Output" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(selected).toBeFocused()
  await expect(page.locator("[data-slot=request-inspector]")).toHaveCount(0)

  // Insights is the record's own, and a link carries it.
  await page.goto("/logs?requests=deploy:7&mode=insights")
  await expect(strip(page).getByRole("button", { name: "Insights" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByRole("heading", { name: "Pages", exact: true })).toBeVisible()
})

test("/logs reads a site's record, and its access log's Requests view, with nginx's errors beside a failure", async ({
  page,
}) => {
  const mocks = await mockViews(page)
  await page.goto("/logs?requests=site:shop")

  await expect(page.getByText("/api/checkout", { exact: true }).first()).toBeVisible()
  expect(mocks.asked.some((url) => url.pathname.endsWith("/proxy/sites/shop/requests"))).toBe(true)
  await page.getByText("/api/checkout", { exact: true }).first().click()
  const said = page.getByRole("region", { name: "Proxy said" })
  await expect(said.getByText("upstream refused")).toBeVisible()

  // The error log opens in the workbench on the minute around the failure.
  await said.getByRole("button", { name: "Open in the error log" }).click()
  const rail = page.locator('[aria-label="Log sources"]')
  await expect(rail.getByRole("button", { name: /^shop\.error\.log/ })).toHaveAttribute(
    "aria-current",
    "true",
  )
  await expect(strip(page).getByRole("button", { name: "History", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page).toHaveURL(/source=file%3A%2Fvar%2Flog%2Fnginx%2Fshop\.error\.log/)
  await expect(page).not.toHaveURL(/[?&]requests=/)

  await page.getByRole("button", { name: "Back to Requests" }).click()
  await expect(said.getByRole("button", { name: "Open in the error log" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-inspect-row]").first()).toBeFocused()

  // The site's access log offers the same record as a view of its own, with
  // the record's export and not a second one for the lines.
  await page.goto(`/logs?source=file:${ACCESS_LOG}&mode=requests`)
  await expect(strip(page).getByRole("button", { name: "Requests" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByText("/api/checkout", { exact: true }).first()).toBeVisible()
  await expect(page.getByRole("link", { name: "Export" })).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Export" })).toHaveCount(0)
  const rows = page.locator("[data-inspect-row]")
  await risen(page)
  const next = await rows.nth(1).boundingBox()
  await rows.first().click()
  await expect(said.getByText("upstream refused")).toBeVisible()
  expect((await rows.nth(1).boundingBox())!.y).toBe(next!.y)
  await page.keyboard.press("ArrowDown")
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Escape")
  await expect(rows.nth(1)).toBeFocused()
  expect(mocks.asked.some((url) => url.pathname.endsWith("/requests/record"))).toBe(false)
})

test("workspace: Back returns from a unit run's question to its Runs view", async ({ page }) => {
  await mockViews(page)
  let reads = 0
  await page.route("**/api/v1/logs/search**", (route) => {
    reads++
    return json(route, result(POSTGRES_RUNS, { lens: "systemd" }))
  })
  await page.goto("/logs?source=journal:postgresql.service&mode=runs")
  const runs = page.getByRole("list", { name: "Runs" })
  await expect(runs.locator(":scope > li")).toHaveCount(3)
  const beforeRefresh = reads
  await page.keyboard.press("F5")
  await expect.poll(() => reads).toBeGreaterThan(beforeRefresh)
  await expect(runs.locator(":scope > li")).toHaveCount(3)
  await runs.locator(":scope > li").first().getByRole("button").first().click()
  await expect(strip(page).getByRole("button", { name: "History", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  const first = page.getByLabel("Log lines").locator("[data-workspace-item]").first()
  await expect(first).toBeVisible()
  const identity = await first.getAttribute("data-workspace-item")
  await first.click()
  await expect(page.locator("[data-line-detail]")).toHaveCount(1)
  await page.goBack()
  await expect(strip(page).getByRole("button", { name: "Runs", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(runs.locator(":scope > li")).toHaveCount(3)
  await page.goForward()
  await expect(strip(page).getByRole("button", { name: "History", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.locator(`[data-workspace-item="${identity}"]`)).toBeFocused()
  await expect(page.locator("[data-line-detail]")).toHaveCount(1)
})

test("workspace: match navigation wraps and Escape closes the inspected record", async ({
  page,
}) => {
  await mockViews(page)
  await page.route("**/api/v1/logs/search**", (route) =>
    json(
      route,
      result(
        [0, 1, 2].map((index) => ({
          ...POSTGRES_RUNS[0],
          text: `needle in record ${index}`,
          timestamp: new Date(now - index * 1000).toISOString(),
          attrs: {},
        })),
      ),
    ),
  )
  await page.goto("/logs?source=journal:postgresql.service&mode=search&q=needle&lens=none")
  const rows = page.getByLabel("Log lines").locator("[data-workspace-item]")
  await expect(rows).toHaveCount(3)
  await page.getByRole("button", { name: "Previous match", exact: true }).click()
  await expect(rows.last()).toBeFocused()
  await page.keyboard.press("F3")
  await expect(rows.first()).toBeFocused()
  await page.keyboard.press("F3")
  await expect(rows.nth(1)).toBeFocused()
  await page.keyboard.press("Shift+F3")
  await expect(rows.first()).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.locator("[data-line-detail]")).toHaveCount(1)
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-line-detail]")).toHaveCount(0)
  await expect(rows.first()).toBeFocused()
})

test("on a phone a request record is the pane, reached from the sources on the bar", async ({
  page,
}, testInfo) => {
  // The rail stacked over the column below `lg` because a record's chart and
  // filters left its rows no height when the two shared a window. A phone no
  // longer shares it: the record has the pane to itself.
  await page.setViewportSize({ width: 390, height: 844 })
  await mockViews(page)
  await page.goto("/logs?source=file:/var/log/syslog")
  const bar = page.getByRole("navigation", { name: "Logs", exact: true })
  const rail = page.locator('[aria-label="Log sources"]')
  await expect(rail).toBeHidden()

  await bar.getByRole("button", { name: "Sources" }).click()
  const record = rail.getByRole("button").filter({ hasText: "api.example.com" })
  await record.scrollIntoViewIfNeeded()
  await record.click()

  // Picking it reads it: the pane is the record, and its rows are on screen.
  await expect(rail).toBeHidden()
  await expect(strip(page).getByRole("button", { name: "Requests" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  const row = page.getByText("/api/checkout", { exact: true }).first()
  await expect(row).toBeInViewport()
  // The rows have the pane: the chart is on Insights there, where it scrolls.
  const chart = page.locator("[data-slot=request-chart]")
  await expect(chart).toBeHidden()
  await expect(page.getByText("/api/items", { exact: false }).first()).toBeInViewport()
  const over = (await bar.boundingBox())!
  expect((await row.boundingBox())!.y).toBeGreaterThanOrEqual(over.y + over.height)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0)
  await page.screenshot({ path: testInfo.outputPath("logs-record-390.png") })

  await strip(page).getByRole("button", { name: "Insights" }).click()
  await expect(chart).toBeVisible()
})

test("a live arrival keeps the selected request in place and its expiry keeps the facts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockViews(page)
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(/\/deploy\/7\/requests\/stream/, (socket) => {
    sockets.push(socket)
  })
  await page.route("**/api/v1/deploy/7/requests?*", (route) => {
    const data = deploymentRequests(new URL(route.request().url()))
    return json(route, {
      ...data,
      entries: Array.from({ length: 50 }, (_, i) => ({
        ...data.entries[1],
        seq: 9917 - i,
        path: `/api/before/${i}`,
      })),
    })
  })
  await page.goto("/logs?requests=deploy:7")
  const live = page.getByRole("button", { name: "Live", exact: true })
  await live.click()
  await expect.poll(() => sockets.length).toBe(1)
  const list = page.locator("[data-slot=request-rows]")
  const selected = list.locator("[data-inspect-row]").filter({ hasText: "/api/before/0" })
  const inspector = page.locator("[data-slot=request-inspector]")
  await selected.click()
  await expect(inspector).toContainText("/api/before/0")
  await risen(page)
  const y = (await selected.boundingBox())!.y
  await page.getByRole("button", { name: "Pause", exact: true }).click()
  sockets[0].send(
    JSON.stringify({
      type: "requests",
      data: [{ time: iso(0), path: "/api/after", method: "GET", status: 200, seq: 9918 }],
    }),
  )
  await expect(page.getByText("1 held", { exact: true })).toBeVisible()
  await expect(list).not.toContainText("/api/after")
  await page.getByRole("button", { name: "Resume", exact: true }).click()
  await expect(list).toContainText("/api/after")
  await expect(selected).toHaveAttribute("aria-pressed", "true")
  expect((await selected.boundingBox())!.y).toBe(y)
  const newer = inspector.getByRole("button", { name: "Newer request" })
  await newer.click()
  await expect(inspector).toContainText("/api/after")
  await expect(newer).toBeDisabled()
  // The live-only row is absent from the fixed window. Keep the open
  // request, never pick its replacement by index or focus a different row.
  await live.click()
  await expect(list).not.toContainText("/api/after")
  await expect(inspector).toContainText("/api/after")
  await expect(newer).toBeDisabled()
  await expect(inspector.getByRole("button", { name: "Older request" })).toBeDisabled()
  await inspector.getByRole("button", { name: "Close the request" }).click()
  await expect(list).toBeFocused()
  await expect(list.locator("[aria-pressed=true]")).toHaveCount(0)
})

test.describe("inspection in a narrow or short request reader", () => {
  test.use({ hasTouch: true })

  for (const [width, height, scale] of [
    [320, 568, 100],
    [390, 844, 100],
    [844, 390, 100],
    [1280, 900, 200],
    // The widest one-pane reader at this size: at 1440 it holds both.
    [1400, 900, 200],
  ]) {
    test(`a request and its neighbours survive Back at ${width}×${height}, ${scale}% text`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await mockViews(page)
      await page.route("**/api/v1/deploy/7/requests?*", (route) => {
        const data = deploymentRequests(new URL(route.request().url()))
        const entry = data.entries[1]
        return json(route, {
          ...data,
          entries: Array.from({ length: 40 }, (_, index) => ({
            ...entry,
            seq: 100 - index,
            path: `/api/items/${index}`,
          })),
        })
      })
      await page.goto("/logs?requests=deploy:7")
      if (scale !== 100) {
        await page.addStyleTag({ content: `html { font-size: ${scale}% !important }` })
      }
      const rows = page.locator("[data-slot=request-rows]")
      const list = rows.locator("[data-inspect-row]")
      await expect(list).toHaveCount(40)
      await risen(page)
      await expectPressBox(list.first())
      const picked = list.nth(23)
      await picked.evaluate((el) => el.scrollIntoView({ block: "center" }))
      await expectPressBox(picked)
      const y = (await picked.boundingBox())!.y
      const offset = await rows.evaluate((el) => el.scrollTop)
      expect(offset).toBeGreaterThan(0)
      await picked.tap()
      const inspector = page.locator("[data-slot=request-inspector]")
      await expect(inspector).toContainText("/api/items/23")
      await expect(rows).toBeHidden()
      const back = inspector.getByRole("button", { name: "Back to the requests" })
      await expect(back).toBeFocused()
      await expectPressBox(back)
      await expectPressBox(inspector.getByRole("button", { name: "Older request" }))
      const body = inspector.locator("[data-inspection-body]")
      expect(await body.evaluate((el) => el.clientHeight)).toBeGreaterThan(44)
      expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await back.tap()
      await expect(picked).toBeFocused()
      expect(await rows.evaluate((el) => el.scrollTop)).toBe(offset)
      expect((await picked.boundingBox())!.y).toBe(y)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0)
      if (width === 320) {
        const last = list.last()
        await last.scrollIntoViewIfNeeded()
        await expectPressBox(last)
        const bottom = await rows.evaluate((el) => el.scrollTop)
        await last.tap()
        await expect(inspector).toContainText("/api/items/39")
        await expect(inspector.getByRole("button", { name: "Older request" })).toBeDisabled()
        await page.keyboard.press("Escape")
        await expect(last).toBeFocused()
        expect(await rows.evaluate((el) => el.scrollTop)).toBe(bottom)
      }
    })
  }
})
