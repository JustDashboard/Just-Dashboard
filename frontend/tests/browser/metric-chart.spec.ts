import { expect, test, type Locator, type Page } from "@playwright/test"
import { mockHost } from "./host-fixture"
import { risen } from "./risen"

/**
 * What a chart does under the pointer, on the page that has the most of them: the readout beside
 * its line, the instant shared with every other chart, and the lines that say where trouble starts.
 */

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

for (const width of [390, 1280]) {
  test(`the readout stands beside its line, inside the plot at either end, at ${width}`, async ({
    page,
  }) => {
    const chart = (await charts(page, width)).first()
    const plot = await plotOf(chart)
    const sides = new Set<string>()
    // In the middle of a phone's plot there is room for it on neither side.
    for (const share of [0.002, 0.3, 0.5, 0.7, 0.998]) {
      await page.mouse.move(plot.x + plot.width * share, plot.y + plot.height / 2)
      await expect(readoutOf(chart)).toBeVisible()
      const line = (await chart.locator("[data-slot=plot-cursor]").boundingBox())!
      expect(Math.abs(line.x - (plot.x + plot.width * share))).toBeLessThan(4)
      const readout = (await readoutOf(chart).boundingBox())!
      expect(readout.x, `at ${share}`).toBeGreaterThanOrEqual(plot.x - 1)
      expect(readout.x + readout.width, `at ${share}`).toBeLessThanOrEqual(plot.x + plot.width + 1)
      if (readout.x > line.x) sides.add("after")
      if (readout.x + readout.width < line.x) sides.add("before")
    }
    expect([...sides].sort()).toEqual(["after", "before"])
    await page.mouse.move(plot.x + plot.width / 2, plot.y - 60)
    await expect(readoutOf(chart)).toHaveCount(0)
  })
}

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

test("the instant under the pointer is marked on the other charts, not twice on its own", async ({
  page,
}) => {
  const all = await charts(page)
  const [first, second] = [all.first(), all.nth(1)]
  const [here, there] = [await plotOf(first), await plotOf(second)]
  await page.mouse.move(here.x + here.width * 0.35, here.y + here.height / 2)
  const mark = second.locator("[data-slot=plot-crosshair]")
  await expect(mark).toBeVisible()
  await expect(first.locator("[data-slot=plot-crosshair]")).toHaveCount(0)
  await expect(first.locator("[data-slot=plot-cursor]")).toHaveCount(1)
  const share = async (line: Locator, plot: { x: number; width: number }) =>
    ((await line.boundingBox())!.x - plot.x) / plot.width
  const own = await share(first.locator("[data-slot=plot-cursor]"), here)
  expect(Math.abs((await share(mark, there)) - own)).toBeLessThan(0.01)

  await page.mouse.move(here.x + here.width * 0.35, here.y - 60)
  await expect(mark).toHaveCount(0)
})

test("a limit is a line at its own height with its words on it", async ({ page }) => {
  await charts(page)
  const chart = page
    .locator("[data-slot=panel]", {
      has: page.getByRole("heading", { name: "Capacity", exact: true }),
    })
    .locator("[data-slot=metric-chart]")
  await chart.scrollIntoViewIfNeeded()
  const limit = chart.locator("[data-slot=plot-threshold]")
  await expect(limit).toHaveCount(1)
  const plot = await plotOf(chart)
  const line = (await limit.boundingBox())!
  // 85 on a scale of 0 to 100, from one end of the plot to the other.
  expect((plot.y + plot.height - line.y) / plot.height).toBeCloseTo(0.85, 1)
  expect(Math.abs(line.width - plot.width)).toBeLessThan(2)
  const words = (await chart.locator("svg text").getByText("85%", { exact: true }).boundingBox())!
  expect(words.y).toBeGreaterThan(line.y)
  expect(words.y - line.y).toBeLessThan(12)
  expect(words.x + words.width).toBeLessThanOrEqual(plot.x + plot.width)
})
