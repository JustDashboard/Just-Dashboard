import { expect, test, type Page } from "@playwright/test"
import { ctId, mockNetworkPage, netId } from "./docker-network-page-fixture"
import { NETWORKS } from "./docker-networks-fixture"
import { risen } from "./risen"
import { expectPressBox } from "./press-box"

/**
 * A network's Overview, against `docker-networks-fixture`'s host: what it is
 * carrying now, what just happened to it, and where it leads — said in words
 * and a table, with no picture.
 */

const overview = (page: Page) => page.locator("[data-slot=network-overview]")
const section = (page: Page, name: string) =>
  overview(page)
    .locator("section")
    .filter({ has: page.getByRole("heading", { name, exact: true }) })

const MIN = 60_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

/** A network event as the backend sends it. */
function netEvent(
  msAgo: number,
  action: "connect" | "disconnect" | "create" | "destroy",
  network: string,
  container?: string,
  extra: object = {},
) {
  return {
    time: ago(msAgo),
    type: "network",
    action,
    name: network,
    id: netId(network),
    container,
    message: `network ${network} ${action}`,
    level: "info",
    source: "docker",
    ...extra,
  }
}

const SHOP_BACKEND_EVENTS = [
  netEvent(2 * MIN, "connect", "shop_backend", ctId("shop-db-1"), {
    source: "dashboard",
    trigger: {
      auditId: 41,
      action: "docker.network.connect",
      actor: "operator",
      confidence: "likely",
    },
  }),
  netEvent(4 * MIN, "disconnect", "shop_backend", "f".repeat(64)),
  netEvent(26 * MIN, "connect", "shop_backend", ctId("shop-api-1")),
  netEvent(12 * 24 * 60 * MIN, "create", "shop_backend"),
  // Another network's join never reaches this page.
  netEvent(MIN, "connect", "proxy", ctId("caddy")),
]

test.describe("the network on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 640 } })

  test("a container name in Recent keeps its tap target", async ({ page }) => {
    await mockNetworkPage(page, { events: SHOP_BACKEND_EVENTS })
    await page.goto("/docker/networks/shop_backend")
    const recent = section(page, "Recent")
    const name = recent.getByRole("link", { name: "shop-api-1" })
    await name.evaluate((link) => link.scrollIntoView({ block: "center" }))
    await expectPressBox(name)
  })
})

test("the Overview says what it carries, what happened and where it leads — no picture", async ({
  page,
}) => {
  await mockNetworkPage(page, { events: SHOP_BACKEND_EVENTS })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")

  await expect(overview(page)).toBeVisible()
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  // No row of tiles (§15 pass 2): a bridge's traffic is two reading lines.
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

  // The bridge's live rates, one line per direction.
  const traffic = section(page, "Traffic")
  await expect(traffic.getByText("Live", { exact: true })).toBeVisible({ timeout: 10_000 })
  await expect(traffic.locator("[data-slot=reading-line]")).toHaveCount(2)
  await expect(traffic.getByText(/\/s$/).first()).toBeVisible()
  // A /16 with four members: the count is Configuration's, not a tile here.
  await expect(traffic.getByText("Addresses")).toHaveCount(0)
  // Names work on a user network, which is the expected answer: nothing said.
  await expect(overview(page).getByText(/names/i)).toHaveCount(0)

  // Recent: the network's own events in their own words, newest first.
  const recent = section(page, "Recent").getByRole("list", { name: "Recent events" })
  const rows = recent.getByRole("listitem")
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText("shop-db-1 joined")
  await expect(rows.nth(0).getByRole("link", { name: "this dashboard" })).toBeVisible()
  await expect(rows.nth(0).getByRole("link", { name: "shop-db-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${ctId("shop-db-1")}`,
  )
  // A container gone since is its short id.
  await expect(rows.nth(1)).toContainText("ffffffffffff left")
  await expect(rows.nth(2)).toContainText("shop-api-1 joined")
  await expect(rows.nth(2).getByRole("link", { name: "this dashboard" })).toHaveCount(0)
  await expect(rows.nth(3)).toContainText("Created")
  await expect(recent).not.toContainText("caddy")

  // Where it leads: internal, so no way out; joined to shop_default through two.
  const leads = section(page, "Where it leads")
  await expect(leads.getByTestId("network-way-out")).toHaveText(
    "No way out: members reach only each other",
  )
  const joined = leads.getByRole("table", { name: "Joined to" })
  const row = joined.getByRole("row").filter({ hasText: "shop_default" })
  await expect(row).toContainText("shop-api-1, shop-worker-1")
  await row.getByRole("link", { name: "shop_default" }).click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_default$/)
  await expect(overview(page)).toBeVisible()
})

test("traffic keeps both readings and their peaks when a refresh fails", async ({ page }) => {
  await mockNetworkPage(page)
  await page.goto("/docker/networks/shop_backend")
  const traffic = section(page, "Traffic")
  await expect(traffic.getByText("Live", { exact: true })).toBeVisible({ timeout: 10000 })
  await expect(traffic.getByText(/^Peak /)).toHaveCount(2)
  await expect(traffic.locator('[data-slot=reading-line] svg[role="img"]')).toHaveCount(0)
  await page.route("**/api/v1/network/traffic/live**", (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: "unavailable", message: "Traffic unavailable" } },
    }),
  )
  await expect(traffic.getByText("Not updating")).toBeVisible({ timeout: 10000 })
  await expect(traffic.getByText(/^Peak /)).toHaveCount(2)
  await expect(traffic.locator("[data-slot=reading-line]")).toHaveCount(2)
})

test("a join while the page is open rises into Recent", async ({ page }) => {
  const mocks = await mockNetworkPage(page, { events: SHOP_BACKEND_EVENTS })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")
  const rows = section(page, "Recent").getByRole("listitem")
  await expect(rows).toHaveCount(4)
  mocks.emit(
    netEvent(0, "connect", "shop_backend", ctId("shop-redis-1")),
    netEvent(0, "connect", "proxy", ctId("shop-web-1")),
  )
  await expect(rows.first()).toContainText("shop-redis-1 joined")
  await expect(section(page, "Recent")).not.toContainText("shop-web-1")
})

test("a macvlan has no Traffic, and leads straight onto its card", async ({ page }) => {
  await mockNetworkPage(page, { events: [] })
  await page.setViewportSize({ width: 1440, height: 900 })

  await page.goto("/docker/networks/lan")
  await expect(overview(page)).toBeVisible()
  await expect(section(page, "Traffic")).toHaveCount(0)
  const way = section(page, "Where it leads").getByTestId("network-way-out")
  await expect(way).toContainText("Straight onto")
  await expect(way.getByRole("link", { name: "enp3s0" })).toHaveAttribute(
    "href",
    "/network/interfaces/enp3s0",
  )
  // A /24 is small enough that its addresses are worth a line.
  await expect(overview(page).getByText(/1 of 253 addresses taken/)).toBeVisible()
  // Nothing recorded: one short note, not a section of paragraphs.
  await expect(section(page, "Recent").getByText(/^Nothing has happened to it/)).toBeVisible()
})

test("the host network is on the server's own addresses", async ({ page }) => {
  await mockNetworkPage(page, { events: [] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/host")
  await expect(section(page, "Traffic")).toHaveCount(0)
  await expect(section(page, "Where it leads").getByTestId("network-way-out")).toHaveText(
    "On the server's own addresses and ports",
  )
})

test("the default bridge warns about names in one line; a plain NAT bridge says no way out", async ({
  page,
}) => {
  await mockNetworkPage(page, { events: [] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/bridge")
  const notes = overview(page).getByRole("list", { name: "Notes" })
  await expect(notes.getByRole("listitem")).toHaveCount(1)
  await expect(notes).toContainText("No names on the default bridge")
  await notes.getByRole("button", { name: "Why members have no names here" }).click()
  await expect(page.getByText(/changes when the container is\s+recreated/)).toBeVisible()
  // Out through this server is the expected answer, and nothing joins it elsewhere.
  await expect(section(page, "Where it leads")).toHaveCount(0)
})

test("a container coming and going is one row", async ({ page }) => {
  const web = ctId("shop-web-1")
  const events = [netEvent(30 * 1000, "disconnect", "shop_default", web)]
  for (let i = 1; i <= 6; i++) {
    events.push(
      netEvent(i * MIN, "connect", "shop_default", web),
      netEvent(i * MIN + 30_000, "disconnect", "shop_default", web),
    )
  }
  await mockNetworkPage(page, { events })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_default")
  const rows = section(page, "Recent").getByRole("listitem")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText("shop-web-1 left")
  await expect(rows.nth(1)).toContainText("shop-web-1 left and rejoined ×6")
})

test("two containers looping side by side are a row each", async ({ page }) => {
  const web = ctId("shop-web-1")
  const api = ctId("shop-api-1")
  const events = []
  for (let i = 0; i < 10; i++) {
    const action = i % 2 ? "disconnect" : "connect"
    events.push(
      netEvent((20 - i) * MIN, action, "shop_default", web),
      netEvent((20 - i) * MIN - 10_000, action, "shop_default", api),
    )
  }
  await mockNetworkPage(page, { events })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_default")
  const rows = section(page, "Recent").getByRole("listitem")
  await expect(rows).toHaveCount(4)
  // Each where its newest event is: both last leaves, then both loops.
  await expect(rows.nth(0)).toContainText("shop-api-1 left")
  await expect(rows.nth(1)).toContainText("shop-web-1 left")
  await expect(rows.nth(2)).toContainText("shop-api-1 left and rejoined ×4")
  await expect(rows.nth(3)).toContainText("shop-web-1 left and rejoined ×4")
})

test("a network compose recreates under its name starts a Recent of its own", async ({ page }) => {
  const networks = NETWORKS.map((network) => ({ ...network }))
  const mocks = await mockNetworkPage(page, {
    networks,
    events: [netEvent(26 * MIN, "connect", "shop_backend", ctId("shop-api-1"))],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")
  const recent = section(page, "Recent")
  await expect(recent.getByRole("listitem")).toHaveCount(1)
  mocks.emit(netEvent(0, "connect", "shop_backend", ctId("shop-db-1")))
  await expect(recent.getByRole("listitem")).toHaveCount(2)
  // A compose down and up: the same name, a new id, nothing on its record yet.
  const at = networks.findIndex((network) => network.name === "shop_backend")
  networks[at] = { ...networks[at], id: "e".repeat(64) }
  await expect(recent).toContainText("Nothing has happened", { timeout: 25_000 })
  await expect(recent.getByRole("listitem")).toHaveCount(0)
})

test("Recent says a failed read and a stream not followed, never a skeleton or a calm", async ({
  page,
}) => {
  await mockNetworkPage(page, { events: [] })
  let answer: "fail" | "deaf" = "fail"
  await page.route(/\/api\/v1\/docker\/events\?.*network=/, (route) =>
    answer === "fail"
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "The feed broke" } }),
        })
      : route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ listening: false, buffered: 0, events: [] }),
        }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")
  const recent = section(page, "Recent")
  await expect(recent.getByRole("button", { name: /try again/i })).toBeVisible()
  await expect(recent.locator("[aria-hidden] [data-slot=skeleton]")).toHaveCount(0)

  answer = "deaf"
  await recent.getByRole("button", { name: /try again/i }).click()
  await expect(recent).toContainText("The Docker event stream is not connected")
  await expect(recent).not.toContainText("Nothing has happened")
})

for (const width of [1440, 390]) {
  test(`the Overview holds still while the network and its events are read at ${width}px`, async ({
    page,
  }) => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await mockNetworkPage(page, { events: SHOP_BACKEND_EVENTS, eventsHeld: held })
    await page.route(/\/api\/v1\/docker\/networks\/[^/?]*$/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await held
      return route.fallback()
    })
    await page.route("**/api/v1/docker/networks/", async (route) => {
      await held
      return route.fallback()
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/networks/shop_backend")

    const traffic = page.getByRole("heading", { name: "Traffic", exact: true })
    const recent = page.getByRole("heading", { name: "Recent", exact: true })
    await expect(overview(page)).toHaveAttribute("aria-busy", "true")
    await expect(recent).toBeVisible()
    await risen(page)
    const before = { traffic: await traffic.boundingBox(), recent: await recent.boundingBox() }

    release()
    await expect(overview(page)).not.toHaveAttribute("aria-busy", "true")
    await expect(section(page, "Recent").getByRole("listitem")).toHaveCount(4)
    await risen(page)
    expect(await traffic.boundingBox()).toEqual(before.traffic)
    expect(await recent.boundingBox()).toEqual(before.recent)
  })
}

// A small subnet's addresses and the default bridge's note are known only
// once the network is read (the note from its name in the address): the count
// stands at the Traffic head's end, and the note is drawn as itself while the
// rest is read, so neither moves Recent as the network lands.
for (const width of [1440, 390]) {
  for (const which of ["a /24's addresses", "the default bridge's note"] as const) {
    test(`the Overview holds still for ${which} at ${width}px`, async ({ page }) => {
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      const small = which === "a /24's addresses"
      const name = small ? "shop_backend" : "bridge"
      await mockNetworkPage(page, {
        events: small ? SHOP_BACKEND_EVENTS : [],
        eventsHeld: held,
        networks: small
          ? NETWORKS.map((net) =>
              net.name === "shop_backend" ? { ...net, subnets: ["172.19.0.0/24"] } : net,
            )
          : undefined,
      })
      await page.route(/\/api\/v1\/docker\/networks\/[^/?]*$/, async (route) => {
        if (route.request().method() !== "GET") return route.fallback()
        await held
        return route.fallback()
      })
      await page.route("**/api/v1/docker/networks/", async (route) => {
        await held
        return route.fallback()
      })
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`/docker/networks/${name}`)

      const recent = page.getByRole("heading", { name: "Recent", exact: true })
      await expect(overview(page)).toHaveAttribute("aria-busy", "true")
      await expect(recent).toBeVisible()
      await risen(page)
      const before = await recent.boundingBox()

      release()
      await expect(overview(page)).not.toHaveAttribute("aria-busy", "true")
      if (small) {
        await expect(section(page, "Traffic")).toContainText(/\d+ of 253 addresses taken/)
        await expect(section(page, "Recent").getByRole("listitem")).toHaveCount(4)
      } else {
        await expect(page.getByRole("list", { name: "Notes" })).toContainText(
          "No names on the default bridge",
        )
        await expect(section(page, "Recent").getByText(/^Nothing has happened to it/)).toBeVisible()
      }
      await risen(page)
      expect(await recent.boundingBox()).toEqual(before)
    })
  }
}

test("on a phone nothing scrolls sideways and every block is kept", async ({ page }) => {
  await mockNetworkPage(page, { events: SHOP_BACKEND_EVENTS })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/networks/shop_backend")
  await expect(section(page, "Traffic")).toBeVisible()
  await expect(section(page, "Recent").getByRole("listitem")).toHaveCount(4)
  await expect(section(page, "Where it leads").getByRole("table")).toBeVisible()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
  // Who did it is the wide screen's; the row keeps its one height (the
  // divider under every row but the last is no part of it).
  const heights = await section(page, "Recent")
    .getByRole("listitem")
    .evaluateAll((all) => all.map((row) => row.clientHeight))
  expect(new Set(heights).size).toBe(1)
})
