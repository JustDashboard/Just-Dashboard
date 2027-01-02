import { choosePageView } from "./page-views"
import { expect, test, type Page } from "@playwright/test"
import {
  availability,
  certs,
  json,
  mockOverview,
  mockProxy,
  mockShowcase,
  now,
  PROXY_PAGES,
  snippet,
  user,
} from "./proxy-fixtures"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"

/**
 * The proxy pages, checked for the things a screenshot cannot.
 *
 * Two of these are the ways the pages once told an operator something that
 * was not true: a "+ New stream" button above a banner explaining that nginx
 * was not reading these files, and a Reverse proxy tile that read "nginx
 * nginx version: nginx/1.26.3". The rest came with the 0.6.7 redesign — the
 * attention list is folded from conditions somebody would act on rather than
 * from every exposed socket, a Docker Caddy route is not offered an editor it
 * cannot use, and the ports page filters what it lists.
 */

test("the reverse proxy is named once, in the identity line", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy")

  // The engine's version appears in exactly one place — the identity line,
  // beside its name and drawn as its own logo. It used to be on a tile and
  // in the page description, and both copies were wrong.
  const identity = page.locator("[data-slot='host-identity']")
  // The version without nginx's own "nginx/" in front, beside the name.
  await expect(identity.getByText("1.26.3", { exact: true })).toHaveCount(1)
  await expect(identity.getByText("nginx/1.26.3")).toHaveCount(0)
  await expect(identity.locator("img[src='/logos/nginx.svg']")).toHaveCount(1)
  await expect(page.getByText(/nginx version:/)).toHaveCount(0)
  // The unit's state sits beside it, read through the Services API, and
  // certbot is drawn as what it issues.
  await expect(identity.getByText(/^up \d/)).toBeVisible()
  await expect(identity.locator("img[src='/logos/lets-encrypt.svg']")).toHaveCount(1)
  // The line is a project's header: one command at its end, the brand's, and
  // the engine's other verbs behind the menu after it.
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(identity.getByRole("button", { name: "Reload nginx" })).toHaveAttribute(
    "data-variant",
    "default",
  )
  await expect(identity.getByRole("button")).toHaveCount(2)
  await identity.getByRole("button", { name: "More nginx actions" }).click()
  for (const verb of ["Test config", "Alerts", "Refresh", "Service details", "Restart nginx"])
    await expect(page.getByRole("menuitem", { name: verb })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Alerts" })).toHaveAttribute(
    "href",
    "/proxy/alerts",
  )
  await expect(page.getByRole("menuitem", { name: "Service details" })).toHaveAttribute(
    "href",
    "/processes/services/nginx.service",
  )
})

test("the overview's sites are cards drawn as what they reach, the engine in the corner", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy")

  const sites = page.getByRole("list", { name: "Sites" })
  const cards = sites.locator("[data-slot='choice-row']")
  await expect(cards).toHaveCount(3)
  // app.example.com forwards to 127.0.0.1:3000, where node listens: the
  // card is Node's, with nginx's mark in the tile's corner.
  const app = cards.filter({ hasText: "app.example.com" })
  await expect(app.locator("img[src='/logos/nodejs.svg']")).toHaveCount(1)
  await expect(app.locator("img[src='/logos/nginx.svg']")).toHaveCount(1)
  // Who writes it, what answers there, and where its requests go, on one line.
  await expect(app).toContainText("nginx site")
  await expect(app).toContainText("node")
  await expect(app).toContainText("127.0.0.1:3000")
  // Nothing listens behind the shop's address, so no product is guessed.
  // Titled by the domain its visitors type, not by the route's file.
  const shop = cards.filter({ hasText: "shop.example.com" })
  await expect(shop).not.toContainText("just-dashboard-shop")
  await expect(shop.locator("img[src='/logos/caddy.svg']")).toHaveCount(1)
  await expect(shop.locator("img")).toHaveCount(1)
})

test("site marks prefer project icons, then known products, then the verified runtime or engine", async ({
  page,
}) => {
  await mockOverview(page)
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [
        {
          id: 1,
          sourceKind: "image",
          sourceRef: "node:22",
          liveReleaseId: 10,
          endpoint: "https://shop.example.com",
        },
        {
          id: 3,
          sourceKind: "blueprint",
          sourceRef: "grafana@11",
          liveReleaseId: 30,
          endpoint: "https://docs.example.com",
        },
      ],
    }),
  )
  await page.route("**/api/v1/deploy/1/favicon", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="8"/></svg>',
    }),
  )
  await page.route("**/api/v1/deploy/3/favicon", (route) => route.fulfill({ status: 404 }))

  const mark = (name: string) =>
    page
      .locator("[data-slot='choice-row']")
      .filter({ hasText: name })
      .locator("[data-slot='site-mark']")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/proxy/sites")
  await expect(mark("shop.example.com").locator("img[src$='/deploy/1/favicon']")).toBeVisible()
  await expect(mark("docs.example.com").locator("img[src='/logos/grafana.svg']")).toBeVisible()
  await expect(mark("legacy.example.com").locator("img[src='/logos/docker.svg']")).toBeVisible()
  for (const site of ["old-campaign", "api", "downloads", "parked"]) {
    await expect(mark(`${site}.example.com`).locator("img")).toHaveAttribute(
      "src",
      "/logos/nginx.svg",
    )
  }
  await expect(page.getByRole("main")).not.toContainText("docker-proxy")

  await page.goto("/proxy/traffic")
  const traffic = page.locator("[data-slot='traffic-sites']")
  await expect(traffic.locator("img[src$='/deploy/1/favicon']")).toBeVisible()
  await expect(traffic.locator("img[src='/logos/grafana.svg']")).toBeVisible()
})

test("a site's card says whether it answers, how it is encrypted and what it carried", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const target = (site: string, address: string, state: string, extra = {}) => ({
    site,
    kind: "http",
    directive: "proxy_pass",
    address,
    file: `/etc/nginx/sites-available/${site}`,
    line: 12,
    state,
    ...extra,
  })
  await page.route("**/api/v1/proxy/upstreams", (route) =>
    json(route, {
      checkedAt: now,
      targets: [
        target("app.example.com", "127.0.0.1:3000", "up", { ms: 2, owner: "node" }),
        target("legacy.example.com", "127.0.0.1:8080", "refused"),
      ],
    }),
  )
  const hour = (site: string, requests: number, errorRate: number) => ({
    site,
    file: `/etc/nginx/sites-available/${site}`,
    engine: "nginx",
    status: "available",
    requests,
    errorRate,
    bytes: requests * 2_000,
    complete: true,
    points: [],
  })
  await page.route("**/api/v1/proxy/traffic", (route) =>
    json(route, {
      observedAt: now,
      sites: [hour("app.example.com", 1_200, 0.002), hour("legacy.example.com", 80, 0.9)],
    }),
  )
  await page.goto("/proxy")

  // The verdict at the engine line's end is about its routes.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("1 route down")).toBeVisible()

  // No picture of the routes: the cards say it (11 Dec 2026).
  await expect(page.locator("[data-slot='route-picture']")).toHaveCount(0)
  const cards = page.getByRole("list", { name: "Sites" }).locator("[data-slot='choice-row']")
  await expect(cards).toHaveCount(3)
  // The site that is down leads.
  const legacy = cards.nth(0)
  await expect(legacy).toContainText("legacy.example.com")
  await expect(legacy.locator("[data-site-reading=state]")).toContainText("Not answering")
  await expect(legacy.locator("[data-site-reading=state]")).toContainText("upstream refused")
  // A site that sends its visitors to an application in plain HTTP says so.
  await expect(legacy.locator("[data-site-reading=tls]")).toContainText("Plain HTTP")
  await expect(legacy.locator("[data-site-reading=tls]")).toContainText("not encrypted")
  await expect(legacy.locator("[data-site-reading=hour]")).toContainText("80 req/h")
  await expect(legacy.locator("[data-site-reading=hour]")).toContainText("failed")

  const app = cards.filter({ hasText: "app.example.com" })
  await expect(app.locator("img[src='/logos/nodejs.svg']")).toHaveCount(1)
  await expect(app.locator("[data-site-reading=state]")).toContainText("Serving")
  await expect(app.locator("[data-site-reading=state]")).toContainText("answers in 2 ms")
  await expect(app.locator("[data-site-reading=tls]")).toContainText("TLS")
  await expect(app.locator("[data-site-reading=hour]")).toContainText("1.2k req/h")
  // A site opens its own page, where its requests are read.
  await app.getByRole("link", { name: "Open app.example.com" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com$/)
})

test("/proxy/sites draws no band, and its list stays put while the traffic summary lands", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let land: () => void = () => {}
  const held = new Promise<void>((resolve) => (land = resolve))
  await page.route("**/api/v1/proxy/traffic", async (route) => {
    await held
    await json(route, {
      observedAt: now,
      sites: [
        {
          site: "app.example.com",
          file: "/etc/nginx/sites-available/app.example.com",
          engine: "nginx",
          status: "available",
          requests: 1_200,
          errorRate: 0.002,
          bytes: 1_000,
          complete: true,
          points: [],
        },
      ],
    })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/proxy/sites")

  // The three bars over the list (traffic, certificates, applications) went
  // with BarReading (#722): each site's hour, certificate and upstream are
  // its row's columns, and a chip's count says how many need looking at.
  const sites = page.getByRole("region", { name: "Sites", exact: true })
  const app = sites.locator("[data-slot='choice-row']").filter({ hasText: "app.example.com" })
  await expect(app).toBeVisible()
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.locator("[data-slot=site-band]")).toHaveCount(0)
  await risen(page)
  const before = await sites.boundingBox()

  land()
  await expect(app.locator("[data-slot=site-hour]:visible")).toContainText("1.2k")
  await risen(page)
  expect((await sites.boundingBox())?.y).toBe(before?.y)
})

test("a refused upstream leaves the hostname and traffic readable on the site row", async ({
  page,
}) => {
  await mockOverview(page)
  await page.goto("/proxy/sites")
  const api = page.locator("[data-site-list] [data-slot=choice-row]", {
    has: page.getByRole("link", { name: "Open api.example.com", exact: true }),
  })
  const name = api.getByText("api.example.com", { exact: true })
  const state = api.getByText("upstream refused", { exact: true })
  const hour = api.locator("[data-slot=site-hour]:visible")
  await expect(hour).toContainText("5xx")
  for (const width of [320, 360, 390, 820, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(state).toBeVisible()
    await expect(name).toBeVisible()
    await risen(page)
    const readings = [name, state, hour]
    if (width === 1440) {
      // A long deployment file name must leave room for the address it forwards to.
      readings.push(api.getByText("http://127.0.0.1:3102", { exact: true }))
    }
    for (const reading of readings) await expectTextFits(reading)
  }
})

test.describe("Site warnings by touch", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 740 } })

  test("the refusal, error rate and renewal survive larger type and the menu stays separate", async ({
    page,
  }) => {
    await mockOverview(page)
    await page.goto("/proxy/sites")
    const open = page.getByRole("link", { name: "Open api.example.com", exact: true })
    const row = page.locator("[data-site-list] [data-slot=choice-row]").filter({ has: open })
    const actions = row.getByRole("button", { name: "More actions for api.example.com" })
    await expect(actions).toBeVisible()
    await risen(page)
    for (const size of ["100%", "200%"]) {
      await page.evaluate((value) => (document.documentElement.style.fontSize = value), size)
      const leftover = page.locator("[data-slot=site-leftovers]")
      await leftover.scrollIntoViewIfNeeded()
      await expectTextFits(leftover)
      await row.scrollIntoViewIfNeeded()
      for (const reading of [
        row.getByText("api.example.com", { exact: true }),
        row.getByText("upstream refused", { exact: true }),
        row.locator("[data-slot=site-hour]:visible"),
        row.getByText("TLS · 12 days left", { exact: true }).locator("visible=true"),
      ]) {
        await expectTextFits(reading)
      }
      await actions.tap()
      await expect(page.getByRole("menu")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(page.getByRole("menu")).toHaveCount(0)
      await expect(page).toHaveURL(/\/proxy\/sites$/)
    }
    const listMenu = page.getByRole("button", { name: "More actions for admins", exact: true })
    await listMenu.scrollIntoViewIfNeeded()
    await expect(listMenu).toBeInViewport({ ratio: 1 })
    await listMenu.tap()
    await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await open.tap()
    await expect(page).toHaveURL(/\/proxy\/sites\/[^/]+$/)
  })
})

// The band said the busiest sites and the soonest certificate at every
// width; the hour's column shows from `xl` and the expiry's from `lg`, so
// under them the line under a site's name says them, and no row grows.
for (const { width, hourColumn, expiryColumn } of [
  { width: 390, hourColumn: false, expiryColumn: false },
  { width: 1024, hourColumn: false, expiryColumn: true },
  { width: 1440, hourColumn: true, expiryColumn: true },
]) {
  test(`/proxy/sites says each site's hour and a certificate due for renewal at ${width}`, async ({
    page,
  }) => {
    await mockProxy(page, { included: true })
    await page.route("**/api/v1/proxy/traffic", (route) =>
      json(route, {
        observedAt: now,
        sites: [
          {
            site: "app.example.com",
            file: "/etc/nginx/sites-available/app.example.com",
            engine: "nginx",
            status: "available",
            requests: 1_200,
            errorRate: 0.002,
            bytes: 1_000,
            complete: true,
            points: [],
          },
        ],
      }),
    )
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/proxy/sites")

    const sites = page.getByRole("region", { name: "Sites", exact: true })
    const rows = sites.locator("[data-slot='choice-row']")
    const app = rows.filter({ hasText: "app.example.com" })
    // One hour on the row, in its column or under the name, never both.
    await expect(app.locator("[data-slot=site-hour]:visible")).toHaveCount(1)
    await expect(app.locator("[data-slot=site-hour]:visible")).toContainText("1.2k req/h")
    const description = app.locator("[data-slot=site-route]").locator("..")
    if (hourColumn) await expect(description.locator("[data-slot=site-hour]")).toBeHidden()
    else await expect(description.locator("[data-slot=site-hour]")).toBeVisible()
    // The certificate in its last month is said once too; a valid one is not
    // repeated under the name.
    const expiry = /(?:TLS · 29 days|29d) left/
    await expect(app.getByText(expiry).locator("visible=true")).toHaveCount(1)
    if (expiryColumn) await expect(description.getByText(expiry)).toBeHidden()
    else await expect(description.getByText("TLS · 29 days left", { exact: true })).toBeVisible()
    // The two take the place of a kind the tile already says ("node · nginx
    // site": its logo and engine); on a phone, where the line has room for
    // the two or for one and the route, the route gives way to both.
    const kind = description.getByText(/ (site|route)$/)
    if (hourColumn) await expect(kind).toBeVisible()
    else await expect(kind).toBeHidden()
    const route = app.locator("[data-slot=site-route]")
    if (width < 640) await expect(route).toBeHidden()
    else expect((await route.boundingBox())?.width ?? 0).toBeGreaterThan(24)
    await risen(page)
    const heights = await rows.evaluateAll((all) =>
      all.map((row) => row.getBoundingClientRect().height),
    )
    expect(new Set(heights).size).toBe(1)
  })
}

test("/proxy/sites counts the sites whose application refuses, and its chip narrows to them", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/upstreams", (route) =>
    json(route, {
      checkedAt: now,
      targets: [
        {
          site: "app.example.com",
          kind: "http",
          directive: "proxy_pass",
          address: "127.0.0.1:3000",
          file: "/etc/nginx/sites-available/app.example.com",
          line: 12,
          state: "up",
          ms: 2,
        },
        {
          site: "legacy.example.com",
          kind: "http",
          directive: "proxy_pass",
          address: "127.0.0.1:8080",
          file: "/etc/nginx/sites-available/legacy.example.com",
          line: 12,
          state: "refused",
        },
      ],
    }),
  )
  await page.goto("/proxy/sites")

  const sites = page.getByRole("region", { name: "Sites", exact: true })
  const rows = sites.locator("[data-slot='choice-row']")
  const down = page.getByRole("button", { name: /Upstream down/ })
  await expect(down).toContainText("1")
  await down.click()
  await expect(down).toHaveAttribute("aria-pressed", "true")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("legacy.example.com")
  await expect(rows.first()).toContainText("upstream refused")
})

test("the raw editor reads its file afresh on every opening", async ({ page }) => {
  await mockProxy(page, { included: true })
  // A new revision on every read, so a reopened editor showing the first one
  // is a buffer kept across the close rather than the file on disk.
  let reads = 0
  await page.route("**/api/v1/proxy/config?**", (route) => {
    reads += 1
    return json(route, { content: `# revision-${reads}\n` })
  })
  await page.goto("/proxy/sites")
  const card = page.locator("[data-slot='choice-row']").filter({ hasText: "app.example.com" })
  await expect(card).toBeVisible()
  expect(reads).toBe(0)

  // The file is a word in the row's menu now, as every verb of a site is.
  const openRaw = async () => {
    await card.getByRole("button", { name: "More actions for app.example.com" }).click()
    await page.getByRole("menuitem", { name: "Raw config" }).click()
  }
  // The React chunk can be ready while the browser is still fetching Monaco.
  // Hold that second stage open so the loading status is observable even locally.
  const loader = "**/monaco/*/vs/loader.js"
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(loader, async (route) => {
    await gate
    await route.continue()
  })
  const sheet = page.getByRole("dialog")
  const pending = sheet.getByRole("status").filter({ hasText: "Loading editor" })
  try {
    await Promise.all([page.waitForRequest(loader), openRaw()])
    await expect(pending).toBeAttached()
  } finally {
    release()
  }
  const lines = sheet.locator(".monaco-editor .view-lines")
  await expect(lines).toContainText("revision-1", { timeout: 20_000 })
  await expect(pending).toHaveCount(0)
  await lines.click()
  await page.keyboard.press("End")
  await page.keyboard.type("typed-then-closed")
  await expect(sheet.getByRole("button", { name: "Discard" })).toBeEnabled()
  await sheet.getByRole("button", { name: "Close", exact: true }).click()
  await page.getByRole("button", { name: "Close and discard" }).click()
  await expect(sheet).toHaveCount(0)

  await openRaw()
  await expect(lines).toContainText("revision-2")
  await expect(lines).not.toContainText("typed-then-closed")
  await expect(sheet.getByRole("button", { name: "Discard" })).toBeDisabled()
  expect(reads).toBe(2)
})

test("the ports page filters what it lists and names a database on a public address", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/ports")

  // Ports is a list of socket cards now, not a table.
  const sockets = page.locator("[data-slot='choice-list'][aria-label$='sockets']")
  await expect(sockets.getByText("PostgreSQL · Every interface")).toBeVisible()
  await page.getByRole("button", { name: /^This server/ }).click()
  await expect(sockets.getByText("node server.js")).toBeVisible()
  await expect(sockets.getByText("nginx: master process")).toHaveCount(0)
  await page.getByPlaceholder("Port, process, user or address").fill("5432")
  // A search inside a filter that excludes the row finds nothing, honestly.
  await expect(page.getByText("No sockets match")).toBeVisible()
})

test("a stream cannot be created as though nginx were reading it", async ({ page }) => {
  await mockProxy(page, { included: false })
  await page.goto("/proxy/streams")

  // The banner is unchanged — it was already honest.
  await expect(page.getByText("nginx is not reading these yet")).toBeVisible()

  // The button no longer claims to create a working forward.
  await expect(page.getByRole("button", { name: "New stream" })).toHaveCount(0)
  await page.getByRole("button", { name: "Prepare a stream" }).click()

  // And the form repeats it at the point of commit, with the fix to hand.
  await expect(page.getByText("This will not forward anything yet")).toBeVisible()
  await expect(page.getByRole("dialog").getByText(/include/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Save for later" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Save and reload" })).toHaveCount(0)
})

test("once nginx is reading them, the stream form promises a live forward again", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/streams")

  await expect(page.getByText("nginx is not reading these yet")).toHaveCount(0)
  await page.getByRole("button", { name: "New stream" }).click()

  await expect(page.getByText("This will not forward anything yet")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Save and reload" })).toBeVisible()
})

test("the certificates page offers to turn the renewal timer on", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/certificates?tab=renewal")

  await expect(page.getByText("Nothing is scheduled to renew these")).toBeVisible()
  await expect(page.getByRole("region", { name: "Renewal schedule" })).toContainText(
    "Last recorded run failed",
  )
  await expect(page.getByRole("button", { name: "Turn it on" })).toBeVisible()
  await choosePageView(page, "Certificates")
  // The installed list says which site uses a certificate, and draws each
  // as who signed it: R11 is one of Let's Encrypt's intermediates.
  const installed = page
    .getByRole("list", { name: "Installed certificates" })
    .locator("[data-slot='choice-row']")
  const row = installed.filter({ hasText: "old.example.com" })
  await expect(row.getByText("Unused", { exact: true })).toBeVisible()
  await expect(row.locator("img[src='/logos/lets-encrypt.svg']")).toHaveCount(1)
  // And the expired one is first, saying so.
  await expect(installed.first()).toContainText("old.example.com")
  await expect(row.getByText("Expired", { exact: true })).toBeVisible()
})

test("a stream is drawn as the service its port is", async ({ page }) => {
  await mockProxy(page, { included: true })
  // Registered after the catch-all: Playwright tries the newest route first.
  await page.route("**/api/v1/proxy/streams/", (route) =>
    json(route, {
      included: true,
      module: { state: "loaded", usable: true },
      snippet,
      dir: "/etc/nginx/streams",
      streams: [
        {
          name: "postgres-replica",
          listen: 5432,
          protocol: "tcp",
          upstream: "10.0.0.5:5432",
          proxyProtocol: false,
          allowFrom: [],
          open: true,
          managed: true,
          unsupported: [],
        },
        {
          name: "bastion",
          listen: 2222,
          protocol: "tcp",
          upstream: "10.0.0.9:22",
          proxyProtocol: false,
          allowFrom: ["10.0.0.0/8"],
          open: false,
          managed: true,
          unsupported: [],
        },
      ],
    }),
  )
  await page.goto("/proxy/streams")

  const cards = page.locator("[data-slot='choice-row']")
  await expect(cards).toHaveCount(2)
  // A database port open to anyone comes first, as Postgres.
  await expect(cards.first()).toContainText("postgres-replica")
  await expect(cards.first().locator("img[src='/logos/postgresql.svg']")).toHaveCount(1)
  await expect(cards.first().getByText("PostgreSQL to anyone")).toBeVisible()
  // A port nothing names keeps a glyph, not a guessed logo.
  await expect(cards.last().locator("img")).toHaveCount(0)
  await expect(cards.last().getByText("10.0.0.0/8")).toBeVisible()
})

for (const width of [390, 1280, 1720]) {
  test(`every proxy page has readable content and contained controls at ${width}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width, height: 1000 })
    await mockShowcase(page)
    const failures: string[] = []
    page.on("pageerror", (error) => failures.push(error.message))
    for (const path of PROXY_PAGES) {
      await page.goto(path)
      // Sites opens on its identity line rather than tiles.
      await expect(
        page.locator("[data-slot='stat-grid'], [data-slot='host-identity']").first(),
      ).toBeVisible()
      await page.waitForLoadState("networkidle")
      const overflow = await page
        .locator("[data-slot='page']")
        .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
      expect(overflow, `${path} overflows at ${width}`).toBe(false)
      const unnamed = await page
        .locator("[data-slot='page'] button")
        .evaluateAll((buttons) =>
          buttons
            .filter(
              (button) =>
                (button as HTMLElement).offsetWidth > 0 &&
                !button.textContent?.trim() &&
                !button.getAttribute("aria-label") &&
                !button.getAttribute("aria-labelledby"),
            )
            .map((button) => button.outerHTML),
        )
      expect(unnamed).toEqual([])
      if (path === "/proxy/streams" && width >= 1280) {
        const cards = page
          .getByRole("list", { name: "Streams" })
          .locator("[data-slot='choice-row']")
        // One line per stream since 0.8.7: the second under the first, as tall.
        const first = await cards.nth(0).boundingBox()
        const second = await cards.nth(1).boundingBox()
        expect(second!.y).toBeGreaterThan(first!.y + first!.height - 1)
        expect(Math.abs(first!.height - second!.height)).toBeLessThan(1)
      }
      await page.screenshot({
        path: testInfo.outputPath(`${path.split("?")[0].replaceAll("/", "-")}-${width}.png`),
        fullPage: true,
      })
    }
    expect(failures).toEqual([])
  })
}

test("certificate cards filter, reveal complete details and link to their owning site", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/certificates")
  await page.getByPlaceholder("Name, a host it covers, or issuer").fill("app.example.com")
  const list = page.getByRole("list", { name: "Installed certificates" })
  await expect(list.locator("[data-slot='choice-row']")).toHaveCount(1)
  // A certificate is a page of its own, as a site is.
  await list.getByRole("link", { name: "Open app.example.com" }).click()
  await expect(page).toHaveURL(/\/proxy\/certificates\/app\.example\.com$/)
  const detail = page.locator("[data-slot='page']")
  await expect(detail.getByText(certs[0].path)).toBeVisible()
  // A site is a page of its own now, which a reader without the form can open too.
  await expect(
    detail.getByRole("link", { name: "app.example.com", exact: true }).first(),
  ).toHaveAttribute("href", "/proxy/sites/app.example.com")
  await page.getByRole("button", { name: "More actions for app.example.com" }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "Copy path" })).toBeVisible()
  await menu.getByRole("menuitem", { name: "TLS report for app.example.com" }).click()
  await expect(page).toHaveURL(/\/proxy\/tls\?domain=app\.example\.com$/)
})

test("a watched service retains its port when opening the live report", async ({ page }) => {
  await mockShowcase(page)
  await page.goto("/proxy/certificates?tab=watched")
  const watched = page.getByRole("list", { name: "Watched domains" })
  await expect(watched.getByRole("link", { name: "Inspect mail.example.com" })).toHaveAttribute(
    "href",
    "/proxy/tls?domain=mail.example.com%3A993",
  )
})

test("site routing choices keep each kind's fields and the save guard", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites")
  await page.getByRole("button", { name: "New site", exact: true }).click()
  const flow = page.locator('[data-register="flow"]')
  await flow.getByRole("button", { name: "Continue" }).click()
  await expect(flow.getByLabel("Send it to")).toBeVisible()
  await flow.getByRole("button", { name: "Back", exact: true }).click()
  await flow.getByRole("radio", { name: "Files", exact: true }).click()
  await flow.getByRole("button", { name: "Continue" }).click()
  await expect(flow.getByLabel("Directory", { exact: true })).toBeVisible()
  await expect(flow.getByLabel("Send it to")).toHaveCount(0)
  await flow.getByRole("button", { name: "Back", exact: true }).click()
  await flow.getByRole("radio", { name: "A redirect", exact: true }).click()
  await flow.getByRole("button", { name: "Continue" }).click()
  await expect(flow.getByLabel("Redirect to", { exact: true })).toBeVisible()
  await expect(flow.getByRole("button", { name: "Review" })).toBeDisabled()
  await expect(flow.getByRole("button", { name: "Save and reload" })).toHaveCount(0)
})

test("read-only users can inspect certificates without proxy mutation controls or network scans", async ({
  page,
}) => {
  await mockShowcase(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/sites")
  await expect(page.getByRole("button", { name: "New site", exact: true })).toHaveCount(0)
  await page.goto("/proxy/certificates")
  await expect(page.getByRole("button", { name: "Issue certificate", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "Actions for app.example.com", exact: true }).click()
  await expect(page.getByRole("menu").getByRole("menuitem", { name: /TLS report/ })).toHaveCount(0)
  await page.goto("/proxy/tls")
  await expect(page.getByRole("button", { name: "Scan", exact: true })).toBeDisabled()
  await expect(page.getByText("Scanning needs an administrator")).toBeVisible()
})

test("unreadable certificates keep their error in the detail surface without overflowing a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  const message =
    "Could not read /etc/letsencrypt/live/an-extremely-long-hostname.example.com/fullchain.pem: permission denied"
  await page.route("**/api/v1/certificates/", (route) =>
    json(route, [
      {
        ...certs[0],
        domains: [],
        issuer: "",
        // A file that could not be read has no dates, and the server leaves them out.
        notBefore: undefined,
        notAfter: undefined,
        daysLeft: 0,
        expired: false,
        expiring: false,
        error: message,
      },
    ]),
  )
  await page.goto("/proxy/certificates")
  const inventory = page.getByRole("list", { name: "Installed certificates" })
  await expect(inventory.getByText("unreadable")).toBeVisible()
  await expect(inventory.getByRole("meter")).toHaveCount(0)
  expect(
    await page
      .locator("[data-slot='page']")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true)
  await inventory.getByRole("link", { name: "Open app.example.com" }).click()
  const detail = page.locator("[data-slot='page']")
  await expect(detail.getByText(message)).toBeVisible()
  for (const label of ["Issued", "Expires", "Self-signed"]) {
    await expect(detail.locator(`dt:has-text("${label}") + dd`)).toHaveText("—")
  }
  expect(await detail.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
})

test("proxy editors and lower sections remain usable on a phone", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockShowcase(page)
  for (const [path, action] of [
    ["/proxy/sites", "New site"],
    ["/proxy/streams", "New stream"],
    ["/proxy/certificates", "Issue certificate"],
  ]) {
    await page.goto(path)
    await page.getByRole("button", { name: action, exact: true }).click()
    const sheet =
      action === "New site" ? page.locator('[data-register="flow"]') : page.getByRole("dialog")
    await expect(sheet).toBeInViewport({ ratio: action === "New site" ? 0.1 : 1 })
    expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    )
    await page.screenshot({
      path: testInfo.outputPath(`${action.replaceAll(" ", "-")}-390.png`),
      animations: "disabled",
    })
    await page.keyboard.press("Escape")
  }
  for (const path of ["/proxy/sites", "/proxy/certificates", "/proxy/tls?domain=app.example.com"]) {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    await page.locator("[data-slot='page']").locator("p").last().scrollIntoViewIfNeeded()
    await page.screenshot({
      path: testInfo.outputPath(`${path.split("?")[0].replaceAll("/", "-")}-bottom-390.png`),
    })
  }
})

/*
 * A site's own page, the engine's log and certbot's renewals: each proxy page
 * that has a log reads it where it is, through the lens of what wrote it,
 * rather than sending the reader to the host Logs page with a path.
 */

const minuteAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const ACCESS_LOG = "/var/log/nginx/app.example.com.access.log"
const ERROR_LOG = "/var/log/nginx/app.example.com.error.log"

/** app.example.com as its file reads back: the form's, logging where the form puts it. */
const siteRead = {
  spec: {
    name: "app.example.com",
    domains: ["app.example.com"],
    kind: "proxy",
    upstream: "http://127.0.0.1:3000",
    tls: true,
    certPath: "/etc/letsencrypt/live/app.example.com/fullchain.pem",
    keyPath: "/etc/letsencrypt/live/app.example.com/privkey.pem",
    forceHttps: true,
    hsts: true,
    http2: true,
    webSockets: true,
    gzip: true,
    blockExploits: true,
    securityHeaders: true,
    allowFrom: [],
    denyFrom: [],
    accessLog: true,
    accessLogPath: ACCESS_LOG,
    errorLogPath: ERROR_LOG,
    locations: [],
  },
  managed: true,
  content: "# Managed by Just Dashboard.\n",
  warnings: [],
}

/** Its last hour as nginx's combined format records it: no host, and no duration. */
const siteEntries = [
  {
    seq: 42,
    time: minuteAgo(1),
    method: "POST",
    path: "/cart",
    status: 502,
    size: 157,
    remoteIp: "203.0.113.9",
    proto: "HTTP/1.1",
    userAgent: "Mozilla/5.0 Chrome/140.0",
  },
  {
    seq: 41,
    time: minuteAgo(2),
    method: "GET",
    path: "/",
    status: 200,
    size: 612,
    remoteIp: "203.0.113.9",
    proto: "HTTP/1.1",
    userAgent: "Mozilla/5.0 Chrome/140.0",
  },
  {
    seq: 40,
    time: minuteAgo(3),
    method: "GET",
    path: "/.env",
    status: 404,
    size: 0,
    remoteIp: "198.51.100.7",
    proto: "HTTP/1.1",
    userAgent: "zgrab/0.x",
  },
]

const siteRequests = {
  status: "available",
  driver: "nginx",
  format: "nginx-combined",
  latency: false,
  complete: true,
  observedAt: now,
  entries: siteEntries,
  coverage: {
    exists: true,
    from: minuteAgo(3),
    to: minuteAgo(1),
    held: 3,
    complete: true,
    cursor: 42,
    refreshedAt: now,
  },
  summary: {
    total: 3,
    scanned: 3,
    classes: { "2xx": 1, "4xx": 1, "5xx": 1 },
    errorRate: 1 / 3,
    clientErrorRate: 1 / 3,
    bytes: 769,
    perMinute: 0.05,
    pages: 1,
    methods: [
      { value: "GET", count: 2, errors: 0 },
      { value: "POST", count: 1, errors: 1 },
    ],
    statuses: [
      { value: "200", count: 1, errors: 0 },
      { value: "404", count: 1, errors: 0 },
      { value: "502", count: 1, errors: 1 },
    ],
    paths: [
      { value: "/cart", count: 1, errors: 1 },
      { value: "/", count: 1, errors: 0 },
    ],
    hosts: [],
    clients: [
      { value: "203.0.113.9", count: 2, errors: 1 },
      { value: "198.51.100.7", count: 1, errors: 0, refused: 1, probes: 1 },
    ],
    agents: [{ value: "Chrome", count: 2, errors: 1 }],
    referers: [],
    probes: [{ value: "/.env", count: 1, errors: 0, refused: 1, probes: 1 }],
    scanners: [],
    buckets: Array.from({ length: 30 }, (_, i) => ({
      start: minuteAgo(30 - i),
      total: 4 + ((i * 7) % 9),
      counts: { "2xx": 3 + ((i * 7) % 9), "4xx": i % 5 === 0 ? 1 : 0, "5xx": i === 29 ? 1 : 0 },
    })),
    bucketSeconds: 60,
    truncated: false,
  },
}

/** What nginx wrote about the 502, read through the nginx-error lens. */
const refused = {
  text: '2026/09/27 10:00:01 [error] 812#812: *41 connect() failed (111: Connection refused) while connecting to upstream, client: 203.0.113.9, server: app.example.com, request: "POST /cart HTTP/1.1", upstream: "http://127.0.0.1:3000/cart", host: "app.example.com"',
  timestamp: minuteAgo(1),
  level: "error",
  event: "upstream_refused",
  attrs: {
    client: "203.0.113.9",
    host: "app.example.com",
    method: "POST",
    path: "/cart",
    upstream: "http://127.0.0.1:3000/cart",
    conn: "41",
    pid: "812",
  },
}
const handshake = {
  text: "2026/09/27 09:12:44 [warn] 812#812: *17 SSL_do_handshake() failed (SSL: error:0A00006C:SSL routines::bad key share) while SSL handshaking, client: 198.51.100.7, server: 0.0.0.0:443",
  timestamp: minuteAgo(50),
  level: "warn",
  event: "ssl_error",
  attrs: { client: "198.51.100.7", conn: "17", pid: "812" },
}

type LogMocks = {
  sockets: URLSearchParams[]
  searches: URLSearchParams[]
  requests: URLSearchParams[]
}

/** A window of site requests as the server answers it: narrowed by the families asked for. */
function requestWindow(window: typeof siteRequests, params: URLSearchParams) {
  const classes = params.get("classes")?.split(",") ?? []
  const entries = classes.length
    ? window.entries.filter((entry) => classes.includes(`${Math.floor(entry.status / 100)}xx`))
    : window.entries
  return { ...window, entries }
}

/**
 * The proxy's logs behind the log routes: the error log's failures for a
 * search, a reading's counts, and a line per live socket naming the source it
 * was opened on. Every socket and search is kept, so a test can say which
 * question a page asked.
 */
async function mockLogs(page: Page): Promise<LogMocks> {
  const recorded: LogMocks = { sockets: [], searches: [], requests: [] }
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) => json(route, siteRead))
  await page.route("**/api/v1/proxy/sites/app.example.com/requests*", (route) => {
    const params = new URL(route.request().url()).searchParams
    recorded.requests.push(params)
    return json(route, requestWindow(siteRequests, params))
  })
  await page.route("**/api/v1/logs/**", (route) => {
    const url = new URL(route.request().url())
    const params = url.searchParams
    if (url.pathname.endsWith("/logs/source")) return json(route, {})
    if (url.pathname.endsWith("/logs/retention")) return json(route, {})
    if (!url.pathname.endsWith("/logs/search")) return json(route, {})
    recorded.searches.push(params)
    const result = (lines: object[], extra: object = {}) =>
      json(route, {
        lines,
        scanned: 240,
        matched: lines.length,
        truncated: false,
        complete: true,
        files: [],
        histogram: [],
        tookMillis: 3,
        ...extra,
      })
    if (params.get("histogramBy")) {
      // A reading's count: three refusals in the hour.
      return result([], {
        matched: 3,
        facets: {
          event: {
            values: [{ value: "upstream_refused", count: 3, errors: 3 }],
            distinct: 1,
            other: 0,
            missing: 0,
          },
        },
        histogram: [0, 1, 2].map((i) => ({
          start: minuteAgo(40 - i * 10),
          total: 1,
          counts: { upstream_refused: 1 },
        })),
      })
    }
    // The Errors view's day: its counts by kind, and its lines when no kind
    // is chosen — a chosen kind is a search of its own.
    if (params.get("facets") === "event") {
      return result(params.get("limit") === "1" ? [] : [handshake, refused], {
        matched: 2,
        facets: {
          event: {
            values: [
              { value: "upstream_refused", count: 1, errors: 1 },
              { value: "ssl_error", count: 1, errors: 0 },
            ],
            distinct: 2,
            other: 0,
            missing: 0,
          },
        },
      })
    }
    if (params.get("order") === "asc" && params.get("limit") === "20") return result([refused])
    return result([refused])
  })
  await page.routeWebSocket("**/api/v1/logs/stream**", (socket) => {
    const params = new URL(socket.url()).searchParams
    recorded.sockets.push(params)
    socket.send(
      JSON.stringify({
        type: "logs",
        data: [{ text: `a line from ${params.get("source")}`, level: "info" }],
        ts: Date.now(),
      }),
    )
  })
  return recorded
}

test("the request heading leaves the entire first row clickable", async ({ page }) => {
  // The top of this log lands between pixels. The sticky heading and the
  // next request used to leave only 23 of the first row's 24 pixels.
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockProxy(page, { included: true })
  await mockLogs(page)
  await page.goto("/proxy/sites/app.example.com?tab=logs")
  const rows = page.locator("[data-inspect-row]")
  await expect(rows.first()).toContainText("/cart")
  await rows.first().scrollIntoViewIfNeeded()
  await expectPressBox(rows.first(), 24)
  await expectPressBox(rows.nth(1), 24)
})

test("/proxy/sites/app.example.com reads the site's requests, and what nginx said about a failed one", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  await page.goto("/proxy/sites/app.example.com")

  // What the site is, beside the way back and its verbs.
  await expect(page.getByRole("main").getByRole("link", { name: "Sites" })).toHaveAttribute(
    "href",
    "/proxy/sites",
  )
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("reverse proxy")).toBeVisible()
  await expect(identity.locator("img[src='/logos/nodejs.svg']")).toHaveCount(1)
  await expect(identity.locator("img[src='/logos/nginx.svg']")).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible()
  // The four figures that stood over the logs are gone: the failed request
  // is the line's verdict, the hour's rate the route's first node.
  await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
  await expect(identity.getByText("1 failed in the last hour")).toBeVisible()
  // The way a request reaches it: who asked, the name, the engine and what
  // answers behind it.
  const route = page.getByRole("region", { name: "How a request reaches the site" })
  await expect(route.getByText("Visitors", { exact: true })).toBeVisible()
  await expect(route.getByText("3 requests in the last hour")).toBeVisible()
  await expect(route.getByText("1 probe refused")).toBeVisible()
  await expect(route.getByText("app.example.com", { exact: true })).toBeVisible()
  await expect(route.getByText("29 days left")).toBeVisible()
  await expect(route.getByText("HTTPS only")).toBeVisible()
  await expect(route).toContainText("127.0.0.1:3000")
  await expect(route.locator("img[src='/logos/nginx.svg']")).toHaveCount(1)

  // Its Logs view opens on its requests, from its own record, in the pane a
  // deployment's logs are read in.
  await choosePageView(page, "Logs")
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=logs$/)
  const views = page.getByRole("navigation", { name: "Log view" })
  await expect(views.getByRole("button", { name: "Requests" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(views.getByRole("button", { name: "Insights" })).toBeVisible()
  await expect(views.getByRole("button", { name: "Log files" })).toBeVisible()
  await expect(page.getByText("/cart", { exact: true })).toBeVisible()
  await expect(page.getByText("/.env", { exact: true })).toBeVisible()
  // The request record exports its own rows; the log's export beside it
  // would be a second Export about other lines.
  await expect(page.getByText("Export", { exact: true })).toHaveCount(1)
  // nginx's combined line has no duration, and the page does not draw one.
  await expect(page.getByText("Took", { exact: true })).toHaveCount(0)

  // A 502 opened says why, from the site's error log, in the second around it.
  const rows = page.locator("[data-inspect-row]")
  await rows.first().scrollIntoViewIfNeeded()
  await risen(page)
  const next = await rows.nth(1).boundingBox()
  await page.getByText("/cart", { exact: true }).click()
  const said = page.getByRole("region", { name: "Proxy said" })
  await expect(said.getByText("upstream refused")).toBeVisible()
  await expect(said.getByText(/Connection refused/)).toBeVisible()
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true")
  expect((await rows.nth(1).boundingBox())!.y).toBe(next!.y)
  const around = logs.searches.find((q) => q.get("order") === "asc")!
  expect(around.get("source")).toBe(`file:${ERROR_LOG}`)
  expect(around.get("lens")).toBe("nginx-error")
  const t = Date.parse(siteEntries[0].time)
  expect(Date.parse(around.get("since")!)).toBe(t - 1000)
  expect(Date.parse(around.get("until")!)).toBe(t + 1000)

  // Nothing on the page sends the reader to the host Logs page.
  await expect(page.locator("a[href^='/logs']")).toHaveCount(0)

  // The error log opens in place, among the log files, on the minute around it.
  await said.getByRole("button", { name: "Open in the error log" }).click()
  await expect(views.getByRole("button", { name: "Log files" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByRole("combobox", { name: "Site log" })).toHaveText(/Error log/)
  await expect(page.getByText(/^Around a failed request/)).toBeVisible()
  await expect
    .poll(() =>
      logs.searches.some(
        (q) =>
          q.get("source") === `file:${ERROR_LOG}` &&
          Date.parse(q.get("since") ?? "") === t - 60_000 &&
          Date.parse(q.get("until") ?? "") === t + 60_000,
      ),
    )
    .toBe(true)
  await views.getByRole("button", { name: "Requests" }).click()
  await expect(page.getByText(/^Around a failed request/)).toHaveCount(0)
  await expect(said.getByRole("button", { name: "Open in the error log" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(rows.first()).toBeFocused()

  // The verdict narrows the rows to the failed ones, by asking the site's
  // record for them, as the 5xx figure it replaced did.
  const failed = identity.getByRole("button", {
    name: /^1 failed in the last hour.*Show the requests that failed$/,
  })
  await expect(failed).toHaveAttribute("aria-pressed", "false")
  await failed.press("Enter")
  await expect(
    page.getByRole("button", { name: /^5xx/ }).and(page.locator("[aria-pressed='true']")),
  ).toBeVisible()
  await expect.poll(() => logs.requests.some((q) => q.get("classes") === "5xx")).toBe(true)
  await expect(page.getByText("/cart", { exact: true })).toBeVisible()
  await expect(page.getByText("/.env", { exact: true })).toHaveCount(0)
  const clear = identity.getByRole("button", {
    name: /^1 failed in the last hour.*Show every request again$/,
  })
  await expect(clear).toBeVisible()
  await expect(clear).toHaveAttribute("aria-pressed", "true")
  await clear.press("Space")
  await expect(failed).toHaveAttribute("aria-pressed", "false")
  await expect(page.getByText("/.env", { exact: true })).toBeVisible()
})

test("/proxy/sites/app.example.com reads its error log by what failed", async ({ page }) => {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  await page.goto("/proxy/sites/app.example.com?tab=logs")

  const views = page.getByRole("navigation", { name: "Log view" })
  await views.getByRole("button", { name: "Errors" }).click()
  const search = logs.searches.find((q) => q.get("limit") === "1000")!
  expect(search.get("source")).toBe(`file:${ERROR_LOG}`)
  expect(search.get("levels")).toBe("critical,error,warn")
  // A chip per kind the lens names, with its count over the whole day.
  await expect(page.getByRole("button", { name: /^TLS/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Rate limited/ })).toHaveCount(0)
  await expect(page.getByText(/SSL_do_handshake/)).toBeVisible()
  // A chip is a question of its own, so what it shows is every line of its
  // kind in the day rather than those among the newest thousand of all.
  await page.getByRole("button", { name: /^Upstream/ }).click()
  await expect(page.getByText(/SSL_do_handshake/)).toHaveCount(0)
  await expect(page.getByText(/Connection refused/)).toBeVisible()
  const upstream = logs.searches.find(
    (q) => q.getAll("f").includes("event:upstream_refused") && !q.get("histogramBy"),
  )!
  expect(upstream.get("limit")).toBe("1000")
  expect(upstream.get("levels")).toBe("critical,error,warn")
  // The counts still come from the day: the other kinds keep their chips.
  await expect(page.getByRole("button", { name: /^TLS/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^All/ })).toContainText("2")

  // The day is read again when asked, not on a timer: a poll swapped the
  // lines out from under the one being read, and rescanned a shared log.
  const asked = logs.searches.filter((q) => q.get("limit") === "1000").length
  await page.getByRole("button", { name: "Read the errors again" }).click()
  await expect
    .poll(() => logs.searches.filter((q) => q.get("limit") === "1000").length)
    .toBeGreaterThan(asked)

  // The log files read the error log live through its lens, once it is the
  // log picked.
  await views.getByRole("button", { name: "Log files" }).click()
  await page.getByRole("combobox", { name: "Site log" }).click()
  await page.getByRole("option", { name: /^Error log/ }).click()
  await expect(page.getByText(`a line from file:${ERROR_LOG}`)).toBeVisible()
  expect(logs.sockets.at(-1)!.get("lens")).toBe("nginx-error")
  await expect(page.locator("a[href^='/logs']")).toHaveCount(0)
})

test("a site's Logs verb opens its page rather than the host Logs page", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockLogs(page)
  await page.goto("/proxy/sites")

  const card = page.locator("[data-slot='choice-row']").filter({ hasText: "app.example.com" })
  await card.getByRole("button", { name: "More actions for app.example.com" }).click()
  await expect(page.getByRole("menuitem", { name: "Access log" })).toHaveCount(0)
  await page.getByRole("menuitem", { name: "Logs" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=logs$/)
  await expect(page.getByRole("navigation", { name: "Log view" })).toBeVisible()
})

test("/proxy reads the engine's own log files in its Logs pane", async ({ page }) => {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  await page.goto("/proxy")

  // The engine's files are the Logs pane's third view, after every site's
  // requests and errors.
  await expect(page.getByRole("heading", { name: "Logs" })).toBeVisible()
  await page.getByRole("tab", { name: "Log files" }).click()
  await expect(page.getByText("a line from file:/var/log/nginx/error.log")).toBeVisible()
  expect(logs.sockets[0].get("lens")).toBe("nginx-error")
  // nginx's two files and its unit are one picker.
  await page.getByRole("combobox", { name: "Engine log" }).click()
  await expect(page.getByRole("option", { name: "access.log" })).toBeVisible()
  await expect(page.getByRole("option", { name: "nginx.service" })).toBeVisible()
  await page.keyboard.press("Escape")
  // Service details is still the unit's own page.
  await page.getByRole("button", { name: "More nginx actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Service details" })).toBeVisible()
})

test("renewal history leaves room for matches on a phone in both orientations", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockLogs(page)
  await page.route("**/api/v1/logs/search**", (route) =>
    json(route, {
      lines: [{ text: "Renewed certificate", timestamp: minuteAgo(10), level: "info" }],
      matched: 1,
      scanned: 1,
      truncated: false,
      complete: true,
      files: [],
      histogram: [{ start: minuteAgo(10), total: 1, counts: { info: 1 } }],
      bucketSeconds: 60,
      tookMillis: 3,
    }),
  )
  await page.goto("/proxy/certificates?tab=renewal")
  await page.getByLabel("Log mode").getByText("History", { exact: true }).click()
  const lines = page.getByRole("group", { name: "Log lines" })
  const timeline = page.getByRole("button", { name: "Timeline", exact: true })
  for (const [width, height] of [
    [390, 844],
    [320, 700],
    [844, 390],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(lines.getByText("Renewed certificate")).toBeVisible()
    await expect.poll(() => lines.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(44)
    await timeline.click()
    await expect(page.getByText("Matches over time", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(timeline).toBeFocused()
  }
})

test("/proxy/certificates reads every renewal certbot ran", async ({ page }) => {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  await page.goto("/proxy/certificates?tab=renewal")

  await expect(page.getByRole("heading", { name: "Renewal diagnostics" })).toBeVisible()
  await expect(
    page.getByText("a line from file:/var/log/letsencrypt/letsencrypt.log"),
  ).toBeVisible()
  expect(logs.sockets[0].get("lens")).toBe("certbot")
  // certbot's own quick views, and the job consoles' history beside them.
  await expect(page.getByRole("button", { name: /^Failures/ })).toBeVisible()
  await page.getByRole("combobox", { name: "Renewal log" }).click()
  await expect(page.getByRole("option", { name: "certbot.service" })).toBeVisible()
})

test("/proxy/sites/app.example.com's verdict narrows its requests, and lets go when pressed again", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  await page.goto("/proxy/sites/app.example.com")

  const identity = page.locator("[data-slot='host-identity']")
  const views = page.getByRole("navigation", { name: "Log view" })
  // From the Overview, the verdict opens Logs on the requests it counts.
  await identity.getByRole("button", { name: "Show the requests that failed" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com\?tab=logs$/)
  await expect.poll(() => logs.requests.some((q) => q.get("classes") === "5xx")).toBe(true)
  await identity.getByRole("button", { name: "Show every request again" }).click()
  await expect(page.getByText("/.env", { exact: true })).toBeVisible()

  // The day's failures are the Errors tab's count, which the view's All chip
  // agrees with.
  await expect(views.getByRole("button", { name: "Errors" })).toContainText("2")
  await views.getByRole("button", { name: "Errors" }).click()
  await expect(page.getByRole("button", { name: /^All/ })).toContainText("2")

  // From any view of its logs, the verdict brings Requests back narrowed to what it counts.
  await identity.getByRole("button", { name: "Show the requests that failed" }).click()
  await expect(views.getByRole("button", { name: "Requests" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect.poll(() => logs.requests.some((q) => q.get("classes") === "5xx")).toBe(true)
  await expect(page.getByText("/.env", { exact: true })).toHaveCount(0)
  await identity.getByRole("button", { name: "Show every request again" }).click()
  await expect(page.getByText("/.env", { exact: true })).toBeVisible()
})

for (const width of [390, 1280, 1720]) {
  test(`/proxy/sites/app.example.com is contained at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockProxy(page, { included: true })
    await mockLogs(page)
    await page.goto("/proxy/sites/app.example.com")
    await expect(page.getByRole("region", { name: "How a request reaches the site" })).toBeVisible()
    await page.waitForLoadState("networkidle")
    const overflow = await page
      .locator("[data-slot='page']")
      .evaluate((element) => element.scrollWidth > element.clientWidth + 1)
    expect(overflow, `the site page overflows at ${width}`).toBe(false)
  })
}

test("/proxy/sites/app.example.com says who balances its requests and what nginx logged of each server", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockLogs(page)
  const path = "/etc/nginx/sites-available/app.example.com"
  await page.route("**/api/v1/proxy/upstreams", (route) =>
    json(route, {
      checkedAt: new Date().toISOString(),
      targets: [],
      evidence: {
        since: new Date(Date.now() - 3_600_000).toISOString(),
        logs: ["/var/log/nginx/error.log"],
        complete: true,
      },
      pools: [
        {
          name: "jd_app_example_com_pool",
          kind: "http",
          sites: ["app.example.com"],
          files: [path],
          method: "least_conn",
          balancing: "native",
          verdict: "degraded",
          noLive: 2,
          members: [
            { address: "10.0.0.1:3000", weight: 3, state: "up", ms: 2 },
            {
              address: "10.0.0.2:3000",
              maxFails: 1,
              failTimeout: "30s",
              state: "refused",
              failures: { refused: 4, disabled: 1 },
            },
            { address: "10.0.0.3:3000", backup: true, state: "up", ms: 1 },
          ],
        },
        {
          kind: "http",
          sites: ["other.example.com"],
          files: ["/etc/nginx/sites-available/other"],
          balancing: "single",
          verdict: "serving",
          members: [{ address: "127.0.0.1:9000", state: "up" }],
        },
      ],
    }),
  )
  await page.goto("/proxy/sites/app.example.com")

  const panel = page.getByRole("region", { name: "Balancing · jd_app_example_com_pool" })
  await expect(panel).toBeVisible()
  await expect(panel.getByText("Degraded")).toBeVisible()
  await expect(
    panel.getByText(
      "nginx sends requests to the server with the fewest active connections across 2 servers, and sets one aside after it fails. Its backup takes over only when every primary has failed.",
    ),
  ).toBeVisible()
  await expect(panel.getByText("nginx had nowhere to send 2 requests")).toBeVisible()
  const refused = panel.getByRole("row", { name: /10\.0\.0\.2:3000/ })
  await expect(refused).toContainText("primary, set aside after 1 failure for 30s")
  await expect(refused).toContainText("refused")
  await expect(refused).toContainText("refused 4×, set aside 1×")
  await expect(panel.getByRole("row", { name: /10\.0\.0\.3:3000/ })).toContainText("backup")
  // The route's far end is the pool's servers, each with the check's reading.
  const route = page.getByRole("region", { name: "How a request reaches the site" })
  // Each server's line names the pool it stands in.
  await expect(route.getByText("Pool · jd_app_example_com_pool").first()).toBeVisible()
  await expect(route).toContainText("10.0.0.2:3000")
  await expect(route).toContainText("refused 4×, set aside 1×")
  // Another site's single endpoint is not this site's.
  await expect(page.getByText("127.0.0.1:9000")).toHaveCount(0)
})

test("/proxy/sites/app.example.com reads its controls and measures what each one does", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockLogs(page)
  const controls = [
    {
      id: "rate-limit",
      title: "Request limit",
      configured: true,
      setting: "10r/s, burst 20, no delay",
      support: "built-in",
    },
    { id: "conn-limit", title: "Connection limit", configured: false, support: "built-in" },
    {
      id: "proxy-cache",
      title: "Response cache",
      configured: true,
      setting: "zone jd_app_cache",
      support: "built-in",
    },
    {
      id: "static-cache",
      title: "Browser caching of assets",
      configured: false,
      support: "built-in",
    },
    { id: "http2", title: "HTTP/2", configured: true, setting: "http2 on", support: "module" },
    {
      id: "http3",
      title: "HTTP/3",
      configured: true,
      setting: "listen 443 quic",
      support: "missing",
    },
  ]
  const policy = {
    site: "app.example.com",
    file: "/etc/nginx/sites-available/app.example.com",
    engine: "nginx/1.26.3",
    controls,
  }
  await page.route("**/api/v1/proxy/sites/app.example.com/policy", (route) => json(route, policy))
  const measured: unknown[] = []
  await page.route("**/api/v1/proxy/sites/app.example.com/controls/verify", (route) => {
    measured.push(route.request().postDataJSON())
    return json(route, {
      site: "app.example.com",
      url: "https://app.example.com:443/shop",
      checkedAt: new Date().toISOString(),
      requests: 27,
      policy,
      checks: [
        {
          id: "rate-limit",
          title: "Request limit",
          state: "verified",
          detail: "nginx answered 429 to the requests past the burst.",
          evidence: ["22 requests at once: 21×200, 1×429"],
        },
        {
          id: "conn-limit",
          title: "Connection limit",
          state: "not-configured",
          detail: "The site sets no connection limit.",
        },
        {
          id: "proxy-cache",
          title: "Response cache",
          state: "not-effective",
          detail:
            "nginx did not answer the second request from its cache. The application sets a cookie, and nginx does not store an answer that does.",
          evidence: ["first request: 200 MISS", "second request: 200 MISS"],
        },
        {
          id: "static-cache",
          title: "Browser caching of assets",
          state: "not-configured",
          detail: "The site sets no browser caching for assets.",
        },
        {
          id: "http2",
          title: "HTTP/2",
          state: "verified",
          detail: "nginx negotiated HTTP/2 with a browser's offer.",
          evidence: ["ALPN offered h2 and http/1.1; nginx chose h2"],
        },
        {
          id: "http3",
          title: "HTTP/3",
          state: "not-effective",
          detail:
            "This nginx is built without the module it needs. Nothing answered QUIC on the port.",
        },
      ],
    })
  })
  await page.goto("/proxy/sites/app.example.com")

  const panel = page.getByRole("region", { name: "Controls" })
  await expect(panel.getByText("10r/s, burst 20, no delay")).toBeVisible()
  await expect(panel.getByText("this nginx lacks its module")).toBeVisible()
  await expect(panel.getByText("nginx/1.26.3")).toBeVisible()
  await panel.getByLabel("Path to measure").fill("shop")
  await expect(panel.getByRole("button", { name: "Measure" })).toBeDisabled()
  await panel.getByLabel("Path to measure").fill("/shop")
  await panel.getByRole("button", { name: "Measure" }).click()
  const cache = panel.getByRole("listitem").filter({ hasText: "Response cache" })
  await expect(cache).toContainText("Not in effect")
  await expect(cache).toContainText("The application sets a cookie")
  await expect(cache).toContainText("second request: 200 MISS")
  await expect(panel.getByRole("listitem").filter({ hasText: "Request limit" })).toContainText(
    "Verified",
  )
  await expect(panel.getByText(/with 27\s+requests/)).toBeVisible()
  expect(measured).toEqual([{ path: "/shop", asset: "" }])
})

test("/proxy/sites/legacy.example.com says why it has no requests to read, and reads nginx's shared error log for its names", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  // Written by hand, with no access_log or error_log of its own.
  await page.route("**/api/v1/proxy/sites/legacy.example.com", (route) =>
    json(route, {
      spec: {
        ...siteRead.spec,
        name: "legacy.example.com",
        domains: ["legacy.example.com"],
        upstream: "http://127.0.0.1:8080",
        tls: false,
        accessLogPath: undefined,
        errorLogPath: undefined,
      },
      managed: false,
      content: "server {\n    listen 80;\n    server_name legacy.example.com;\n}\n",
      warnings: [],
    }),
  )
  await page.goto("/proxy/sites/legacy.example.com")

  // Nothing records its requests: the route says so, and its Logs have no
  // Requests view, only a line saying why with the way to change it.
  await expect(
    page.getByRole("region", { name: "How a request reaches the site" }).getByText("Not recorded"),
  ).toBeVisible()
  await choosePageView(page, "Logs")
  const note = page.locator("[data-slot='site-unrecorded']")
  await expect(note.getByText("This site has no access log of its own")).toBeVisible()
  await expect(note.getByText(/nginx's shared log, syslog or a stream/)).toBeVisible()
  await expect(note.getByRole("link", { name: "Turn on logging" })).toHaveAttribute(
    "href",
    "/proxy/sites/legacy.example.com?tab=settings&view=hardening",
  )
  const views = page.getByRole("navigation", { name: "Log view" })
  await expect(views.getByRole("button", { name: "Requests" })).toHaveCount(0)
  await expect(views.getByRole("button", { name: "Insights" })).toHaveCount(0)
  await expect(views.getByRole("button", { name: "Errors" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
  // Its errors are nginx's shared log's, narrowed to its name.
  await expect
    .poll(() =>
      logs.searches.some(
        (q) =>
          q.get("source") === "file:/var/log/nginx/error.log" &&
          q.getAll("f").includes("host:legacy.example.com"),
      ),
    )
    .toBe(true)
  await expect(page.getByText(/Connection refused/)).toBeVisible()

  // The setting that turns its log on is a press away, in the note itself.
  await note.getByRole("link", { name: "Turn on logging" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites\/legacy\.example\.com\?tab=settings&view=hardening$/)
  await expect(page.getByRole("switch", { name: "Access log" })).toBeVisible()
})

/** A route on the Docker Caddy ingress: Caddy's JSON, which records the host and the time taken. */
const shopEntries = [
  {
    seq: 7,
    time: minuteAgo(1),
    method: "POST",
    path: "/cart",
    host: "shop.example.com",
    status: 502,
    size: 0,
    durationMs: 3.2,
    remoteIp: "203.0.113.9",
    proto: "HTTP/2.0",
    tls: true,
    userAgent: "Mozilla/5.0 Chrome/140.0",
  },
  {
    seq: 6,
    time: minuteAgo(2),
    method: "GET",
    path: "/",
    host: "shop.example.com",
    status: 200,
    size: 2048,
    durationMs: 41,
    remoteIp: "203.0.113.9",
    proto: "HTTP/2.0",
    tls: true,
    userAgent: "Mozilla/5.0 Chrome/140.0",
  },
]

const caddyRefused = {
  text: '{"level":"error","logger":"http.log.error","msg":"dial tcp 172.18.0.4:3000: connect: connection refused","request":{"method":"POST","host":"shop.example.com","uri":"/cart"},"status":502}',
  timestamp: minuteAgo(1),
  level: "error",
  event: "upstream_refused",
  message: "dial tcp 172.18.0.4:3000: connect: connection refused",
  attrs: { host: "shop.example.com", upstream: "172.18.0.4:3000", status: "502" },
}

const caddyCertFailed = {
  text: '{"level":"error","logger":"tls.obtain","msg":"will retry","identifier":"shop.example.com","error":"[shop.example.com] Obtain: too many certificates already issued"}',
  timestamp: minuteAgo(30),
  level: "error",
  event: "cert_failed",
  message: "will retry",
  fields: {
    logger: "tls.obtain",
    identifier: "shop.example.com",
    error: "[shop.example.com] Obtain: too many certificates already issued",
  },
  attrs: { domain: "shop.example.com", error: "too many certificates already issued" },
}

async function mockCaddySite(page: Page) {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, { ...availability, caddy: true, ingressContainer: "edge" }),
  )
  await page.route("**/api/v1/proxy/sites/just-dashboard-shop/requests*", (route) =>
    json(
      route,
      requestWindow(
        {
          ...siteRequests,
          driver: "docker-caddy",
          format: "caddy-json",
          latency: true,
          entries: shopEntries as typeof siteEntries,
        },
        new URL(route.request().url()).searchParams,
      ),
    ),
  )
  return logs
}

test("/proxy/sites/just-dashboard-shop reads its route's requests, and what Caddy said about a failed one", async ({
  page,
}) => {
  const logs = await mockCaddySite(page)
  // The ingress's output: the failure under the 502, and a renewal that
  // failed for the route's name, which Caddy writes by domain, not by host.
  await page.route("**/api/v1/logs/search*", (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.get("source") !== "docker:edge") return route.fallback()
    logs.searches.push(params)
    const lines = params.getAll("f").some((f) => f.startsWith("domain:"))
      ? [caddyCertFailed]
      : params.get("order") === "asc"
        ? [caddyRefused]
        : undefined
    if (!lines) return route.fallback()
    return json(route, {
      lines,
      scanned: 40,
      matched: lines.length,
      truncated: false,
      complete: true,
      files: [],
      histogram: [],
      tookMillis: 2,
    })
  })
  await page.goto("/proxy/sites/just-dashboard-shop?tab=logs")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("Caddy route", { exact: true })).toBeVisible()
  // The file, beside the domain the page is titled with.
  await expect(identity.getByText("just-dashboard-shop", { exact: true })).toBeVisible()
  await expect(identity.getByText("1 failed in the last hour")).toBeVisible()
  const views = page.getByRole("navigation", { name: "Log view" })
  await expect(views.getByRole("button", { name: "Requests" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )

  await page.getByText("/cart", { exact: true }).click()
  const said = page.getByRole("region", { name: "Proxy said" })
  await expect(said.getByText("upstream refused")).toBeVisible()
  await expect(said.getByText(/connection refused/)).toBeVisible()
  const around = logs.searches.find(
    (q) => q.get("source") === "docker:edge" && q.get("order") === "asc",
  )!
  expect(around.get("lens")).toBe("caddy")
  expect(around.getAll("f")).toContain("host:shop.example.com")

  // Opened in Caddy's log, the minute around it is narrowed the same way —
  // the ingress's log is every route's — once the log's own vocabulary has
  // replaced the access log's.
  await said.getByRole("button", { name: "Open in Caddy's log" }).click()
  await expect(page.getByText(/^Around a failed request/)).toBeVisible()
  await expect
    .poll(
      () =>
        logs.searches
          .find((q) => q.get("source") === "docker:edge" && q.get("limit") === "3000")
          ?.getAll("f") ?? [],
    )
    .toContain("host:shop.example.com")

  // Its Errors are the ingress's lines about its names, and the renewal that
  // failed for them, which a narrowing by host would have hidden.
  await views.getByRole("button", { name: "Errors" }).click()
  await expect(page.getByRole("button", { name: /^Certificates/ })).toContainText("1")
  await expect(page.getByRole("button", { name: /^All/ })).toContainText("3")
  await expect(page.getByText("will retry")).toBeVisible()
  await expect(page.getByText("cert failed")).toBeVisible()
  const day = logs.searches.find(
    (q) => q.get("source") === "docker:edge" && q.get("facets") === "event",
  )!
  expect(day.getAll("f")).toEqual(["host:shop.example.com"])
  await expect(page.locator("a[href^='/logs']")).toHaveCount(0)
})

test("a Caddy site's Errors and All count failures found only by certificate domain", async ({
  page,
}) => {
  await mockCaddySite(page)
  await page.route("**/api/v1/logs/search*", (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.get("source") !== "docker:edge") return route.fallback()
    const lines = params.getAll("f").includes("domain:shop.example.com")
      ? [{ ...caddyCertFailed, timestamp: minuteAgo(45) }, caddyCertFailed]
      : []
    const limit = Number(params.get("limit"))
    return json(route, {
      lines: lines.slice(-limit),
      matched: lines.length,
      scanned: 40,
      truncated: lines.length > limit,
      complete: true,
      files: [],
      histogram: [],
      tookMillis: 2,
    })
  })
  await page.goto("/proxy/sites/just-dashboard-shop?tab=logs")
  const pane = page.locator("[data-slot=site-logs]")
  const errors = pane.getByRole("button", { name: "Errors", exact: true })
  await expect(errors).toHaveText(/^Errors\s*2$/)
  await errors.click()
  await expect(pane.getByRole("button", { name: /^All/ })).toHaveText(/^All\s*2$/)
  await expect(pane.getByRole("button", { name: /^Certificates/ })).toHaveText(/^Certificates\s*2$/)
  await expect(pane.locator("[data-row-key]").filter({ hasText: "will retry" })).toHaveCount(2)
})

test("the Caddyfile's page reads Caddy's journal whole, since its names are addresses no line carries", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, { ...availability, nginx: false, caddy: true, caddyVersion: "v2.8.4" }),
  )
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    json(route, [
      {
        name: "Caddyfile",
        kind: "caddy",
        path: "/etc/caddy/Caddyfile",
        enabled: true,
        serverNames: [":80", "https://blog.example.com", "shop.example.com:443"],
        listen: [],
        upstreams: ["localhost:8080"],
        tls: true,
        modified: now,
        size: 300,
      },
    ]),
  )
  await page.goto("/proxy/sites/Caddyfile?tab=logs")

  await expect(
    page.locator("[data-slot='host-identity']").getByText("Caddyfile", { exact: true }).first(),
  ).toBeVisible()
  const views = page.getByRole("navigation", { name: "Log view" })
  await expect(views.getByRole("button", { name: "Requests" })).toHaveCount(0)
  await expect(views.getByRole("button", { name: "Errors" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect
    .poll(() =>
      logs.searches.find(
        (q) => q.get("source") === "journal:caddy.service" && q.get("facets") === "event",
      ),
    )
    .toBeTruthy()
  for (const search of logs.searches.filter((q) => q.get("source") === "journal:caddy.service")) {
    expect(search.getAll("f")).toEqual([])
  }
  await expect(page.getByText(/Connection refused/)).toBeVisible()
})

test("/proxy reads the Docker Caddy ingress beside nginx, once it is there", async ({ page }) => {
  await mockProxy(page, { included: true })
  const logs = await mockLogs(page)
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, { ...availability, caddy: true, ingressContainer: "edge" }),
  )
  await page.goto("/proxy")

  await page.getByRole("tab", { name: "Log files" }).click()
  await page.getByRole("combobox", { name: "Engine log" }).click()
  await expect(page.getByRole("option", { name: "error.log" })).toBeVisible()
  await expect(page.getByRole("option", { name: "edge" })).toBeVisible()
  await page.getByRole("option", { name: "edge" }).click()
  await expect(page.getByText("a line from docker:edge")).toBeVisible()
  expect(logs.sockets.at(-1)!.get("lens")).toBe("caddy")
})

test("/proxy does not offer an ingress that is only the name one would have", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockLogs(page)
  // Nothing provisioned: the status names the container it would create.
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, {
      ...availability,
      nginx: false,
      nginxVersion: "",
      caddy: true,
      ingressContainer: "just-dashboard-ingress",
    }),
  )
  const probed: string[] = []
  await page.route("**/api/v1/logs/source*", (route) => {
    probed.push(new URL(route.request().url()).searchParams.get("source") ?? "")
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_found", message: "No such container" } }),
    })
  })
  await page.goto("/proxy")

  await expect(page.getByRole("list", { name: "Sites" })).toBeVisible()
  await expect.poll(() => probed).toContain("docker:just-dashboard-ingress")
  // No container, so no log of it to offer: the pane has no Log files view.
  await expect(page.getByRole("tab", { name: "Requests" })).toBeVisible()
  await expect(page.getByRole("tab", { name: "Log files" })).toHaveCount(0)
})
