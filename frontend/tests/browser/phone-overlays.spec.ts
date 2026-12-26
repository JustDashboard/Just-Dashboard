import { expect, test, type Locator } from "@playwright/test"
import { mockCommandSearch } from "./command-search-fixture"
import { mockContainerPage, N8N } from "./container-page-fixture"
import { mockProject } from "./deploy-fixture"
import { mockProxy } from "./proxy-fixtures"

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

// A focused field can have a perfectly good bounding box *under* a footer.
// Test the actual hit near each edge as well as the browser's focus.
async function expectUsable(field: Locator) {
  await expect(field).toBeFocused()
  await expect
    .poll(() =>
      field.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const x = box.left + box.width / 2
        return [box.top + 1, box.bottom - 1].every((y) => document.elementFromPoint(x, y) === el)
      }),
    )
    .toBe(true)
}

test("the keyboard and rotation keep the whole variable field and its commands reachable", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/7/settings/variables")
  await page.getByRole("button", { name: "Add variable" }).tap()
  const editor = page.getByRole("dialog", { name: "Add variable" })
  await editor.getByLabel("Variable name").fill("DEMO")
  const value = editor.getByLabel("Value", { exact: true })
  await value.fill("sample")
  // Safari can leave the layout at 844px and pan the visible area over it.
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperties(viewport, {
      height: { configurable: true, value: 375 },
      offsetTop: { configurable: true, value: 48 },
    })
    viewport.dispatchEvent(new Event("resize"))
  })
  await expect
    .poll(() =>
      editor.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return [Math.round(box.top), Math.round(box.height)]
      }),
    )
    .toEqual([48, 375])
  await expectUsable(value)
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Reflect.deleteProperty(viewport, "height")
    Reflect.deleteProperty(viewport, "offsetTop")
    viewport.dispatchEvent(new Event("resize"))
  })
  // A keyboard that resizes the layout and a turn into landscape.
  for (const width of [390, 360, 812]) {
    await page.setViewportSize({ width, height: 375 })
    await expectUsable(value)
    await expect(editor.getByRole("button", { name: "Cancel" })).toBeInViewport({ ratio: 1 })
    await expect(editor.getByRole("button", { name: "Add variable" })).toBeInViewport({ ratio: 1 })
  }
  await editor.getByRole("button", { name: "Cancel" }).tap()
  await expect(editor).toHaveCount(0)
  await page.getByRole("button", { name: "Add variable" }).tap()
  await expect(value).toHaveValue("")
})

test("Back dismisses only the top layer, preserving a variable draft without recording its value", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/7/settings/general")
  await expect(page.getByRole("form", { name: "Source" })).toBeVisible()
  await page.getByRole("button", { name: "Toggle the sidebar", exact: true }).tap()
  await page.getByRole("link", { name: /^Variables/ }).tap()
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/variables$/)
  const add = page.getByRole("button", { name: "Add variable" })
  await add.tap()
  const editor = page.getByRole("dialog", { name: "Add variable" })
  const name = editor.getByLabel("Variable name")
  const value = editor.getByLabel("Value", { exact: true })
  await name.fill("DEMO")
  const sample = "sample-for-memory-only"
  await value.fill(sample)

  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await expect(palette.getByRole("combobox", { name: "Search dashboard" })).toBeFocused()
  // The top layer handles this step without loading another document.
  await page.evaluate(() => history.back())
  await expect(palette).toHaveCount(0)
  await expectUsable(value)

  await page.evaluate(() => history.back())
  await expect(editor).toHaveCount(0)
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/variables$/)
  await expect(add).toBeFocused()
  await add.tap()
  await expect(name).toHaveValue("DEMO")
  await expect(value).toHaveValue(sample)
  expect(
    await page.evaluate(
      (text) =>
        JSON.stringify([location.href, history.state, localStorage, sessionStorage]).includes(text),
      sample,
    ),
  ).toBe(false)
  await editor.getByRole("button", { name: "Cancel" }).tap()
  await expect(editor).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/general$/)
  await page.goForward()
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/variables$/)
  await expect(add).toBeVisible()
  await expect(editor).toHaveCount(0)
})

test("search has a touch Cancel and leaves the route history to the chosen result", async ({
  page,
}) => {
  const traffic = await mockCommandSearch(page)
  await page.goto("/account")
  const search = page.getByRole("button", { name: "Search", exact: true })
  await search.tap()
  const palette = page.getByRole("dialog", { name: "Command palette" })
  const input = palette.getByRole("combobox", { name: "Search dashboard" })
  await input.fill("shop")
  await page.setViewportSize({ width: 360, height: 375 })
  await expectUsable(input)
  const cancel = palette.getByRole("button", { name: "Cancel" })
  await expect(cancel).toBeInViewport({ ratio: 1 })
  await cancel.tap()
  await expect(palette).toHaveCount(0)
  await expect(search).toBeFocused()

  await search.tap()
  await expect(input).toHaveValue("")
  await input.fill("domain: shop.example.com")
  await palette.getByRole("option", { selected: true }).filter({ hasText: "shop-ingress" }).tap()
  await expect(page).toHaveURL(/\/proxy\/sites\/shop-ingress$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/account$/)
  await expect(palette).toHaveCount(0)
  expect(traffic.mutations).toEqual([])
})

test.describe("on a landscape phone", () => {
  test.use({ viewport: { width: 667, height: 375 }, contextOptions: { reducedMotion: "reduce" } })

  test("a panned keyboard leaves an entire search result reachable", async ({ page }) => {
    await mockCommandSearch(page)
    await page.goto("/account")
    await page.getByRole("button", { name: "Search", exact: true }).tap()
    const palette = page.getByRole("dialog", { name: "Command palette" })
    const input = palette.getByRole("combobox", { name: "Search dashboard" })
    await input.fill("domain: shop.example.com")
    const site = palette.getByRole("option", { selected: true }).filter({ hasText: "shop-ingress" })
    await expect(site).toBeVisible()
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 184 },
        offsetTop: { configurable: true, value: 32 },
      })
      viewport.dispatchEvent(new Event("resize"))
    })
    await expect(palette).toHaveCSS("top", "48px")
    await expectUsable(input)
    await site.scrollIntoViewIfNeeded()
    await expect(site).toBeInViewport({ ratio: 1 })
    const box = (await site.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(32)
    expect(box.y + box.height).toBeLessThanOrEqual(32 + 184)
    await site.tap()
    await expect(page).toHaveURL(/\/proxy\/sites\/shop-ingress$/)
  })

  test("the last terminal setting scrolls into reach inside its popover", async ({ page }) => {
    await mockContainerPage(page)
    // Settings can already be in use when a slow container finally opens its shell.
    let connect!: () => void
    const pending = new Promise<void>((resolve) => {
      connect = resolve
    })
    await page.routeWebSocket(/\/api\/v1\/docker\/containers\/[0-9a-f]+\/exec/, async (socket) => {
      await pending
      socket.send(Buffer.from("ready"))
    })
    await page.goto(`/docker/containers/${N8N}?tab=shell`)
    await page.getByRole("button", { name: "Terminal settings" }).tap()
    const settings = page.locator("[data-slot=popover-content]")
    const last = settings.getByRole("slider", { name: "Terminal scrollback" })
    await expect(settings).toBeInViewport({ ratio: 1 })
    await expect(settings.getByRole("switch", { name: "Copy on select" })).toBeInViewport({
      ratio: 1,
    })
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport({ ratio: 1 })
    await last.focus()
    connect()
    await expect(page.locator(".xterm-rows")).toContainText("ready")
    await expect(last).toBeFocused()
    await page.keyboard.press("ArrowRight")
    await expect(settings).toBeVisible()
  })

  test("the drawer follows a pan and one scroll reaches the account below the last row", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the inset is emulated through Chromium's protocol")
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { left: 44, top: 20, bottom: 24 },
    })
    await mockCommandSearch(page)
    await page.goto("/account")
    await page.getByRole("button", { name: "Toggle the sidebar" }).tap()
    const drawer = page.getByRole("dialog", { name: "Sidebar" })
    await expect(drawer).toBeVisible()
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 318 },
        offsetTop: { configurable: true, value: 36 },
      })
      viewport.dispatchEvent(new Event("scroll"))
    })
    // The overlay already subtracts both vertical insets. The notch adds
    // space alongside the 18rem rail, leaving its usable width intact.
    await expect(drawer).toHaveCSS("top", "56px")
    await expect(drawer).toHaveCSS("height", "274px")
    await expect(drawer).toHaveCSS("width", "332px")
    const head = drawer.getByRole("banner")
    await expect(head).toBeInViewport({ ratio: 1 })
    const search = drawer.getByRole("button", { name: "Search", exact: true })
    await expect(search).toHaveAttribute("aria-keyshortcuts", /K/i)
    await expect(search.locator("..").locator("kbd:visible")).toHaveCount(0)
    expect((await head.boundingBox())!.x).toBeGreaterThanOrEqual(44)
    expect(
      await drawer.evaluate(
        (el) =>
          [...el.querySelectorAll("*")].filter(
            (child) =>
              child.scrollHeight > child.clientHeight &&
              ["auto", "scroll"].includes(getComputedStyle(child).overflowY),
          ).length,
      ),
    ).toBe(1)
    const account = drawer.getByRole("button", { name: /account menu/ })
    await account.scrollIntoViewIfNeeded()
    await expect(account).toBeInViewport({ ratio: 1 })
    const navigation = (await drawer.getByRole("navigation", { name: "Sidebar" }).boundingBox())!
    const foot = (await account.boundingBox())!
    expect(navigation.y + navigation.height).toBeLessThanOrEqual(foot.y)
    expect(foot.y + foot.height).toBeLessThanOrEqual(36 + 318 - 24)
  })

  test("a centred form and search both clear a cutout on just one side", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the inset is emulated through Chromium's protocol")
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { right: 44 } })
    await mockProxy(page, { included: true })
    await page.goto("/proxy/sites")
    await page.getByRole("button", { name: "More site actions" }).tap()
    await page.getByRole("menuitem", { name: "Import" }).tap()
    const form = page.getByRole("dialog", { name: "Import a site" })
    await expect(form.getByRole("button", { name: "Cancel" })).toBeInViewport({ ratio: 1 })
    await expect
      .poll(() => form.evaluate((el) => el.getBoundingClientRect().right))
      .toBeLessThanOrEqual(667 - 44)
    await form.getByRole("button", { name: "Cancel" }).tap()
    await expect(form).toHaveCount(0)
    await page.getByRole("banner").getByRole("button", { name: "Search", exact: true }).tap()
    const palette = page.getByRole("dialog", { name: "Command palette" })
    await expect(palette.getByRole("combobox")).toBeFocused()
    await expect
      .poll(() => palette.evaluate((el) => el.getBoundingClientRect().right))
      .toBeLessThanOrEqual(667 - 44)
  })

  test("search keeps the top line and full touch targets while a source recovers", async ({
    page,
  }) => {
    await mockCommandSearch(page)
    await page.goto("/account")
    await page.route(
      "**/api/v1/proxy/vhosts",
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Unavailable" } },
        }),
      { times: 1 },
    )
    await page.getByRole("button", { name: "Search", exact: true }).tap()
    const palette = page.getByRole("dialog", { name: "Command palette" })
    const input = palette.getByRole("combobox", { name: "Search dashboard" })
    await input.fill("domain: shop")
    await expect(palette).toHaveCSS("top", "16px")
    await expectUsable(input)
    const scope = palette.getByRole("group", { name: "Search scope" })
    await expect(scope.getByRole("button", { pressed: true })).toHaveCSS("height", "44px")
    const retry = palette.getByRole("button", { name: "Retry unavailable sources" })
    await expect(retry).toBeInViewport({ ratio: 1 })
    await expect(retry).toHaveCSS("height", "44px")
    const all = palette.getByRole("button", { name: /Search everything for/ })
    await all.scrollIntoViewIfNeeded()
    await expect(all).toHaveCSS("height", "44px")
    await expect(all).toBeInViewport({ ratio: 1 })
    await retry.tap()
    const result = palette.getByRole("option", { selected: true })
    await expect(result).toContainText("shop-ingress")
    await expect(result).toHaveCSS("height", "44px")
    await expect(result).toBeInViewport({ ratio: 1 })
  })
})
