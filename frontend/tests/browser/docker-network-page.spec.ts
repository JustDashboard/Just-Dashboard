import { expect, test, type Page } from "@playwright/test"
import { choosePageView, openPageViews } from "./page-views"
import { expectToolFrame } from "./detail-frame"
import { ctId, inspectOf, mockNetworkPage, netId, readOnly } from "./docker-network-page-fixture"
import { NETWORKS } from "./docker-networks-fixture"
import { stillFrame } from "./risen"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * A network's own page, against `docker-networks-fixture`'s host: the shop's
 * database network behind its API, monitoring with Alertmanager killed, a
 * shared `proxy` joined to two other networks, a macvlan on the LAN, the
 * default bridge and two networks nothing is on.
 *
 * It was a sheet over the Networks table (`?network=`) until 0.8.7.
 */

const identity = (page: Page) => page.locator("[data-slot=network-identity]")
const rail = (page: Page) => page.locator("[data-slot=network-rail]")
const overview = (page: Page) => page.locator("[data-slot=network-overview]")
const joinedTo = (page: Page) => overview(page).getByRole("table", { name: "Joined to" })

test("opens on the network: who made it, its subnet, where it stands", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")

  const line = identity(page)
  await expect(line.getByText("shop_backend", { exact: true })).toBeVisible()
  await expect(line.getByText("in use", { exact: true })).toBeVisible()
  await expect(line.getByText("no internet", { exact: true })).toBeVisible()
  // A compose project's network is a way to its stack, with no arrow after it.
  await expect(line.getByRole("link", { name: "shop", exact: true })).toHaveAttribute(
    "href",
    "/docker/stacks/shop",
  )
  await expect(line.getByText("172.19.0.0/16")).toBeVisible()
  // Only the facts that are not the expected answer: a bridge is what a
  // network is, and how many are on it is the Members view's count.
  await expect(line.getByText("bridge", { exact: true })).toHaveCount(0)
  await expect(line.getByText("4 containers", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("tab", { name: /^Members/ })).toContainText("4")
  // One brand-faced command, one word; the rest are behind the menu.
  const attach = line.getByRole("button", { name: "Attach a container", exact: true })
  await expect(attach).toBeVisible()
  await expect(attach).toHaveText("Attach")
  await expect(line.getByRole("button", { name: "More actions for shop_backend" })).toBeVisible()

  await expect(page).toHaveTitle(/shop_backend/)
  await expect(page.getByRole("link", { name: "Networks", exact: true }).first()).toHaveAttribute(
    "href",
    "/docker/networks",
  )
  // No tile on the identity line: the sheet's four are its facts, and the
  // bridge's traffic is the Overview's own (docker-network-overview.spec.ts).
  await expect(line.locator('[data-slot="stat-grid"]')).toHaveCount(0)
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a network not on a bridge says its driver, and Docker's own says no maker", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/lan")
  await expect(identity(page).getByText("macvlan", { exact: true })).toBeVisible()

  await page.goto("/docker/networks/bridge")
  const line = identity(page)
  await expect(line.getByText("bridge", { exact: true })).toBeVisible()
  await expect(line.getByText("Docker's own")).toHaveCount(0)
})

// Where a network leads is said by the Overview (docker-network-overview.spec.ts).
test("Docker's own bridge takes no container and is never removed", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/bridge")
  await expect(page.getByText("No names on the default bridge")).toBeVisible()
  await expect(identity(page).getByRole("button", { name: "Attach a container" })).toHaveCount(0)
  await identity(page).getByRole("button", { name: "More actions for bridge" }).click()
  await expect(
    page.getByRole("menuitem", { name: "Docker's own network — cannot be removed" }),
  ).toBeDisabled()
})

test("the views are in the address, and Members is a table of every member, one line each", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")

  const tabs = page.getByRole("tablist", { name: "Views of shop_backend" })
  await expect(tabs.getByRole("tab")).toHaveText(["Overview", /^Members\s*4$/, "Configuration"])
  await tabs.getByRole("tab", { name: /Members/ }).click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend\?tab=members$/)

  const list = page.getByRole("table", { name: "Containers on this network" })
  const rows = list.locator("[data-slot=member-row]")
  await expect(rows).toHaveCount(4)
  const db = rows.filter({ hasText: "shop-db-1" })
  await expect(db.getByText("172.19.0.2")).toBeVisible()
  // What the others call it: its service, its name and the alias it was given.
  await expect(db.locator("[data-slot=member-names]")).toHaveAttribute(
    "aria-label",
    "Answers to db, shop-db-1, database",
  )
  await expect(db.getByText("db", { exact: true })).toBeVisible()
  await expect(db.getByText("running", { exact: true })).toBeVisible()
  // The API joins this network to the shop's other one.
  const api = rows.filter({ hasText: "shop-api-1" })
  await expect(api.getByRole("link", { name: "shop_default" })).toBeVisible()
  await expect(api.getByRole("link", { name: "shop-api-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${ctId("shop-api-1")}`,
  )

  // A member with another network and three names is the same row as one with neither.
  const heights = await rows.evaluateAll((all) =>
    all.map((row) => row.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)

  await tabs.getByRole("tab", { name: "Configuration" }).click()
  await expect(page).toHaveURL(/\?tab=configuration$/)
  // What is not Docker's default, in words (docker-network-config.spec.ts has the rest).
  await expect(page.getByText("None (internal)", { exact: true })).toBeVisible()

  await tabs.getByRole("tab", { name: "Overview" }).click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend$/)

  // A link to a view opens on it.
  await page.goto("/docker/networks/lan?tab=configuration")
  await expect(page.getByRole("tab", { name: "Configuration" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page.getByText("enp3s0")).toBeVisible()
})

test("a stopped member stays on its network, which then cannot be removed", async ({ page }) => {
  await mockNetworkPage(page)
  // Wide enough for the Traffic column beside the rail.
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto("/docker/networks/monitoring_default?tab=members")

  await expect(identity(page).getByText("3 of 4 running", { exact: true })).toBeVisible()
  const rows = page.locator("[data-slot=member-row]")
  const alertmanager = rows.filter({ hasText: "monitoring-alertmanager-1" })
  await expect(alertmanager.getByText("exited", { exact: true })).toBeVisible()
  await expect(alertmanager.getByTitle("No address while stopped")).toBeVisible()
  // With no address and no rate it is still the height of the rows that have both.
  await expect(rows.filter({ hasText: "monitoring-grafana-1" })).toContainText(/↓/, {
    timeout: 10_000,
  })
  const heights = await rows.evaluateAll((all) =>
    all.map((row) => row.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)

  await identity(page).getByRole("button", { name: "More actions for monitoring_default" }).click()
  await expect(
    page.getByRole("menuitem", {
      name: "In use by 4 containers — cannot be removed while attached",
    }),
  ).toBeDisabled()
})

test("the page is the network alone: no rail beside it and no walk", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")

  // The rail went on 10 Dec 2026, as the container page's had; the list is
  // one press back, and the walk that followed its order went with it.
  await expect(identity(page)).toContainText("shop_backend")
  await expect(rail(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Next network" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Previous network" })).toHaveCount(0)
  await page.keyboard.press("Alt+ArrowDown")
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend\?tab=members$/)
  await page.locator("[data-slot=page-context]").getByRole("link", { name: "Networks" }).click()
  await expect(page).toHaveURL(/\/docker\/networks$/)
})

test("Members and Configuration fill the panel and expand in Focus", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const [tab, name] of [
    ["members", /^Members/],
    ["configuration", /^Configuration/],
  ] as const) {
    await page.goto(`/docker/networks/shop_backend?tab=${tab}`)
    const panel = page.getByRole("tabpanel", { name })
    await expect(panel).toBeVisible()
    await expectToolFrame(page, panel, { group: tab === "members" })
  }
})

test("an Inspect address opens Configuration, and the first view is the bare address", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.goto("/docker/networks/shop_backend?tab=inspect")
  await expect(page.getByRole("tab", { name: "Configuration" })).toHaveAttribute(
    "data-state",
    "active",
  )
  await expect(page.getByRole("tab", { name: "Inspect" })).toHaveCount(0)
  await page.getByRole("tab", { name: /^Members/ }).click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend\?tab=members$/)
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend$/)
})

test("the addresses that opened the sheet land on the page", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  // The sheet's own address, which the server map and old links still write.
  await page.goto(`/docker/networks?network=${netId("shop_backend")}`)
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend$/)
  await expect(identity(page).getByText("shop_backend", { exact: true })).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)

  // A deployment's removal plan names a network by id in the path; the name replaces it.
  await page.goto(`/docker/networks/${netId("proxy")}?tab=members`)
  await expect(page).toHaveURL(/\/docker\/networks\/proxy\?tab=members$/)
  await expect(page.locator("[data-slot=member-row]")).toHaveCount(3)
})

test("attaching and detaching read what they disturb first, and removing goes back to the list", async ({
  page,
}) => {
  const mocks = await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")

  await identity(page).getByRole("button", { name: "Attach a container", exact: true }).click()
  const attach = page.getByRole("dialog", { name: "Attach a container" })
  // Opening it opens nothing over it: the alias's explanation waits to be asked.
  await expect(attach).toBeVisible()
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  await attach.getByRole("combobox").click()
  // Only containers not already on it are offered.
  await expect(page.getByRole("option", { name: "shop-db-1" })).toHaveCount(0)
  await page.getByRole("option", { name: "caddy" }).click()
  await attach.getByRole("button", { name: "Attach", exact: true }).click()
  await expect(attach).toHaveCount(0)
  expect(mocks.writes).toContainEqual({
    method: "POST",
    path: `/docker/networks/${netId("shop_backend")}/connect`,
    body: { container: ctId("caddy") },
  })

  const db = page.locator("[data-slot=member-row]").filter({ hasText: "shop-db-1" })
  await db.getByRole("button", { name: "Detach shop-db-1" }).click()
  // The press is the control's, not the row's: the container is not opened.
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend\?tab=members$/)
  await page
    .getByRole("dialog", { name: "Detach shop-db-1" })
    .getByRole("button", { name: "Detach", exact: true })
    .click()
  await expect
    .poll(() => mocks.writes.map((w) => `${w.method} ${w.path}`))
    .toContain(`POST /docker/networks/${netId("shop_backend")}/disconnect`)
  expect(
    mocks.writes.find((w) => w.path === `/docker/networks/${netId("shop_backend")}/disconnect`)
      ?.body,
  ).toEqual({ container: ctId("shop-db-1") })

  // A network nothing is on: unused, with Remove in the menu.
  await page.goto("/docker/networks/old-staging?tab=members")
  await expect(identity(page).getByText("unused", { exact: true })).toBeVisible()
  await expect(page.getByText("Nothing attached", { exact: true })).toBeVisible()
  await identity(page).getByRole("button", { name: "More actions for old-staging" }).click()
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Remove old-staging" })
    .getByRole("button", { name: "Remove", exact: true })
    .click()
  await expect
    .poll(() => mocks.writes.map((w) => `${w.method} ${w.path}`))
    .toContain(`DELETE /docker/networks/${netId("old-staging")}`)
  await expect(page).toHaveURL(/\/docker\/networks$/)
})

test("a reader is offered no change", async ({ page }) => {
  await mockNetworkPage(page, { session: readOnly })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/old-staging?tab=members")

  await expect(identity(page).getByText("unused", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Attach a container" })).toHaveCount(0)
  await identity(page).getByRole("button", { name: "More actions for old-staging" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /Remove|cannot be removed/ })).toHaveCount(0)
  await page.keyboard.press("Escape")

  await page.goto("/docker/networks/shop_backend?tab=members")
  await expect(page.locator("[data-slot=member-row]")).toHaveCount(4)
  await expect(page.getByRole("button", { name: /^Detach / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Attach a container" })).toHaveCount(0)
})

test("a name that is no network says so, with the way back", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/staging_default")

  await expect(page.getByText("No network named staging_default")).toBeVisible()
  // Not the daemon's own words.
  await expect(page.getByText(/not found/i)).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Back to the networks" })).toHaveAttribute(
    "href",
    "/docker/networks",
  )
  await expect(rail(page)).toHaveCount(0)
})

test("a network the inspect cannot read is drawn from the list, and with neither the error is said", async ({
  page,
}) => {
  await mockNetworkPage(page)
  const unreachable = {
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({
      error: { code: "docker_unavailable", message: "Docker is unreachable" },
    }),
  }
  let offline = true
  await page.route(/\/api\/v1\/docker\/networks\/[^/?]+$/, (route) =>
    offline && route.request().method() === "GET" ? route.fulfill(unreachable) : route.fallback(),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")
  await expect(identity(page).getByText("in use", { exact: true })).toBeVisible()
  // Who its members join it to is read from the list and the live containers.
  await expect(joinedTo(page).getByRole("link", { name: "shop_default" })).toBeVisible()

  await expect(page.getByText("Network details unavailable")).toBeVisible()
  await page.getByRole("tab", { name: /^Members/ }).click()
  const db = page.locator("[data-slot=member-row]").filter({ hasText: "shop-db-1" })
  await expect(db.getByText("unread", { exact: true })).toBeVisible()
  offline = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(db.getByText("db", { exact: true })).toBeVisible()
  await expect(page.getByText("Network details unavailable")).toHaveCount(0)

  offline = true
  await page.route("**/api/v1/docker/networks/", (route) => route.fulfill(unreachable))
  await page.reload()
  // A daemon that does not answer is the Docker screen, not a red box.
  await expect(
    page.locator('[data-slot="missing-thing"][data-reason="docker-silent"]'),
  ).toContainText("Docker is not answering")
  await expect(identity(page)).toHaveCount(0)
})

for (const width of [1440, 390]) {
  test(`the page has its shape before the network lands at ${width}px`, async ({ page }) => {
    await mockNetworkPage(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(/\/api\/v1\/docker\/networks\/[^/?]*$/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await held
      return route.fallback()
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/networks/shop_backend")

    const line = identity(page)
    await openPageViews(page)
    const tabs = page.getByRole("tablist")
    const flow = overview(page)
    await expect(line.getByText("shop_backend", { exact: true })).toBeVisible()
    await expect(tabs.getByRole("tab")).toHaveCount(3)
    await expect(flow).toHaveAttribute("aria-busy", "true")
    // On a phone the picker scales into place independently of the page.
    await stillFrame(page)
    // Each tab where it stands: Members' count lands inside a room held for
    // it, so Configuration does not move when it does.
    const each = () =>
      tabs.getByRole("tab").evaluateAll((all) =>
        all.map((tab) => {
          const box = tab.getBoundingClientRect()
          return [box.x, box.width]
        }),
      )
    await expect(tabs.getByRole("tab", { name: "Members" })).toHaveText("Members")
    const before = {
      line: await line.boundingBox(),
      tabs: await tabs.boundingBox(),
      each: await each(),
      flow: (await flow.boundingBox())!,
    }

    release()
    await expect(line.getByText("in use", { exact: true })).toBeVisible()
    await expect(flow).not.toHaveAttribute("aria-busy", "true")
    await stillFrame(page)
    expect(await line.boundingBox()).toEqual(before.line)
    expect(await tabs.boundingBox()).toEqual(before.tabs)
    await expect(tabs.getByRole("tab", { name: /^Members/ })).toHaveText(/^Members\s*4$/)
    expect(await each()).toEqual(before.each)
    const after = (await flow.boundingBox())!
    expect({ x: after.x, y: after.y, width: after.width }).toEqual({
      x: before.flow.x,
      y: before.flow.y,
      width: before.flow.width,
    })
  })
}

test("on a phone it is one pane: no rail, nothing sideways, every block of the Overview kept", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/networks/shop_backend")

  await expect(identity(page).getByText("shop_backend", { exact: true })).toBeVisible()
  await expect(rail(page)).toBeHidden()
  await expect(overview(page).getByRole("heading", { name: "Traffic" })).toBeVisible()
  await expect(joinedTo(page)).toBeVisible()
  await expect(identity(page).getByRole("button", { name: "Attach a container" })).toBeVisible()
  const overflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(await overflow()).toBeLessThanOrEqual(1)

  await choosePageView(page, /Members/)
  const rows = page.locator("[data-slot=member-row]")
  await expect(rows).toHaveCount(4)
  // Two lines a row: its name and state, then its address and the names it answers to.
  const db = rows.filter({ hasText: "shop-db-1" })
  await expect(db.getByText("172.19.0.2")).toBeVisible()
  await expect(db.getByText("running", { exact: true })).toBeVisible()
  await expect(db.locator("[data-slot=member-names]")).toHaveAttribute(
    "aria-label",
    "Answers to db, shop-db-1, database",
  )
  const heights = await rows.evaluateAll((all) =>
    all.map((row) => row.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)
  expect(await overflow()).toBeLessThanOrEqual(1)

  await choosePageView(page, "Configuration")
  await expect(page.getByRole("heading", { name: "Addresses", exact: true })).toBeVisible()
  expect(await overflow()).toBeLessThanOrEqual(1)
})

test("the dashboard's own network takes no container, and says why where the command would be", async ({
  page,
}) => {
  const own = {
    ...inspectOf("shop_backend")!,
    owner: { kind: "dashboard", project: "just-dashboard" },
  }
  await mockNetworkPage(page, {
    inspect: { shop_backend: own },
    networks: [{ ...own, members: undefined, endpoints: [] }],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")
  await expect(identity(page).getByText("made by this dashboard")).toBeVisible()
  await expect(identity(page).getByRole("button", { name: "Attach a container" })).toHaveCount(0)
  await identity(page).getByRole("button", { name: "More actions for shop_backend" }).click()
  await expect(
    page.getByRole("menuitem", {
      name: "The dashboard's own private network takes no other containers",
    }),
  ).toBeDisabled()
})

test("a network removed elsewhere while its page is open goes back to the list", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/old-staging")
  await expect(identity(page).getByText("unused", { exact: true })).toBeVisible()

  // Somebody prunes it: the list no longer has it and the Engine no longer knows it.
  const without = NETWORKS.filter((network) => network.name !== "old-staging")
  await page.route("**/api/v1/docker/networks/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(without),
    }),
  )
  await page.route("**/api/v1/docker/networks/old-staging", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "not_found", message: "network old-staging not found" },
      }),
    }),
  )
  // The page's own refresh, rather than waiting ten seconds for the list's next read.
  await page.keyboard.press("F5")
  await expect(page).toHaveURL(/\/docker\/networks$/)
  await expect(page.getByRole("table").first()).toBeVisible()
})

test("the view a network was left on is the one the next opens on, and the address says so", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend")
  await page.getByRole("tab", { name: /Members/ }).click()
  await expect(page.locator("[data-slot=member-row]")).toHaveCount(4)

  await page.goto("/docker/networks/proxy")
  await expect(page).toHaveURL(/\/docker\/networks\/proxy\?tab=members$/)
  await expect(page.locator("[data-slot=member-row]")).toHaveCount(3)

  // A network the Overview leads to opens on the Overview.
  await page.getByRole("tab", { name: "Overview" }).click()
  await joinedTo(page).getByRole("link", { name: "shop_default" }).click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_default$/)
  await expect(identity(page).getByText("shop_default", { exact: true })).toBeVisible()
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true")
})
