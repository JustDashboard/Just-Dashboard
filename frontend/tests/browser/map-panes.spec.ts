import { expect, test } from "@playwright/test"
import { frameFoot, tabBar } from "./phone-frame"
import { expectGlassBudget } from "./live-glass"
import { mockFleet, refusal } from "./database-fleet-fixture"
import { expectPressBoxes } from "./press-box"
import { stillFrame } from "./risen"
import { busyMap, mockServerMap, pinch } from "./server-map-fixture"

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

for (const [path, query, id, name, mock] of [
  ["/map", "?system=system:project:1", "system:project:1/db:1", "shop-db", mockServerMap],
  ["/databases/map", "?database=1", "system:db:1/db:1", "shop", mockFleet],
] as const) {
  test(`Large text leaves the map, selection and editing controls in reach on ${path}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mock(page)
    await page.goto(path + query)
    const canvas = page.locator("[data-slot=server-map]")
    const bar = page.getByRole("navigation", { name: "Map panes" })
    const frame = page.locator(`.react-flow__node[data-id="frame:${id.split("/")[0]}"]`)
    await expect(frame).toBeVisible({ timeout: 15000 })
    await expect(bar).toHaveCount(0)
    await expectGlassBudget(page, `${path} with zoom and view controls`)
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%"
      })
      await expect(bar).toBeVisible()
      await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(600)
      const fit = canvas.getByRole("button", { name: "Fit", exact: true })
      await fit.tap()
      await stillFrame(page)
      await expect(frame).toBeInViewport()
      await expectPressBoxes(
        canvas.getByRole("button", { name: /^(Zoom |Fit$|All$|Show the inspector|Full screen$)/ }),
      )
      const viewport = page.locator(".react-flow__viewport")
      const transform = await viewport.evaluate((el) => getComputedStyle(el).transform)
      await bar.getByRole("button", { name: "Inspector" }).tap()
      await expect(page.getByRole("button", { name: /^Frame actions for / })).toBeInViewport()
      await expect(canvas).toHaveAttribute("inert", "")
      await page.goBack()
      await expect(bar.getByRole("button", { name: "Map" })).toHaveAttribute("aria-current", "page")
      await expect(viewport).toHaveCSS("transform", transform)
    }
    await page.evaluate(() => {
      document.documentElement.style.removeProperty("font-size")
    })
    await expect(bar).toHaveCount(0)
    await expect(page.getByRole("complementary", { name: "Inspector" })).toBeVisible()
  })

  test(`Frame actions stay full size in the tablet inspector on ${path}`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await mock(page)
    await page.goto(path + query)
    const inspector = page.getByRole("complementary", { name: "Inspector" })
    const more = inspector.getByRole("button", { name: /^Frame actions for / })
    const frame = page.locator(`.react-flow__node[data-id="frame:${id.split("/")[0]}"]`)
    await expect(frame).toBeVisible({ timeout: 15000 })
    await expectPressBoxes(more)
    for (const action of ["Fold", "Unfold"]) {
      await more.tap()
      const item = page.getByRole("menuitem", { name: action, exact: true })
      await expectPressBoxes(item)
      await item.tap()
      await expect(page.getByRole("menu")).toHaveCount(0)
      await expect(frame.locator("[data-folded]")).toHaveCount(action === "Fold" ? 1 : 0)
      await expectPressBoxes(more)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page
      .getByRole("navigation", { name: "Map panes" })
      .getByRole("button", { name: "Inspector" })
      .tap()
    await expect(inspector).toBeVisible()
    await expect(more).toHaveCount(0)
  })

  test(`Tablet controls have separate press areas on ${path}`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await mock(page)
    await page.goto(path)
    const canvas = page.locator("[data-slot=server-map]")
    const actions = canvas.getByRole("button", {
      name: /^(Zoom |Fit$|All$|Tidy up|Hide the inspector|Show the inspector|Full screen$)/,
    })
    await expect(actions).toHaveCount(7)
    await stillFrame(page)
    await expectPressBoxes(actions)
    if (path === "/databases/map") {
      // The first visible frame used to sit under Full screen on a tablet.
      const fold = canvas.getByRole("button", { name: "Fold cache" })
      await expectPressBoxes(fold, 44, "x")
      await fold.tap()
      await expect(canvas.getByRole("button", { name: "Unfold cache" })).toBeVisible()
    }
    await page.getByRole("button", { name: /^Move .+ right$/ }).tap()
    await expect(actions).toHaveCount(8)
    await expectPressBoxes(actions)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expectPressBoxes(actions)
    await canvas.getByRole("button", { name: /Hide the inspector/ }).tap()
    await expect(canvas.getByRole("button", { name: /Show the inspector/ })).toBeVisible()
  })

  test(`A linked system fits in landscape and its Open action clears the tab bar on ${path}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 })
    await mock(page)
    await page.goto(path + query)
    const frame = page.locator(`.react-flow__node[data-id="frame:${id.split("/")[0]}"]`)
    await expect(frame).toBeVisible()
    await stillFrame(page)
    const bar = page.getByRole("navigation", { name: "Map panes" })
    const tabs = (await tabBar(page).boundingBox())!
    const system = (await frame.boundingBox())!
    const fit = page.getByRole("button", { name: "Fit system" })
    expect(system.y + system.height).toBeLessThanOrEqual((await fit.boundingBox())!.y)
    await page.locator(`.react-flow__node[data-id="${id}"]`).tap()
    const open = page.getByRole("link", { name: `Open ${name}`, exact: true })
    await expect(open).toBeInViewport({ ratio: 1 })
    const actions = page.locator(".glass-bar").filter({ has: open })
    const action = (await actions.boundingBox())!
    expect(action.y + action.height).toBeLessThan(tabs.y)
    await expectGlassBudget(page, `${path} with a destination on a landscape phone`)
    // Toasts and docks must clear the actions, then reclaim their space on the other panes.
    const occupied = () =>
      page.evaluate(() =>
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--bottom-occupied"),
        ),
      )
    await expect.poll(occupied).toBeCloseTo(390 - action.y, 0)
    await bar.getByRole("button", { name: "Inspector" }).tap()
    await expect.poll(occupied).toBeCloseTo(390 - tabs.y, 0)
    await bar.getByRole("button").first().tap()
    await page.locator("[data-pane=systems] [data-system]").last().tap()
    await expect(bar.getByRole("button", { name: "Map" })).toHaveAttribute("aria-current", "page")
  })

  test(`A chosen node zooms to readable size and fits back into its system on ${path}`, async ({
    page,
  }) => {
    await mock(page)
    await page.goto(path + query)
    const box = page.locator(`.react-flow__node[data-id="${id}"]`)
    await expect(box).toBeInViewport({ ratio: 1 })
    await stillFrame(page)
    const viewport = page.locator(".react-flow__viewport")
    const zoom = () => viewport.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a)
    const initial = await zoom()
    await box.tap()
    const focus = page.getByRole("button", { name: `Zoom to node ${name}`, exact: true })
    const fit = page.getByRole("button", { name: "Fit system", exact: true })
    await expectPressBoxes(focus.or(fit))
    await focus.tap()
    await expect.poll(zoom).toBeGreaterThanOrEqual(1)
    await stillFrame(page)
    await expect(box).toBeInViewport({ ratio: 1 })
    const selected = await zoom()
    const bar = page.getByRole("navigation", { name: "Map panes" })
    await bar.getByRole("button", { name: "Inspector" }).tap()
    await expect(
      page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("heading", { name, exact: true }),
    ).toBeVisible()
    await page.goBack()
    await expect(focus).toBeVisible()
    expect(await zoom()).toBeCloseTo(selected)
    await fit.tap()
    await expect.poll(zoom).toBeLessThanOrEqual(initial + 0.02)
    await stillFrame(page)
    const frame = page.locator(`.react-flow__node[data-id="frame:${id.split("/")[0]}"]`)
    const system = (await frame.boundingBox())!
    expect(system.y + system.height).toBeLessThanOrEqual((await fit.boundingBox())!.y)
    await expect(page.getByRole("link", { name: `Open ${name}`, exact: true })).toHaveAttribute(
      "href",
      "/databases/1",
    )
  })

  test(`Map and Back leave Inspector at the same box and zoom on ${path}`, async ({
    page,
    browserName,
  }) => {
    await mock(page)
    // A real entry before the addressed map, to catch a second, stale pane step.
    await page.goto(path)
    await page.goto(path + query)
    const address = page.url()
    const box = page.locator(`.react-flow__node[data-id="${id}"]`)
    await expect(box).toBeInViewport({ ratio: 1 })
    await pinch(page, box, browserName)
    await box.tap()
    const open = page.getByRole("link", { name: `Open ${name}`, exact: true })
    await expect(open).toHaveAttribute("href", "/databases/1")
    const viewport = page.locator(".react-flow__viewport")
    const transform = await viewport.evaluate((el) => getComputedStyle(el).transform)
    const bar = page.getByRole("navigation", { name: "Map panes" })
    const map = bar.getByRole("button", { name: "Map" })
    const inspect = bar.getByRole("button", { name: "Inspector" })
    const inspector = page.getByRole("complementary", { name: "Inspector" })
    const heading = inspector.getByRole("heading", { name, exact: true })

    const backOnMap = async () => {
      await expect(page).toHaveURL(address)
      await expect(map).toHaveAttribute("aria-current", "page")
      await expect(inspector).toHaveCount(0)
      await expect(open).toBeInViewport()
      await expect(viewport).toHaveCSS("transform", transform)
    }
    await inspect.tap()
    await expect(heading).toBeVisible()
    await expect(inspector.getByRole("link", { name: "Open", exact: true })).toHaveAttribute(
      "href",
      "/databases/1",
    )
    await map.tap()
    await backOnMap()

    await inspect.tap()
    await expect(heading).toBeVisible()
    await inspect.tap()
    await page.goBack()
    await backOnMap()
    await page.goForward()
    await expect(heading).toBeVisible()
    await map.tap()
    await backOnMap()
    await page.goBack()
    await expect(page).toHaveURL(path)
  })
}

test("In landscape, the last failed source and the filters remain reachable", async ({ page }) => {
  await page.setViewportSize({ width: 667, height: 375 })
  const failed = [
    "services",
    "pm2",
    "backups",
    "repositories",
    "certificates",
    "domains",
    "streams",
  ]
  await mockServerMap(page, {
    map: {
      ...busyMap,
      kinds: busyMap.kinds.map((kind) =>
        failed.includes(kind.key)
          ? { ...kind, items: [], state: "unread", reason: "Read failed\n".repeat(24) + kind.key }
          : kind,
      ),
    },
  })
  await page.goto("/map")
  const bar = page.getByRole("navigation", { name: "Map panes" })
  const notes = page.getByRole("list", { name: "Not read" })
  await expect(notes).toBeVisible()
  await stillFrame(page)
  const over = (await bar.boundingBox())!
  const canvas = (await page.locator("[data-slot=server-map]").boundingBox())!
  const first = (await page.locator('[data-id="frame:system:dashboard:self"]').boundingBox())!
  expect(first.y - canvas.y).toBeLessThan(canvas.height / 2)
  const last = notes.getByRole("listitem").last()
  await last.scrollIntoViewIfNeeded()
  const line = (await last.boundingBox())!
  expect(line.y + line.height).toBeLessThanOrEqual(first.y)
  await bar.getByRole("button", { name: "Inspector" }).tap()
  const inspector = page.getByRole("complementary", { name: "Inspector" })
  await inspector.getByText("What the server said").first().tap()
  const filter = inspector.locator("button[data-kind]").last()
  await expect(filter).toBeAttached()
  expect((await filter.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await inspector.getByText("What the server said").last().tap()
  await expect(inspector.locator("pre").last()).toBeVisible()
  await filter.tap()
  await expect(bar.getByRole("button", { name: "Map" })).toHaveAttribute("aria-current", "page")
  expect((await bar.boundingBox())!.y).toBe(over.y)
})

test("A long topology error leaves room for the linked database in landscape", async ({ page }) => {
  await page.setViewportSize({ width: 667, height: 375 })
  const server = await mockFleet(page)
  server.answer("GET /databases/topology", () =>
    refusal(500, "internal", "Could not read " + "server-".repeat(300)),
  )
  await page.goto("/databases/map?database=1")
  const frame = page.locator('[data-id="frame:system:db:1"]')
  await expect(frame).toBeVisible()
  await stillFrame(page)
  const reports = page.locator("[data-slot=map-reports]")
  await expect(reports).toContainText("Sessions and links not read: Could not read")
  await expect(reports).toHaveCSS("overflow-y", "auto")
  const scrolled = await reports.evaluate((el) => {
    el.scrollTop = el.scrollHeight
    return el.scrollTop > 0 && el.scrollWidth === el.clientWidth
  })
  expect(scrolled).toBe(true)
  const last = (await reports.locator("p").last().boundingBox())!
  const system = (await frame.boundingBox())!
  expect(last.y + last.height).toBeLessThanOrEqual(system.y)
  expect(system.y + system.height).toBeLessThanOrEqual(await frameFoot(page))
})
