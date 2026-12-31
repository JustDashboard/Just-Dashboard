import { expect, test, type Locator, type Page } from "@playwright/test"
import { mockHost } from "./host-fixture"
import { risen } from "./risen"

/** What a chart does under the pointer, on the page that has the most of them. */

/** The charts in view, drawn, and the plot of each inside its axes. */
async function charts(page: Page, width = 1280) {
  await mockHost(page)
  await page.setViewportSize({ width, height: 2400 })
  await page.goto("/metrics")
  const all = page.locator("[data-slot=metric-chart]")
  await expect(all.first().locator("[data-slot=plot-grid]")).toBeAttached({ timeout: 20_000 })
  await expect(all.nth(1).locator("[data-slot=plot-grid]")).toBeAttached()
  await risen(page)
  return all
}

const plotOf = async (chart: Locator) =>
  (await chart.locator("[data-slot=plot-grid]").boundingBox())!
const readoutOf = (chart: Locator) => chart.locator("[data-slot=plot-readout]")

test("Escape puts one reading away, and coming back to it shows it again", async ({ page }) => {
  const chart = (await charts(page)).first()
  const plot = await plotOf(chart)
  const at = (share: number) =>
    page.mouse.move(plot.x + plot.width * share, plot.y + plot.height / 2)
  await at(0.4)
  await expect(readoutOf(chart)).toBeVisible()
  const read = await readoutOf(chart).innerText()
  await page.keyboard.press("Escape")
  await expect(readoutOf(chart)).toHaveCount(0)
  await at(0.6)
  await expect(readoutOf(chart)).toBeVisible()
  await at(0.4)
  await expect(readoutOf(chart)).toBeVisible()
  expect(await readoutOf(chart).innerText()).toBe(read)
})
