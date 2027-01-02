import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  crowded,
  ctId,
  inspectOf,
  inspectWith,
  mockNetworkPage,
  netId,
  readOnly,
  withDnsNames,
} from "./docker-network-page-fixture"
import { NETWORKS } from "./docker-networks-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"

/**
 * A network's Members view: the members as a table that is the pane (D7,
 * drawn as the Containers list is), a strip with a filter and the count where
 * it says something over it, and two-line rows in narrow panes. Against
 * `docker-network-page-fixture`'s host: the shop's database network
 * (`shop_backend`, four members, one also on `shop_default`), monitoring with
 * Alertmanager stopped, the default bridge and a network nothing is on.
 */

const pane = (page: Page) => page.locator("[data-slot=network-members]")
const table = (page: Page) => page.getByRole("table", { name: "Containers on this network" })
const rows = (page: Page) => page.locator("[data-slot=member-row]")
const row = (page: Page, name: string) => rows(page).filter({ hasText: name })

async function heights(page: Page) {
  return rows(page).evaluateAll((all) =>
    all.map((node) => Math.round(node.getBoundingClientRect().height * 100) / 100),
  )
}

test("the members are a table read down its columns, one line a row, no frame round it", async ({
  page,
}) => {
  await mockNetworkPage(page, { inspect: { shop_backend: withDnsNames("shop_backend") } })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto("/docker/networks/shop_backend?tab=members")

  await expect(table(page).getByRole("columnheader")).toHaveText([
    "Container",
    "Address",
    "Answers to",
    "Also on",
    "State",
    "Traffic",
    "Actions",
  ])
  await expect(rows(page)).toHaveCount(4)
  // Four running is the view's own count on the strip of views, not said again.
  await expect(page.getByRole("tab", { name: /^Members/ })).toContainText("4")
  await expect(pane(page).locator("[data-slot=member-count]")).toHaveCount(0)

  const db = row(page, "shop-db-1")
  await expect(db.getByText("172.19.0.2", { exact: true })).toBeVisible()
  // What Docker 25's DNS answers for it, its name first, without the short id.
  await expect(db.locator("[data-slot=member-names]")).toHaveAttribute(
    "aria-label",
    "Answers to shop-db-1, db, database",
  )
  await expect(db.getByText("running", { exact: true })).toBeVisible()
  // Beyond its own name, which the first column says: db as a tag, then a +1
  // that lists every name.
  await expect(db.locator("[data-slot=member-names]")).not.toContainText("shop-db-1")
  await expect(db.locator("[data-slot=member-names]")).toContainText("db")
  await db.getByRole("button", { name: "+1 more: Every name shop-db-1 answers to" }).click()
  await expect(page.getByRole("dialog").getByText("database", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")

  // Traffic in and out, live, while it runs.
  await expect(db).toContainText(/↓ .+ ↑ /, { timeout: 10_000 })

  // One line, one height, whatever a row carries.
  expect(new Set(await heights(page)).size).toBe(1)
  expect((await heights(page))[0]).toBe(48)
  // The list is the pane: no list cards, no frame inside the sheet.
  await expect(page.locator("[data-slot=choice-row]")).toHaveCount(0)
  const frame = await pane(page).evaluate((node) => {
    const style = getComputedStyle(node)
    return { border: style.borderTopWidth, radius: style.borderTopLeftRadius }
  })
  expect(frame).toEqual({ border: "0px", radius: "0px" })

  // With less room the columns follow the pane, not the window: Traffic goes,
  // and nothing is pushed past the pane's edge.
  await page.setViewportSize({ width: 1440, height: 900 })
  const scroller = pane(page).locator("[data-slot=member-scroller]")
  const width = await scroller.evaluate((node) => node.clientWidth)
  if (width < 1024) {
    await expect(table(page).getByRole("columnheader", { name: "Traffic" })).toBeHidden()
  }
  expect(
    await scroller.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(0)
  const right = (await row(page, "shop-db-1").getByRole("cell").last().boundingBox())!
  const edge = (await scroller.boundingBox())!
  expect(right.x + right.width).toBeLessThanOrEqual(edge.x + edge.width)
})

test("the heading holds to the top as a long list scrolls under it", async ({ page }) => {
  await mockNetworkPage(page, { inspect: { shop_backend: crowded("shop_backend", 40) } })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")
  await expect(rows(page)).toHaveCount(40)

  const heading = table(page).getByRole("columnheader", { name: "Container" })
  const before = (await heading.boundingBox())!.y
  const scroller = pane(page).locator("[data-slot=member-scroller]")
  await scroller.evaluate((node) => node.scrollBy(0, 600))
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(300)
  expect((await heading.boundingBox())!.y).toBe(before)
  // The page itself did not scroll: the pane owns its scrolling.
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  // A stopped member holds no address, and is the height of one that does.
  await expect(row(page, "job-04").getByText("exited", { exact: true })).toBeVisible()
  expect(new Set(await heights(page)).size).toBe(1)
})

test("a row is one height stopped, unread and while its names are on their way", async ({
  page,
}) => {
  const unread = inspectWith("monitoring_default", (member) =>
    member.name === "monitoring-grafana-1" ? { unread: true } : undefined,
  )
  await mockNetworkPage(page, { inspect: { monitoring_default: unread } })
  // The inspect waits until let go, so the rows stand with their names unread.
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/v1\/docker\/networks\/monitoring_default$/, async (route) => {
    await held
    await route.fallback()
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/monitoring_default?tab=members")

  await expect(rows(page)).toHaveCount(4)
  await expect(
    row(page, "monitoring-prometheus-1").locator("[data-slot=member-names]"),
  ).toHaveAttribute("aria-hidden", "true")
  const waiting = await heights(page)
  expect(new Set(waiting).size).toBe(1)

  release()
  await expect(row(page, "monitoring-grafana-1").getByText("unread", { exact: true })).toBeVisible()
  const alertmanager = row(page, "monitoring-alertmanager-1")
  await expect(alertmanager.getByText("exited", { exact: true })).toBeVisible()
  await expect(alertmanager.getByTitle("No address while stopped")).toBeVisible()
  await expect(pane(page).locator("[data-slot=member-count]")).toHaveText("1 stopped · 1 unread")
  expect(await heights(page)).toEqual(waiting)
})

test("the filter finds a member by name, address, a name it answers to or another network", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")
  await expect(rows(page)).toHaveCount(4)

  const filter = pane(page).getByRole("textbox", { name: /Filter the members/ })
  const count = pane(page).locator("[data-slot=member-count]")
  await filter.fill("database")
  await expect(rows(page)).toHaveText([/shop-db-1/])
  await expect(count).toHaveText("1 of 4")
  await filter.fill("172.19.0.5")
  await expect(rows(page)).toHaveText([/shop-redis-1/])
  await filter.fill("shop_default")
  await expect(rows(page)).toHaveCount(2)
  await filter.fill("x".repeat(300))
  await expect(rows(page)).toHaveCount(0)
  await expect(pane(page).getByText("Nothing matches")).toBeVisible()
  const scroller = pane(page).locator("[data-slot=member-scroller]")
  expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await pane(page).getByRole("button", { name: "Clear filter", exact: true }).click()
  await expect(filter).toBeFocused()
  await expect(filter).toHaveValue("")
  await expect(rows(page)).toHaveCount(4)
  await expect(count).toHaveCount(0)
})

test("on the default bridge, which resolves no names, Answers to is not drawn", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto("/docker/networks/bridge?tab=members")
  await expect(rows(page)).toHaveCount(2)
  await expect(table(page).getByRole("columnheader")).toHaveText([
    "Container",
    "Address",
    "Also on",
    "State",
    "Traffic",
    "Actions",
  ])
  await expect(pane(page).locator("[data-slot=member-names]")).toHaveCount(0)
  // Docker's own network is not one to detach from here.
  await expect(pane(page).getByRole("button", { name: /^Detach / })).toHaveCount(0)
})

test("Also on opens the other network", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")

  const api = row(page, "shop-api-1")
  await expect(api.getByRole("link", { name: "shop-api-1" })).toHaveAttribute(
    "href",
    `/docker/containers/${ctId("shop-api-1")}`,
  )
  await api.getByRole("link", { name: "shop_default" }).click()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_default(\?tab=members)?$/, {
    timeout: 15_000,
  })
})

test("a press on a row's surface opens its container, in the same tab", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")
  const redis = row(page, "shop-redis-1")
  const name = redis.getByRole("link", { name: "shop-redis-1", exact: true })
  await expect(name).toHaveAttribute("data-workspace-primary", "")
  await expect(redis).not.toHaveAttribute("tabindex")
  await name.focus()
  await page.keyboard.press("Shift+Tab")
  await expect(redis).not.toBeFocused()
  await page.keyboard.press("Tab")
  await expect(name).toBeFocused()
  const address = redis.getByText("172.19.0.5", { exact: true })
  const href = await name.getAttribute("href")
  // A new tab needs only the destination, without the opener's mocked session.
  await page
    .context()
    .route(
      new URL(href!, page.url()).href,
      (route) => route.fulfill({ contentType: "text/html", body: "shop-redis-1" }),
      { times: 1 },
    )
  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    address.click({ modifiers: ["ControlOrMeta"] }),
  ])
  await expect(tab).toHaveURL(href!)
  await tab.close()
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend\?tab=members$/)
  await address.click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${ctId("shop-redis-1")}`), {
    timeout: 15_000,
  })
  expect(page.context().pages()).toHaveLength(1)
})

test("Detach opens what it disturbs first, and a guarded member says why in its place", async ({
  page,
}) => {
  const guarded = inspectWith("shop_backend", (member) =>
    member.name === "shop-redis-1"
      ? { ingress: true }
      : member.name === "shop-worker-1"
        ? { dashboard: true }
        : undefined,
  )
  const mocks = await mockNetworkPage(page, { inspect: { shop_backend: guarded } })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")

  await expect(row(page, "shop-redis-1").getByText("Shared ingress")).toBeVisible()
  await expect(row(page, "shop-worker-1").getByText("This dashboard")).toBeVisible()
  await expect(pane(page).getByRole("button", { name: "Detach shop-redis-1" })).toHaveCount(0)
  // The reason is a control a keyboard reaches, not a disabled one it skips.
  const reason = row(page, "shop-redis-1").getByRole("button", {
    name: /^The shared public Caddy/,
  })
  await reason.focus()
  await expect(reason).toBeFocused()
  // `aria-disabled`, not `disabled`: a disabled button is skipped by Tab.
  await expect(reason).toHaveAttribute("aria-disabled", "true")
  expect(await reason.getAttribute("disabled")).toBeNull()
  // Its tooltip stands over the row above; it closes with the focus.
  await reason.blur()
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  await expect(
    row(page, "shop-worker-1").getByRole("button", { name: /^Part of the dashboard itself/ }),
  ).toHaveCount(1)

  await row(page, "shop-db-1").getByRole("button", { name: "Detach shop-db-1" }).click()
  // The press is the control's: the container is not opened.
  await expect(page).toHaveURL(/\/docker\/networks\/shop_backend\?tab=members$/)
  const dialog = page.getByRole("dialog", { name: "Detach shop-db-1" })
  await dialog.getByRole("button", { name: "Detach", exact: true }).click()
  await expect
    .poll(() => mocks.writes.map((w) => `${w.method} ${w.path}`))
    .toContain(`POST /docker/networks/${netId("shop_backend")}/disconnect`)
})

test("Attach is the head's, not said again in the strip", async ({ page }) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")
  await expect(rows(page)).toHaveCount(4)
  await expect(pane(page).getByRole("button", { name: /^Attach/ })).toHaveCount(0)
  await page.getByRole("button", { name: "Attach a container", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Attach a container" })).toBeVisible()
})

test("a reader is offered neither Attach nor Detach", async ({ page }) => {
  await mockNetworkPage(page, { session: readOnly })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")
  await expect(rows(page)).toHaveCount(4)
  await expect(pane(page).getByRole("button", { name: "Attach", exact: true })).toHaveCount(0)
  await expect(pane(page).getByRole("button", { name: /^Detach / })).toHaveCount(0)
})

test("a network nothing is on says so, with Attach", async ({ page }) => {
  const mocks = await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/old-staging?tab=members")
  await expect(pane(page).getByText("Nothing attached")).toBeVisible()
  // The pane is its frame: no dashed box flush with the sheet's edges.
  await expect(pane(page).locator("[data-slot=empty-state]")).toHaveCSS("border-top-width", "0px")
  await expect(table(page)).toHaveCount(0)
  // No filter and no count over nothing, and no empty strip where they would be.
  await expect(pane(page).getByRole("textbox")).toHaveCount(0)
  await expect(pane(page).locator("[data-slot=member-count]")).toHaveCount(0)
  await expect(pane(page).locator("[data-slot=pane-header]")).toHaveCount(0)
  // The next step is offered, but the head's Attach stays the one brand-faced command.
  const face = (button: Locator) => button.evaluate((el) => getComputedStyle(el).backgroundColor)
  const head = page.locator("[data-slot=network-identity]").getByRole("button", { name: "Attach" })
  const offered = pane(page).getByRole("button", { name: "Attach", exact: true })
  await expect(offered).toHaveCount(1)
  expect(await face(offered)).not.toBe(await face(head))
  await offered.click()
  const attach = page.getByRole("dialog", { name: "Attach a container" })
  await attach.getByRole("combobox").click()
  await page.getByRole("option", { name: "caddy" }).click()
  await attach.getByRole("button", { name: "Attach", exact: true }).click()
  await expect
    .poll(() => mocks.writes.map((w) => `${w.method} ${w.path}`))
    .toContain(`POST /docker/networks/${netId("old-staging")}/connect`)
})

test("what could not be read is one warning line each, its reason behind the mark", async ({
  page,
}) => {
  const unread = NETWORKS.map((n) =>
    n.name === "shop_backend"
      ? { ...n, membersKnown: false, membersError: "daemon busy", usedBy: [], endpoints: [] }
      : n,
  )
  await mockNetworkPage(page, {
    networks: unread,
    inspect: { shop_backend: { ...inspectOf("shop_backend")!, membersError: "daemon busy" } },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/shop_backend?tab=members")
  const notices = pane(page).locator("[data-slot=member-notice]")
  await expect(notices).toHaveText([/Members unread/, /Details unread/])
  for (const notice of await notices.all()) {
    expect((await notice.boundingBox())!.height).toBe(36)
  }
  await notices.first().getByRole("button", { name: /^Why/ }).focus()
  await expect(page.getByRole("tooltip")).toContainText("daemon busy")
})

test("a swarm overlay says how many of its tasks run on other nodes", async ({ page }) => {
  const remote = {
    ...inspectOf("proxy")!,
    remote: [
      { name: "web.2.k3j", service: "web", ipv4: "10.0.1.4", node: "192.0.2.11" },
      { name: "web.3.p9q", service: "web", ipv4: "10.0.1.5", node: "192.0.2.12" },
    ],
  }
  await mockNetworkPage(page, { inspect: { proxy: remote } })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/networks/proxy?tab=members")
  const term = pane(page).locator("[data-slot=member-remote]")
  await expect(term).toHaveText("2 on other nodes")
  // They are not rows: there is no container here to open or detach.
  await expect(rows(page)).toHaveCount(3)
  await term.getByText("2 on other nodes").hover()
  await expect(page.getByRole("tooltip")).toContainText("web.3.p9q 10.0.1.5 on 192.0.2.12")
})

test.describe("touch network members", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 720 } })

  test("every alias opens from the count without opening the container", async ({ page }) => {
    await mockNetworkPage(page, { inspect: { shop_backend: withDnsNames("shop_backend") } })
    await page.goto("/docker/networks/shop_backend?tab=members")
    const more = row(page, "shop-db-1").getByRole("button", {
      name: /Every name shop-db-1 answers to/,
    })
    await expectPressBox(more)
    await more.tap({ position: { x: 2, y: 22 } })
    const names = page.getByRole("dialog", { name: "Every name shop-db-1 answers to" })
    await expectPhoneScreen(names, "task", 320, 720)
    const alias = names.getByText("database", { exact: true })
    await expect(alias).toBeVisible()
    // A press inside the list can bubble to the container row through the portal.
    await alias.tap()
    await expect(alias).toBeVisible()
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPhoneScreen(names, "task", 844, 390)
    await expect(alias).toBeInViewport()
    const back = await expectPhoneBack(names, "Close")
    await back.tap()
    await expect(more).toBeFocused()
    await expect(page).toHaveURL(/shop_backend\?tab=members$/)
  })
})

test("a touch reader can open both addresses without leaving the network", async ({ browser }) => {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } })
  const ipv6 = "2001:db8:1111:2222:3333:4444:5555:6666"
  const network = inspectWith("shop_backend", (member) =>
    member.name === "shop-db-1" ? { ipv6: ipv6 + "/64" } : undefined,
  )
  await mockNetworkPage(page, { inspect: { shop_backend: network } })
  await page.goto("/docker/networks/shop_backend?tab=members")
  const address = row(page, "shop-db-1").getByRole("button", { name: "172.19.0.2" })
  await expectPressBox(address)
  await address.tap()
  const addresses = page.getByRole("dialog", { name: "Addresses for shop-db-1" })
  await expect(addresses).toContainText(ipv6)
  await expect(addresses).toContainText("172.19.0.2")
  await page.keyboard.press("Escape")
  await expect(addresses).toBeHidden()
  await expect(page).toHaveURL(/shop_backend\?tab=members$/)
  await page.close()
})

test("on a phone it is one pane of two-line rows, the strip at the top, nothing sideways", async ({
  page,
}) => {
  await mockNetworkPage(page, { inspect: { shop_backend: withDnsNames("shop_backend") } })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/networks/shop_backend?tab=members")

  await expect(rows(page)).toHaveCount(4)
  await expect(table(page)).toHaveCount(0)
  await expect(page.getByRole("list", { name: "Containers on this network" })).toBeVisible()
  const sizes = await heights(page)
  expect(new Set(sizes).size).toBe(1)
  expect(sizes[0]).toBe(64)
  const db = row(page, "shop-db-1")
  await expect(db.getByText("172.19.0.2", { exact: true })).toBeVisible()
  await expect(db.getByText("running", { exact: true })).toBeVisible()
  await expect(db.locator("[data-slot=member-names]")).toBeVisible()

  const strip = (await pane(page).locator("[data-slot=pane-header]").boundingBox())!
  const first = (await rows(page).first().boundingBox())!
  expect(strip.y).toBeLessThan(first.y)
  await expect(page.getByRole("button", { name: "Attach a container", exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("the view has no serious accessibility violation, wide or on a phone", async ({ page }) => {
  test.slow()
  await mockNetworkPage(page)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.goto("/docker/networks/shop_backend?tab=members")
    await expect(rows(page)).toHaveCount(4)
    await expect(pane(page).locator("[data-slot=member-names]").first()).not.toHaveAttribute(
      "aria-hidden",
      "true",
    )
    const result = await new AxeBuilder({ page }).include("[data-slot=network-members]").analyze()
    const serious = result.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)
    expect(serious, `at ${width}px`).toEqual([])
  }
})
