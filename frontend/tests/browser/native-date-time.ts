import { expect, type Locator } from "@playwright/test"

/** Native date segments scroll inside the control without increasing its scrollWidth. */
export async function expectDateTimeFits(field: Locator) {
  await expect(field).toBeVisible()
  const { actual, needed, left, right, viewport } = await field.evaluate(async (node) => {
    await document.fonts.ready
    // Measure the same value, precision, locale and font at the browser's preferred width.
    const probe = node.cloneNode() as HTMLInputElement
    probe.removeAttribute("id")
    probe.style.cssText = "position: fixed; visibility: hidden; width: max-content; max-width: none"
    node.after(probe)
    const needed = probe.getBoundingClientRect().width
    probe.remove()
    const { width, left, right } = node.getBoundingClientRect()
    return { actual: width, needed, left, right, viewport: document.documentElement.clientWidth }
  })
  expect(actual).toBeGreaterThanOrEqual(needed - 1)
  expect(left).toBeGreaterThanOrEqual(0)
  expect(right).toBeLessThanOrEqual(viewport)
}
