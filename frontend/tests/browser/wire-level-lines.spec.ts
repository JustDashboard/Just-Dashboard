import { expect, test, type Page } from "@playwright/test"
import { mockNetwork } from "./network-fixture"

/**
 * A wide picture drops its columns so their marks stand on one level, and its
 * lines are measured from where the marks end up. Under reduced motion every
 * element takes a near-instant transition, which is still a transition: a
 * column that eased into its drop was measured before it had moved, and its
 * lines stayed beside their nodes.
 */
async function lines(page: Page, motion: "reduce" | "no-preference") {
  await page.emulateMedia({ reducedMotion: motion })
  await page.goto("/network")
  const picture = page.locator("[data-slot=wire-flow]").first()
  await expect(picture.locator("svg path").first()).toBeAttached()
  await page.waitForLoadState("networkidle")
  const read = () =>
    picture
      .locator("svg > path[d]")
      .evaluateAll((paths) => paths.map((path) => path.getAttribute("d")))
  // Read once it has stopped changing: the entrance settles at its own pace.
  let held = await read()
  await expect
    .poll(async () => {
      const before = held
      // Fixed wait: stillness is the absence of change over a span, which no event marks.
      await page.waitForTimeout(500)
      held = await read()
      return JSON.stringify(held) === JSON.stringify(before)
    })
    .toBe(true)
  return held
}

/**
 * Each line's coordinates as numbers. The two drawings are measured at different moments of the
 * entrance, so a mark can come out at 105.99998 in one and 106 in the other: compare to the pixel.
 */
const coordinates = (paths: (string | null)[]) =>
  paths.map((path) => (path?.match(/-?\d+(\.\d+)?/g) ?? []).map(Number))

test("lines meet their nodes with reduced motion as without", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  const moving = coordinates(await lines(page, "no-preference"))
  expect(moving.length).toBeGreaterThan(2)
  const still = coordinates(await lines(page, "reduce"))
  expect(still.map((line) => line.length)).toEqual(moving.map((line) => line.length))
  for (const [index, line] of still.entries()) {
    for (const [point, value] of line.entries()) {
      expect(value, `line ${index}, coordinate ${point}`).toBeCloseTo(moving[index][point], 0)
    }
  }
})
