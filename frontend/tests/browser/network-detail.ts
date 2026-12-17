import { expect, type Page } from "@playwright/test"
import { stillFrame } from "./risen"

/** A detail owns the space between the page gutters at desktop and phone widths.
 * Hiding a list with CSS alone would leave the arrows or their shortcuts active.
 */
export async function expectNetworkDetail(page: Page, item: string, parent: string) {
  const context = page.locator("[data-slot=page-context]")
  const back = context.getByRole("link", { name: parent, exact: true })
  await expect(back).toBeVisible()
  await expect(page.locator("[data-slot=page] nav.w-rail")).toHaveCount(0)
  for (const direction of ["Previous", "Next"]) {
    await expect(
      page.getByRole("button", { name: `${direction} ${item}`, exact: true, includeHidden: true }),
    ).toHaveCount(0)
  }
  const width = await context.evaluate((line) => {
    const page = line.closest("[data-slot=page]")!
    const style = getComputedStyle(page)
    return {
      available: page.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      used: line.getBoundingClientRect().width,
    }
  })
  expect(Math.abs(width.available - width.used)).toBeLessThanOrEqual(1)
  const url = page.url()
  await back.focus()
  for (const key of ["Alt+ArrowDown", "Alt+ArrowUp"]) {
    await page.keyboard.press(key)
    await stillFrame(page)
    await expect(page).toHaveURL(url)
  }
  return back
}
