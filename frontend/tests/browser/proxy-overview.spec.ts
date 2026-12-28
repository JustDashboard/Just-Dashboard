import { expect, test, type Page } from "@playwright/test"
import { json, mockOverview, mockProxy, user } from "./proxy-fixtures"
import { noRequestRecord } from "./fixtures/proxy/insights"
import {
  overviewChanges,
  overviewErrors,
  overviewRequests,
  overviewSites,
} from "./fixtures/proxy/overview"
import { risen } from "./risen"

/**
 * The proxy's overview as the operator asked for it on 11 Dec 2026: the
 * engine's line, then the sites as cards, the certificates beside the recent
 * changes, and the logs at the foot. No picture of the routes, no chart of
 * the hour and no band of bars stand between the line and the sites.
 */

const sites = (page: Page) =>
  page.getByRole("list", { name: "Sites" }).locator("[data-slot=choice-row]")
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true })
const logs = (page: Page) => section(page, "Logs")
/**
 * A card's arrow: the glyph that ends its trailing slot. A site's mark is a
 * glyph in a tile of its own, which the looser selector other pages use
 * would count.
 */
const ARROW = "[data-slot=choice-row] span.shrink-0.gap-2 > svg"

test("the overview opens on the engine's line and then its sites, with no picture, chart or band", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.goto("/proxy")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText(/^up \d/)).toBeVisible()
  await expect(sites(page)).toHaveCount(8)
  await expect(page.locator("[data-slot='route-picture']")).toHaveCount(0)
  await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
  await expect(page.locator("[data-slot='overview-band']")).toHaveCount(0)
  await expect(page.locator("[data-slot='bar-reading']")).toHaveCount(0)
  await expect(page.locator("[data-slot='stat-tile']")).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Live traffic" })).toHaveCount(0)
  await expect(page.getByRole("region", { name: "nginx counters" })).toHaveCount(0)

  // What matters first: the sites directly under the line, then the two
  // short lists side by side, then the logs.
  await risen(page)
  const line = (await identity.boundingBox())!
  const list = (await section(page, "Sites").boundingBox())!
  const certificates = (await section(page, "Certificates").boundingBox())!
  const changes = (await page.getByRole("list", { name: "Recent changes" }).boundingBox())!
  const pane = (await logs(page).boundingBox())!
  expect(list.y).toBeGreaterThan(line.y + line.height - 1)
  expect(list.y - (line.y + line.height)).toBeLessThan(64)
  expect(certificates.y).toBeGreaterThan(list.y + list.height - 1)
  expect(changes.x).toBeGreaterThan(certificates.x + certificates.width - 1)
  expect(Math.abs(changes.y - certificates.y)).toBeLessThan(80)
  expect(pane.y).toBeGreaterThan(certificates.y + certificates.height - 1)
  // The sites take the page's width rather than a column beside a rail.
  expect(list.width).toBeGreaterThan(900)
})

test("what fails leads the sites, and a site that is switched off comes last", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // This case exercises a cached answer before the initial sort deadline.
  // The delayed response case below checks that visible cards stay put.
  const now = Date.now()
  await page.clock.install({ time: new Date(now) })
  await page.clock.pauseAt(new Date(now + 1000))
  await mockOverview(page)
  await page.goto("/proxy")

  const cards = sites(page)
  await expect(cards).toHaveCount(8)
  await page.clock.resume()
  // Its upstream refuses every connection: it stood in the middle of the
  // list under a green word.
  await expect(cards.nth(0)).toContainText("api.example.com")
  await expect(cards.nth(0).locator("[data-site-reading=state]")).toContainText("Not answering")
  await expect(cards.nth(0).locator("[data-site-reading=state]")).toContainText("upstream refused")
  // Then what wants a look: the route a deleted deployment left.
  await expect(cards.nth(1)).toContainText("old-campaign.example.com")
  await expect(cards.nth(1).locator("[data-site-reading=state]")).toContainText("Leftover")
  // A deployment's route is called by its project once, and a program that
  // only holds a container's port is not named as what answers.
  await expect(cards.nth(0)).not.toContainText("api · production · api")
  await expect(page.getByRole("list", { name: "Sites" })).not.toContainText("docker-proxy")
  // The whole share is said without a decimal.
  await expect(cards.nth(1).locator("[data-site-reading=hour]")).toContainText("100% failed")
  // Nine sites and eight cards: the one that is switched off is the one left
  // to the Sites page, and the head says how many there are.
  await expect(page.getByRole("list", { name: "Sites" })).not.toContainText("parked.example.com")
  await expect(section(page, "Sites").locator("[data-slot=panel-count]")).toHaveText("8 of 9")
  await expect(section(page, "Sites").getByRole("link", { name: "All sites" })).toHaveAttribute(
    "href",
    "/proxy/sites",
  )

  // A card opens the site's own page.
  await cards.nth(0).getByRole("link", { name: "Open api.example.com" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/just-dashboard-env-2\.conf$/)
})

// The operator, 11 Dec 2026: "the cards have like the arrow at the end remove
// it … its clear that we can click on them".
test("a site's card draws no arrow, and its readings stand in columns down the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.goto("/proxy")
  const cards = sites(page)
  await expect(cards).toHaveCount(8)
  await expect(cards.nth(0).locator("[data-site-reading=hour]")).toContainText("req/h")
  await risen(page)

  // A card's arrow stood after its readings.
  await expect(page.locator(ARROW)).toHaveCount(0)
  await expect(page.locator("[data-slot=row] a > svg")).toHaveCount(0)

  // One height whatever a card has to say: a route with an hour and one
  // without, an upstream that answers and one that was never checked.
  const boxes = await cards.evaluateAll((all) =>
    all.map((card) => card.getBoundingClientRect().height),
  )
  expect(new Set(boxes).size).toBe(1)
  // Each reading starts on one edge on every card.
  for (const slot of ["state", "tls", "hour"]) {
    const edges = await page
      .locator(`[data-site-reading=${slot}]`)
      .evaluateAll((all) => all.map((reading) => Math.round(reading.getBoundingClientRect().x)))
    expect(edges).toHaveLength(8)
    expect(new Set(edges).size, slot).toBe(1)
  }

  const shop = cards.filter({ hasText: "shop.example.com" })
  await expect(shop).toContainText("shop · production")
  await expect(shop).toContainText("127.0.0.1:3101")
  await expect(shop.locator("[data-site-reading=state]")).toContainText("Serving")
  await expect(shop.locator("[data-site-reading=state]")).toContainText("answers in 4 ms")
  await expect(shop.locator("[data-site-reading=tls]")).toContainText("71 days left")
  await expect(shop.locator("[data-site-reading=hour]")).toContainText("4.8k req/h")
  // A site whose requests go to a log nobody reads has no hour, not a quiet one.
  const legacy = cards.filter({ hasText: "legacy.example.com" })
  await expect(legacy.locator("[data-site-reading=tls]")).toContainText("Plain HTTP")
  await expect(legacy.locator("[data-site-reading=hour]")).not.toContainText("req/h")
  // Files have no upstream to check.
  await expect(
    cards.filter({ hasText: "downloads.example.com" }).locator("[data-site-reading=state]"),
  ).toContainText("static files")
})

test("sites appear before the upstream check and hold still as their health and traffic arrive", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  let releaseCheck = () => {}
  let releaseHour = () => {}
  const check = new Promise<void>((resolve) => (releaseCheck = resolve))
  const hour = new Promise<void>((resolve) => (releaseHour = resolve))
  await page.route("**/api/v1/proxy/upstreams", async (route) => {
    await check
    return route.fallback()
  })
  await page.route("**/api/v1/proxy/traffic", async (route) => {
    await hour
    return route.fallback()
  })
  await page.goto("/proxy")
  const cards = sites(page)
  const api = cards.filter({ hasText: "api.example.com" })
  await expect(cards).toHaveCount(8, { timeout: 3000 })
  await expect(api.locator("[data-site-reading=state]")).toContainText("Checking")
  await expect(cards.filter({ hasText: "downloads.example.com" })).toContainText("static files")
  await risen(page)
  const boxes = () =>
    cards.evaluateAll((all) =>
      all.map((card) => {
        const box = card.getBoundingClientRect()
        return [
          card.querySelector("a")?.getAttribute("href"),
          Math.round(box.y),
          Math.round(box.height),
        ]
      }),
    )
  const before = await boxes()
  const certificatesBefore = (await section(page, "Certificates").boundingBox())!
  // The head holds its verb from the first frame, ready to press (it joins
  // the check under way), so its count does not step aside when it lands.
  const head = section(page, "Sites").locator("[data-slot=panel-count]")
  const verb = page.getByRole("button", { name: "Check upstreams" })
  await expect(verb).toBeEnabled()
  const headBefore = (await head.boundingBox())!

  releaseCheck()
  await expect(api.locator("[data-site-reading=state]")).toContainText("Not answering")
  await expect(
    page.getByRole("link", { name: /show sites with an upstream down/ }),
  ).toHaveAttribute("href", "/proxy/sites?chip=down")
  await risen(page)
  const landed = await boxes()
  expect(landed).toEqual(before)
  await expect(verb).toBeEnabled()
  expect((await head.boundingBox())!.x).toBe(headBefore.x)
  expect((await section(page, "Certificates").boundingBox())!.y).toBe(certificatesBefore.y)

  releaseHour()
  await expect(page.locator("[data-site-reading=hour]").first()).toContainText("req/h")
  await risen(page)
  expect(await boxes()).toEqual(landed)
  expect((await section(page, "Certificates").boundingBox())!.y).toBe(certificatesBefore.y)
  await page.getByRole("link", { name: /show sites with an upstream down/ }).click()
  await expect(page.getByRole("button", { name: /Upstream down/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("Check upstreams stays where it is when a later check fails, and is gone where none answered", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  let asked = 0
  let failing = false
  await page.route("**/api/v1/proxy/upstreams", (route) => {
    asked++
    if (!failing) return route.fallback()
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "busy", message: "The upstream check did not finish in time." },
      }),
    })
  })
  await page.clock.install()
  await page.goto("/proxy")
  await expect(sites(page)).toHaveCount(8)
  const head = section(page, "Sites").locator("[data-slot=panel-count]")
  const verb = page.getByRole("button", { name: "Check upstreams" })
  await expect(verb).toBeEnabled()
  await risen(page)
  const before = (await head.boundingBox())!

  // The next poll fails: the verb is what there is to do about it.
  failing = true
  const seen = asked
  await page.clock.runFor(30_000)
  await expect.poll(() => asked).toBeGreaterThan(seen)
  await expect(verb).toBeEnabled()
  expect((await head.boundingBox())!.x).toBe(before.x)

  // A host whose check never answered has nothing to check again.
  await page.reload()
  await expect(sites(page)).toHaveCount(8, { timeout: 15_000 })
  await expect(verb).toHaveCount(0)
  await expect(sites(page).filter({ hasText: "api.example.com" })).toContainText("Unknown")
})

test("pressing Check upstreams keeps the button's width and the count beside it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  let releasePress = () => {}
  const pressed = new Promise<void>((resolve) => (releasePress = resolve))
  await page.route("**/api/v1/proxy/upstreams/check", async (route) => {
    await pressed
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" })
  })
  await page.goto("/proxy")
  await expect(sites(page)).toHaveCount(8)
  await risen(page)
  await page.evaluate(() => document.fonts.ready)
  const head = section(page, "Sites").locator("[data-slot=panel-count]")
  const verb = page.getByRole("button", { name: "Check upstreams" })
  const verbBefore = (await verb.boundingBox())!
  const headBefore = (await head.boundingBox())!

  await verb.click()
  // The spinner stands where the glyph was while the check runs.
  await expect(verb).toHaveAttribute("aria-busy", "true")
  expect((await verb.boundingBox())!.width).toBe(verbBefore.width)
  expect((await head.boundingBox())!.x).toBe(headBefore.x)
  releasePress()
  await expect(verb).not.toHaveAttribute("aria-busy", "true")
  expect((await verb.boundingBox())!.width).toBe(verbBefore.width)
})

test("a check that does not answer in time does not keep the sites from the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.route("**/api/v1/proxy/upstreams", () => new Promise<void>(() => {}))
  await page.goto("/proxy")
  // A live check can stay out indefinitely without hiding known sites.
  await expect(sites(page)).toHaveCount(8, { timeout: 15_000 })
})

test("on a phone a card says its state under its name, and nothing runs off the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockOverview(page)
  await page.goto("/proxy")
  const cards = sites(page)
  await expect(cards).toHaveCount(8)
  const api = cards.filter({ hasText: "api.example.com" })
  await expect(
    api.getByText("Not answering", { exact: true }).filter({ visible: true }),
  ).toBeVisible()
  await expect(api).toContainText("api · production")
  await expect(api.getByText("TLS · 12 days left", { exact: true })).toBeVisible()
  const legacy = cards.filter({ hasText: "legacy.example.com" })
  await expect(legacy.getByText("Serving", { exact: true }).filter({ visible: true })).toBeVisible()
  await expect(
    legacy.getByText("Plain HTTP", { exact: true }).filter({ visible: true }),
  ).toBeVisible()
  await expect(api.locator("[data-site-reading=state]")).toBeHidden()
  await expect(api.locator("[data-site-reading=hour]")).toBeHidden()
  await risen(page)
  const heights = await cards.evaluateAll((all) =>
    all.map((card) => card.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  expect(overflow).toBe(false)

  // The logs are not a console on a phone: each view is a card that opens
  // the page that reads it.
  const cardsOfLogs = logs(page).locator("[data-slot=choice-row]")
  await expect(logs(page).locator("[data-slot=pane]")).toHaveCount(0)
  await expect(cardsOfLogs.getByRole("link", { name: "Open Requests in Traffic" })).toHaveAttribute(
    "href",
    "/proxy/traffic",
  )
  await expect(cardsOfLogs.getByRole("link", { name: "Open Errors in Traffic" })).toHaveAttribute(
    "href",
    "/proxy/traffic?tab=errors",
  )
  await expect(cardsOfLogs.filter({ hasText: "Errors" })).toContainText("233 in the last 24 hours")
  await expect(cardsOfLogs.getByRole("link", { name: "Open error.log in Logs" })).toBeVisible()
  await expect(page.locator(ARROW)).toHaveCount(0)
})

test("the certificates that want the reader first stand beside what was changed", async ({
  page,
}) => {
  // Hold the clock at the snapshot, even if an earlier spec loaded it an hour ago.
  const latest = Date.parse(overviewChanges.entries[0].ts)
  await page.clock.setFixedTime(new Date(latest + 14 * 60_000))
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.goto("/proxy")

  const certificates = section(page, "Certificates")
  const rows = certificates.locator("[data-slot=choice-row]")
  await expect(rows).toHaveCount(5)
  await expect(certificates.locator("[data-slot=panel-count]")).toHaveText("1 expiring")
  // The engine's line says the same of them: it read "1 not valid" over a
  // section that said the certificate was due for renewal.
  await expect(
    page
      .locator("[data-slot='host-identity']")
      .getByRole("link", { name: "7 certificates, 1 expiring" }),
  ).toBeVisible()
  await expect(rows.nth(0)).toContainText("api.example.com")
  await expect(rows.nth(0)).toContainText("12 days left")
  await expect(rows.nth(0)).toContainText("certbot")
  await expect(certificates.getByRole("link", { name: "All certificates" })).toHaveAttribute(
    "href",
    "/proxy/certificates",
  )

  const changes = page.getByRole("list", { name: "Recent changes" }).locator("[data-slot=row]")
  await expect(changes).toHaveCount(5)
  await expect(changes.filter({ hasText: "api.example.com" })).toContainText("Failed · 409")
  // A change is dated to the minute, not the second.
  await expect(changes.nth(0).getByText("14m ago", { exact: true })).toBeVisible()
  // A read-only change stays level with the clickable destination for
  // the certificate beside it (a mono name stood 2px over the line it was in).
  await risen(page)
  const tops = (rows: typeof changes) =>
    rows.evaluateAll((all) => all.map((row) => Math.round(row.getBoundingClientRect().top)))
  expect(await tops(changes)).toEqual(await tops(rows))

  await rows.nth(0).getByRole("link").click()
  await expect(page).toHaveURL(/\/proxy\/certificates\//)
})

test("an account that only reads has no changes to read, and the certificates take the row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  const asked: string[] = []
  page.on("request", (request) => asked.push(new URL(request.url()).pathname))
  await page.goto("/proxy")
  await expect(section(page, "Certificates").locator("[data-slot=choice-row]")).toHaveCount(5)
  await expect(page.getByRole("heading", { name: "Recent changes" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Check upstreams" })).toHaveCount(0)
  expect(asked.filter((path) => path.startsWith("/api/v1/audit"))).toEqual([])
  await risen(page)
  const certificates = (await section(page, "Certificates").boundingBox())!
  const list = (await section(page, "Sites").boundingBox())!
  expect(Math.round(certificates.width)).toBe(Math.round(list.width))
})

test("the logs open on every site's requests, each row naming its site", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  const asked: URL[] = []
  page.on("request", (request) => asked.push(new URL(request.url())))
  await page.goto("/proxy")

  const pane = logs(page).locator("[data-slot=pane]")
  await expect(pane.getByRole("tab", { name: "Requests" })).toHaveAttribute("aria-selected", "true")
  await expect(pane.getByRole("tab")).toHaveText([/^Requests/, /^Errors/, /^Log files/])
  // The site that answered stands on each row, by the name its visitors type.
  const origins = pane.locator("[data-slot=request-origin]")
  await expect(origins.first()).toHaveText("shop.example.com")
  await expect(origins.nth(1)).toHaveText("api.example.com")
  // Its column has its heading, so every heading stands over its own figures.
  const heading = pane.getByText("Site", { exact: true })
  await expect(heading).toBeVisible()
  await risen(page)
  const over = (await heading.boundingBox())!
  const under = (await origins.first().boundingBox())!
  expect(Math.abs(over.x - under.x)).toBeLessThan(1)
  await expect(pane).toContainText("/v1/orders")
  const rows = pane.locator("[data-inspect-row]")
  // The overview starts above the log. Measure after bringing it into view,
  // so a click's automatic page scroll cannot look like a moving neighbour.
  await rows.first().scrollIntoViewIfNeeded()
  await risen(page)
  const next = await rows.nth(1).boundingBox()
  await rows.first().click()
  const inspector = pane.locator("[data-slot=request-inspector]")
  await expect(inspector).toContainText("shop.example.com")
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true")
  expect((await rows.nth(1).boundingBox())!.y).toBe(next!.y)
  await inspector.getByRole("button", { name: "Older request" }).click()
  await expect(inspector).toContainText("api.example.com")
  await page.keyboard.press("Escape")
  await expect(rows.nth(1)).toBeFocused()
  expect(asked.some((url) => url.pathname.endsWith("/requests/record"))).toBe(false)
  // One read across every record, with no tail to follow and no file to export.
  expect(asked.some((url) => url.pathname === "/api/v1/proxy/requests")).toBe(true)
  await expect(pane.getByRole("button", { name: /^Live/ })).toHaveCount(0)
  await expect(pane.getByRole("link", { name: /Export/ })).toHaveCount(0)
  await expect(pane.getByRole("button", { name: /Export/ })).toHaveCount(0)
  // The sites the record could not read are said, each with its reason.
  const unread = pane.getByText("2 of 9 sites not in this record")
  await expect(unread).toBeVisible()
  await expect(unread).toHaveAttribute(
    "title",
    /legacy\.example\.com: This site keeps no access log/,
  )

  // The pane is a workbench held to the window, its rows scrolling inside it.
  await risen(page)
  const box = (await pane.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(640)
  expect(box.height).toBeLessThanOrEqual(900)
})

test("a site the merged record could not read is named as its visitors name it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  const record = overviewRequests()
  await page.route("**/api/v1/proxy/requests**", (route) =>
    json(route, {
      ...record,
      sites: record.sites.map((site: { site: string }) =>
        site.site === "just-dashboard-env-6.conf"
          ? { ...site, status: "unavailable", reason: "Its access log could not be read." }
          : site,
      ),
    }),
  )
  await page.goto("/proxy")
  const unread = logs(page).locator("[data-slot=pane]").getByText("3 of 9 sites not in this record")
  await expect(unread).toBeVisible()
  // A deployment's route by the address its visitors type, as its row and its card say it.
  await expect(unread).toHaveAttribute(
    "title",
    /old-campaign\.example\.com: Its access log could not be read\./,
  )
  await expect(unread).not.toHaveAttribute("title", /just-dashboard-env-6/)
})

test("a busy error report is asked again, and the findings stay on the page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  let asked = 0
  await page.route("**/api/v1/proxy/errors**", (route) => {
    asked++
    // The second read finds another request's read under way.
    if (asked === 2) {
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "busy",
            message: "The error logs are being read for another request. Try again in a moment.",
            retryable: true,
          },
        }),
      })
    }
    return json(route, overviewErrors)
  })
  await page.clock.install()
  await page.goto("/proxy?tab=errors")
  const pane = logs(page).locator("[data-slot=pane]")
  const findings = pane.locator("[data-slot=finding-list] > li")
  await expect(findings).toHaveCount(3)
  await expect(pane.getByRole("tab", { name: /^Errors/ })).toContainText("233")

  // The next poll is answered busy, then asked again a moment later.
  await page.clock.runFor(30_000)
  await expect.poll(() => asked).toBeGreaterThanOrEqual(2)
  await expect(findings).toHaveCount(3)
  await expect(pane.getByRole("alert")).toHaveCount(0)
  await expect(pane).not.toContainText("being read for another request")
  await page.clock.runFor(2_000)
  await expect.poll(() => asked).toBeGreaterThanOrEqual(3)
  await expect(findings).toHaveCount(3)
  await expect(pane.getByRole("tab", { name: /^Errors/ })).toContainText("233")
})

test("Errors reads every error log nginx writes and says whose each failure is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  const asked: URL[] = []
  page.on("request", (request) => asked.push(new URL(request.url())))
  await page.goto("/proxy")

  const pane = logs(page).locator("[data-slot=pane]")
  const tab = pane.getByRole("tab", { name: /^Errors/ })
  // What its findings add up to, and a notice is not one of them.
  await expect(tab).toContainText("233")
  await tab.click()
  const read = asked.filter((url) => url.pathname === "/api/v1/proxy/errors")
  expect(read.length).toBeGreaterThan(0)
  // nginx's main log alone holds none of a deployment route's lines.
  expect(read.every((url) => url.searchParams.get("scope") === "all")).toBe(true)
  expect(read.every((url) => url.searchParams.get("window") === "24h")).toBe(true)
  expect(read.every((url) => !url.searchParams.has("site"))).toBe(true)

  const findings = pane.locator("[data-slot=finding-list] > li")
  await expect(findings).toHaveCount(3)
  await expect(findings.nth(0)).toContainText("Your app is not running on 127.0.0.1:3102")
  await expect(findings.nth(0)).toContainText("212 times")
  await expect(findings.nth(0)).toContainText("api.example.com")
  await expect(pane).not.toContainText("SSL_do_handshake")
  await expect(pane.getByText("Read from 6 error logs")).toBeVisible()

  // The window is the reader's to widen.
  await pane.getByRole("radiogroup", { name: "Error log window" }).getByText("7d").click()
  await expect
    .poll(() =>
      asked.some(
        (url) => url.pathname === "/api/v1/proxy/errors" && url.searchParams.get("window") === "7d",
      ),
    )
    .toBe(true)
})

test("Log files is the engine's own logs, read as every service's log is", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.goto("/proxy")
  const pane = logs(page).locator("[data-slot=pane]")
  await pane.getByRole("tab", { name: "Log files" }).click()
  await expect(pane.getByRole("combobox", { name: "Engine log" })).toBeVisible()
  await expect(pane.getByRole("tab", { name: "Log files" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  // The view is in the address, and where the reader left it when they come back.
  await expect(page).toHaveURL(/\/proxy\?tab=files$/)
  await page.reload()
  await expect(
    logs(page).locator("[data-slot=pane]").getByRole("combobox", { name: "Engine log" }),
  ).toBeVisible()
})

test("the Logs pane's view is in the address, replaced rather than pushed", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.goto("/proxy?tab=errors")
  const pane = logs(page).locator("[data-slot=pane]")
  const tab = (name: RegExp) => pane.getByRole("tab", { name })
  await expect(tab(/^Errors/)).toHaveAttribute("aria-selected", "true")
  await expect(pane.locator("[data-slot=finding-list] > li").first()).toBeVisible()

  // Requests is the first view, so choosing it takes the parameter out, and
  // a view is replaced in the address rather than pushed for Back to walk.
  await tab(/^Requests/).click()
  await expect(page).toHaveURL(/\/proxy$/)
  await tab(/^Log files/).click()
  await expect(page).toHaveURL(/\/proxy\?tab=files$/)
  await page.goto("/proxy/sites")
  await page.goBack()
  await expect(page).toHaveURL(/\/proxy\?tab=files$/)
  await expect(tab(/^Log files/)).toHaveAttribute("aria-selected", "true")
})

// Apart from the test above, which loads the page three times already, so
// neither nears the test's time on a loaded runner.
test("a view the Logs pane does not have opens on the last one chosen, as the bare address does", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.goto("/proxy?tab=files")
  const pane = logs(page).locator("[data-slot=pane]")
  const tab = (name: RegExp) => pane.getByRole("tab", { name })
  await expect(tab(/^Log files/)).toHaveAttribute("aria-selected", "true")

  // A view the address names that the pane does not have opens where the
  // reader last was, as the bare address does (`pickView`).
  await page.goto("/proxy?tab=nothing")
  await expect(tab(/^Log files/)).toHaveAttribute("aria-selected", "true")
  await tab(/^Errors/).click()
  await page.goto("/proxy")
  await expect(tab(/^Errors/)).toHaveAttribute("aria-selected", "true")
})

test("a host whose sites keep no record says so in the pane, with the way to turn one on", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockOverview(page)
  await page.route("**/api/v1/proxy/requests**", (route) =>
    json(route, {
      ...noRequestRecord(),
      sites: overviewSites.map((site) => ({
        site: site.name,
        engine: "nginx",
        status: "unavailable",
        reason: "This site keeps no access log of its own.",
        requests: 0,
      })),
    }),
  )
  await page.goto("/proxy")
  const pane = logs(page).locator("[data-slot=pane]")
  await expect(pane.getByText("No request record yet")).toBeVisible()
  await expect(pane).toContainText("No site keeps a request record")
  await expect(pane.getByRole("link", { name: "Open Sites" })).toHaveAttribute(
    "href",
    "/proxy/sites",
  )
})

test("the three-site host draws its three cards and the logs under them", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockProxy(page, { included: true })
  await page.goto("/proxy")
  await expect(sites(page)).toHaveCount(3)
  // Fewer sites than the list holds: no count to say.
  await expect(section(page, "Sites").locator("[data-slot=panel-count]")).toHaveCount(0)
  // No site of this host keeps a record, which the pane says rather than a failed read.
  const pane = logs(page).locator("[data-slot=pane]")
  await expect(pane.getByText("No request record yet")).toBeVisible()
  await expect(pane.getByText("Not mocked")).toHaveCount(0)
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
  expect(overflow).toBe(false)
})
