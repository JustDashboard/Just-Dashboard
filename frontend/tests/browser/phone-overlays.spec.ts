import { expect, test, type Locator, type Page } from "@playwright/test"
import { mockCommandSearch } from "./command-search-fixture"
import { mockContainerPage, N8N } from "./container-page-fixture"
import { mockProject } from "./deploy-fixture"
import { mockNetwork } from "./network-fixture"
import { overrides as gatewayOverrides } from "./network-gateway-fixture"
import { mockProxy } from "./proxy-fixtures"
import { home, mockViewing, openFolder, text } from "./files-viewing-fixture"
import { expectPressBox } from "./press-box"
import { expectPhoneScreen } from "./phone-screen"

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

test("short touch keeps the app strip at one control height with enlarged text", async ({
  page,
}) => {
  await mockCommandSearch(page)
  await page.goto("/account")
  const sidebar = page.getByRole("button", { name: "Toggle the sidebar" })
  await expect(sidebar).toBeVisible()
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  for (const [width, height] of [
    [844, 390],
    [568, 320],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    const strip = page.getByRole("banner").filter({ has: sidebar })
    await expect(strip).toBeVisible()
    await expect.poll(() => strip.evaluate((el) => el.clientHeight)).toBe(48)
    await expectPressBox(sidebar)
    await expectPressBox(strip.getByRole("button", { name: "Search", exact: true }))
  }
})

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
  await expectPhoneScreen(editor, "task", 390, 375, 48)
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
    await expectPhoneScreen(editor, "task", width, 375)
    await expectUsable(value)
    for (const name of ["Cancel", "Add variable"]) {
      const button = editor.getByRole("button", { name, exact: true })
      await expect(button).toBeInViewport({ ratio: 1 })
      await expectPressBox(button)
    }
  }
  await editor.getByRole("button", { name: "Cancel" }).tap()
  await expect(editor).toHaveCount(0)
  await page.getByRole("button", { name: "Add variable" }).tap()
  await expect(value).toHaveValue("")
})

test("a field above the keyboard keeps its label, and what is wrong with it", async ({ page }) => {
  await mockNetwork(page, [], { overrides: gatewayOverrides })
  await page.route("**/api/v1/network/gateway/preview", (route) =>
    route.fulfill({ json: { valid: true, impacts: [], flows: [] } }),
  )
  const wrong = "203.0.113.0/40 is not a network: the prefix is 0 to 32."
  await page.route("**/api/v1/network/gateway/forwards", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 400,
          json: { error: { code: "bad_request", message: wrong, field: "sources" } },
        })
      : route.fallback(),
  )
  await page.goto("/network/gateway")
  await page.getByRole("button", { name: "Forward a port" }).first().tap()
  const sheet = page.getByRole("dialog")
  await sheet.getByLabel("Name").fill("Grafana")
  await sheet.getByLabel("Public port").fill("3000")
  await sheet.getByLabel("Target address").fill("10.0.4.12")
  const sources = sheet.getByLabel("Allowed sources")
  await sources.fill("203.0.113.0/40")
  await sheet.getByRole("button", { name: "Forward port" }).tap()
  const refusal = sheet.getByRole("alert").filter({ hasText: wrong })
  await expect(refusal).toBeVisible()

  // The keyboard rises over the form with the refused field already chosen.
  await sources.focus()
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, "height", { configurable: true, value: 375 })
    viewport.dispatchEvent(new Event("resize"))
  })
  await expectPhoneScreen(sheet, "task", 390, 375)
  await expectUsable(sources)
  for (const part of [sheet.getByText("Allowed sources", { exact: true }), refusal])
    await expect(part).toBeInViewport({ ratio: 1 })

  // The next field up is only just in view, its label scrolled out over it.
  const port = sheet.getByLabel("Target port")
  await port.evaluate((el) => {
    let body = el.parentElement!
    while (!/auto|scroll/.test(getComputedStyle(body).overflowY)) body = body.parentElement!
    body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - 1
    el.focus({ preventScroll: true })
  })
  await expectUsable(port)
  await expect(sheet.getByText("Target port", { exact: true })).toBeInViewport({ ratio: 1 })
})

test("the variable editor keeps a field usable above a short keyboard at double text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockProject(page)
  await page.goto("/deploy/7/settings/variables")
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
  await page.getByRole("button", { name: "Add variable" }).tap()
  const editor = page.getByRole("dialog", { name: "Add variable" })
  await editor.getByLabel("Variable name").fill("DEMO")
  const value = editor.getByLabel("Value", { exact: true })
  await value.fill("sample")
  const cancel = editor.getByRole("button", { name: "Cancel" })
  for (const height of [375, 222, 375]) {
    await page.evaluate((height) => {
      const viewport = window.visualViewport!
      Object.defineProperty(viewport, "height", { configurable: true, value: height })
      viewport.dispatchEvent(new Event("resize"))
    }, height)
    await expect.poll(() => editor.evaluate((el) => el.clientHeight)).toBe(height)
    if (height === 222) await expect(editor).toHaveAttribute("data-scroll-form", "")
    else {
      await expect(editor).not.toHaveAttribute("data-scroll-form")
      expect(await value.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(200)
      const generate = editor.getByRole("button", { name: "Generate secret" })
      await expect(generate).toBeInViewport({ ratio: 1 })
      await expect(cancel).toBeInViewport({ ratio: 1 })
      await expect(editor.getByRole("button", { name: "Add variable" })).toBeInViewport({
        ratio: 1,
      })
    }
    await expectUsable(value)
    await expect(value).toHaveValue("sample")
  }
  await cancel.tap()
  await expect(editor).toHaveCount(0)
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
    await expectPhoneScreen(palette, "search", 667, 184, 32)
    await expectUsable(input)
    await site.scrollIntoViewIfNeeded()
    await expect(site).toBeInViewport({ ratio: 1 })
    await expectPressBox(site)
    const box = (await site.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(32)
    expect(box.y + box.height).toBeLessThanOrEqual(32 + 184)
    await site.tap()
    await expect(page).toHaveURL(/\/proxy\/sites\/shop-ingress$/)
  })

  test("settings keep the last terminal slider usable when the shell connects", async ({
    page,
  }) => {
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
    const settings = page.getByRole("dialog", { name: "Terminal settings" })
    await expectPhoneScreen(settings, "task", 667, 375)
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
    await expectPhoneScreen(drawer, "navigation", 667, 318, 36)
    expect(
      await drawer.evaluate((el) => [el.clientLeft, el.clientTop, el.clientWidth, el.clientHeight]),
    ).toEqual([44, 20, 667 - 44, 318 - 20 - 24])
    const head = drawer.getByRole("banner")
    await expect(head).toBeInViewport({ ratio: 1 })
    const search = drawer.getByRole("button", { name: "Search", exact: true })
    await expect(search).toHaveAttribute("aria-keyshortcuts", /K/i)
    await expect(search.locator("..").locator("kbd:visible")).toHaveCount(0)
    const header = (await head.boundingBox())!
    expect(header.x).toBeGreaterThanOrEqual(44)
    expect(header.y).toBeGreaterThanOrEqual(36 + 20)
    await expectPressBox(search)
    await expectPressBox(drawer.getByRole("button", { name: "Back to page" }))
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
    await expectPressBox(account)
    const navigation = (await drawer.getByRole("navigation", { name: "Sidebar" }).boundingBox())!
    const foot = (await account.boundingBox())!
    expect(navigation.y + navigation.height).toBeLessThanOrEqual(foot.y)
    expect(foot.y + foot.height).toBeLessThanOrEqual(36 + 318 - 24)
  })

  test("a form and search fill the screen with their controls clear of a cutout on one side", async ({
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
    // Emulation still reports hits under the cutout. Check the actual controls against its edge.
    const safePress = async (control: Locator) => {
      await expectPressBox(control)
      const box = (await control.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(667 - 44)
    }
    await expectPhoneScreen(form, "task", 667, 375)
    expect(await form.evaluate((el) => el.clientWidth)).toBe(667 - 44)
    const cancel = form.getByRole("button", { name: "Cancel" })
    await expect(cancel).toBeInViewport({ ratio: 1 })
    await safePress(form.getByRole("button", { name: "Close", exact: true }))
    await safePress(form.getByLabel("Site name", { exact: true }))
    await safePress(cancel)
    await cancel.tap()
    await expect(form).toHaveCount(0)
    await page.getByRole("banner").getByRole("button", { name: "Search", exact: true }).tap()
    const palette = page.getByRole("dialog", { name: "Command palette" })
    await expectPhoneScreen(palette, "search", 667, 375)
    expect(await palette.evaluate((el) => el.clientWidth)).toBe(667 - 44)
    const input = palette.getByRole("combobox")
    await expectUsable(input)
    await safePress(input)
    await safePress(palette.getByRole("button", { name: "Cancel" }))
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
    await expectPhoneScreen(palette, "search", 667, 375)
    await expectUsable(input)
    const scope = palette.getByRole("group", { name: "Search scope" })
    await expect(scope.getByRole("button", { pressed: true })).toHaveCSS("height", "44px")
    const retry = palette.getByRole("button", { name: "Retry unavailable sources" })
    await expect(retry).toBeInViewport({ ratio: 1 })
    await expect(retry).toHaveCSS("height", "44px")
    await expectPressBox(retry)
    const all = palette.getByRole("button", { name: /Search everything for/ })
    await all.scrollIntoViewIfNeeded()
    await expect(all).toHaveCSS("height", "44px")
    await expect(all).toBeInViewport({ ratio: 1 })
    await retry.tap()
    const result = palette.getByRole("option", { selected: true })
    await expect(result).toContainText("shop-ingress")
    await expect(result).toHaveCSS("height", "44px")
    await expect(result).toBeInViewport({ ratio: 1 })
    await expectPressBox(result)
    await expectPhoneScreen(palette, "search", 667, 375)
  })
})

const phones = [
  { width: 844, height: 390, insets: { left: 44, right: 44, top: 0, bottom: 21 } },
  { width: 390, height: 844, insets: { left: 0, right: 0, top: 47, bottom: 34 } },
]

for (const { width, height, insets } of phones) {
  test.describe(`${width}×${height} with a cutout and home indicator`, () => {
    test.use({ viewport: { width, height }, contextOptions: { reducedMotion: "reduce" } })

    async function inset(page: Page) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets })
      return cdp
    }

    // Chromium reports hits even behind an emulated cutout. Check both the
    // actual press area and where the portalled surface meets the screen.
    async function checkMenu(surface: Locator, items: Locator) {
      await expect(surface).toBeInViewport({ ratio: 0.99 })
      await expect(items.first()).toBeVisible()
      for (const item of [items.first(), items.last()]) {
        await item.scrollIntoViewIfNeeded()
        await expectPressBox(item)
      }
      const box = (await surface.boundingBox())!
      const clear = {
        left: box.x - insets.left,
        top: box.y - insets.top,
        right: width - insets.right - box.x - box.width,
        bottom: height - insets.bottom - box.y - box.height,
      }
      expect
        .soft(
          Math.min(...Object.values(clear)),
          `Clearance from safe edges: ${JSON.stringify(clear)}`,
        )
        .toBeGreaterThanOrEqual(-0.5)
    }

    test.beforeEach(({ browserName }) => {
      test.skip(browserName !== "chromium", "Chromium emulates safe areas through CDP")
    })

    test("the Sites row menu opens at the right edge without taking an action", async ({
      page,
    }) => {
      await inset(page)
      await mockProxy(page, { included: true })
      await page.goto("/proxy/sites")
      await page.getByRole("button", { name: "More actions for app.example.com" }).tap()
      const menu = page.locator("[data-slot=dropdown-menu-content]")
      await checkMenu(menu, menu.getByRole("menuitem", { disabled: false }))
      await page.keyboard.press("Escape")
      await expect(menu).toBeHidden()
      await expect(page).toHaveURL(/\/proxy\/sites$/)
    })

    test("releasing a long touch leaves the file's menu usable above the bottom edge", async ({
      page,
    }) => {
      const cdp = await inset(page)
      await mockViewing(page, {
        [home]: Array.from({ length: 24 }, (_, i) => ({
          name: `report-${String(i + 1).padStart(2, "0")}.md`,
          ...text("# Report\n"),
        })),
      })
      await openFolder(page)
      const name = page
        .locator("[data-file-listing] [data-file-name]")
        .filter({ hasText: "report-24.md" })
      await name.evaluate((el) => el.scrollIntoView({ block: "end", behavior: "instant" }))
      await expect(name).toBeInViewport({ ratio: 1 })
      const { x, y } = await name.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      const menu = page.locator("[data-slot=context-menu-content]")
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
      try {
        await expect(menu.getByRole("menuitem", { name: /^Rename/ })).toBeVisible()
      } finally {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      }
      await checkMenu(menu, menu.getByRole("menuitem", { disabled: false }))
      await page.keyboard.press("Escape")
      await expect(menu).toBeHidden()
      await expect(name).toBeVisible()
    })

    test("the language picker scrolls to a tappable last option", async ({ page }) => {
      await inset(page)
      const path = `${home}/notes.md`
      const content = "# Notes\nhello\n"
      await mockViewing(page, { [home]: [{ name: "notes.md", ...text(content) }] })
      await page.route("**/api/v1/files/read**", (route) =>
        route.fulfill({
          json: {
            path,
            content,
            size: content.length,
            language: "markdown",
            binary: false,
            modeOctal: "0644",
          },
        }),
      )
      const params = new URLSearchParams({ path, root: home })
      await page.goto(`/files/editor?${params}`)
      const language = page.getByRole("combobox", { name: "File language" })
      await expect(language).toHaveText("markdown")
      await language.tap()
      const list = page.getByRole("listbox")
      await checkMenu(list, list.getByRole("option"))
      await list.getByRole("option", { name: "diff", exact: true }).tap()
      await expect(language).toHaveText("diff")
    })
  })
}

test("resizing during a panel exit leaves the phone page usable", async ({ page }) => {
  await mockProject(page)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto("/deploy/7/settings/domains")
  // Hold the wide exit across the turn, even on a fast machine.
  await page.addStyleTag({
    content: `
    @media (min-width: 64rem) {
      [data-phone-screen="task"][data-state="closed"] { animation-duration: 10s !important }
    }
  `,
  })
  const add = page.getByRole("button", { name: "Add domain", exact: true })
  await add.focus()
  await add.press("Enter")
  const screen = page.locator('[data-phone-screen="task"]')
  await expect(screen).toHaveAttribute("data-state", "open")
  await page.keyboard.press("Escape")
  await expect(screen).toHaveAttribute("data-state", "closed")
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(screen).toHaveCount(0)
  await expect(add).toBeFocused()
  await add.tap()
  await expectPhoneScreen(screen, "task", 390, 844)
  await screen.getByRole("button", { name: "Close", exact: true }).tap()
  await expect(screen).toHaveCount(0)
})
