import { expect, type Locator, type Page } from "@playwright/test"
import { risen } from "./risen"

/** Changing the space given to a running tool keeps the same mounted panel. */
export async function expectToolFrame(page: Page, tool: Locator) {
  const frame = page.locator("[data-slot=page]")
  const controls = frame.locator("[data-slot=page-view-controls]")
  // Output and Events inside Logs are local to that tool.
  await expect(controls).toHaveCount(1)
  await expect(controls.getByRole("tablist")).toHaveAttribute("aria-orientation", "vertical")
  await risen(page)
  const sheet = (await frame.boundingBox())!
  const list = (await controls.boundingBox())!
  const box = (await tool.boundingBox())!
  expect(list.x - sheet.x).toBe(32)
  expect(list.width).toBe(176)
  expect(box.x - list.x - list.width).toBe(24)
  expect(box.y).toBeCloseTo(list.y, 0)
  expect(box.x + box.width).toBeCloseTo(sheet.x + sheet.width - 32, 0)
  expect(box.y + box.height).toBeCloseTo(sheet.y + sheet.height, 0)

  const mounted = await tool.elementHandle()
  await controls.getByRole("button", { name: "Focus", exact: true }).click()
  await expect(controls.locator("[data-slot=page-view-picker]")).toBeVisible()
  const focused = (await frame.boundingBox())!
  const wide = (await mounted.boundingBox())!
  expect(wide.x).toBe(focused.x)
  expect(wide.width).toBe(focused.width)
  expect(wide.y + wide.height).toBeCloseTo(focused.y + focused.height, 0)
  await controls.getByRole("button", { name: "Exit focus" }).click()
  await expect(controls.getByRole("tablist")).toBeVisible()
  expect(await tool.boundingBox()).toEqual(box)
  expect(await tool.evaluate((node, previous) => node === previous, mounted)).toBe(true)
}

/** D8 uses the space inside the page or panel, after navigation and gutters. */
export async function expectSettingsColumn(column: Locator, area: Locator) {
  await expect(column).toBeVisible()
  const { left, width } = await area.evaluate((element) => {
    const style = getComputedStyle(element)
    const start = parseFloat(style.paddingLeft)
    return {
      left: element.getBoundingClientRect().left + element.clientLeft + start,
      width: element.clientWidth - start - parseFloat(style.paddingRight),
    }
  })
  const box = (await column.boundingBox())!
  expect(Math.abs(box.width - Math.min(width, 768))).toBeLessThanOrEqual(1)
  expect(Math.abs(box.x + box.width / 2 - (left + width / 2))).toBeLessThanOrEqual(1)
}
