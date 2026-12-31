import { expectPhoneScreen } from "./phone-screen"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { mockNewProject, mockProject } from "./deploy-fixture"
import { mockNetworkPage } from "./docker-network-page-fixture"
import { modules } from "./fixtures/proxy/streams"
import { mockGitHubPage } from "./github-fixture"
import { mockGitHubRepo } from "./github-repo-fixture"
import { mockDNSServicePage } from "./network-dns-services-fixture"
import { mockNetwork } from "./network-fixture"
import { choosePageView } from "./page-views"
import { json, mockOverview, mockProxy } from "./proxy-fixtures"
import { instruction, mockRemoteDesktop, OFFICE } from "./remote-desktop-fixture"
import { expectPressBox } from "./press-box"
import { tabBar } from "./phone-frame"
import { risen } from "./risen"
import { mockSystemUsers } from "./system-users-fixture"
import { navigationButton } from "./navigation-button"

const PHONE = { width: 390, height: 844 }
const SETTINGS = "/github/northwind/api?account=1&tab=settings"
const INSET = 34
/** What the product's tabs take of the foot of the screen, standing on the indicator. */
const TABS = 62 + INSET

test("Back keeps the flow header's line and a mouse target on a desk", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNewProject(page)
  await page.goto("/deploy/new")
  const back = page.locator("[data-slot=flow-header]").getByRole("link", { name: "Deployments" })
  await expectPressBox(back, 24)
  expect((await back.boundingBox())!.height).toBe(20)
})

test.describe("under a finger", () => {
  test.use({ viewport: PHONE, hasTouch: true })

  test("the project address can be tapped above or below its text", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7")
    const header = page.locator("[data-slot=project-header]")
    await expectPressBox(header.getByRole("link", { name: /api\.example\.test/ }))
  })

  test("the GitHub account switcher keeps its press box on the single line of facts", async ({
    page,
  }) => {
    const { calls } = await mockGitHubPage(page)
    await page.goto("/github")
    const account = page.getByRole("button", { name: /Account @mira-dev, switch account/ })
    await expectPressBox(account)
    const box = (await account.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 18)
    const menu = page.getByRole("menu")
    await expectPhoneScreen(menu, "destinations", PHONE.width, PHONE.height)
    await expect(menu.getByRole("menuitemcheckbox", { name: /@mira-dev/ })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    const other = menu.getByRole("menuitemcheckbox", { name: /@mira-work/ })
    await expectPressBox(other)
    await menu.getByRole("menuitem", { name: "Back", exact: true }).tap()
    await expect(account).toBeFocused()
    await expect(page).toHaveURL("/github")

    await choosePageView(page, "Pull requests", true)
    await expect(page).toHaveURL(/[?&]tab=pulls\b/)
    await account.tap()
    await other.tap()
    await expect(page).toHaveURL("/github?account=2&tab=pulls")
    await expect(page.locator("[data-slot=github-reconnect]")).toContainText("mira-work")
    expect(calls.filter((call) => call.path.startsWith("/github/"))).toEqual([])
  })

  test("System users shows Groups and opens Account defaults on a phone", async ({ page }) => {
    await mockSystemUsers(page)
    await page.goto("/system-users")
    await page.getByRole("button", { name: "Groups and defaults" }).tap()
    const menu = page.getByRole("menu")
    await expectPhoneScreen(menu, "destinations", PHONE.width, PHONE.height)
    await expectPressBox(menu.getByRole("menuitem", { name: "Groups", exact: true }))
    const defaults = menu.getByRole("menuitem", { name: "Account defaults" })
    await expectPressBox(defaults)
    await defaults.tap()
    await expect(page).toHaveURL("/system-users/defaults")
    await expect(page.getByLabel("Last for")).toBeVisible()
  })

  test("the proxy module list and route verdict keep separate press boxes", async ({ page }) => {
    await mockOverview(page)
    await page.route("**/api/v1/proxy/modules/**", (route) => json(route, modules))
    await page.goto("/proxy")
    const header = page.locator("[data-slot=host-identity]")
    const missing = header.getByRole("button", { name: /module missing/ })
    const sites = header.getByRole("link", { name: /show sites with an upstream down/ })
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 })
      await expectPressBox(missing)
      await expectPressBox(sites)
    }
  })

  test("both halves of the certificate action take a full press", async ({ page }) => {
    await mockProxy(page, { included: true })
    await page.goto("/proxy/certificates")
    const header = page.locator("[data-slot=host-identity]")
    await expectPressBox(header.getByRole("button", { name: "Issue certificate", exact: true }))
    await expectPressBox(header.getByRole("button", { name: "Other ways to get a certificate" }))
  })

  test("the first and last settings destinations take a full press, including after rotation", async ({
    page,
  }) => {
    await mockProxy(page, { included: true })
    await page.goto("/proxy/sites/app.example.com?tab=settings")
    const parts = page.getByRole("navigation", { name: "Parts of the settings" })
    const trigger = parts.getByRole("combobox", { name: "Settings section" })
    await trigger.scrollIntoViewIfNeeded()
    await expectPressBox(trigger)
    await trigger.tap()
    const screen = page.getByRole("dialog", { name: "Settings section" })
    const choices = screen.getByRole("option")
    await expect(choices).toHaveCount(7)
    for (const viewport of [PHONE, { width: 667, height: 375 }]) {
      await page.setViewportSize(viewport)
      await expectPhoneScreen(screen, "destinations", viewport.width, viewport.height)
      for (const choice of await choices.all()) {
        await choice.scrollIntoViewIfNeeded()
        await expectPressBox(choice)
      }
    }
    await choices.last().tap()
    await expect(screen).toHaveCount(0)
    await expect(page).toHaveURL(/view=file$/)
    await choosePageView(page, "Logs", true)
    const mode = page.getByRole("navigation", { name: "Log view" }).getByRole("button").first()
    await mode.scrollIntoViewIfNeeded()
    await expectPressBox(mode)
  })

  test("compact tabs in a tablet's log pane take a full press", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1000 })
    await mockOverview(page)
    await page.goto("/proxy")
    const logs = page.getByRole("tablist", { name: "Log views" })
    const tab = logs.getByRole("tab", { name: "Log files" })
    await tab.scrollIntoViewIfNeeded()
    await expectPressBox(tab)
    expect(await logs.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  })

  test("a short way back and the detail's adjacent action both take a full press", async ({
    page,
  }) => {
    await mockDNSServicePage(page)
    await page.goto("/network/dns/services/dns-fixture")
    await expect(page.locator("[data-slot=dns-engine-header]")).toContainText("Fixture DNS")
    const line = page.locator("[data-slot=page-context]")
    const back = line.getByRole("link", { name: "DNS", exact: true })
    await expect(back).toHaveAttribute("href", "/network/dns?tab=services")
    await expectPressBox(back)
    await expectPressBox(line.getByRole("button", { name: "Refresh native reading" }))
  })

  test("Back in a setup takes a full press without moving the question", async ({ page }) => {
    await mockNewProject(page)
    await page.goto("/deploy/new")
    const back = page.locator("[data-slot=flow-header]").getByRole("link", { name: "Deployments" })
    await expect(back).toHaveAttribute("href", "/deploy")
    await expectPressBox(back)
    expect((await back.boundingBox())!.height).toBe(20)
  })
})

// Read the stack as a CSS length, just as the toast above it does.
async function stackTop(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement("div")
    probe.style.cssText = "position:fixed;visibility:hidden;height:var(--bottom-stack, 0px)"
    document.body.append(probe)
    const top = innerHeight - probe.getBoundingClientRect().height
    probe.remove()
    return top
  })
}

test.describe("above a phone's home indicator", () => {
  test.use({ viewport: PHONE, hasTouch: true, contextOptions: { reducedMotion: "reduce" } })
  test.beforeEach(async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "the inset is emulated through Chromium's protocol")
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: INSET } })
  })

  test("the last control scrolls clear of a wrapped Save and the space returns after saving", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const { calls } = await mockGitHubRepo(page)
    await page.goto(SETTINGS)
    const column = page.locator("[data-slot=settings-column]")
    // This tab owns its scrolling surface inside the fixed workspace.
    const reading = column.locator("..")
    const foot = TABS + 8
    const columnFoot = Math.max(80, foot) - (foot - 24)
    await expect(reading).toHaveCSS("padding-bottom", `${foot}px`)
    await expect(column).toHaveCSS("padding-bottom", `${columnFoot}px`)
    await column.getByLabel("Description").fill("Orders and refunds")
    const bar = page.locator("[data-slot=floating-bar]")
    const save = bar.getByRole("button", { name: "Save", exact: true })
    await expectPressBox(save)
    const frame = (await bar.getByRole("region").boundingBox())!
    expect(frame.height).toBeGreaterThan(80)
    expect(640 - frame.y - frame.height).toBeCloseTo(TABS + 16, 0)
    await expect.poll(() => stackTop(page)).toBeCloseTo(frame.y, 0)
    const bottom = (node: Locator) =>
      node.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom))
    expect((await bottom(reading)) + (await bottom(column))).toBeCloseTo(24 + 640 - frame.y + 8, 0)
    await page
      .getByRole("tabpanel")
      .filter({ has: column })
      .evaluate((view) => {
        view.scrollTop = view.scrollHeight
      })
    const last = column.getByRole("button", { name: "Delete", exact: true })
    await expectPressBox(last)
    const end = (await last.boundingBox())!
    expect(end.y + end.height).toBeLessThanOrEqual(frame.y - 8)
    await save.tap()
    await expect.poll(() => calls.filter((call) => call.method === "PATCH")).toHaveLength(1)
    await expect(bar).toHaveCount(0)
    await expect(reading).toHaveCSS("padding-bottom", `${foot}px`)
    await expect(column).toHaveCSS("padding-bottom", `${columnFoot}px`)
    await expect.poll(() => stackTop(page)).toBe(640 - TABS)
  })

  test("a scrolling page and its settings column reserve a wrapped bar only once", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 })
    await mockSystemUsers(page)
    await page.goto("/system-users/defaults")
    const foot = TABS + 8
    const columnFoot = Math.max(80, foot) - (foot - 24)
    const frame = page.locator("[data-slot=page]")
    const column = frame.locator(".settings-column").filter({ has: page.getByLabel("Last for") })
    await expect(frame).toHaveCSS("padding-bottom", `${foot}px`)
    await expect(column).toHaveCSS("padding-bottom", `${columnFoot}px`)
    await page.getByLabel("Last for").fill("180")
    const bar = page.getByRole("region", { name: "Save changes" })
    await expect(bar).toContainText("1 unsaved change")
    await risen(page)
    const top = (await bar.boundingBox())!.y
    await expect.poll(() => stackTop(page)).toBeCloseTo(top, 0)
    const bottom = (node: Locator) =>
      node.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom))
    expect((await bottom(frame)) + (await bottom(column))).toBeCloseTo(24 + 640 - top + 8, 0)
    await bar.getByRole("button", { name: "Discard" }).tap()
    await expect(frame).toHaveCSS("padding-bottom", `${foot}px`)
    await expect(column).toHaveCSS("padding-bottom", `${columnFoot}px`)
  })

  test("a change to the inset alone updates the space above a pending save", async ({ page }) => {
    await mockGitHubRepo(page)
    await page.goto(SETTINGS)
    await page.getByLabel("Description").fill("A draft")
    await choosePageView(page, "Issues")
    const bar = page.getByRole("region", { name: "Save changes" })
    await expect(bar).toBeVisible()
    await risen(page)
    const cdp = await page.context().newCDPSession(page)
    const top = (await bar.boundingBox())!.y
    await expect.poll(() => stackTop(page)).toBeCloseTo(top, 0)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 0 } })
    // With no indicator under them the tabs keep the page's own gutter.
    await expect.poll(() => stackTop(page)).toBeCloseTo(top + INSET - 20, 0)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: INSET } })
    await expect.poll(() => stackTop(page)).toBeCloseTo(top, 0)
  })

  test("a repository draft leaves the last commit action reachable after rotation", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(SETTINGS)
    await page.getByLabel("Description").fill("A draft")
    await choosePageView(page, "Commits", true)
    const bar = page.locator("[data-slot=floating-bar]")
    const older = page.getByRole("button", { name: "Show older" })
    await expect(older).toBeVisible()

    for (const viewport of [
      { width: 320, height: 568 },
      { width: 568, height: 320 },
    ]) {
      await page.setViewportSize(viewport)
      // Both the history and the frame can scroll on a short phone. The
      // last action must clear Save after both have reached their limits.
      await expect
        .poll(async () => {
          await older.evaluate((button) =>
            button.scrollIntoView({ block: "end", behavior: "instant" }),
          )
          const button = (await older.boundingBox())!
          return Math.round((await bar.boundingBox())!.y - button.y - button.height)
        })
        .toBeGreaterThanOrEqual(8)
      await expectPressBox(older)
    }
    await older.tap()
    await expect(older).toBeHidden()
    await bar.getByRole("button", { name: "Discard" }).tap()
    await expect(bar).toHaveCount(0)
  })

  test("a draft over a pane stands on the tabs and a press answers before selection", async ({
    page,
  }) => {
    await mockGitHubRepo(page)
    await page.goto(SETTINGS)
    await page.getByLabel("Description").fill("A draft")
    await choosePageView(page, "Commits", true)
    const pane = page.getByRole("navigation", { name: "Commits", exact: true })
    const other = pane.getByRole("button", { name: "Branches" })
    await expect(other).toBeVisible()
    const tabs = (await tabBar(page).boundingBox())!
    expect(PHONE.height - tabs.y).toBeCloseTo(TABS, 0)
    const bar = page.locator("[data-slot=floating-bar]")
    await expect(bar).toHaveCSS("bottom", `${TABS + 16}px`)
    await expectPressBox(bar.getByRole("button", { name: "Save", exact: true }))
    const lit = () => other.evaluate((el) => getComputedStyle(el).opacity)
    const idle = await lit()
    await other.hover()
    await page.mouse.down()
    try {
      await expect.poll(lit).not.toBe(idle)
      await expect(other).not.toHaveAttribute("aria-current", "page")
    } finally {
      await page.mouse.up()
    }
    await expect(other).toHaveAttribute("aria-current", "page")
    await expect.poll(lit).toBe(idle)
    await bar.getByRole("button", { name: "Discard" }).tap()
    await expect.poll(() => stackTop(page)).toBeCloseTo(tabs.y, 0)
  })

  test("a dock stands above the tabs, on a page that scrolls and on a workbench", async ({
    page,
  }) => {
    await mockRemoteDesktop(page)
    await page.routeWebSocket(
      /\/api\/v1\/remote-desktop\/computers\/[0-9a-f]+\/session/,
      (socket) => {
        socket.send(instruction("", "6b1e3b54-6f2c-4d55-a0a2-5c7cf1c4b8d9"))
        socket.send(instruction("size", "0", "1280", "720") + instruction("sync", "1"))
      },
    )
    await page.route("**/api/v1/files/places", (route) =>
      route.fulfill({ json: { home: "/", roots: ["/"], places: [], bookmarks: [] } }),
    )
    await page.route("**/api/v1/files/list**", (route) =>
      route.fulfill({ json: { path: "/", entries: [], roots: ["/"] } }),
    )
    await page.goto(`/remote-desktop/${OFFICE}`)
    await expect(page.getByRole("application", { name: "The screen of office-pc" })).toBeVisible()
    await page
      .getByRole("navigation", { name: "Remote session" })
      .getByRole("button", { name: "Computers" })
      .tap()
    await page
      .getByRole("navigation", { name: "Computers" })
      .getByRole("link", { name: "Computers", exact: true })
      .tap()
    const dock = page.getByRole("complementary", { name: "Remote sessions" })
    await expect(dock).toContainText("office-pc")
    const bottom = () => dock.evaluate((el) => el.getBoundingClientRect().bottom)
    await expect.poll(bottom).toBeCloseTo(PHONE.height - TABS - 12, 0)
    await expect.poll(() => stackTop(page)).toBeCloseTo((await dock.boundingBox())!.y, 0)
    // The held session remains mounted behind the current page.
    const frame = page.locator("[data-slot=page]").filter({ visible: true })
    const clearance = PHONE.height - (await dock.boundingBox())!.y + 8
    await expect(frame).toHaveCount(1)
    await expect
      .poll(() => frame.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom)))
      .toBeCloseTo(clearance, 0)
    await navigationButton(page).tap()
    await page
      .getByRole("navigation", { name: "Sidebar" })
      .getByRole("link", { name: "Files", exact: true })
      .tap()
    await expect(page.getByRole("navigation", { name: "Files", exact: true })).toBeVisible()
    await expect(frame).toHaveCSS("padding-bottom", "0px")
    await expect.poll(bottom).toBeCloseTo((await tabBar(page).boundingBox())!.y - 12, 0)
    await expect.poll(() => stackTop(page)).toBeCloseTo((await dock.boundingBox())!.y, 0)
    const shortcuts = page.getByRole("button", { name: "Files shortcuts", exact: true })
    await expectPressBox(shortcuts)
    await shortcuts.tap()
    const help = page.getByRole("dialog", { name: "Files shortcuts" })
    await expect(help).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(shortcuts).toBeFocused()

    // In portrait the dock clears both cutouts, on the tab bar's own edges. In
    // landscape it folds to one control and the open panel must clear the same
    // safe edges.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { left: 40, right: 44, bottom: INSET },
    })
    await expect.poll(() => dock.evaluate((el) => el.getBoundingClientRect().left)).toBe(40)
    expect((await tabBar(page).boundingBox())!.x).toBe(40)
    await page.setViewportSize({ width: 844, height: 390 })
    const open = page.getByRole("button", { name: "Remote sessions" })
    await expectPressBox(open)
    await expect(dock).toHaveCount(0)
    await open.tap()
    const screen = page.getByRole("dialog", { name: "Remote sessions", exact: true })
    await expectPhoneScreen(screen, "task", 844, 390)
    await expectPressBox(screen.getByRole("button", { name: "Close", exact: true }))
    await expectPressBox(dock.getByRole("link", { name: "Open office-pc" }))
    const rect = (await dock.boundingBox())!
    expect(rect.x).toBeGreaterThanOrEqual(40)
    expect(rect.x + rect.width).toBeLessThanOrEqual(844 - 44)
    expect(rect.y + rect.height).toBeLessThanOrEqual(390 - INSET)
    await page.keyboard.press("Escape")
    await expect(open).toBeFocused()
  })
})

test.describe("Pressing a short name in the header", () => {
  test.use({ viewport: PHONE, hasTouch: true })

  test("a tunnel's three-letter link has a full target beside its state", async ({ page }) => {
    await mockNetwork(page)
    await page.goto("/network/vpn")
    const header = page.locator("[data-slot=tunnel-identity]")
    await expectPressBox(header.getByRole("link", { name: "wg0", exact: true }))
    await expectPressBox(header.getByRole("button", { name: "Add a device", exact: true }))
  })

  test("a short stack name can be tapped above and below its fact after rotation", async ({
    page,
  }) => {
    await mockNetworkPage(page)
    await page.goto("/docker/networks/shop_backend")
    const header = page.locator("[data-slot=network-identity]")
    const stack = header.getByRole("link", { name: "shop", exact: true })
    await expectPressBox(stack)
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPressBox(stack)
    const box = (await stack.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y - 10)
    await expect(page).toHaveURL(/\/docker\/stacks\/shop$/)
  })
})

for (const hasTouch of [true, false]) {
  test.describe(`Wrapped proxy facts with a ${hasTouch ? "finger" : "mouse"}`, () => {
    test.use({ hasTouch })
    test("links keep their press area clear of the next line", async ({ page }) => {
      await mockOverview(page)
      await page.route("**/api/v1/proxy/modules/**", (route) => json(route, modules))
      await page.goto("/proxy")
      const header = page.locator("[data-slot=host-identity]")
      const missing = header.getByRole("button", { name: /module missing/ })
      const links = header.getByRole("link")
      await expect(links.first()).toBeVisible()
      for (const width of [640, 844, 1024]) {
        await page.setViewportSize({ width, height: 768 })
        await expectPressBox(missing, hasTouch ? 44 : 24)
        for (const link of await links.all()) await expectPressBox(link, hasTouch ? 44 : 24)
      }
    })
  })
}
