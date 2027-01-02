import { expect, test, type Page, type Route } from "@playwright/test"
import { mockProject } from "./deploy-fixture"
import { expectGlassBudget } from "./live-glass"
import { navigationButton } from "./navigation-button"
import { expectPressBox } from "./press-box"

/**
 * The shell on a phone, and what the shell owes a keyboard and a screen
 * reader at any width.
 *
 * Below `xl` the rail is a drawer. A tablet opens it from a strip across the
 * top, a phone from More in the tab bar that floats over the foot of every page.
 * A link tapped in the drawer puts it away, every row and control of the three
 * is a finger tall, and neither strip nor bar is inside `<main>`. The rest of
 * this file is the shell's side of the accessibility contract: a way past the
 * rail, a current page that is said as well as drawn, controls named by the
 * words they show, and the switches that hold the product's animations still
 * and its glass solid.
 */

const now = new Date().toISOString()

const session = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    displayName: "Operator",
    avatarVersion: 0,
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: now,
    createdAt: now,
  },
}

function json(route: Route, body: unknown) {
  return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

/** A signed-in shell over an API with nothing in it; later routes win over this one. */
async function mockShell(page: Page) {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, session)
    if (path === "/updates/self") return json(route, { current: "0.9.0", latest: "0.9.0" })
    if (path === "/docker/ping") return json(route, { available: true, serverVersion: "27.0.0" })
    return json(route, [])
  })
}

const drawer = (page: Page) => page.getByRole("dialog", { name: "Sidebar", exact: true })
const rail = (page: Page) => page.getByRole("navigation", { name: "Sidebar" })
const strip = (page: Page) => page.getByRole("banner")
const tabBar = (page: Page) => page.locator('[data-slot="tab-bar"]')
const tabs = (page: Page) => page.getByRole("navigation", { name: "Main", exact: true })
const opener = navigationButton

async function openDrawer(page: Page) {
  await expect(opener(page)).toHaveAttribute("aria-expanded", "false")
  await opener(page).tap()
  await expect(drawer(page)).toBeVisible()
  await expect(opener(page)).toHaveAttribute("aria-expanded", "true")
}

/** The smaller side of each control's box, by name. A finger needs 44. */
function boxes(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((elements) =>
    elements
      .filter((el): el is HTMLElement => el instanceof HTMLElement && el.offsetParent !== null)
      .map((el) => {
        const box = el.getBoundingClientRect()
        return {
          name: el.getAttribute("aria-label") || el.textContent?.trim() || el.dataset.slot || "",
          side: Math.round(Math.min(box.width, box.height) * 100) / 100,
        }
      }),
  )
}

test("enlarging text gives the workspace the rail's width and keeps navigation reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockShell(page)
  await page.goto("/account")
  await expect(rail(page)).toBeVisible()
  await expect(opener(page)).toBeHidden()

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "32px"
  })
  await expect(rail(page)).toBeHidden()
  expect(await page.getByRole("main").evaluate((node) => node.clientWidth)).toBeGreaterThan(1350)
  await opener(page).click()
  await expect(drawer(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(opener(page)).toBeFocused()
  await page.evaluate(() => {
    document.documentElement.style.removeProperty("font-size")
  })
  await expect(rail(page)).toBeVisible()
  await expect(opener(page)).toBeHidden()
})

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  })

  test("navigation fills a phone through rotation and keeps the tablet drawer", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/account")
    await openDrawer(page)

    const screen = drawer(page)
    const back = screen.getByRole("button", { name: "Back to page", exact: true })
    const home = screen.getByRole("link", { name: /Just Dashboard/ })
    for (const [width, height] of [
      [390, 844],
      [844, 390],
    ]) {
      await page.setViewportSize({ width, height })
      await expectPressBox(back)
      await expect
        .poll(() =>
          screen.evaluate((node) => {
            const box = node.getBoundingClientRect()
            return Math.max(
              Math.abs(box.left),
              Math.abs(box.top),
              Math.abs(box.right - innerWidth),
              Math.abs(box.bottom - innerHeight),
            )
          }),
        )
        .toBeLessThanOrEqual(1)
      const arrow = (await back.boundingBox())!
      expect(arrow.x + arrow.width).toBeLessThanOrEqual((await home.boundingBox())!.x)
    }
    await back.tap()
    await expect(screen).toHaveCount(0)
    await expect(opener(page)).toBeFocused()

    await page.setViewportSize({ width: 820, height: 1000 })
    await openDrawer(page)
    await expect(back).toHaveCount(0)
    await expectPressBox(screen.getByRole("button", { name: "Toggle the sidebar" }))
    expect((await screen.boundingBox())!.width).toBeLessThan(820)
  })

  test("Back returns to the group row before leaving navigation and preserves Forward", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/account")
    test.skip(!(await page.evaluate(() => "navigation" in window)), "requires the Navigation API")
    // Leave real entries on both sides of the page while navigating the list.
    for (const [name, path] of [
      ["Account security", "/account/security"],
      ["Sessions", "/account/sessions"],
    ]) {
      await openDrawer(page)
      await rail(page).getByRole("link", { name, exact: true }).tap()
      await expect(page).toHaveURL(path)
      await expect(drawer(page)).toHaveCount(0)
    }
    await page.goBack()
    await expect(page).toHaveURL(/\/account\/security$/)
    await openDrawer(page)
    const all = drawer(page).getByRole("button", { name: "Back to All pages", exact: true })
    await all.tap()
    const monitoring = rail(page).getByRole("button", { name: "Monitoring", exact: true })
    await monitoring.tap()
    await expect(rail(page).getByRole("link", { name: "Metrics", exact: true })).toBeVisible()
    await page.evaluate(() => history.back())
    await expect(monitoring).toBeFocused()
    await expect(page).toHaveURL(/\/account\/security$/)
    await page.evaluate(() => history.back())
    await expect(drawer(page)).toHaveCount(0)
    await expect(opener(page)).toBeFocused()
    await expect(page).toHaveURL(/\/account\/security$/)
    await page.goForward()
    await expect(page).toHaveURL(/\/account\/sessions$/)
  })

  test("a link tapped in the drawer opens its page and puts the drawer away", async ({ page }) => {
    await mockShell(page)
    await page.goto("/account")
    await openDrawer(page)

    await rail(page).getByRole("link", { name: "Account security", exact: true }).tap()
    await expect(page).toHaveURL(/\/account\/security$/)
    await expect(drawer(page)).toHaveCount(0)

    // The row of the page you are already on changes no address, and still
    // means "show me the page".
    await openDrawer(page)
    await rail(page).getByRole("link", { name: "Account security", exact: true }).tap()
    await expect(drawer(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/account\/security$/)
  })

  test("pinning and unpinning stay separate from Search and the shortcut", async ({ page }) => {
    await mockShell(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto("/docker/containers")
    await openDrawer(page)
    const pin = drawer(page).getByRole("button", { name: "Pin current page", exact: true })
    await expectPressBox(drawer(page).getByRole("button", { name: "Search", exact: true }))
    await expectPressBox(pin)
    await pin.tap()
    await rail(page).getByRole("button", { name: "Back to All pages" }).tap()
    const shortcut = rail(page).getByRole("link", { name: "Containers", exact: true })
    const remove = rail(page).getByRole("button", { name: "Unpin Containers" })
    await expectPressBox(shortcut)
    await expectPressBox(remove)
    await remove.tap()
    await expect(shortcut).toHaveCount(0)
    await expect(pin).toBeVisible()
    await expect(drawer(page)).toBeVisible()
  })

  test("a row that only drills into a panel leaves the drawer open", async ({ page }) => {
    await mockShell(page)
    await page.goto("/account")
    await openDrawer(page)

    // Out to everything, into a group that has no page of its own, and into a
    // section of it: three presses that change the list and not the page.
    await rail(page).getByRole("button", { name: "Back to All pages" }).tap()
    await expect(rail(page).getByRole("link", { name: "Overview", exact: true })).toBeVisible()
    const monitoring = rail(page).getByRole("button", { name: "Monitoring", exact: true })
    const all = drawer(page).getByRole("button", { name: "Back to All pages", exact: true })
    await monitoring.press("Enter")
    await expect(all).toBeFocused()
    await expectPressBox(all)
    await all.tap()
    await expect(monitoring).toBeFocused()

    await monitoring.tap()
    await expect(rail(page).getByRole("link", { name: "Metrics", exact: true })).toBeVisible()
    await expect(drawer(page)).toBeVisible()
    await expect(page).toHaveURL(/\/account$/)

    // The page it was opened to find closes it.
    await rail(page).getByRole("link", { name: "Metrics", exact: true }).tap()
    await expect(page).toHaveURL(/\/metrics$/)
    await expect(drawer(page)).toHaveCount(0)
  })

  test("a page opened from the account menu puts the drawer away too", async ({ page }) => {
    await mockShell(page)
    await page.goto("/account")
    await openDrawer(page)
    await drawer(page).getByRole("button", { name: "Operator, admin, account menu" }).tap()
    await page
      .getByRole("menu", { name: "Account", exact: true })
      .getByRole("menuitem", { name: "Sessions", exact: true })
      .tap()
    await expect(page).toHaveURL(/\/account\/sessions$/)
    await expect(drawer(page)).toHaveCount(0)
  })

  test("Pause stays in the menu and choosing the current Profile closes the drawer", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/account")
    await openDrawer(page)
    const account = drawer(page).getByRole("button", { name: "Operator, admin, account menu" })
    await account.evaluate((button: HTMLElement) => button.click())
    const menu = page.getByRole("menu", { name: "Account", exact: true })
    const pause = menu.getByRole("menuitemcheckbox", { name: "Pause animations" })
    await pause.tap()
    await expect(pause).toHaveAttribute("aria-checked", "true")
    await expect(opener(page)).toHaveAttribute("aria-expanded", "true")
    await menu.getByRole("menuitem", { name: "Profile", exact: true }).tap()
    await expect(menu).toHaveCount(0)
    await expect(drawer(page)).toHaveCount(0)
    await expect(opener(page)).toHaveAttribute("aria-expanded", "false")
    await expect(page).toHaveURL(/\/account$/)
  })

  test("Escape gives the keyboard back to More", async ({ page }) => {
    await mockShell(page)
    await page.goto("/account")
    await opener(page).press("Enter")
    await expect(drawer(page)).toBeVisible()
    await expect(opener(page)).toHaveAttribute("aria-expanded", "true")
    await expect(drawer(page).getByRole("button", { name: "Back to page" })).toBeFocused()
    await expect(page.getByRole("tooltip")).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(drawer(page)).toHaveCount(0)
    await expect(opener(page)).toHaveAttribute("aria-expanded", "false")
    await expect(opener(page)).toBeFocused()

    // A control that took focus during the exit slide keeps it.
    await openDrawer(page)
    await page.keyboard.press("Escape")
    const search = tabBar(page).locator('button[aria-label="Search"]')
    await search.focus()
    await expect(drawer(page)).toHaveCount(0)
    await expect(search).toBeFocused()
  })

  test("Back dismisses the drawer before retracing the page, leaving Forward intact", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/account")
    test.skip(!(await page.evaluate(() => "navigation" in window)), "requires the Navigation API")
    await openDrawer(page)
    await rail(page).getByRole("link", { name: "Account security", exact: true }).tap()
    await expect(page).toHaveURL(/\/account\/security$/)
    await expect(drawer(page)).toHaveCount(0)
    await openDrawer(page)
    await drawer(page).getByRole("button", { name: "Operator, admin, account menu" }).tap()
    const menu = page.getByRole("menu", { name: "Account", exact: true })
    await expect(menu).toBeVisible()
    // The overlay consumes the traversal, so there is no navigation to await.
    await page.evaluate(() => history.back())
    await expect(menu).toHaveCount(0)
    await expect(drawer(page)).toBeVisible()
    await expect(page).toHaveURL(/\/account\/security$/)
    await page.evaluate(() => history.back())
    await expect(drawer(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/account\/security$/)
    await expect(opener(page)).toBeFocused()
    await page.goBack()
    await expect(page).toHaveURL(/\/account$/)
    await page.goForward()
    await expect(page).toHaveURL(/\/account\/security$/)
    await expect(drawer(page)).toHaveCount(0)
  })

  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [820, 1000],
  ]) {
    test.describe(() => {
      // Start at the requested size. Firefox can hang resizing a blank mobile page.
      test.use({ viewport: { width, height } })
      const phone = width < 640 || height < 480
      test(`the way into the drawer and its rows are a finger tall at ${width}×${height}`, async ({
        page,
      }) => {
        await mockShell(page)
        await page.goto("/account")
        await expect(opener(page)).toBeVisible()
        await expect(tabBar(page)).toHaveCount(phone ? 1 : 0)
        await expect(strip(page)).toHaveCount(phone ? 0 : 1)
        if (!phone) await expect(strip(page)).toHaveCSS("height", "48px")

        const controls = await boxes(
          page,
          phone
            ? '[data-slot="tab-bar"] :is(a, button)'
            : "header:has([data-slot=sidebar-trigger]) button",
        )
        expect(controls.map((control) => control.name)).toEqual(
          phone
            ? ["Overview", "Projects", "Files", "More pages", "Search"]
            : ["Toggle the sidebar", "Search"],
        )
        for (const control of controls)
          expect(
            control.side,
            `${control.name} opens nothing a finger can press`,
          ).toBeGreaterThanOrEqual(44)

        await openDrawer(page)
        const rows = await boxes(
          page,
          '[data-slot="sidebar"] :is([data-slot="sidebar-menu-button"], [data-slot="sidebar-trigger"], nav > div > button, [aria-label="Search"], [aria-haspopup="menu"])',
        )
        // The way back out, the account's six pages, and the drawer's own three controls.
        expect(rows.length).toBeGreaterThanOrEqual(10)
        for (const row of rows)
          expect(row.side, `${row.name} in the drawer`).toBeGreaterThanOrEqual(44)

        await drawer(page).getByRole("button", { name: "Operator, admin, account menu" }).tap()
        const menu = page.getByRole("menu", { name: "Account", exact: true })
        const choices = menu.locator('[role^="menuitem"]')
        await expect(choices).toHaveCount(phone ? 10 : 9)
        if (phone) {
          await expect(menu).toHaveAttribute("data-phone-screen", "destinations")
          await expect.poll(() => menu.boundingBox()).toEqual({ x: 0, y: 0, width, height })
          await expectPressBox(menu.getByRole("menuitem", { name: "Back", exact: true }))
        }
        const heights = await choices.evaluateAll((items) => items.map((item) => item.clientHeight))
        for (const height of heights) expect(height).toBeGreaterThanOrEqual(44)
        await menu.getByRole("menuitem", { name: "Sign out", exact: true }).scrollIntoViewIfNeeded()
        await expect(menu.getByRole("menuitem", { name: "Sign out", exact: true })).toBeInViewport({
          ratio: 1,
        })
      })
    })
  }

  test("the tab bar is beside the main content, and says which page is on screen", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/account")
    await expect(page.getByRole("main")).toHaveCount(1)
    await expect(page.getByRole("main").getByRole("navigation", { name: "Main" })).toHaveCount(0)
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveCount(1)
    const current = tabs(page).locator("[aria-current]")
    await expect(current).toHaveText("More")
    await expect(current).toHaveAttribute("aria-current", "true")

    await tabs(page).getByRole("link", { name: "Files", exact: true }).tap()
    await expect(page).toHaveURL(/\/files$/)
    await expect(current).toHaveText("Files")
    await expect(current).toHaveAttribute("aria-current", "page")
    // Inside a section its tab stays lit, and it is not the page its link opens.
    await page.goto("/deploy/templates")
    await expect(current).toHaveText("Projects")
    await expect(current).toHaveAttribute("aria-current", "true")
  })

  test("a page shows its name first and its last row scrolls clear of the tab bar", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/account/sessions")
    const title = page.getByRole("heading", { level: 1, name: "Sessions" })
    await expect(title).toBeInViewport({ ratio: 1 })
    expect((await title.boundingBox())!.y).toBeLessThan(60)

    const bar = (await tabBar(page).boundingBox())!
    expect(bar.y + bar.height).toBeLessThan(844)
    const clear = await page.locator("[data-slot=page]").evaluate((held) => {
      const { paddingBottom } = getComputedStyle(held)
      return parseFloat(paddingBottom)
    })
    expect(clear).toBeGreaterThanOrEqual(844 - bar.y)
  })

  test("a page that needs the whole screen has a way back instead of the tab bar", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/files")
    await expect(tabBar(page)).toBeVisible()
    await openDrawer(page)
    await drawer(page).getByRole("link", { name: "Terminal", exact: true }).tap()
    await expect(page).toHaveURL(/\/terminal$/)
    await expect(tabBar(page)).toHaveCount(0)
    const back = page.getByRole("link", { name: "Back to Files", exact: true })
    await expectPressBox(back)
    await back.tap()
    await expect(page).toHaveURL(/\/files$/)
    await expect(tabBar(page)).toBeVisible()

    // Opened straight from a link, there is no last page: the Overview is.
    await page.goto("/terminal")
    await expect(page.getByRole("link", { name: "Back to Overview", exact: true })).toBeVisible()
  })

  test("the tab bar steps aside for the keyboard and comes back with the screen", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/account")
    const field = page.getByRole("main").getByRole("textbox").first()
    await field.tap()
    await expect(field).toBeFocused()
    // A keyboard that is not on screen takes nothing away.
    await expect(tabBar(page)).toBeVisible()
    await expect(tabBar(page)).toBeInViewport({ ratio: 1 })
    const taken = () =>
      page.evaluate(() => document.documentElement.style.getPropertyValue("--bottom-nav") || "0px")
    await expect.poll(taken).not.toBe("0px")
    await page.setViewportSize({ width: 390, height: 480 })
    await expect(tabBar(page)).not.toBeInViewport()
    await expect.poll(taken).toBe("0px")
    await page.setViewportSize({ width: 844, height: 170 })
    await expect(field).toBeFocused()
    await expect(tabBar(page)).not.toBeInViewport()
    await expect.poll(taken).toBe("0px")
    // Dismiss the keyboard without moving the focus out of the field.
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(tabBar(page)).toBeInViewport({ ratio: 1 })
    await expect.poll(taken).not.toBe("0px")
    await expect(field).toBeFocused()
    await page.setViewportSize({ width: 390, height: 480 })
    await expect(tabBar(page)).not.toBeInViewport()
    // What gives the focus back to it brings it back, keyboard or not.
    await tabBar(page).getByRole("button", { name: "Search", exact: true }).focus()
    await expect(tabBar(page)).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(tabBar(page)).toBeInViewport({ ratio: 1 })
  })

  test("the save bar shares the foot with tabs and Search after typing", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/settings/general")
    await expect(tabBar(page)).toBeInViewport({ ratio: 1 })
    const name = page.getByRole("textbox", { name: "Project name", exact: true })
    await name.fill("shop-front")
    await expect(name).toBeFocused()
    await page.setViewportSize({ width: 390, height: 480 })
    await expect(tabBar(page)).not.toBeInViewport()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(tabBar(page)).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole("region", { name: "Save changes" })).toBeInViewport({ ratio: 1 })
    await expectGlassBudget(page, "unsaved project settings after dismissing the keyboard")
  })

  // The name shared its row with the verbs whatever its length, so an address was
  // broken in the middle of a word: "api.example.t" over "est".
  test("a name with no room beside its verbs has a row of its own, whole", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7")
    const line = page.locator("[data-slot=project-header]")
    const name = line.getByText("api.example.test", { exact: true }).first()
    const more = line.getByRole("button").last()
    const lines = () =>
      name.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
      })
    const place = async () => {
      const words = (await name.boundingBox())!
      const verbs = (await more.boundingBox())!
      return words.y >= verbs.y + verbs.height ? "under" : "beside"
    }
    await expect.poll(place).toBe("beside")
    expect(await lines()).toBe(1)
    await page.setViewportSize({ width: 320, height: 640 })
    await expect.poll(place).toBe("under")
    expect(await lines()).toBe(1)
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
    await expect.poll(lines).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await page.evaluate(() => document.documentElement.style.removeProperty("font-size"))
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(place).toBe("beside")
  })

  test("larger text keeps every tab whole at the narrowest width", async ({ page }) => {
    await mockShell(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto("/account")
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "32px"
    })
    const words = tabs(page).locator(":is(a, button) > span")
    await expect(words).toHaveCount(4)
    const at = await words.evaluateAll((all) =>
      all.map((word) => {
        const { left, right } = word.getBoundingClientRect()
        return { left, right }
      }),
    )
    const bar = (await tabs(page).boundingBox())!
    expect(at[0].left).toBeGreaterThanOrEqual(bar.x)
    expect(at[3].right).toBeLessThanOrEqual(bar.x + bar.width)
    for (const [index, word] of at.slice(1).entries())
      expect(word.left - at[index].right).toBeGreaterThanOrEqual(3)
  })
})

test("the first Tab is a way past the rail, and it lands on the page", async ({ page }) => {
  await mockShell(page)
  await page.goto("/account")
  await expect(rail(page)).toBeVisible()

  const skip = page.getByRole("link", { name: "Skip to content", exact: true })
  // In the document for a keyboard, and nowhere on screen until it is used.
  await expect(skip).toBeAttached()
  await expect(skip).not.toBeInViewport()

  await page.keyboard.press("Tab")
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport({ ratio: 1 })
  expect(await skip.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(24)

  await page.keyboard.press("Enter")
  // The focus moves; the address does not.
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeFocused()
  expect(new URL(page.url()).hash).toBe("")

  // The next stop is the page's, not the rail's.
  await page.keyboard.press("Tab")
  expect(
    await page.evaluate(() => Boolean(document.activeElement?.closest("main"))),
    "the stop after the skip link is inside the page",
  ).toBe(true)
  // The heading held the focus for that moment only: a click on the page
  // still focuses nothing, so the keyboard scrolls the pane under the pointer.
  expect(await page.locator("main h1").getAttribute("tabindex")).toBeNull()
  expect(await page.getByRole("main").getAttribute("tabindex")).toBeNull()
})

test("the first stop past the shell is the item’s own way back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockShell(page)
  await page.goto("/processes/4021")
  const heading = page.getByRole("main").getByRole("heading", { level: 1 })
  await expect(heading).toBeVisible()
  await expect(page.locator('[data-slot="process-rail"]')).toHaveCount(0)

  await page.keyboard.press("Tab")
  await page.keyboard.press("Enter")
  await expect(heading).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(
    page.getByRole("main").getByRole("link", { name: "Processes", exact: true }),
  ).toBeFocused()
})

test("the current page is said, and the pointer's fill is not the selection's", async ({
  page,
}) => {
  await mockShell(page)
  await page.goto("/docker/containers")
  const nav = rail(page)
  const current = nav.getByRole("link", { name: "Containers", exact: true })
  await expect(current).toHaveAttribute("aria-current", "page")
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1)

  const fill = (name: string) =>
    nav.getByRole("link", { name, exact: true }).evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished))
      return getComputedStyle(el).backgroundColor
    })

  await page.mouse.move(900, 700)
  const atRest = await fill("Images")
  const selected = await fill("Containers")
  await nav.getByRole("link", { name: "Images", exact: true }).hover()
  const hovered = await fill("Images")
  expect(selected, "the current row has no fill").not.toBe(atRest)
  expect(hovered, "hover paints nothing").not.toBe(atRest)
  expect(hovered, "hover paints the selection's fill").not.toBe(selected)
  // The fill is the only mark: no bar on the leading edge.
  expect(await current.evaluate((el) => getComputedStyle(el, "::before").content === "none")).toBe(
    true,
  )
  // Under the pointer the current row keeps its own fill.
  await current.hover()
  expect(await fill("Containers")).toBe(selected)

  // Out to everything: the section you are inside is lit as the current one
  // of the list, and it is not the page its link opens.
  await nav.getByRole("button", { name: "Back to All pages" }).click()
  await expect(nav.getByRole("link", { name: "Docker", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  )
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(0)
})

/**
 * WCAG 2.5.3, label in name: a control that shows words is named by them, so
 * "click Search" reaches Search. The check is axe's `label-content-name-mismatch`
 * in miniature, over every control of the shell that carries an `aria-label`:
 * the words on screen, with punctuation and what is hidden from assistive
 * technology left out, are in the label.
 */
test("the shell's controls are named by the words they show", async ({ page }) => {
  await mockShell(page)
  await page.goto("/account")
  await expect(rail(page)).toBeVisible()

  const named = await page
    .locator('[data-slot="sidebar"] :is(button, a)[aria-label]')
    .evaluateAll((elements) => {
      const plain = (text: string) =>
        text
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]/gu, "")
          .replace(/\s+/g, " ")
          .trim()
      return elements.map((el) => {
        const words: string[] = []
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          if (!node.parentElement?.closest('[aria-hidden="true"], .sr-only, svg'))
            words.push(node.textContent ?? "")
        return {
          label: plain(el.getAttribute("aria-label") ?? ""),
          shown: plain(words.join(" ")),
        }
      })
    })
  expect(named.map((control) => control.label)).toEqual(
    expect.arrayContaining(["search", "operator admin account menu"]),
  )
  for (const control of named)
    expect(control.label, `"${control.shown}" is not in its control's name`).toContain(
      control.shown,
    )

  // Search is "Search" and nothing more: its keycaps are a picture of the shortcut.
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Search", exact: true }),
  ).toBeVisible()
})

test("Reduce transparency makes the glass solid, and the next load starts that way", async ({
  page,
}) => {
  await mockShell(page)
  await page.goto("/account")
  const panel = page.locator('[data-slot="sidebar-inner"]')
  const face = () => panel.evaluate((el) => getComputedStyle(el).backgroundImage)
  await expect.poll(face).toContain("gradient")

  await page.getByRole("button", { name: "Operator, admin, account menu" }).click()
  const item = page.getByRole("menuitemcheckbox", { name: "Reduce transparency", exact: true })
  await expect(item).toHaveAttribute("aria-checked", "false")
  await item.click()
  await expect(item).toHaveAttribute("aria-checked", "true")
  await expect(page.locator("html")).toHaveAttribute("data-glass", "solid")
  await expect.poll(face).toBe("none")

  // The document's own script restores it: no application script runs here.
  await page.route("**/_next/static/**/*.js", (route) => route.abort())
  await page.goto("/account", { waitUntil: "domcontentloaded" })
  await expect(page.locator("html")).toHaveAttribute("data-glass", "solid")
})

test.describe("Pause animations", () => {
  /**
   * What is moving, by name: every running animation or transition that takes
   * longer than a frame from start to end. A paused page still runs keyframes
   * to their final state, so a sample can catch one in that instant.
   */
  const moving = (page: Page) =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter((animation) => {
          if (animation.playState !== "running") return false
          const whole = Number(animation.effect?.getComputedTiming().activeDuration ?? 0)
          return whole > 16
        })
        .map((animation) =>
          animation instanceof CSSAnimation ? animation.animationName : "transition",
        ),
    )

  async function pause(page: Page) {
    await page.getByRole("button", { name: "Operator, admin, account menu" }).click()
    const menu = page.getByRole("menu", { name: "Account", exact: true })
    const item = menu.getByRole("menuitemcheckbox", { name: "Pause animations", exact: true })
    await expect(item).toHaveAttribute("aria-checked", "false")
    await item.click()
    // The menu stays open, so the mark is seen to change.
    await expect(item).toHaveAttribute("aria-checked", "true")
    await page.keyboard.press("Escape")
    await expect(menu).toHaveCount(0)
  }

  test("holds every animation still, and the next load never starts one", async ({ page }) => {
    await mockShell(page)
    // A read that never answers: the page stays on its loading shape, which
    // pulses for as long as it is on screen.
    await page.route("**/api/v1/docker/containers**", () => {})
    await page.goto("/docker/containers")
    await expect(rail(page)).toBeVisible()
    await expect
      .poll(() => moving(page), "nothing on this page moves to begin with")
      .not.toEqual([])

    await pause(page)
    await expect(page.locator("html")).toHaveAttribute("data-motion", "paused")
    await expect(page.locator("body")).toHaveCSS("transition-duration", "0s")
    await expect.poll(() => moving(page)).toEqual([])

    await page.reload()
    await expect(rail(page)).toBeVisible()
    await expect(page.locator("html")).toHaveAttribute("data-motion", "paused")
    await expect.poll(() => moving(page)).toEqual([])
    // Held, not sampled at a lucky moment.
    // Fixed wait for a non-event: nothing starts moving again.
    await page.waitForTimeout(400)
    expect(await moving(page)).toEqual([])

    // And back: the switch is a switch.
    await page.getByRole("button", { name: "Operator, admin, account menu" }).click()
    const item = page.getByRole("menuitemcheckbox", { name: "Pause animations", exact: true })
    await expect(item).toHaveAttribute("aria-checked", "true")
    await item.click()
    await expect(page.locator("html")).not.toHaveAttribute("data-motion", "paused")
    await page.keyboard.press("Escape")
    await expect.poll(() => moving(page)).not.toEqual([])
  })

  test("is on the page before the app is: the document's own script reads it", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("just-dashboard.motion", "paused"))
    await mockShell(page)
    // No application script runs, so only the inline bootstrap can have set it.
    await page.route("**/_next/static/**/*.js", (route) => route.abort())
    await page.goto("/account", { waitUntil: "domcontentloaded" })
    await expect(page.locator("html")).toHaveAttribute("data-motion", "paused")
  })

  test("is what motion-reduce and motion-safe answer to", async ({ page }) => {
    await mockShell(page)
    await page.goto("/account")
    await expect(rail(page)).toBeVisible()

    // Two classes the product ships (a beam's pulse, a pipeline's still mark),
    // on probes: hidden under reduced motion, and hidden without it.
    const shown = () =>
      page.evaluate(() => {
        const read = (className: string) => {
          const probe = document.createElement("div")
          probe.className = className
          document.body.append(probe)
          const display = getComputedStyle(probe).display
          probe.remove()
          return display !== "none"
        }
        return { reduce: read("motion-reduce:hidden"), safe: read("motion-safe:hidden") }
      })

    expect(await shown()).toEqual({ reduce: true, safe: false })
    await pause(page)
    expect(await shown()).toEqual({ reduce: false, safe: true })
  })
})
