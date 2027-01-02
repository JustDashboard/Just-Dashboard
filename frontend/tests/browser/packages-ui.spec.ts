import { expect, test, type Page } from "@playwright/test"
import { expectLogTools } from "./log-tools"
import { mockHostLogs } from "./host-logs-fixture"
import { mockHost, installed, inventory, report, user } from "./packages-fixture"
import { choosePageView, openPageViews } from "./page-views"
import { expectPhoneScreen } from "./phone-screen"
import { expectPressBoxes } from "./press-box"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"

async function openPackageOperations(page: Page) {
  await mockHost(page)
  const job = {
    id: "refresh-1",
    kind: "packages.refresh",
    target: "apt-get",
    title: "Refreshing the package index with apt-get",
    status: "running",
    capability: "service.control",
    startedAt: new Date().toISOString(),
    lines: 2,
    exitCode: 0,
  }
  const lines = [
    { seq: 1, stream: "status", text: "$ apt-get update", at: job.startedAt },
    { seq: 2, stream: "stdout", text: "Reading package lists…", at: job.startedAt },
  ]
  await page.route("**/api/v1/jobs/", (route) =>
    route.fulfill({
      json: [
        job,
        {
          ...job,
          id: "upgrade-2",
          kind: "updates.apply",
          title: "Upgrading packages with apt-get",
          startedBy: "hub:office",
        },
      ],
    }),
  )
  await page.route("**/api/v1/packages/refresh", (route) => route.fulfill({ json: job }))
  await page.route("**/api/v1/jobs/upgrade-2", (route) =>
    route.fulfill({
      json: {
        job: {
          ...job,
          id: "upgrade-2",
          kind: "updates.apply",
          title: "Upgrading packages with apt-get",
          status: "failed",
          error: "apt-get exited 1 — the last lines above say why",
        },
        lines,
      },
    }),
  )
  await page.routeWebSocket("**/api/v1/jobs/refresh-1/stream**", (socket) => {
    socket.send(JSON.stringify({ type: "output", data: lines, ts: Date.now() }))
  })
  await page.goto("/packages")
  await page.getByRole("link", { name: "redis-server", exact: true }).scrollIntoViewIfNeeded()
}

test("running and reopened operations never display the manager command", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 })
  await openPackageOperations(page)
  const identity = page.getByRole("region", { name: "About packages" })
  await expect(identity).not.toContainText(/recent|apt-get/i)
  await identity.getByRole("button", { name: "Package actions" }).click()
  const operations = page.getByRole("menuitem", { name: "Operations" })
  await operations.hover()
  const upgrade = page.getByRole("menuitem", { name: /Upgrade packages.*hub:office/ })
  await expect(upgrade).toBeVisible()
  await expect(page.locator("body")).not.toContainText("apt-get")
  await upgrade.click()
  await expect(page.getByText("Operation failed with exit code 1.")).toBeInViewport()
  await expect(page.getByText("Reading package lists…")).toBeVisible()
  await expect(page.locator("body")).not.toContainText("apt-get")
  await page.getByRole("button", { name: "Dismiss" }).click()
  await identity.getByRole("button", { name: "Refresh index" }).click()
  await expect(page.getByText("Reading package lists…")).toBeVisible()
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible()
  await expect(page.locator("body")).not.toContainText(/apt-get|lines? dropped/)
  await expect(page.locator('[title*="apt-get"], [aria-label*="apt-get"]')).toHaveCount(0)
})

for (const width of [1440, 390]) {
  test(`reboot details stay in the header at ${width} without moving the views`, async ({
    page,
  }) => {
    await mockHost(page)
    await mockHostLogs(page)
    await page.setViewportSize({ width, height: 844 })
    const packages = [
      "libc6",
      "linux-base",
      "dbus",
      "linux-image-6.8.0-147-generic",
      "linux-image-6.8.0-149-generic",
      "linux-image-6.8.0-151-generic",
      "openssl",
    ]
    await page.route("**/api/v1/packages/updates", (route) =>
      route.fulfill({ json: { ...report, rebootRequired: true, rebootPackages: packages } }),
    )
    await page.goto("/packages")
    const status = page.getByRole("button", { name: "Reboot required" })
    await expect(status).toBeInViewport()
    await risen(page)
    const controls = page.locator('[data-slot="page-view-controls"]')
    const before = await controls.boundingBox()
    await expect(page.getByText("This server needs a reboot")).toHaveCount(0)
    await expect(page.getByRole("list", { name: "Packages awaiting reboot" })).toHaveCount(0)
    await status.click()
    const details = page.getByRole("dialog", { name: "Reboot required" })
    await expect(details.getByRole("listitem")).toHaveCount(packages.length)
    await expect(details.getByRole("link", { name: "openssl" })).toHaveAttribute(
      "href",
      "/packages/openssl",
    )
    await expect(details.getByRole("link", { name: "Open terminal" })).toHaveAttribute(
      "href",
      "/terminal",
    )
    if (width === 390) {
      await expectPhoneScreen(details, "task", width, 844)
      const titles = details.getByText("Reboot required", { exact: true })
      await expect(titles.filter({ visible: true })).toHaveCount(1)
      await details.locator("[data-screen-close]").click()
      await expect(status).toBeFocused()
      await status.click()
      await expect(details).toBeVisible()
    } else await expect(details).not.toHaveAttribute("data-phone-screen")
    await page.keyboard.press("Escape")
    await expect(status).toBeFocused()
    for (const name of ["Updates", "Add software", "Log", "Installed"]) {
      await choosePageView(page, new RegExp(`^${name}`))
      await expect(status).toBeInViewport()
      expect(await controls.boundingBox()).toEqual(before)
    }
  })
}

test("a failed second read keeps the last inventory and queue but withdraws upgrades", async ({
  page,
}) => {
  await mockHost(page)
  let stale = false
  await page.route("**/api/v1/packages/", (route) =>
    route.fulfill({
      json: stale ? { ...inventory, packages: [], error: "Inventory locked" } : inventory,
    }),
  )
  await page.route("**/api/v1/packages/updates", (route) =>
    route.fulfill({ json: stale ? { ...report, packages: [], error: "Index locked" } : report }),
  )
  await page.goto("/packages")
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
  await expect(page.getByText("1 security update", { exact: true })).toBeVisible()
  stale = true
  await page.getByRole("button", { name: "Package actions" }).click()
  await page.getByRole("menuitem", { name: "Re-read" }).click()
  await expect(page.getByText("Not updating")).toBeVisible()
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
  await choosePageView(page, /^Updates/)
  await expect(page.getByText("Not updating")).toHaveCount(2)
  await expect(page.getByRole("link", { name: "openssl", exact: true })).toBeVisible()
  await expect(
    page.getByRole("button", { name: /Upgrade all|Install security updates/ }),
  ).toHaveCount(0)
})

test("a failed recheck withdraws an open upgrade confirmation until the next good reading", async ({
  page,
}) => {
  await mockHost(page)
  let locked = false
  await page.route("**/api/v1/packages/updates", (route) =>
    route.fulfill({ json: locked ? { ...report, packages: [], error: "Index locked" } : report }),
  )
  await page.goto("/packages")
  await choosePageView(page, /^Updates/)
  const upgrade = page.getByRole("button", { name: "Install security updates" })
  await upgrade.click()
  const confirmation = page.getByRole("dialog", { name: "Install security updates" })
  await expect(confirmation).toBeVisible()

  // Returning to the tab polls even while the confirmation is open.
  locked = true
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect(page.getByText("Not updating")).toBeVisible()
  await expect(confirmation).toHaveCount(0)
  await expect(upgrade).toHaveCount(0)
  locked = false
  await page.getByRole("button", { name: "Package actions" }).click()
  await page.getByRole("menuitem", { name: "Re-read" }).click()
  await expect(upgrade).toBeEnabled()
  await expect(confirmation).toHaveCount(0)
})

test("a missing package manager offers a fresh check instead of a link back to Packages", async ({
  page,
}) => {
  await mockHost(page)
  let missing = true
  await page.route(/\/api\/v1\/packages\/(updates)?$/, (route) =>
    missing
      ? route.fulfill({
          status: 503,
          json: {
            error: { code: "not_installed", message: "no supported package manager on this host" },
          },
        })
      : route.fallback(),
  )
  await page.goto("/packages")
  await expect(page.getByText("No supported package manager", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Open Packages" })).toHaveCount(0)
  missing = false
  await page.getByRole("button", { name: "Check again" }).click()
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
  await expect(page.getByText("1 security update", { exact: true })).toBeVisible()
})

test("software filters include dependencies and Escape clears the selection", async ({ page }) => {
  await mockHost(page)
  await page.goto("/packages")
  await page.getByRole("button", { name: "Software: all software" }).click()
  await page.getByRole("menuitemradio", { name: /^Docker/ }).click()
  await expect(page.getByRole("row", { name: /docker.io/ })).toBeVisible()
  await expect(page.getByRole("row", { name: /containerd/ })).toBeVisible()
  await expect(page.getByRole("row", { name: /nginx/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Software: Docker" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Software: all software" })).toBeVisible()
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
  await page.getByRole("button", { name: /^Security/ }).click()
  await expect(page.getByRole("row", { name: /openssl/ })).toBeVisible()
  await expect(page.getByRole("row", { name: /nginx/ })).toHaveCount(0)
  await page.getByRole("button", { name: /^Dependencies/ }).click()
  await expect(page.getByRole("row", { name: /libc6/ })).toBeVisible()
  await expect(page.getByRole("row", { name: /postgresql-16/ })).toHaveCount(0)
})

test("missing sizes and advisory data are stated without made-up readings", async ({ page }) => {
  await mockHost(page)
  await page.route("**/api/v1/packages/", (route) =>
    route.fulfill({
      json: {
        ...inventory,
        manager: "pacman",
        explicitCount: 0,
        totalSize: undefined,
        packages: installed.map((p) => ({ ...p, size: undefined, explicit: false })),
      },
    }),
  )
  await page.route("**/api/v1/packages/updates", (route) =>
    route.fulfill({ json: { ...report, securityFiltering: false, securityCount: 0 } }),
  )
  await page.goto("/packages")
  // No size is no fact, rather than a made-up 0 B.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("index refreshed")
  await expect(identity).not.toContainText(" installed")
  await expect(page.getByRole("button", { name: /^Installed by hand/ })).toHaveCount(0)
  await expect(page.getByRole("row", { name: /libc6/ })).toBeVisible()
  await expect(page.getByRole("button", { name: "Install security updates" })).toHaveCount(0)
})

test("an unreadable update report is an error in the queue and the Updates view", async ({
  page,
}) => {
  await mockHost(page)
  let locked = true
  await page.route("**/api/v1/packages/updates", (route) =>
    locked
      ? route.fulfill({
          status: 500,
          json: { error: { code: "internal", message: "Repository index is locked" } },
        })
      : route.fallback(),
  )
  await page.goto("/packages")
  await expect(page.getByRole("row", { name: /nginx/ }).first()).toBeVisible()
  // The line says the report failed rather than "Up to date", and offers no
  // upgrade over a report it could not read.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("Could not read updates")
  await identity.getByRole("button", { name: "Package actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Re-read" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^Upgrade all/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await choosePageView(page, /^Updates/)
  await expect(page.getByText("Repository index is locked")).toHaveCount(1)
  await expect(page.getByText("Everything is up to date", { exact: true })).toHaveCount(0)
  locked = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("button", { name: "Upgrade all 3" })).toBeEnabled()
})

test("a closing actions menu leaves focus in the view picker", async ({ page }) => {
  await mockHost(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto("/packages")
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
  const actions = page.getByRole("button", { name: "Package actions" })
  const menu = page.locator("[data-slot=dropdown-menu-content]")
  await actions.click()
  await expect(menu).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  await expect(actions).toBeFocused()

  // Hold the exit so the second press always happens before Radix restores focus.
  await page.addStyleTag({
    content:
      '[data-slot="dropdown-menu-content"][data-state="closed"] { animation-play-state: paused }',
  })
  await actions.click()
  await expect(menu).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toHaveAttribute("data-state", "closed")
  await openPageViews(page)
  const current = page.getByRole("tab", { name: /^Installed/ })
  await expect(current).toBeFocused()
  await menu.evaluate((node) => node.getAnimations().forEach((animation) => animation.finish()))
  await expect(menu).toHaveCount(0)
  await expect(current).toBeFocused()
  await choosePageView(page, "Add software")
  await expect(page.getByPlaceholder(/What do you need/)).toBeVisible()
})

test("read-only accounts can read the software and are offered no package mutation", async ({
  page,
}) => {
  await mockHost(page)
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ json: { ...user, capabilities: ["read"] } }),
  )
  await page.goto("/packages")
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
  await expect(
    page.getByRole("button", { name: /^Upgrade all|^Install security|^Refresh index/ }),
  ).toHaveCount(0)
  // The menu holds what is left: reading the host again.
  await page.getByRole("button", { name: "Package actions" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Re-read"])
  await page.keyboard.press("Escape")
  await choosePageView(page, "Add software")
  await page.getByPlaceholder(/What do you need/).fill("htop")
  await expect(page.getByText("2 matches")).toBeVisible()
  await expect(page.getByRole("listitem").filter({ hasText: "htop" })).toBeVisible()
  await expect(page.getByRole("button", { name: /^(Retry install|Install)$/ })).toHaveCount(0)
})

test("a new catalogue query hides old results while it is being read", async ({ page }) => {
  await mockHost(page)
  let release: (() => void) | undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/packages/search?q=redis", async (route) => {
    await waiting
    await route.fulfill({
      json: [{ name: "redis-server", summary: "Key-value database", installed: false }],
    })
  })
  await page.goto("/packages")
  await choosePageView(page, "Add software")
  const input = page.getByPlaceholder(/What do you need/)
  await input.fill("htop")
  await expect(page.getByText("2 matches")).toBeVisible()
  await input.fill("redis")
  await expect(page.getByRole("link", { name: "htop", exact: true })).toHaveCount(0)
  await expect(page.getByText("Searching the repositories…")).toBeVisible()
  // On a narrow window even a fine pointer gets the larger clear target.
  // The last letters must clear that target and the progress indicator together.
  await page.setViewportSize({ width: 390, height: 844 })
  const search = page.getByRole("textbox", { name: "Search available packages" })
  await expect
    .poll(() =>
      search.evaluate((field) => {
        const actions = field.parentElement!.querySelector("button")!.parentElement!
        const contentEnd =
          field.getBoundingClientRect().right - parseFloat(getComputedStyle(field).paddingRight)
        return contentEnd <= actions.getBoundingClientRect().left
      }),
    )
    .toBe(true)
  release?.()
  await expect(page.getByRole("link", { name: "redis-server", exact: true })).toHaveAttribute(
    "href",
    "/packages/redis-server",
  )
})

test.describe("package controls on touch screens", () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true })

  test("recent package operations drill into a phone screen and Back restores each level", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openPackageOperations(page)
    const action = page.getByRole("button", { name: "Package actions" })
    await action.tap()
    const menu = page.getByRole("menu")
    await expectPhoneScreen(menu, "destinations", 390, 844)
    const recent = menu.getByRole("menuitem", { name: "Operations" })
    const back = menu.getByRole("menuitem", { name: "Back", exact: true })
    await recent.tap()
    const upgrade = menu.getByRole("menuitem", { name: /Upgrade packages.*hub:office/ })
    await expect(upgrade).toBeVisible()
    await expect(recent).toHaveCount(0)
    await page.setViewportSize({ width: 844, height: 390 })
    await expectPhoneScreen(menu, "destinations", 844, 390)
    await back.tap()
    await expect(recent).toBeFocused()
    await back.tap()
    await expect(action).toBeFocused()
    await action.tap()
    await recent.tap()
    await upgrade.tap()
    await expect(menu).toHaveCount(0)
    await expect(page.getByText("Operation failed with exit code 1.")).toBeVisible()
    await expect(page.locator("body")).not.toContainText("apt-get")
  })

  test("each command has its own copy target", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await mockHost(page)
    await page.goto("/packages/nginx")
    await choosePageView(page, /^Files/)
    const commands = page.getByRole("button", { name: /^Copy nginx/ })
    await expect(commands).toHaveCount(2)
    await expectPressBoxes(commands)
  })

  test("enlarged type keeps software names, sizes and whole actions visible", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 840 })
    await mockHost(page)
    await page.goto("/packages")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    await page.getByRole("button", { name: "Software: all software" }).tap()
    const menu = page.getByRole("menu")
    await expect(menu).toBeInViewport({ ratio: 1 })
    const selected = menu.getByRole("menuitemradio", { checked: true })
    const reading = (await selected.locator("[data-slot=menu-item-hint]").boundingBox())!
    const mark = (await selected.locator("svg").boundingBox())!
    expect(reading.x + reading.width).toBeLessThanOrEqual(mark.x)
    const group = menu.getByRole("menuitemradio", { name: /^Docker/ })
    await group.scrollIntoViewIfNeeded()
    await expectTextFits(group.getByText("Docker", { exact: true }))
    await expectTextFits(group.getByText(/MB · .*package/))
    await group.tap()
    await expect(page.getByRole("button", { name: "Software: Docker" })).toBeVisible()
    await page.getByRole("button", { name: "Package actions" }).tap()
    await expectTextFits(menu.getByText("Install security updates", { exact: true }))
  })

  test("the whole menu fits and the last software group is reachable", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await mockHost(page)
    await page.goto("/packages")
    await page.getByRole("button", { name: "Software: all software" }).tap()
    const menu = page.getByRole("menu")
    await expect(menu).toBeInViewport({ ratio: 1 })
    const last = menu.getByRole("menuitemradio", { name: /^curl/ })
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport({ ratio: 1 })
    await expect(last).toHaveCSS("min-height", "44px")
    await last.tap()
    await expect(page.getByRole("button", { name: "Software: curl" })).toBeVisible()
  })
})

test("on a phone the line keeps its controls and each package is a card", async ({ page }) => {
  await mockHost(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/packages")
  const identity = page.locator("[data-slot='host-identity']")
  for (const name of ["Refresh index", "Package actions"]) {
    const control = identity.getByRole("button", { name, exact: true })
    await expect(control).toBeInViewport()
    const box = await control.boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  }
  await page.getByRole("button", { name: /^Everything/ }).click()
  // No table squeezed to two cut-off columns: a card a package, one height
  // whether it is behind, a security fix, or neither, each inside the screen.
  await expect(page.locator("[data-slot='table-container']")).toHaveCount(0)
  const cards = page.getByRole("list", { name: "Installed packages" }).getByRole("listitem")
  await expect(cards).toHaveCount(installed.length)
  await risen(page)
  const boxes = await cards.evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().toJSON()),
  )
  expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
  const step = boxes[1].y - boxes[0].y
  boxes.slice(1).forEach((box, i) => expect(box.y - boxes[i].y).toBe(step))
  for (const box of boxes) expect(box.x + box.width).toBeLessThanOrEqual(390)
  const openssl = cards.filter({ hasText: "openssl" })
  await expect(openssl.locator("[data-slot=package-versions]")).toContainText("3.0.13-0ubuntu3 →")
  await expect(openssl).toContainText("3.0.13-0ubuntu3.4")
  await expect(openssl.getByText(".4", { exact: true })).toHaveClass(/text-warning/)
  await expect(openssl.getByText("essential", { exact: true })).toBeVisible()
  await expect(openssl.getByText("security", { exact: true })).toBeVisible()
  await expect(openssl).not.toContainText("MB")
  const libc = cards.filter({ hasText: "libc6" })
  await expect(libc.getByText("essential", { exact: true })).toBeVisible()
  await expect(libc).toContainText("2.39-0ubuntu8")
  await expect(libc).not.toContainText("MB")
  const kernel = cards.filter({ hasText: "linux-image-6.8.0-45-generic" })
  await expectTextFits(kernel.getByText("linux-image-6.8.0-45-generic", { exact: true }), {
    scroll: true,
  })
  await expectTextFits(kernel.getByText("essential", { exact: true }), { scroll: true })
  await expect(cards.filter({ hasText: "postgresql-16" })).toContainText("45.8 MB")

  await choosePageView(page, /^Updates/)
  const behind = page.getByRole("list", { name: "Packages behind" }).getByRole("listitem")
  await expect(behind).toHaveCount(3)
  await expect(behind.filter({ hasText: "openssl" })).toContainText("Security")
  await expect(behind.filter({ hasText: "openssl" })).toContainText("3.0.13-0ubuntu3 →")
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    ),
  ).toBe(false)

  await behind
    .filter({ hasText: "nginx" })
    .getByRole("link", { name: "nginx", exact: true })
    .click()
  await expect(page).toHaveURL(/\/packages\/nginx$/)
})

test("upgrades from the menu still require confirmation", async ({ page }) => {
  await mockHost(page)
  const job = {
    id: "upgrade-1",
    kind: "updates.apply",
    target: "apt-get",
    title: "Upgrading packages with apt-get",
    status: "running",
    startedAt: new Date().toISOString(),
    lines: 0,
  }
  await page.route("**/api/v1/packages/upgrade?security=false", (route) =>
    route.fulfill({ json: job }),
  )
  await page.routeWebSocket("**/api/v1/jobs/*/stream**", () => {})
  const mutations: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST") mutations.push(new URL(request.url()).pathname)
  })
  await page.goto("/packages")
  await page.getByRole("button", { name: "Package actions" }).click()
  await page.getByRole("menuitem", { name: "Install security updates", exact: true }).click()
  const security = page.getByRole("dialog", { name: "Install security updates", exact: true })
  await expect(security).toContainText("restricted to the security pocket")
  expect(mutations).toEqual([])
  await security.getByRole("button", { name: "Cancel", exact: true }).click()

  await page.getByRole("button", { name: "Package actions" }).click()
  await expect(page.getByRole("menuitem")).toHaveText([
    "Re-read",
    "Install security updates",
    "Upgrade all 3",
  ])
  await page.getByRole("menuitem", { name: "Upgrade all 3", exact: true }).click()
  const all = page.getByRole("dialog", { name: "Upgrade all packages", exact: true })
  await expect(all).toContainText("Affected services may restart")
  expect(mutations).toEqual([])
  await all.getByRole("button", { name: "Upgrade", exact: true }).click()
  await expect.poll(() => mutations).toEqual(["/api/v1/packages/upgrade"])
  await expect(page.getByRole("log", { name: "Upgrade packages" })).toBeVisible()
  expect(await page.getByText("Upgrade all packages completed").count()).toBe(0)
})

test("a refresh that finishes without a socket updates its console and the package counts", async ({
  page,
}) => {
  await mockHost(page)
  let finished = false
  const job = {
    id: "refresh-2",
    kind: "packages.refresh",
    title: "Refreshing the package index with apt-get",
    status: "running",
    startedAt: new Date().toISOString(),
    lines: 0,
  }
  const done = { ...job, status: "succeeded", lines: 2 }
  await page.route("**/api/v1/packages/refresh", (route) => route.fulfill({ json: job }))
  await page.routeWebSocket("**/api/v1/jobs/*/stream**", () => {})
  await page.route("**/api/v1/jobs/", (route) => route.fulfill({ json: finished ? [done] : [] }))
  await page.route("**/api/v1/jobs/refresh-2", (route) => {
    // The write can refresh the list before it includes this job. The console
    // checks the job itself in that case, even before the next regular poll.
    if (!finished) return route.fulfill({ json: { job, lines: [] } })
    return route.fulfill({
      json: {
        job: done,
        lines: [
          { seq: 1, stream: "status", text: "$ apt-get update", at: job.startedAt },
          { seq: 2, stream: "stdout", text: "Fetched package lists", at: job.startedAt },
        ],
      },
    })
  })
  await page.route("**/api/v1/packages/updates", (route) =>
    route.fulfill({ json: finished ? { ...report, packages: [], securityCount: 0 } : report }),
  )
  await page.goto("/packages")
  const refresh = page.getByRole("button", { name: "Refresh index" })
  await refresh.click()
  await expect(refresh).toBeDisabled()
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible()
  finished = true
  await expect(page.getByText("Fetched package lists")).toBeVisible({ timeout: 10000 })
  await expect(page.getByRole("log", { name: "Refresh package index" })).not.toContainText(
    "apt-get",
  )
  await expect(page.getByText("Up to date", { exact: true })).toBeVisible()
  await expect(refresh).toBeEnabled()
})

test("the index is refreshed from the line, without a confirmation", async ({ page }) => {
  await mockHost(page)
  const mutations: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST") mutations.push(new URL(request.url()).pathname)
  })
  let reads = 0
  page.on("request", (request) => {
    if (/\/api\/v1\/packages\/$/.test(request.url())) reads++
  })
  await page.goto("/packages")
  const identity = page.locator("[data-slot='host-identity']")
  await identity.getByRole("button", { name: "Refresh index", exact: true }).click()
  await expect.poll(() => mutations).toEqual(["/api/v1/packages/refresh"])
  await expect(page.getByRole("dialog")).toHaveCount(0)
  const before = reads
  await page.getByRole("button", { name: "Package actions" }).click()
  await page.getByRole("menuitem", { name: "Re-read", exact: true }).click()
  await expect.poll(() => reads).toBeGreaterThan(before)
})

test("a search handed over in the address opens Add software on it", async ({ page }) => {
  await mockHost(page)
  await page.goto("/packages?q=htop")
  await expect(page.getByPlaceholder(/What do you need/)).toHaveValue("htop")
  await expect(page.getByText("2 matches")).toBeVisible()
  // The address is the page's again, and the picker still switches views.
  await expect(page).toHaveURL(/\/packages$/)
  await openPageViews(page)
  await expect(page.getByRole("tab", { name: "Add software" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await choosePageView(page, /^Installed/)
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
})

const recordWorkspace = process.env.JD_WORKSPACE_VIDEO === "1"
test.use({ video: recordWorkspace ? "on" : "off" })

/** Reading sections sit on the page. The only pane is the Log workspace. */
async function framedPanels(page: Page) {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll("[data-slot=page] [data-slot=panel]:not([data-plain])"),
    ).map((el) => el.outerHTML.slice(0, 120)),
  )
}

test("the page opens on software and updates without summary cards", async ({ page }) => {
  await mockHost(page)
  await page.goto("/packages")
  await page.waitForLoadState("networkidle")

  // The distribution as the mark and name, the index age
  // as a fact and what is owed as the verdict at the line's end.
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("Ubuntu 24.04")
  await expect(identity).not.toContainText(/\bapt(-get)?\b/)
  await expect(identity).toContainText("index refreshed")
  await expect(identity).toContainText("1 security update")
  await expect(identity.locator("img[src='/logos/ubuntu.svg']")).toHaveCount(1)
  // Laid out as a project's header: one command, and the rest behind a menu.
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(identity.getByRole("button", { name: "Refresh index" })).toBeVisible()
  await expect(identity.getByRole("button", { name: "Package actions" })).toBeVisible()
  await expect(identity.getByRole("button", { name: "Re-read" })).toHaveCount(0)

  await expect(page.locator("[data-slot='stat-tile'], [data-slot='stat-grid']")).toHaveCount(0)
  // No band: what the inventory takes is the line's fact, what is waiting
  // its verdict, and the upgrades the menu's.
  await expect(page.locator("[data-slot='software-band']")).toHaveCount(0)
  await expect(identity).toContainText(/B installed/)
  await identity.getByRole("button", { name: "Package actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Install security updates" })).toBeVisible()
  await page.keyboard.press("Escape")

  // The software the inventory is made of narrows it, from a menu.
  await page.getByRole("button", { name: /^Everything/ }).click()
  await page.getByRole("button", { name: "Software: all software" }).click()
  await page.getByRole("menuitemradio", { name: /^Linux/ }).click()
  await expect(page.getByRole("button", { name: "Software: Linux" })).toBeVisible()

  // The table is the page. Its left edge lines up with the filters.
  await expect(page.locator("[data-slot=page] [data-slot=panel]:not([data-plain])")).toHaveCount(0)
  // The segmented tab list is not used here; the page owns a list or picker.
  expect(await page.locator("[data-slot='tabs-list']").count()).toBe(0)
})

for (const width of [1440, 390]) {
  test(`the views are there before the inventory, and stay put when it lands at ${width}`, async ({
    page,
  }) => {
    await mockHost(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(/\/api\/v1\/packages\/$/, async (route) => {
      await held
      await route.fallback()
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/packages")
    const identity = page.locator("[data-slot='host-identity']")
    const controls = page.locator('[data-slot="page-view-controls"]')
    await expect(identity.getByText("Reading the package database…")).toBeVisible()
    await risen(page)
    const line = await identity.boundingBox()
    const views = await controls.boundingBox()
    release()
    await expect(identity).toContainText("index refreshed")
    await risen(page)
    // The line and the view controls were already there.
    const landed = await identity.boundingBox()
    expect(landed?.y).toBe(line?.y)
    expect(landed?.height).toBe(line?.height)
    expect(await controls.boundingBox()).toEqual(views)
  })
}

test("each package is drawn as the software it is", async ({ page }) => {
  await mockHost(page)
  await page.goto("/packages")
  await page.waitForLoadState("networkidle")
  await page.getByRole("button", { name: /^Everything/ }).click()

  const logo = (name: string) => page.getByRole("row", { name }).locator("img[src^='/logos/']")
  await expect(logo("nginx")).toHaveAttribute("src", "/logos/nginx.svg")
  await expect(logo("postgresql-16")).toHaveAttribute("src", "/logos/postgresql.svg")
  await expect(logo("curl")).toHaveAttribute("src", "/logos/curl.svg")
  // A library nothing names keeps its section's glyph on the same tile.
  await expect(logo("libc6")).toHaveCount(0)
  await expect(page.getByRole("row", { name: /libc6/ }).locator("svg").first()).toBeVisible()
})

test("the installed view filters and puts a row's properties at its edge", async ({ page }) => {
  await mockHost(page)
  await page.goto("/packages")
  await page.waitForLoadState("networkidle")

  await choosePageView(page, /^Installed/)

  // Installed by hand is the default scope where the manager records it.
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
  await expect(page.getByRole("row", { name: /libc6/ })).toHaveCount(0)

  await page.getByRole("button", { name: /^Everything/ }).click()
  const openssl = page.getByRole("row", { name: /openssl/ })
  await expect(openssl).toBeVisible()
  // The tags are the row's last cell, not part of its name.
  const lastCell = openssl.getByRole("cell").last()
  await expect(lastCell).toContainText("security")
  await expect(lastCell).toContainText("essential")

  await page.getByRole("button", { name: /^Behind/ }).click()
  await expect(page.getByRole("row", { name: /postgresql-16/ })).toHaveCount(0)
  await expect(page.getByRole("row", { name: /curl/ })).toBeVisible()

  // The name is the way to the package's own page; nothing opens over the list.
  const name = page.getByRole("row", { name: /nginx/ }).getByRole("link", { name: "nginx" })
  await expect(name).toHaveAttribute("href", "/packages/nginx")
  await name.click()
  await expect(page).toHaveURL(/\/packages\/nginx$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a row is one line, and its size is a figure in a column", async ({ page }) => {
  await mockHost(page)
  await page.goto("/packages")
  await page.getByRole("button", { name: /^Everything/ }).click()
  const rows = page.locator("[data-slot='table-body'] [data-slot='table-row']")
  await expect(rows).toHaveCount(installed.length)
  await risen(page)
  // Behind, a security fix with two tags, essential, and none of them: one
  // height. The last row has no rule under it, which is its only difference.
  const heights = await rows.evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().height),
  )
  expect(new Set(heights.slice(0, -1)).size).toBe(1)
  expect(heights[0] - heights.at(-1)!).toBeLessThanOrEqual(1)
  expect(heights[0]).toBeLessThan(60)
  // The description is the row's title, not a second line under the name.
  const nginx = page.getByRole("row", { name: /nginx/ })
  await expect(nginx).not.toContainText("small, powerful")
  await expect(nginx.locator("[title='small, powerful, scalable web/proxy server']")).toHaveCount(1)
  // No bar under a size; the figures share an edge.
  await expect(page.locator("[data-slot='table'] [style*='width']")).toHaveCount(0)
  const size = (row: string) =>
    page.getByRole("row", { name: row }).getByRole("cell").nth(3).boundingBox()
  const [small, large] = [await size("nginx"), await size("postgresql-16")]
  expect(small!.x + small!.width).toBe(large!.x + large!.width)
  await expect(
    page
      .getByRole("row", { name: /postgresql-16/ })
      .getByRole("cell")
      .nth(3),
  ).toHaveText("45.8 MB")
  // A retried click on Everything can scroll the toolbar out of the pane.
  // Bring the sort button into view before measuring what sorting moves.
  const sort = page.getByRole("button", { name: "By name" })
  await sort.scrollIntoViewIfNeeded()
  const table = await page.locator("[data-slot='table-container']").boundingBox()
  await sort.click()
  await expect(rows.first()).toContainText("linux-image")
  expect(await page.locator("[data-slot='table-container']").boundingBox()).toEqual(table)
})

test("updates and add software are reachable from the page views", async ({ page }) => {
  await mockHost(page)
  await page.goto("/packages")
  await page.waitForLoadState("networkidle")

  await choosePageView(page, /^Updates/)
  await expect(page.getByRole("heading", { name: "Available updates" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Upgrade all 3" }).last()).toBeVisible()
  const updates = page.getByRole("list", { name: "Packages behind" })
  const security = updates.getByRole("listitem").first()
  await expect(security.getByRole("link", { name: "openssl" })).toHaveAttribute(
    "href",
    "/packages/openssl",
  )
  await expect(security).toContainText("Security")
  await expect(security).toContainText("3.0.13-0ubuntu3 →")
  await page.getByRole("button", { name: "Install security updates" }).click()
  await page
    .getByRole("dialog", { name: "Install security updates" })
    .getByRole("button", { name: "Cancel" })
    .click()
  // The upgrade keeps "3.0.13-0ubuntu3" and changes ".4", in amber for a fix.
  await expect(security.getByText(".4", { exact: true })).toHaveClass(/text-warning/)
  // The origin is the archive that published it.
  await expect(security.locator("img[src='/logos/ubuntu.svg']")).toHaveCount(1)

  await choosePageView(page, "Add software")
  // An empty search offers software to look for, each drawn as itself.
  const suggestion = page.getByRole("listitem").filter({ hasText: "PostgreSQL" })
  await expect(suggestion.locator("img[src='/logos/postgresql.svg']")).toHaveCount(1)
  await suggestion.getByRole("button", { name: "Search for PostgreSQL" }).click()
  await expect(page.getByPlaceholder(/What do you need/)).toHaveValue("postgresql")
  await page.getByPlaceholder(/What do you need/).fill("htop")
  await expect(page.getByText("2 matches")).toBeVisible()
  const htop = page.getByRole("listitem").filter({ hasText: "htop" }).first()
  await expect(htop.getByRole("button", { name: "Install" })).toBeVisible()
  await expect(htop.locator("[title*='install htop']")).toHaveCount(0)
  // An installed result offers no install, and says so as a state.
  const btop = page.getByRole("listitem").filter({ hasText: "btop" }).first()
  await expect(btop.getByRole("button", { name: "Install" })).toHaveCount(0)
  await expect(btop).toContainText("Installed")

  await htop.getByRole("button", { name: "Install" }).click()
  await expect(htop).toContainText("Installing…")
  // The job's output opens at the top of the page.
  await expect(page.getByText("Install htop", { exact: true })).toBeVisible()
})

for (const outcome of ["failed", "cancelled"] as const) {
  test(`an install that is ${outcome} offers retry from its result row`, async ({ page }) => {
    await mockHost(page)
    let status: "running" | "failed" | "cancelled" = "running"
    let attempts = 0
    const job = (id: string) => ({
      id,
      kind: "packages.install",
      title: "Install htop",
      target: "htop",
      status,
      exitCode: status === "failed" ? 1 : 0,
      startedAt: new Date().toISOString(),
      lines: 0,
    })
    await page.route("**/api/v1/packages/install", (route) => {
      attempts++
      status = "running"
      return route.fulfill({ json: job(`job-${attempts}`) })
    })
    await page.route(/\/api\/v1\/jobs\/job-\d+$/, (route) =>
      route.fulfill({
        json: { job: job(new URL(route.request().url()).pathname.split("/").at(-1)!), lines: [] },
      }),
    )
    // No stream completion: result rows also read their own jobs, including
    // an earlier install after the output console has switched to another.
    await page.routeWebSocket("**/api/v1/jobs/*/stream**", () => {})
    await page.goto("/packages")
    await choosePageView(page, "Add software")
    await page.getByPlaceholder(/What do you need/).fill("htop")
    const htop = page.getByRole("listitem").filter({ hasText: "htop" }).first()
    await htop.getByRole("button", { name: "Install", exact: true }).click()
    await expect(htop).toContainText("Installing…")
    status = outcome
    await expect(htop.getByRole("button", { name: "Retry install" })).toBeVisible()
    await expect(htop).toContainText(outcome === "failed" ? "Failed" : "Cancelled")
    await htop.getByRole("button", { name: "Retry install" }).click()
    await expect(htop).toContainText("Installing…")
    await expect(htop.getByRole("button", { name: "Retry install" })).toHaveCount(0)
    expect(attempts).toBe(2)
  })
}

test("a successful install refreshes the search result's installed metadata", async ({ page }) => {
  await mockHost(page)
  let installed = false
  let searchReads = 0
  const job = {
    id: "job-1",
    kind: "packages.install",
    title: "Install htop",
    target: "htop",
    status: "running",
    exitCode: 0,
    startedAt: new Date().toISOString(),
    lines: 0,
  }
  await page.route("**/api/v1/packages/search**", (route) => {
    searchReads++
    return route.fulfill({
      json: [{ name: "htop", version: "3.3.0", summary: "Process viewer", installed }],
    })
  })
  await page.route("**/api/v1/packages/install", (route) => route.fulfill({ json: job }))
  await page.route("**/api/v1/jobs/job-1", (route) =>
    route.fulfill({
      json: {
        job: { ...job, status: installed ? "succeeded" : "running" },
        lines: [],
      },
    }),
  )
  await page.routeWebSocket("**/api/v1/jobs/*/stream**", () => {})
  await page.goto("/packages")
  await choosePageView(page, "Add software")
  await page.getByPlaceholder(/What do you need/).fill("htop")
  const htop = page.getByRole("listitem").filter({ hasText: "htop" }).first()
  await htop.getByRole("button", { name: "Install", exact: true }).click()
  await expect(htop).toContainText("Installing…")
  installed = true
  await expect(htop).toContainText("Installed")
  await expect(htop.getByRole("button", { name: "Install", exact: true })).toHaveCount(0)
  expect(searchReads).toBeGreaterThan(1)
})

for (const [manager, text] of [
  ["apt", "holds back updates that require new packages or removals"],
  ["dnf", "may install new dependencies and replace obsolete packages"],
  ["yum", "may install new dependencies and replace obsolete packages"],
  ["zypper", "may add or replace packages"],
  ["pacman", "upgrades the full system"],
  ["apk", "fresh repository index"],
]) {
  test(`the ${manager} upgrade confirmation states that manager's transaction scope`, async ({
    page,
  }) => {
    await mockHost(page)
    await page.route("**/api/v1/packages/", (route) =>
      route.fulfill({ json: { ...inventory, manager } }),
    )
    await page.goto("/packages")
    await page.getByRole("button", { name: "Package actions" }).click()
    await page.getByRole("menuitem", { name: /^Upgrade all/ }).click()
    const dialog = page.getByRole("dialog", { name: "Upgrade all packages", exact: true })
    await expect(dialog).toContainText(text)
    await expect(dialog).not.toContainText(
      "New packages are never installed and nothing is removed",
    )
    await expect(dialog).toContainText("Affected services may restart")
  })
}

test("the Log view reads the package manager's own log in place", async ({ page }) => {
  await mockHost(page)
  const logs = await mockHostLogs(page)
  await page.goto("/packages")
  await page.waitForLoadState("networkidle")
  // Nothing of the log is asked for until the view is.
  expect(logs.requests).toEqual([])

  await choosePageView(page, "Log", true)
  const lines = page.getByLabel("Log lines")
  await expect(lines.getByText("configure", { exact: true })).toBeVisible()
  await expect(lines).not.toContainText("apt-get")
  await expect(lines.getByText("upgrade", { exact: true })).toBeVisible()
  await expect(lines.getByText("remove", { exact: true })).toBeVisible()

  // History and Insights over package changes, opened on everything the
  // file holds — a day of a package log is usually nothing — and no tail.
  const history = logs.searches[0]
  expect(history.get("source")).toBe("file:/var/log/dpkg.log")
  // Every package log is the packages lens's on the server, and the page
  // hands the pane the server's own description: no lens of its own, and no
  // file asked after twice.
  expect(history.has("lens")).toBe(false)
  await expect(page.getByRole("button", { name: "Options", exact: true })).toBeVisible()
  expect(history.has("since")).toBe(false)
  expect(logs.requests).not.toContain("/logs/sources")
  // One for each of the seven files the view asks after (`package-logs.ts`).
  expect(logs.requests.filter((path) => path === "/logs/source")).toHaveLength(7)
  expect(logs.sockets).toHaveLength(0)
  await expect(page.getByRole("button", { name: "Live", exact: true })).toHaveCount(0)
  await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)

  await page.getByRole("combobox", { name: "Package log" }).click()
  await page.getByRole("option", { name: "apt history" }).click()
  await expect(lines.getByText("install", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Insights", exact: true }).click()
  await expect(page.getByRole("heading", { name: "By package" })).toBeVisible()
  expect(await framedPanels(page), "a framed section").toEqual([])
})

test("the package log stays on the page when the inventory cannot be read", async ({ page }) => {
  await mockHost(page)
  await mockHostLogs(page)
  await page.route("**/api/v1/packages/", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "internal",
          message: "dpkg was interrupted, you must manually run dpkg --configure -a",
        },
      }),
    }),
  )
  await page.goto("/packages")
  await expect(page.getByText(/dpkg was interrupted/).first()).toBeVisible()
  // The views are gone with the inventory; apt's own record of what it was
  // doing when it stopped is not.
  await expect(page.locator('[data-slot="page-view-controls"]')).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Package log" })).toBeVisible()
  await expect(page.getByLabel("Log lines").getByText("configure", { exact: true })).toBeVisible()
  expect(await framedPanels(page), "a framed section").toEqual([])
  await page.unroute("**/api/v1/packages/")
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
})

test("the inventory keeps its counts, selection and keyboard focus across layouts", async ({
  page,
}) => {
  await mockHost(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/packages")
  const views = page.getByRole("tablist", { name: "Package views" })
  await expect(views).toHaveAttribute("aria-orientation", "vertical")
  await expect(views.getByRole("tab")).toHaveCount(4)
  const first = views.getByRole("tab", { name: /^Installed/ })
  const updates = views.getByRole("tab", { name: /^Updates/ })
  await expect(first.locator("[data-slot=chip-count]")).toHaveText(String(installed.length))
  await expect(updates.locator("[data-slot=chip-count]")).toHaveText(String(report.packages.length))
  await first.focus()
  await page.keyboard.press("ArrowDown")
  await expect(updates).toBeFocused()
  await expect(first).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("heading", { name: "Available updates" })).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 900 })
  const picker = page.locator("[data-slot=page-view-picker]")
  await expect(picker).toContainText("Updates")
  await expect(views).toHaveCount(0)
  await openPageViews(page)
  await expect(updates).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(picker).toBeFocused()
  await choosePageView(page, /^Installed/)
  await expect(picker).toContainText("Installed")
  await expect(page.getByRole("row", { name: /nginx/ })).toBeVisible()
})

for (const width of [390, 768, 1024, 1280, 1440, 1720]) {
  test(`looks right at ${width}`, async ({ page }) => {
    await mockHost(page)
    await mockHostLogs(page)
    await page.setViewportSize({ width, height: 1000 })
    await page.goto("/packages")
    await page.waitForLoadState("networkidle")
    for (const [name, label] of [
      ["installed", "Installed"],
      ["updates", "Updates"],
      ["install", "Add software"],
      ["log", "Log"],
    ] as const) {
      await choosePageView(page, new RegExp(`^${label}`))
      if (name === "installed") await page.getByRole("button", { name: /^Everything/ }).click()
      if (name === "installed" || name === "updates") {
        const table = page.locator("[data-slot='table-container']")
        if (await table.count())
          expect(
            await table.evaluate((el) => el.scrollWidth <= el.clientWidth),
            `${name} table overflows at ${width}`,
          ).toBe(true)
      }
      await expect(page.locator("[data-slot='host-identity']")).toContainText("Ubuntu 24.04")
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      )
      expect(overflow, `${name} scrolls sideways at ${width}`).toBe(false)
      const unnamed = await page.evaluate(() => {
        const bad: string[] = []
        for (const el of document.querySelectorAll<HTMLElement>("button")) {
          if (el.offsetParent === null) continue
          if ((el.textContent ?? "").trim().length > 0) continue
          if (!el.getAttribute("aria-label") && !el.querySelector(".sr-only")) {
            bad.push(el.outerHTML.slice(0, 120))
          }
        }
        return bad
      })
      expect(unnamed, `unlabelled icon-only controls on ${name}`).toEqual([])
      await page.screenshot({ path: `test-results/packages-${name}-${width}.png`, fullPage: true })
    }
  })
}

test("workspace: package links, Back, keyboard movement and local commands preserve context", async ({
  page,
}, testInfo) => {
  await mockHost(page)
  await page.goto("/packages")
  await expect(page.locator("[data-workspace-item]").first()).toBeVisible()
  // A row's place for the keyboard is its name, the link that opens it; the
  // row itself is no second stop.
  const first = page.locator("[data-workspace-item]").first().locator("[data-workspace-primary]")
  await first.focus()
  await page.keyboard.press("ArrowDown")
  const second = page.locator("[data-workspace-item]").nth(1).locator("[data-workspace-primary]")
  await expect(second).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/packages\/postgresql-16$/)
  await expect(page.locator("[data-slot='package-identity']")).toContainText("postgresql-16")
  if (recordWorkspace) {
    // Fixed wait: paces the workspace recording for whoever watches it.
    await page.waitForTimeout(700)
    await page.screenshot({ path: testInfo.outputPath("package-page.png") })
  }
  await page.goBack()
  await expect(page).toHaveURL(/\/packages$/)
  await expect(page.getByRole("row", { name: /postgresql-16/ })).toBeVisible()
  // Fixed wait: paces the workspace recording for whoever watches it.
  if (recordWorkspace) await page.waitForTimeout(700)
  await page.keyboard.press("Control+f")
  await expect(page.locator("[data-page-search]")).toBeFocused()
  await page.locator("[data-page-search]").fill("nginx")
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-page-search]")).toHaveValue("")
  await page.keyboard.press("?")
  await expect(page.getByRole("dialog", { name: "Packages shortcuts" })).toBeVisible()
  if (recordWorkspace) {
    // Fixed wait: paces the workspace recording for whoever watches it.
    await page.waitForTimeout(700)
    await page.screenshot({ path: testInfo.outputPath("package-shortcuts.png") })
  }
  await page.keyboard.press("Escape")
  await page.keyboard.press("Control+k")
  await page.getByRole("option", { name: /Find in Packages/ }).click()
  await expect(page.locator("[data-page-search]")).toBeFocused()
})

test("workspace: Add software arrows inspect results without starting an installation", async ({
  page,
}) => {
  await mockHost(page)
  await page.goto("/packages")
  await choosePageView(page, "Add software")
  await page.getByPlaceholder(/What do you need/).fill("htop")
  await expect(page.getByText("2 matches")).toBeVisible()
  await page.getByPlaceholder(/What do you need/).press("Tab")
  await page.locator("[data-workspace-item]").first().focus()
  await page.keyboard.press("ArrowDown")
  await expect(page.locator("[data-workspace-item]").nth(1)).toBeFocused()
  const posts: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname)
  })
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/packages\/btop$/)
  await expect(page.locator("[data-slot='package-identity']")).toContainText("btop")
  expect(posts).toEqual([])
})

test("the security filter and full versions survive a visit to a package", async ({ page }) => {
  await mockHost(page)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto("/packages")
  const scope = page.getByRole("button", { name: /^Security\s*1$/ })
  await expect(scope).toBeInViewport({ ratio: 1 })
  await scope.click()
  const query = page.getByRole("textbox", { name: "Find installed packages" })
  await query.fill("openssl")
  const packageLink = page.getByRole("link", { name: "openssl", exact: true })
  await packageLink.click()
  await expect(page).toHaveURL(/\/packages\/openssl/)
  await page.goBack()
  await expect(query).toHaveValue("openssl")
  await expect(scope).toHaveAttribute("aria-pressed", "true")
  await expect(packageLink).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 980 })
  const row = page.getByRole("row", { name: /openssl/ })
  await expect(row).toContainText("3.0.13-0ubuntu3.4")
  await expect(row).toContainText("essential")
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  await expect(packageLink).toBeVisible()
  const card = page.getByRole("listitem").filter({ has: packageLink })
  await expect(card).toContainText("essential")
  await expect(card).toContainText("3.0.13-0ubuntu3.4")
  await expectTextFits(card.getByText("openssl", { exact: true }))
})

test("a long distribution suffix wraps before the update decision", async ({ page }) => {
  await mockHost(page)
  const from = "1.24.0-2ubuntu7.1+security.20261228.1.distribution-extended"
  const to = from + ".12"
  await page.route("**/api/v1/packages/nginx", (route) =>
    route.fulfill({
      json: { name: "nginx", installed: true, installedVersion: from, version: to, upgradable: to },
    }),
  )
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto("/packages/nginx")
  const versions = page.locator("[data-slot=package-identity] [data-slot=package-versions]")
  await expect(versions).toContainText(from)
  await expect(versions).toContainText(to)
  await expect(versions).toBeInViewport({ ratio: 1 })
  await expect
    .poll(() =>
      versions.evaluate(
        (node) => node.parentElement!.scrollWidth - node.parentElement!.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(1)
  await expect(page.getByRole("button", { name: "Update", exact: true }).first()).toBeVisible()
})

test.describe("package log tools on touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  for (const path of ["/packages", "/packages/nginx"]) {
    test(`the embedded filter fits and Export stays with History on ${path}`, async ({ page }) => {
      await mockHost(page)
      const logs = await mockHostLogs(page)
      await page.goto(path)
      await choosePageView(page, "Log", true)
      await expectLogTools(page, false)
      expect(logs.searches.at(-1)?.get("source")).toBe("file:/var/log/dpkg.log")
      expect(logs.sockets).toHaveLength(0)
      await expect(page.getByRole("button", { name: "Live", exact: true })).toHaveCount(0)
    })
  }
})
