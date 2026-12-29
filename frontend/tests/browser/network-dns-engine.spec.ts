import { choosePageView } from "./page-views"
import { expectNetworkDetail } from "./network-detail"
import { doubleNetworkText } from "./network-reflow"
import { expectTextFits } from "./text-fit"
import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  dnsChange,
  dnsDHCP,
  dnsConnection,
  mockDNSServicePage,
  type DNSServicePageControl,
} from "./network-dns-services-fixture"
import { admin, json } from "./network-fixture"
import { risen } from "./risen"

test.use({ viewport: { width: 1440, height: 900 } })

// A connected DNS engine as a page of its own (`/network/dns/services/<id>`): the line it
// opens on, its views in the address, a retained review at an
// address. What each view holds is `network-dns-services.spec.ts` and the two filter specs.

const HOME = "/network/dns/services/dns-fixture"
const engine = (page: Page) => page.locator("[data-slot=dns-engine]")
const header = (page: Page) => page.locator("[data-slot=dns-engine-header]")
const strip = (page: Page) => page.getByRole("tablist", { name: "Views of Fixture DNS" })
const view = (page: Page, name: string) => choosePageView(page, new RegExp("^" + name))

async function box(target: Locator) {
  const found = await target.boundingBox()
  if (!found) throw new Error("nothing to measure")
  return found
}

/** The engine's page, read. The fixture opens the DNS page first; this goes on to the engine. */
async function open(
  page: Page,
  options: Parameters<typeof mockDNSServicePage>[1] = {},
  path = HOME,
): Promise<DNSServicePageControl> {
  const control = await mockDNSServicePage(page, options)
  await page.goto(path)
  await expect(header(page)).toContainText("Fixture DNS")
  return control
}

test("it opens on the engine: its line, its command, its views, and no tiles", async ({ page }) => {
  const control = await open(page)
  await expect(page.locator('[data-slot="stat-grid"], [data-slot="stat-tile"]')).toHaveCount(0)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(header(page)).toContainText("Connected")
  await expect(header(page)).toContainText("AdGuard Home v0.107.71")
  await expect(header(page)).toContainText("https://192.0.2.10:8443")
  await expect(header(page)).toContainText("reviewed changes")
  await expect(strip(page).getByRole("tab")).toHaveText([
    "Overview",
    "Clients",
    "Records",
    /^Queries/,
    "Filters",
    "DHCP",
    "Changes",
  ])
  // The way back is the Services view it was opened from.
  await expect(
    page.getByRole("main").getByRole("link", { name: "DNS", exact: true }),
  ).toHaveAttribute("href", "/network/dns?tab=services")
  // The one command leads to the form, and steps aside once the form is the page.
  await header(page).getByRole("button", { name: "Review a change", exact: true }).click()
  await expect(page).toHaveURL(/\?tab=changes$/)
  await expect(
    engine(page).getByRole("button", { name: "Create retained review", exact: true }),
  ).toBeVisible()
  await expect(header(page).getByRole("button", { name: "Review a change" })).toHaveCount(0)
  expect(control.unexpectedReads).toEqual([])
  expect(control.mutations).toEqual([])
})

test("a read-only connection has no command, and its form says why", async ({ page }) => {
  await open(page, { management: false })
  await expect(header(page)).toContainText("read-only")
  await expect(header(page).getByRole("button", { name: "Review a change" })).toHaveCount(0)
  await view(page, "Changes")
  await expect(engine(page).getByText(/This connection is read-only/)).toBeVisible()
})

test("a retained review has an address, and Changes leads back to the list", async ({ page }) => {
  const control = await mockDNSServicePage(page)
  control.changes = [dnsChange()]
  await page.goto(`${HOME}?tab=changes&change=change-fixture`)
  await expect(
    engine(page).getByRole("heading", { name: "Reviewed native change", exact: true }),
  ).toBeVisible()
  await expect(
    engine(page).getByRole("button", { name: "Apply reviewed native change", exact: true }),
  ).toBeEnabled()
  // The form that would stage another is not on screen under a review.
  await expect(
    engine(page).getByRole("button", { name: "Create retained review", exact: true }),
  ).toBeHidden()
  await engine(page).getByRole("button", { name: "Changes", exact: true }).click()
  await expect(page).toHaveURL(/\?tab=changes$/)
  await expect(
    engine(page).getByRole("button", { name: /, read DNS change change-fixture$/ }),
  ).toBeVisible()
  await engine(page)
    .getByRole("button", { name: /, read DNS change change-fixture$/ })
    .click()
  await expect(page).toHaveURL(/\?tab=changes&change=change-fixture$/)
  // Any other view leaves the review.
  await view(page, "Queries")
  await expect(page).toHaveURL(/\?tab=queries$/)
})

test("a draft outlives a look at another view", async ({ page }) => {
  await open(page, {}, `${HOME}?tab=changes`)
  await engine(page).getByRole("button", { name: "Review upstreams", exact: true }).click()
  const draft = engine(page).getByLabel("Classic DNS upstream endpoints", { exact: true })
  await draft.fill("192.0.2.54:53")
  await view(page, "Records")
  await expect(
    engine(page).getByRole("heading", { name: "Local overrides", exact: true }),
  ).toBeVisible()
  await expect(draft).toBeHidden()
  await view(page, "Changes")
  await expect(draft).toHaveValue("192.0.2.54:53")
})

test("disconnecting is in the menu, confirmed, and goes back to the Services view", async ({
  page,
}) => {
  const control = await open(page)
  // The shared fixture knows no disconnect: this test answers it.
  const deleted: string[] = []
  await page.route(/\/api\/v1\/network\/dns\/services\/dns-fixture$/, async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    deleted.push(new URL(route.request().url()).pathname)
    control.connections = []
    await route.fulfill({ status: 204 })
  })
  await page.getByRole("button", { name: "Engine actions", exact: true }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Update connection", "Disconnect engine"])
  await page.getByRole("menuitem", { name: "Disconnect engine", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Disconnect Fixture DNS" })
  await expect(dialog).toContainText("The native engine and its policy keep running.")
  expect(deleted).toEqual([])
  await dialog.getByRole("button", { name: "Disconnect engine", exact: true }).click()
  await expect.poll(() => deleted).toEqual(["/api/v1/network/dns/services/dns-fixture"])
  await expect(page).toHaveURL(/\/network\/dns\?tab=services$/)
  expect(control.mutations).toEqual([])
})

test("a connection that changed hands while the dialog stood open is not disconnected", async ({
  page,
}) => {
  const control = await open(page)
  await page.getByRole("button", { name: "Engine actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Disconnect engine", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Disconnect Fixture DNS" })
  control.view.connection = { ...control.view.connection, generation: 2 }
  await dialog.getByRole("button", { name: "Disconnect engine", exact: true }).click()
  await expect(engine(page).getByText(/The connection changed\./)).toBeVisible()
  expect(control.mutations).toEqual([])
})

test("an account sees only the verbs the server will let it use", async ({ page }) => {
  // An administrator who may not destroy: no disconnecting.
  const careful = {
    ...admin,
    capabilities: admin.capabilities.filter((capability) => capability !== "destructive"),
  }
  await mockDNSServicePage(page)
  await page.route("**/api/v1/auth/session", (route) => json(route, careful))
  await page.goto(HOME)
  await expect(header(page)).toContainText("Fixture DNS")
  await page.getByRole("button", { name: "Engine actions", exact: true }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Update connection"])
})

test("a session opened through Just Hub is not offered a connection's credential", async ({
  page,
}) => {
  await mockDNSServicePage(page)
  await page.route("**/api/v1/account/sessions", (route) =>
    json(route, [
      {
        id: "fixture-hub-session",
        userId: 1,
        authMethod: "hub",
        hubUser: "ana",
        twoFactorPassed: true,
        ip: "100.64.0.9",
        userAgent: "fixture",
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        current: true,
      },
    ]),
  )
  await page.reload()
  // On the Services view: the engines are read, and none can be connected.
  await expect(page.getByRole("link", { name: "Inspect Fixture DNS", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect engine", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "DNS actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Connect a DNS engine" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  // On an engine: it is read and disconnected, and its connection is not changed.
  await page.goto(HOME)
  await expect(header(page)).toContainText("Fixture DNS")
  await page.getByRole("button", { name: "Engine actions", exact: true }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Disconnect engine"])
})

test("it is an administrator's, and reads nothing for anybody else", async ({ page }) => {
  const control = await mockDNSServicePage(page, { reader: true })
  await page.goto(HOME)
  await expect(
    page.getByText("A DNS engine's inventory needs an administrator", { exact: true }),
  ).toBeVisible()
  await expect(page.locator("[data-slot=page]").getByRole("button")).toHaveCount(0)
  expect(control.reads).toEqual([])
})

test("an address no engine answers to says so and leads back", async ({ page }) => {
  await mockDNSServicePage(page)
  await page.goto("/network/dns/services/nobody")
  await expect(
    page.getByText("No DNS engine is connected under that address", { exact: true }),
  ).toBeVisible()
  await expect(header(page)).toHaveCount(0)
  await page.getByRole("link", { name: "DNS services", exact: true }).click()
  await expect(page).toHaveURL(/\/network\/dns\?tab=services$/)
})

for (const width of [390, 1440]) {
  test(`the Services shortcut keeps the detected and connected engines together at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockDNSServicePage(page)
    await page.goto("/network/dns/services")
    await expect(page).toHaveURL(/\/network\/dns\?tab=services$/)
    const engineLink = page.getByRole("link", { name: "Inspect Fixture DNS", exact: true })
    await expect(engineLink).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(/\/network\/dns\?tab=services$/)
    if (width === 390)
      await expect(page.locator("[data-slot=page-view-picker]")).toContainText("Services")
    else
      await expect(page.getByRole("tab", { name: "Services" })).toHaveAttribute(
        "aria-selected",
        "true",
      )
    await expect(page.getByRole("link", { name: /^Admin :3000 for AdGuard Home/ })).toBeVisible()
    await expect(engineLink).toHaveCount(1)
    const service = page.getByRole("listitem").filter({ has: engineLink })
    await expect(service).toContainText("Reviewed changes")
    const detected = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: /^Admin :3000 for AdGuard Home/ }) })
    await expect(detected).toContainText("Admin :3000")
    await expect(detected).toContainText("Answering on port 53")
    await expect(engineLink).toBeVisible()
  })
}

test("an engine's phone Overview separates management HTTPS from client traffic", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const control = await mockDNSServicePage(page)
  control.view.connection.endpoint = "https://[2001:db8:beef:cafe:1234:5678:90ab:cdef]:8443"
  const snapshot = control.view.snapshot!
  snapshot.transport = {
    state: "verified_https",
    basis: "tls_connection",
    summary:
      "Management completed verified TLS against the pinned address and declared server identity.",
  }
  await page.goto(HOME)
  const overview = page.getByRole("region", { name: "Owner and transport" })
  await expect(header(page)).toContainText("AdGuard Home v0.107.71")
  await expect(overview).not.toContainText("v0.107.71")
  await expect(overview.locator("time")).toHaveAttribute("datetime", snapshot.observedAt)
  await expect(overview.getByText(/generation 1/)).toHaveCount(1)
  await expect(overview.getByText("Management transport")).toBeVisible()
  await expect(overview.getByRole("button", { name: "Copy management origin" })).toBeVisible()
  await expect(overview.getByText(control.view.connection.endpoint, { exact: true })).toBeVisible()
  await expect(header(page).getByText("reviewed changes", { exact: true })).toBeVisible()
  await expect(overview.getByText("Verified HTTPS", { exact: true })).toBeVisible()
  await expect(overview.getByText(/Management completed verified TLS/)).toBeVisible()
  await expect(overview.getByText("Client DNS transport")).toBeVisible()
  await expect(overview.getByText("Unmeasured", { exact: true })).toBeVisible()
  await doubleNetworkText(page)
  await expectTextFits(overview.getByText(control.view.connection.endpoint, { exact: true }))
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await overview.getByRole("button", { name: "Copy management origin" }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(control.view.connection.endpoint)
  expect(await overview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})

test("a first read that fails says so on the line and offers it again", async ({ page }) => {
  const control = await mockDNSServicePage(page)
  control.inspectFailure = true
  await page.goto(HOME)
  await expect(header(page)).toContainText("Not read")
  await expect(engine(page).getByText("Fixture owner reading failed.")).toBeVisible()
  control.inspectFailure = false
  await engine(page).getByRole("button", { name: "Try again" }).click()
  await expect(header(page)).toContainText("Connected")
})

test("one engine keeps the whole page and only reads its own inventory", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const control = await mockDNSServicePage(page)
  // The fixture first opens Services. Wait for that list to finish before
  // recording the requests made by the engine's own page.
  await expect(page.getByRole("link", { name: "Inspect Fixture DNS", exact: true })).toBeVisible()
  control.connections = [
    control.view.connection,
    { ...dnsConnection(false, "pihole"), id: "dns-second", name: "Second DNS" },
  ]
  const lists: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/network/dns/services")
      lists.push(request.url())
  })
  await page.goto(`${HOME}?tab=records`)
  await expect(header(page)).toContainText("Fixture DNS")
  await expect(strip(page).getByRole("tab", { name: /^Records/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  const back = await expectNetworkDetail(page, "engine", "DNS")
  expect(lists).toEqual([])
  await back.click()
  await expect(page).toHaveURL(/\/network\/dns\?tab=services$/)
  await expect(page.getByText("Second DNS", { exact: true })).toBeVisible()
})

for (const width of [1280, 390]) {
  test(`the line and the strip stand where they will while the engine is read, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockDNSServicePage(page)
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(/\/api\/v1\/network\/dns\/services\/dns-fixture$/, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto(HOME)
    await expect(header(page)).toContainText("Reading the engine")
    await risen(page)
    const before = await box(header(page))
    const waiting = await box(engine(page).locator("[data-slot=page-views-waiting] > :last-child"))
    release()
    await expect(header(page)).toContainText("Connected")
    await risen(page)
    const after = await box(header(page))
    expect(after.y).toBe(before.y)
    expect(after.height).toBe(before.height)
    await expect(header(page).getByText("reviewed changes", { exact: true })).toBeInViewport()
    const settled = await box(engine(page).getByRole("tabpanel"))
    expect(settled.y).toBe(waiting.y)
    expect(settled.x).toBe(waiting.x)
    expect(settled.width).toBe(waiting.width)

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
  })
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("it is one pane: no rail, every verb, nothing sideways", async ({ page }) => {
    await open(page)
    await expectNetworkDetail(page, "engine", "DNS")
    await expect(header(page).getByRole("button", { name: "Review a change" })).toBeVisible()
    const actions = page.getByRole("button", { name: "Engine actions", exact: true })
    await actions.click()
    await expect(page.getByRole("menuitem")).toHaveText(["Update connection", "Disconnect engine"])
    await page.keyboard.press("Escape")
    await expect(actions).toBeFocused()
    for (const name of ["Clients", "Changes"]) {
      await view(page, name)
      await expect(page.getByRole("button", { name: `View: ${name}` })).toBeFocused()
      await risen(page)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0)
    }
  })
})

test("on-demand DHCP distinguishes unavailable, empty and stale evidence", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  const control = await open(page, { management: false }, HOME + "?tab=dhcp")
  const panel = page.getByRole("region", { name: "Native DHCP server" })
  await expect(panel).toContainText("Read address ranges and leases on demand")
  expect(control.reads.filter((read) => read.endsWith("/dhcp"))).toEqual([])
  const reading = dnsDHCP(control.view.connection)
  let calls = 0
  await page.route("**/api/v1/network/dns/services/dns-fixture/dhcp", (route) => {
    calls++
    if (calls === 1)
      return json(route, {
        connection: reading.connection,
        state: "unavailable",
        error: "Native read refused",
      })
    if (calls === 2)
      return json(route, {
        ...reading,
        inventory: { ...reading.inventory, ranges: [], leases: [] },
      })
    if (calls === 3) return json(route, reading)
    return json(route, { error: { message: "Read failed" } }, 503)
  })
  const read = panel.getByRole("button", { name: "Read native DHCP" })
  await read.click()
  await expect(panel).toContainText("Native read refused")
  await expect(panel).not.toContainText("No leases reported")
  await read.click()
  await expect(panel).toContainText("No address ranges reported")
  await expect(panel).toContainText("No leases reported")
  await read.click()
  await expect(panel).toContainText("192.168.1.10")
  await read.click()
  await expect(panel.getByRole("alert")).toContainText("Showing the last known DHCP inventory")
  await expect(panel).toContainText("192.168.1.10")
  expect(control.mutations).toEqual([])
})
