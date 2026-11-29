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
      await page.waitForTimeout(500)
      held = await read()
      return JSON.stringify(held) === JSON.stringify(before)
    })
    .toBe(true)
  return held
}

test("lines meet their nodes with reduced motion as without", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  const moving = await lines(page, "no-preference")
  expect(moving.length).toBeGreaterThan(2)
  expect(await lines(page, "reduce")).toEqual(moving)
})
