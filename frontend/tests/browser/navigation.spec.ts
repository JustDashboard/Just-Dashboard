import { expect, test, type Page, type Route } from "@playwright/test"
import { deployment, mockProject, project } from "./deploy-fixture"
import { expectPressBoxes } from "./press-box"
import { navigationButton } from "./navigation-button"

/**
 * The sidebar is the navigation, and it is the only navigation.
 *
 * Before 0.6.8 a section was a row that unfolded a second list under it *and* a
 * strip of route tabs across the top of every page in that section, so the six
 * multi-page sections each said where you were twice and the rail could be
 * thirty rows deep. The rail drills into a section now: one list at a time,
 * always the list for where you are. A group — Monitoring, Host admin
 * — is a row with no page of its own that opens a panel of the pages it holds.
 *
 * These are the claims that makes, plus the one it removes. They are
 * written against the rail's landmark rather than against a page's markup,
 * because the point of the change is that the answer to "which pages does this
 * section have" lives in one place.
 */

const now = new Date().toISOString()

const user = {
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

async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

/** A signed-in shell with Docker reachable and nothing else to look at. */
async function mockShell(page: Page, auth = user) {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, auth)
    if (path === "/updates/self") return json(route, { current: "0.6.7", latest: "0.6.7" })
    if (path === "/docker/ping") return json(route, { available: true, serverVersion: "27.0.0" })
    return json(route, [])
  })
}

const rail = (page: Page) => page.getByRole("navigation", { name: "Sidebar" })

test("the account menu supports keyboard navigation and returns focus on Escape", async ({
  page,
}) => {
  await mockShell(page)
  await page.goto("/account")

  const trigger = page.getByRole("button", { name: "Operator, admin, account menu" })
  await trigger.focus()
  await trigger.press("Enter")
  const menu = page.getByRole("menu", { name: "Account", exact: true })
  const profile = menu.getByRole("menuitem", { name: "Profile", exact: true })
  await expect(profile).toBeFocused()
  await expect(profile).toHaveAttribute("aria-current", "page")
  await expect(profile).toHaveCSS("height", "32px")
  await expect(menu.getByText("@operator", { exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Account security 2FA on" })).toBeVisible()

  await profile.press("ArrowDown")
  const security = menu.getByRole("menuitem", { name: "Account security 2FA on" })
  await expect(security).toBeFocused()
  await security.press("Enter")
  await expect(page).toHaveURL(/\/account\/security$/)
  await expect(menu).toHaveCount(0)

  await trigger.press("Enter")
  await expect(security).toHaveAttribute("aria-current", "page")
  await menu.press("Escape")
  await expect(menu).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test("the account menu keeps role visibility, two-factor state and sign out", async ({ page }) => {
  await mockShell(page, {
    ...user,
    capabilities: ["read"],
    user: { ...user.user, role: "readonly", totpEnabled: false },
  })
  let signedOut = false
  await page.route("**/api/v1/auth/logout", async (route) => {
    signedOut = route.request().method() === "POST"
    await json(route, {})
  })
  await page.goto("/account")
  await page.getByRole("button", { name: "Operator, readonly, account menu" }).click()
  const menu = page.getByRole("menu", { name: "Account", exact: true })
  await expect(menu.getByRole("menuitem", { name: "Dashboard users", exact: true })).toHaveCount(0)
  await expect(menu.getByRole("menuitem", { name: "Account security 2FA off" })).toBeVisible()
  await menu.getByRole("menuitem", { name: "Sign out", exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(signedOut).toBe(true)
})

test("uploaded account pictures stay circular in the button and menu", async ({ page }) => {
  await mockShell(page, { ...user, user: { ...user.user, avatarVersion: 1 } })
  await page.route("**/api/v1/account/avatar?*", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  )
  await page.goto("/account")
  // The modal menu hides its trigger from assistive technology while it is open.
  const trigger = page.getByRole("button", {
    name: "Operator, admin, account menu",
    includeHidden: true,
  })
  await trigger.click()
  const menu = page.getByRole("menu", { name: "Account", exact: true })
  for (const image of [trigger.locator("img"), menu.locator("img")]) {
    await expect(image).toBeVisible()
    expect(
      await image.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return (
          Math.abs(box.width - box.height) < 0.1 &&
          parseFloat(getComputedStyle(el).borderRadius) >= box.height / 2
        )
      }),
    ).toBe(true)
  }
})

test("desktop navigation stays expanded despite old preferences and sidebar shortcuts", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("jd.view.state", JSON.stringify({ "shell.sidebar": false }))
    document.cookie = "sidebar_state=false; path=/"
  })
  await mockShell(page)
  await page.goto("/account")
  const sidebar = page.locator('[data-slot="sidebar"][data-state]')
  await expect(sidebar).toHaveAttribute("data-state", "expanded")
  await expect(navigationButton(page)).toHaveCount(0)
  // The old invisible edge button intercepted the first pixels of workspace controls.
  await expect(page.locator('[data-slot="sidebar-rail"]')).toHaveCount(0)
  for (const key of ["Control+b", "Meta+b"]) {
    await page.keyboard.press(key)
    await expect(sidebar).toHaveAttribute("data-state", "expanded")
  }
  await page.reload()
  await expect(sidebar).toHaveAttribute("data-state", "expanded")

  await page.setViewportSize({ width: 390, height: 844 })
  await navigationButton(page).click()
  const drawer = page.getByRole("dialog", { name: "Sidebar", exact: true })
  await expect(drawer).toBeVisible()
  await drawer.getByRole("button", { name: "Back to page", exact: true }).click()
  await expect(drawer).toHaveCount(0)
})

test.describe("the tablet's strip and the phone's navigation screen", () => {
  test.use({ hasTouch: true, viewport: { width: 768, height: 1024 } })

  test("the wordmark fits between the controls even with enlarged text", async ({ page }) => {
    await mockShell(page)
    await page.goto("/account")
    const strip = page.getByRole("banner")
    const open = strip.getByRole("button", { name: "Toggle the sidebar" })
    const search = strip.getByRole("button", { name: "Search", exact: true })
    const logo = strip.getByRole("img", { name: "Just Dashboard" })
    const version = strip.getByText(/^\d+\.\d+\.\d+$/)
    await expect(logo).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    for (const [width, height, scale] of [
      [768, 1024, 100],
      [640, 900, 100],
      [640, 900, 200],
      [1024, 768, 200],
      [1440, 900, 200],
    ]) {
      await page.setViewportSize({ width, height })
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`
      }, scale)
      await expectPressBoxes(open.or(search))
      const left = (await open.boundingBox())!
      const right = (await search.boundingBox())!
      const mark = (await logo.boundingBox())!
      expect(mark.x).toBeGreaterThanOrEqual(left.x + left.width)
      expect(mark.x + mark.width).toBeLessThanOrEqual(right.x)
      expect(await strip.ariaSnapshot()).toMatch(/\d+\.\d+\.\d+/)
      // A compact strip leaves the work in view: only its version grows.
      expect((await strip.boundingBox())!.height).toBe(48)
      expect(mark.height).toBe(28)
      expect(mark.width).toBeCloseTo((28 * 1131) / 256, 0)
      await expect(version).toBeInViewport({ ratio: 1 })
      const number = (await version.boundingBox())!
      expect(number.x + number.width).toBeLessThanOrEqual(right.x)
      // The page and the strip share one ground, with no line between them.
      await expect(strip).toHaveCSS("border-bottom-width", "0px")
    }
  })

  // The phone has no strip: the product's name and the version it runs are the
  // head of the screen More opens.
  test("More's head has the logo and the version, clear of the way back", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 })
    await mockShell(page)
    await page.goto("/account")
    await expect(page.getByRole("banner")).toHaveCount(0)
    await navigationButton(page).tap()
    const drawer = page.getByRole("dialog", { name: "Sidebar", exact: true })
    const home = drawer.getByRole("link", { name: /Just Dashboard/ })
    const close = drawer.getByRole("button", { name: "Back to page" })
    await expect(home).toHaveAccessibleName(/Just Dashboard.*\d+\.\d+\.\d+/)
    for (const scale of [100, 200]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`
      }, scale)
      await expectPressBoxes(home.or(close))
      const mark = (await home.getByRole("img", { name: "Just Dashboard" }).boundingBox())!
      const back = (await close.boundingBox())!
      expect(back.x + back.width).toBeLessThanOrEqual(mark.x)
      expect(mark.x + mark.width).toBeLessThanOrEqual(320)
    }
  })
})

for (const layout of ["expanded", "mobile"] as const) {
  test(`the ${layout} account menu fits the viewport with circular avatar fallbacks`, async ({
    page,
  }) => {
    if (layout === "mobile") await page.setViewportSize({ width: 390, height: 844 })
    await mockShell(page, { ...user, user: { ...user.user, avatarVersion: 1 } })
    await page.route("**/api/v1/account/avatar?*", (route) => route.fulfill({ status: 404 }))
    await page.goto("/account")
    if (layout === "mobile") {
      await navigationButton(page).click()
    }
    const trigger = page.getByRole("button", {
      name: "Operator, admin, account menu",
      includeHidden: true,
    })
    const face = trigger.locator('[data-slot="user-avatar"]')
    // No picture: a silhouette, not letters.
    await expect(face).toHaveText("")
    await expect(face.locator("svg")).toHaveCount(1)
    await trigger.click()
    const menu = page.getByRole("menu", { name: "Account", exact: true })
    await expect(menu).toBeVisible()
    await menu.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished))
    })
    for (const avatar of [face, menu.locator('[data-slot="user-avatar"]')]) {
      expect(
        await avatar.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return (
            Math.abs(box.width - box.height) < 0.1 &&
            parseFloat(getComputedStyle(el).borderRadius) >= box.height / 2
          )
        }),
      ).toBe(true)
    }
    const box = await menu.boundingBox()
    const viewport = page.viewportSize()!
    if (layout === "mobile") {
      expect(box).toEqual({ x: 0, y: 0, ...viewport })
      await expectPressBoxes(menu.getByRole("menuitem", { name: "Back", exact: true }))
    } else {
      const card = (await trigger.boundingBox())!
      expect(Math.abs(box!.x - card.x)).toBeLessThan(1)
      expect(Math.abs(box!.width - card.width)).toBeLessThan(1)
    }
    // No chevron: the silhouette is the only glyph in the card.
    await expect(trigger.locator("svg")).toHaveCount(1)
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.y).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width)
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height)
    if (layout === "mobile") {
      // The row's layout height, not Playwright's box: with the menu at a
      // fractional offset that box came back 43.99997 for a 44px row.
      for (const item of await menu.getByRole("menuitem").all()) {
        const height = await item.evaluate((el) => el.getBoundingClientRect().height)
        expect(height).toBeGreaterThanOrEqual(44)
      }
    }
  })
}

/** The aria-labels the removed strips carried. None of them may come back. */
const STRIPS = ["Section", "Project sections", "Database section", "Project settings"]

async function expectNoStrip(page: Page) {
  for (const label of STRIPS) {
    await expect(page.getByRole("navigation", { name: label })).toHaveCount(0)
  }
}

test("opening a section replaces the rail with that section's pages", async ({ page }) => {
  await mockShell(page)
  await page.goto("/")

  // The top-level list is sections, not their pages: Docker is one row, and
  // Containers is nowhere until you go in.
  await expect(rail(page).getByRole("link", { name: "Docker", exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Containers" })).toHaveCount(0)

  await rail(page).getByRole("link", { name: "Docker", exact: true }).click()
  await expect(page).toHaveURL(/\/docker$/)

  for (const name of [
    "Overview",
    "Containers",
    "Stacks",
    "Images",
    "Volumes",
    "Networks",
    "Events",
  ])
    await expect(rail(page).getByRole("link", { name, exact: true })).toBeVisible()

  // …and the rest of the product is not competing with them.
  await expect(rail(page).getByRole("link", { name: "Metrics" })).toHaveCount(0)
  await expectNoStrip(page)
})

// Network's eighteen pages are read under five headings rather than as one
// flat list, with the overview above them, and every row of the panel is one
// height at the rail's left edge whichever heading it is under.
test("the Network panel groups its pages under headings", async ({ page }) => {
  await mockShell(page)
  await page.goto("/network/traffic")
  const nav = rail(page)
  await expect(nav.getByText("Connectivity", { exact: true })).toBeVisible()
  await expect(nav.getByText("Activity", { exact: true })).toBeVisible()
  await expect(nav.getByText("Diagnostics", { exact: true })).toBeVisible()
  const links = nav.getByRole("link")
  await expect(links).toHaveCount(18)
  await expect(links.first()).toHaveText("Overview")
  const order = await links.allTextContents()
  expect(order.indexOf("Interfaces")).toBeLessThan(order.indexOf("Traffic"))
  expect(order.indexOf("Drift")).toBeLessThan(order.indexOf("Tools"))
  expect(order.at(-1)).toBe("Saved runs")
  const boxes = await Promise.all((await links.all()).map((link) => link.boundingBox()))
  expect(new Set(boxes.map((box) => box!.height)).size).toBe(1)
  expect(new Set(boxes.map((box) => Math.round(box!.x))).size).toBe(1)
})

// The rail's panel name was an 11px eyebrow in the voice of the group labels
// under it, so nothing said which was the panel and which its shelves, and the
// wordmark, the search glass, the labels and the rows' glyphs each started at a
// different inset.
test("the rail keeps one line, a named panel, faint labels and a lit row for here", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockShell(page)
  await page.goto("/network/traffic")
  const nav = rail(page)
  await expect(nav.getByRole("link", { name: "Traffic", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  const sidebar = page.locator('[data-slot="sidebar"][data-state]')
  await sidebar.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished))
  })
  // The wider touch targets leave the desktop rail at its usual density.
  await expect(sidebar.getByRole("button", { name: "Search", exact: true })).toHaveCSS(
    "height",
    "32px",
  )
  await expect(nav.getByRole("button", { name: "Back to All pages" })).toHaveCSS("height", "32px")
  await expect(nav.getByRole("link", { name: "Traffic", exact: true })).toHaveCSS("height", "32px")

  const read = await sidebar.evaluate((root) => {
    // Asked on the glass itself, whose inks are lifted for what shows through it.
    const glass = root.querySelector('[data-slot="sidebar-inner"]')!
    const ink = (className: string) => {
      const probe = document.createElement("span")
      probe.className = className
      glass.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    }
    const left = (el: Element | null | undefined) => (el ? el.getBoundingClientRect().left : NaN)
    const rows = [...root.querySelectorAll<HTMLElement>('[data-sidebar="menu-button"]')]
    const glyph = (row: Element) => row.querySelector(":scope > svg")
    const labels = [...root.querySelectorAll<HTMLElement>('[data-sidebar="group-label"]')]
    const back = root.querySelector<HTMLElement>('button[aria-label^="Back to"]')
    const head = back?.nextElementSibling
    const name = head?.querySelector("span.truncate")
    const current = rows.find((row) => row.getAttribute("aria-current") === "page")
    const resting = rows.find((row) => row !== current)
    return {
      line: {
        wordmark: left(root.querySelector('[data-sidebar="header"] a[href="/"] svg')),
        search: left(root.querySelector('button[aria-label="Search"] svg')),
        back: left(back?.querySelector("svg")),
        head: left(head?.querySelector("svg")),
        labels: labels.map(
          (label) => left(label) + parseFloat(getComputedStyle(label).paddingLeft),
        ),
        rows: rows.map((row) => left(glyph(row))),
        account: left(
          root.querySelector('button[aria-label$="account menu"] [data-slot="user-avatar"]'),
        ),
      },
      head: name && {
        size: parseFloat(getComputedStyle(name).fontSize),
        weight: Number(getComputedStyle(name).fontWeight),
        caps: getComputedStyle(name).textTransform,
      },
      rowSize: Math.max(...rows.map((row) => parseFloat(getComputedStyle(row).fontSize))),
      restingWeights: [
        ...new Set(
          rows.filter((row) => row !== current).map((r) => getComputedStyle(r).fontWeight),
        ),
      ],
      currentWeight: current && getComputedStyle(current).fontWeight,
      rowInks: [...new Set(rows.map((row) => getComputedStyle(row).color))],
      labelInk: [...new Set(labels.map((label) => getComputedStyle(label).color))],
      currentGlyph: current && getComputedStyle(glyph(current)!).color,
      restingGlyph: resting && getComputedStyle(glyph(resting)!).color,
      faint: ink("text-faint"),
      brand: ink("text-brand"),
      foreground: ink("text-foreground"),
      muted: ink("text-muted-foreground"),
      // What each control with a focus ring eases: its ink and its fill.
      eases: Object.fromEntries(
        Object.entries({
          search: root.querySelector('button[aria-label="Search"]')?.parentElement,
          back,
          row: current,
          account: root.querySelector('button[aria-label$="account menu"]'),
        }).map(([part, el]) => [part, el ? getComputedStyle(el).transitionProperty : "missing"]),
      ),
    }
  })

  // One line down the rail, whatever stands on it.
  const { line } = read
  const at = line.rows[0]
  expect(line.labels.length, "Network's shelves are labelled").toBeGreaterThanOrEqual(3)
  for (const [part, x] of Object.entries({
    wordmark: line.wordmark,
    search: line.search,
    back: line.back,
    head: line.head,
    account: line.account,
    ...Object.fromEntries(line.labels.map((x, i) => [`label ${i}`, x])),
    ...Object.fromEntries(line.rows.map((x, i) => [`row ${i}`, x])),
  }))
    expect(Math.abs(x - at), `${part} starts at ${x}, the rows' glyphs at ${at}`).toBeLessThan(0.5)

  // The panel's name is a size above its rows, in its own words, not in caps.
  expect(read.head).toBeTruthy()
  expect(read.head!.size).toBeGreaterThan(read.rowSize)
  expect(read.head!.weight).toBeGreaterThanOrEqual(600)
  expect(read.head!.caps).toBe("none")
  // The labels step back in the faint ink; a row is in the primary one, and the
  // current row says so in its weight as well as its colour.
  expect(read.labelInk).toEqual([read.faint])
  expect(read.rowInks).toEqual([read.foreground])
  expect(read.restingWeights).toEqual(["500"])
  expect(read.currentWeight).toBe("600")
  // Here is the mark's blue; every other glyph is muted.
  expect(read.currentGlyph).toBe(read.brand)
  expect(read.restingGlyph).toBe(read.muted)
  // A control with a focus ring eases its ink and fill, never the ring:
  // `transition-colors` eases `outline-color` too, so the ring faded in after
  // a Tab instead of being there at once (states.md).
  for (const [part, eased] of Object.entries(read.eases)) {
    expect(eased, `${part} is in the rail`).not.toBe("missing")
    expect(eased, `${part} eases ${eased}`).not.toMatch(/outline|\ball\b/)
  }
})

test("a deep link opens with the rail already inside the section", async ({ page }) => {
  await mockShell(page)
  await page.goto("/network/firewall")

  await expect(rail(page).getByRole("link", { name: "Gateway", exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Backups" })).toHaveCount(0)
  await expectNoStrip(page)
})

test("stepping back out shows everything without leaving the page", async ({ page }) => {
  await mockShell(page)
  await page.goto("/docker/images")

  await page.getByRole("button", { name: "Back to All pages" }).click()

  // The rail came out a level; the page did not move.
  await expect(page).toHaveURL(/\/docker\/images$/)
  await expect(rail(page).getByRole("link", { name: "Backups", exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Containers" })).toHaveCount(0)

  // And navigating drops the step, so the rail follows where you went.
  await rail(page).getByRole("link", { name: "Server security", exact: true }).click()
  await expect(page).toHaveURL(/\/security$/)
  await expect(rail(page).getByRole("link", { name: "Intrusion", exact: true })).toBeVisible()
})

test("a group opens its panel without leaving the page", async ({ page }) => {
  await mockShell(page)
  await page.goto("/")

  // Monitoring is not a page, so it is a button, and what it holds is nowhere
  // until it is pressed.
  await expect(rail(page).getByRole("link", { name: "Metrics" })).toHaveCount(0)
  await rail(page).getByRole("button", { name: "Monitoring", exact: true }).click()
  await expect(page).toHaveURL(/\/$/)
  for (const name of [
    "Metrics",
    "Alerts",
    "Processes",
    "Services",
    "PM2",
    "Scheduled tasks",
    "Logs",
  ])
    await expect(rail(page).getByRole("link", { name, exact: true })).toBeVisible()

  // Switching workloads keeps every sibling in reach.
  await rail(page).getByRole("link", { name: "Processes", exact: true }).click()
  await expect(page).toHaveURL(/\/processes$/)
  await expect(rail(page).getByRole("link", { name: "PM2", exact: true })).toBeVisible()
  await expect(rail(page).getByRole("button", { name: "Back to Monitoring" })).toHaveCount(0)
  await expect(rail(page).getByRole("link", { name: "Logs", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Back to All pages" }).click()
  await expect(rail(page).getByRole("button", { name: "Monitoring", exact: true })).toBeVisible()
})

test("a deep link inside a group opens every level of it", async ({ page }) => {
  await mockShell(page)
  await page.goto("/proxy/sites")

  await expect(rail(page).getByRole("link", { name: "Certificates", exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Back to All pages" }).click()
  await expect(page).toHaveURL(/\/proxy\/sites$/)
  for (const name of ["Network", "Proxy & TLS"])
    await expect(rail(page).getByRole("link", { name, exact: true })).toBeVisible()

  // Pressing the section you are inside puts the rail back where it was.
  await rail(page).getByRole("link", { name: "Proxy & TLS", exact: true }).click()
  await expect(rail(page).getByRole("link", { name: "Certificates", exact: true })).toBeVisible()
})

test("a project is a third level, and back from it lands on Deployments", async ({ page }) => {
  await mockProject(page)
  await page.goto("/deploy/7/logs")

  // The project's own pages, and its settings under them — the fourteen the
  // tab strip used to scroll sideways through.
  await expect(rail(page).getByText("api-production")).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Console", exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Danger zone", exact: true })).toHaveAttribute(
    "href",
    "/deploy/7/settings/danger",
  )
  await expectNoStrip(page)

  await page.getByRole("button", { name: "Back to Deployments" }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/logs$/)
  await expect(rail(page).getByRole("link", { name: "Projects", exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Back to All pages" }).click()
  await expect(rail(page).getByRole("link", { name: "Terminal", exact: true })).toBeVisible()
})

test("a game server gets the two pages nothing else has", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        project,
        running: false,
        deployment: { ...deployment, profile: "game", buildMethod: "image", activeRun: undefined },
      }),
    }),
  )
  await page.goto("/deploy/7")

  await expect(rail(page).getByRole("link", { name: "Players", exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Server settings", exact: true })).toBeVisible()
})

// The rail is the only thing that says where a page sits, and an item's page
// (a container, a jail, a package) is two levels under its section: until
// 0.8.7 the rail lit a row on an exact address alone, so on every such page
// nothing in it was lit. One item page per section, and one lit row on each.
const ITEM_PAGES: [path: string, row: string][] = [
  ["/processes/pm2/api", "PM2"],
  ["/processes/services/nginx.service", "Services"],
  ["/docker/volumes/pgdata", "Volumes"],
  ["/docker/images/sha256:0f3a", "Images"],
  ["/docker/networks/bridge", "Networks"],
  ["/packages/nginx", "Packages"],
  ["/system-users/groups/wheel", "System users"],
  ["/security/intrusion/jails/sshd", "Intrusion"],
  ["/network/dns/services/unbound", "DNS"],
  ["/proxy/sites/app.example.com", "Sites"],
  ["/databases/3/access/app", "Databases"],
  ["/backups/new", "Backups"],
  ["/backups/1/edit", "Backups"],
]

test("an item's page lights the row it was opened from, and only that row", async ({ page }) => {
  // One test walks every page of the list, so its budget grows with it.
  test.setTimeout(ITEM_PAGES.length * 10_000)
  await mockShell(page)
  for (const [path, row] of ITEM_PAGES) {
    await page.goto(path)
    const lit = rail(page).locator('[data-sidebar="menu-button"][data-active="true"]')
    await expect(lit, path).toHaveText([row])
    // A page that was sent elsewhere would be lit for another reason.
    expect(new URL(page.url()).pathname, path).toBe(path)
  }
})

test("a run lights its project's Deployments, and the step back lights Projects", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/7/runs/41")
  const lit = rail(page).locator('[data-sidebar="menu-button"][data-active="true"]')
  await expect(lit).toHaveText(["Deployments"])

  await page.getByRole("button", { name: "Back to Deployments" }).click()
  await expect(lit).toHaveText(["Projects"])
})

/** The shell with the proxy's status answered: which engine this server has. */
async function mockShellWithProxy(page: Page, status: Record<string, unknown>) {
  await mockShell(page)
  await page.route("**/api/v1/proxy/status", (route) => json(route, status))
}

const NGINX = { nginx: true, caddy: false, nginxDir: "/etc/nginx", caddyFile: "", certbot: true }

test("a server with no nginx has no Streams or Configuration in the rail, and both still open", async ({
  page,
}) => {
  await mockShellWithProxy(page, {
    ...NGINX,
    nginx: false,
    caddy: true,
    certbot: false,
    ingressContainer: "just-dashboard-ingress",
    ingressState: "running",
  })
  await page.goto("/proxy")
  for (const name of ["Overview", "Sites", "Certificates", "Ports", "Traffic", "Alerts"])
    await expect(rail(page).getByRole("link", { name, exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Streams", exact: true })).toHaveCount(0)
  await expect(rail(page).getByRole("link", { name: "Configuration", exact: true })).toHaveCount(0)

  // The address still opens the page, and the rail says where you are while on it.
  await page.route("**/api/v1/proxy/streams/", (route) =>
    json(route, { included: false, module: { state: "unknown", usable: false }, streams: [] }),
  )
  await page.route("**/api/v1/proxy/streams/traffic", (route) => json(route, {}))
  await page.goto("/proxy/streams")
  await expect(page.getByRole("heading", { name: "Streams need nginx" })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Streams", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(rail(page).getByRole("link", { name: "Configuration", exact: true })).toHaveCount(0)
})

test("a server with nginx keeps every page of Proxy & TLS in the rail", async ({ page }) => {
  await mockShellWithProxy(page, NGINX)
  await page.goto("/proxy")
  await expect(rail(page).getByRole("link", { name: "Sites", exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Streams", exact: true })).toBeVisible()
  await expect(rail(page).getByRole("link", { name: "Configuration", exact: true })).toBeVisible()
})

test("the tablet drawer keeps the working area available on both sides of md", async ({ page }) => {
  await mockShell(page)
  await page.setViewportSize({ width: 767, height: 900 })
  await page.goto("/account")
  const sheet = page.locator("[data-workspace-shell-scroll]")
  const button = navigationButton(page)
  for (const width of [767, 768, 1023, 1024, 1279]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(button).toBeVisible()
    await expect
      .poll(async () => (await sheet.boundingBox())?.width)
      .toBeGreaterThanOrEqual(width - 10)
  }
  await button.click()
  await expect(rail(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(rail(page)).toBeHidden()
  await button.click()
  await expect(rail(page)).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.locator("[data-slot=sidebar-container]")).toBeVisible()
  await expect(rail(page)).toBeVisible()
  await expect(button).toBeHidden()
  // The permanent rail ends the old opening. Shrinking back starts closed.
  await page.setViewportSize({ width: 1279, height: 900 })
  await expect(button).toHaveAttribute("aria-expanded", "false")
  await expect(rail(page)).toBeHidden()
})

test("folds survive reload and yield to a deep link without losing the preference", async ({
  page,
}) => {
  await mockShell(page)
  await page.goto("/")
  const group = rail(page).getByRole("button", { name: "Apps & code", exact: true })
  await group.press("Enter")
  await expect(group).toHaveAttribute("aria-expanded", "false")
  await page.reload()
  await expect(rail(page).getByRole("link", { name: "Docker", exact: true })).toHaveCount(0)
  await page.goto("/docker/images")
  await rail(page).getByRole("button", { name: "Back to All pages" }).click()
  await expect(group).toHaveAttribute("aria-expanded", "true")
  await page.goto("/")
  await expect(group).toHaveAttribute("aria-expanded", "false")
})

test.describe("an icon action on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1366, height: 1024 } })

  test("tapping Pin leaves its tip closed and tabbing back describes the button", async ({
    page,
  }) => {
    await mockShell(page)
    await page.goto("/docker/containers")
    const pin = page.getByRole("button", { name: "Pin current page", exact: true })
    // A click closes the tip. Inspect it before that handler runs so a flash
    // between pointerup and click cannot go unnoticed.
    await pin.evaluate((button) => {
      button.addEventListener(
        "click",
        () =>
          button.setAttribute("data-tip-on-click", String(button.hasAttribute("aria-describedby"))),
        { once: true },
      )
    })
    await pin.tap()
    const unpin = page.getByRole("button", { name: "Unpin current page", exact: true })
    await expect(unpin).toHaveAttribute("data-tip-on-click", "false")
    await expect(page.getByRole("tooltip")).toHaveCount(0)

    await unpin.press("Tab")
    await page.keyboard.press("Shift+Tab")
    await expect(unpin).toBeFocused()
    await expect(page.getByRole("tooltip", { name: "Unpin current page" })).toBeVisible()
  })
})

test("pin a nested page, follow its shortcut and unpin it from the root", async ({ page }) => {
  await mockShell(page)
  await page.goto("/docker/containers?filter=test")
  const pin = page.getByRole("button", { name: "Pin current page", exact: true })
  await pin.focus()
  await expect(page.getByRole("tooltip", { name: "Pin current page" })).toBeVisible()
  await pin.press("Enter")
  await expect(page.getByRole("button", { name: "Unpin current page" })).toBeVisible()
  await page.goto("/")
  const shortcut = rail(page).getByRole("link", { name: "Containers", exact: true })
  await expect(shortcut).toHaveAttribute("href", "/docker/containers")
  await shortcut.click()
  await expect(page).toHaveURL(/\/docker\/containers$/)
  await rail(page).getByRole("button", { name: "Back to All pages" }).click()
  await rail(page).getByRole("button", { name: "Unpin Containers" }).click()
  await expect(shortcut).toHaveCount(0)
})

test("a project shortcut keeps its identity and opens its own panel", async ({ page }) => {
  await mockProject(page)
  await page.goto("/deploy/7")
  await expect(rail(page).getByText("api-production")).toBeVisible()
  await page.getByRole("button", { name: "Pin current page", exact: true }).click()
  await rail(page).getByRole("button", { name: "Back to Deployments" }).click()
  await rail(page).getByRole("button", { name: "Back to All pages" }).click()
  await expect(
    rail(page).getByRole("link", { name: "api-production", exact: true }),
  ).toHaveAttribute("href", "/deploy/7")
})

test("another account in this browser gets its own pins and groups", async ({ page }) => {
  await mockShell(page)
  await page.goto("/")
  await rail(page).getByRole("button", { name: "Workspace", exact: true }).click()
  await page.getByRole("button", { name: "Pin current page", exact: true }).click()
  await expect(rail(page).getByRole("button", { name: "Pinned", exact: true })).toBeVisible()
  await mockShell(page, { ...user, user: { ...user.user, id: 2, username: "other" } })
  await page.reload()
  await expect(rail(page).getByRole("button", { name: "Workspace", exact: true })).toHaveAttribute(
    "aria-expanded",
    "true",
  )
  await expect(rail(page).getByRole("button", { name: "Pinned", exact: true })).toHaveCount(0)
})
