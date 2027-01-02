import { expect, test, type Locator, type Page } from "@playwright/test"
import { mockFleet } from "./database-fleet-fixture"
import { mockProject } from "./deploy-fixture"
import { PG, mockLensLogs } from "./logs-lens-fixture"
import { mockProxy } from "./proxy-fixtures"
import { mockIntrusion } from "./security-intrusion-fixture"
import { mockServerMap } from "./server-map-fixture"
import { mockServices } from "./services-fixture"

/**
 * Forced colours (Windows High Contrast), as Chromium draws them: every fill
 * repainted as the page and every ink as the text's. Each switcher keeps its
 * chosen mark there as the system's selection, the way the page's tabs do,
 * and a focused one still shows its ring.
 */

const TRANSPARENT = "rgba(0, 0, 0, 0)"

const paint = (locator: Locator) =>
  locator.evaluate((node) => {
    const style = getComputedStyle(node)
    return {
      fill: style.backgroundColor,
      ink: style.color,
      // A line with no style is no line, whatever colour it is given.
      ring: style.outlineStyle === "none" ? "rgba(0, 0, 0, 0)" : style.outlineColor,
    }
  })

const ground = (page: Page) =>
  page.locator("body").evaluate((node) => getComputedStyle(node).backgroundColor)

/** Chosen against not: a fill of their own, apart from the page, and an ink of their own. */
async function expectChosenMark(page: Page, chosen: Locator, other: Locator, face = chosen) {
  const on = { ...(await paint(chosen)), fill: (await paint(face)).fill }
  const off = await paint(other)
  // Forced colours had painted both the same: the page's fill, the text's ink.
  expect(on.fill).not.toBe(off.fill)
  expect(on.fill).not.toBe(await ground(page))
  expect(on.ink).not.toBe(off.ink)
  return on
}

/**
 * Reached by the keyboard, the chosen one shows a ring, in a colour apart from
 * what it is drawn on: the page for a ring outside the control, the chosen
 * face for one inside it.
 */
async function expectRingSeen(page: Page, chosen: Locator, drawnOn: Locator | "page") {
  await chosen.focus()
  await page.keyboard.press("Tab")
  await page.keyboard.press("Shift+Tab")
  await expect(chosen).toBeFocused()
  // The ring's colour fades in: read in the frame the focus lands, it is still
  // the resting transparent one.
  await chosen.evaluate((node) =>
    Promise.allSettled(node.getAnimations().map((animation) => animation.finished)),
  )
  const { ring } = await paint(chosen)
  expect(ring).not.toBe(TRANSPARENT)
  expect(ring).not.toBe(drawnOn === "page" ? await ground(page) : (await paint(drawnOn)).fill)
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000)
  await page.emulateMedia({ forcedColors: "active" })
})

test("under forced colours the chosen filter chip is the system's selection", async ({ page }) => {
  await mockServices(page)
  await page.goto("/processes/services")
  const strip = page.locator("[aria-label='State']")
  const failed = strip.getByRole("button", { name: /^Failed/ })
  await failed.click()
  await expect(failed).toHaveAttribute("aria-pressed", "true")
  await page.mouse.move(0, 0)
  await expectChosenMark(page, failed, strip.locator("button[aria-pressed=false]").first())
  await expectRingSeen(page, failed, "page")
})

test("under forced colours a glyph is drawn in the colour of its words", async ({ page }) => {
  await mockServices(page)
  await page.goto("/processes/services")
  const rail = page.locator("[data-slot=sidebar]")
  const [here, other] = [
    rail.getByRole("link", { name: "Services" }),
    rail.getByRole("link").last(),
  ]
  for (const link of [here, other]) {
    const glyph = link.locator("svg").first()
    expect((await paint(glyph)).ink).toBe((await paint(link)).ink)
  }
})

test("the selected SSH count uses the same forced colours as its label", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockIntrusion(page)
  await page.goto("/security/ssh")
  const counts = page.getByRole("group", { name: "Last 24 hours" })
  const accepted = counts.getByRole("button", { name: /^Accepted logins / })
  const figure = accepted.locator("[data-slot=day-count-figure]")
  await expect(figure).toHaveText("2")
  await accepted.click()
  await expect(page).toHaveURL(/tab=log/)
  await page.getByRole("tab", { name: "Overview", exact: true }).click()
  await expect(accepted).toHaveAttribute("aria-pressed", "true")
  await expect(figure).toHaveText("2")
  await page.mouse.move(0, 0)
  const other = counts.locator("button[aria-pressed=false]").first()
  const chosen = await expectChosenMark(page, accepted, other)
  await expect(figure).toHaveCSS("color", chosen.ink)
})

test("under forced colours the chosen segment is the system's selection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockFleet(page)
  await page.goto("/databases")
  await page.getByRole("button", { name: "Actions for shop" }).click()
  await page.getByRole("menuitem", { name: "Connect…" }).click()
  const group = page.getByRole("dialog", { name: "Connect to shop" }).getByRole("radiogroup", {
    name: "Shape",
  })
  const chosen = group.locator("[data-state=on]")
  // Measured, the chosen fill is the face that slides under the segments.
  const face = group.locator("[data-slot=toggle-group-face]")
  await expect(face).toBeVisible({ timeout: 60_000 })
  await expectChosenMark(page, chosen, group.locator("[data-state=off]").first(), face)
  await expectRingSeen(page, chosen, face)
})

test("a wrapping preset keeps its selection and outside focus ring under forced colours", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7/settings/databases")
  await page.getByRole("button", { name: "Add database", exact: true }).click()
  const group = page.getByRole("radiogroup", { name: "Common keys" })
  const first = group.getByRole("radio", { name: "DATABASE_URL" })
  const next = group.getByRole("radio", { name: "REDIS_URL" })
  await first.press("ArrowRight")
  await expect(next).toBeFocused()
  await page.keyboard.press("Space")
  await expect(next).toBeChecked()
  await expectChosenMark(page, next, first)
  await expectRingSeen(page, next, "page")
})

test("under forced colours the chosen tab of the shared kit is the system's selection", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites/app.example.com?tab=settings&view=file")
  const list = page.locator("[data-slot=tabs-list]").first()
  const chosen = list.locator("[data-state=active]")
  await expect(chosen).toBeVisible({ timeout: 60_000 })
  // Measured, the chosen fill is the face that slides under the tabs.
  const face = list.locator("[data-slot=chosen-face]")
  await expect(face).toBeVisible()
  await expectChosenMark(page, chosen, list.locator("[data-state=inactive]").first(), face)
  await expectRingSeen(page, chosen, face)
})

test("the selected phone tab and pane draw their inset rings in the selection's ink", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockServerMap(page)
  await page.goto("/map?system=system:project:1")
  await expect(page.getByRole("button", { name: "Fit system" })).toBeVisible()
  for (const name of ["Main", "Map panes"]) {
    const bar = page.getByRole("navigation", { name, exact: true })
    const chosen = bar.locator("[aria-current]")
    const face = bar.locator("[data-slot=chosen-face]")
    await expect(face).toBeVisible()
    const other = bar.locator(":is(a, button):not([aria-current])").first()
    const mark = await expectChosenMark(page, chosen, other, face)
    await expectRingSeen(page, chosen, face)
    expect((await paint(chosen)).ring).toBe(mark.ink)
  }
})

test("under forced colours the site settings part you are on is the system's selection", async ({
  page,
}) => {
  // Drawn by hand as a chip strip: the part you are on was a 7% white face
  // forced colours repaint as the page, its ink and edge the same as the rest.
  await mockProxy(page, { included: true })
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  const parts = page.getByRole("navigation", { name: "Parts of the settings" })
  const here = parts.locator("a[aria-current=page]")
  await expect(here).toBeVisible({ timeout: 60_000 })
  await page.mouse.move(0, 0)
  await expectChosenMark(page, here, parts.locator("a:not([aria-current])").first())
  await expectRingSeen(page, here, "page")
})

test("under forced colours the chosen log window preset is the system's selection", async ({
  page,
}) => {
  await mockLensLogs(page)
  await page.goto(`/logs?source=${encodeURIComponent(PG)}`)
  const trigger = page.getByRole("button", { name: /^Time window:/ })
  const presets = page.getByRole("group", { name: "Presets" })
  await trigger.click()
  await presets.getByRole("button").first().click()
  await expect(presets).toHaveCount(0)
  await trigger.click()
  const chosen = presets.locator("button[aria-pressed=true]")
  await expect(chosen).toBeVisible()
  await page.mouse.move(0, 0)
  await expectChosenMark(page, chosen, presets.locator("button[aria-pressed=false]").first())
  await expectRingSeen(page, chosen, "page")
})

test("a selected Insights reading stays marked when keyboard focus moves", async ({ page }) => {
  await mockLensLogs(page)
  await page.goto(`/logs?source=${encodeURIComponent(PG)}&mode=insights`)
  const readings = page.getByTestId("insights-readings")
  const errors = readings.getByRole("button", { name: "Show only the errors", exact: true })
  const warnings = readings.getByRole("button", { name: "Show only the warnings", exact: true })
  const row = readings.locator("[data-slot=reading-line]", { hasText: "Errors" })
  const other = readings.locator("[data-slot=reading-line]", { hasText: "Warnings" })

  await errors.click()
  await expect(errors).toHaveAttribute("aria-pressed", "true")
  await expectRingSeen(page, errors, "page")
  const selected = await paint(row)
  expect(selected.ring).not.toBe(TRANSPARENT)
  expect(selected.ring).not.toBe(selected.fill)
  await expect(row).toHaveCSS("outline-offset", "-2px")
  await expect(errors).toHaveCSS("outline-offset", "2px")

  await page.keyboard.press("Tab")
  await expect(warnings).toBeFocused()
  await expect(warnings).toHaveAttribute("aria-pressed", "false")
  expect((await paint(errors)).ring).toBe(TRANSPARENT)
  expect((await paint(row)).ring).not.toBe(TRANSPARENT)
  expect((await paint(other)).ring).toBe(TRANSPARENT)
})

test("under forced colours the shared ring is drawn only on what has the keyboard", async ({
  page,
}) => {
  // Forced colours painted the resting transparent outline in the text's
  // colour: every control drawn with the ring wore it at once.
  await mockServices(page)
  await page.goto("/processes/services")
  const strip = page.locator("[aria-label='State']")
  await expect(strip.getByRole("button").first()).toBeVisible()
  const ringed = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("[class*='focus-ring']")]
        .filter((el) => el.offsetParent && !el.contains(document.activeElement))
        .map((el) => {
          const style = getComputedStyle(el)
          return {
            what: `${el.tagName} ${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30)}`,
            shown: style.outlineStyle !== "none" && style.outlineColor !== "rgba(0, 0, 0, 0)",
          }
        }),
    )
  const resting = await ringed()
  expect(resting.length).toBeGreaterThan(10)
  expect(resting.filter((one) => one.shown)).toEqual([])

  // Reached by the keyboard, a control shows it, and only that one.
  const chip = strip.getByRole("button").first()
  await chip.focus()
  await page.keyboard.press("Tab")
  await page.keyboard.press("Shift+Tab")
  await expect(chip).toBeFocused()
  expect(await chip.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none")
  expect((await ringed()).filter((one) => one.shown)).toEqual([])
})

test("under forced colours the system being read keeps its mark, and a colour its swatch", async ({
  page,
}) => {
  // Forced colours draw every edge in the text's colour and no shadow, so the
  // brand's blue the chosen frame wears was gone, and every swatch was the page.
  await page.setViewportSize({ width: 1600, height: 1000 })
  await mockServerMap(page)
  await page.goto("/map")
  await page.getByRole("button", { name: "All", exact: true }).click()
  const frame = (system: string) => page.locator(`.react-flow__node[data-id="frame:${system}"]`)
  const s = "system:stack:monitoring"
  await frame(s).locator(".map-frame-grip").click()
  await expect(frame(s).locator(".map-frame")).toHaveAttribute("data-chosen", "")
  const edge = (system: string) =>
    frame(system)
      .locator(".map-frame-box")
      .first()
      .evaluate((el) => getComputedStyle(el).borderTopColor)
  expect(await edge(s)).not.toBe(await edge("system:stack:data"))

  await frame(s).locator(".map-frame-grip").hover()
  await frame(s).getByRole("button", { name: "More actions for monitoring" }).click()
  await page.getByRole("menuitem", { name: "Colour" }).hover()
  const swatch = (name: string) =>
    page
      .getByRole("menuitemcheckbox", { name })
      .locator(".map-swatch")
      .evaluate((el) => getComputedStyle(el).backgroundColor)
  const [red, blue] = [await swatch("Red"), await swatch("Blue")]
  expect(red).not.toBe(blue)
  expect(red).not.toBe(await ground(page))
})
