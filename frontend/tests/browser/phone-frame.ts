import { expect, type Locator, type Page } from "@playwright/test"

/** The product's own tabs on a phone, which float over the foot of every page. */
export const tabBar = (page: Page) => page.locator("[data-slot=tab-bar]")

const box = async (locator: Locator) => {
  const found = await locator.boundingBox()
  expect(found).not.toBeNull()
  return found!
}

/**
 * Where a page held to the window ends on a phone: a little ground above the tab
 * bar, or the foot of the screen on a page that has the whole of it.
 */
export async function frameFoot(page: Page) {
  if ((await tabBar(page).count()) === 0) return page.viewportSize()!.height
  return Math.round((await box(tabBar(page))).y) - 8
}

/**
 * The pane switcher (`components/phone-panes.tsx`) is under the page's head,
 * across the screen and 56px of finger, and the pane it chose is right under it,
 * the same width, down to the foot of the frame.
 */
export async function expectPane(bar: Locator, pane: Locator) {
  const page = bar.page()
  const width = page.viewportSize()!.width
  const over = await box(bar)
  expect([Math.round(over.x), Math.round(over.width), Math.round(over.height)]).toEqual([
    0,
    width,
    56,
  ])
  const at = await box(pane)
  expect([Math.round(at.x), Math.round(at.width)]).toEqual([0, width])
  expect(Math.round(at.y)).toBe(Math.round(over.y + over.height))
  expect(Math.round(at.y + at.height)).toBe(await frameFoot(page))
}
