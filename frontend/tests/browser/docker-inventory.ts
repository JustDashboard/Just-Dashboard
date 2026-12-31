import { expect, type Locator } from "@playwright/test"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"

/** A phone's mark and menu share the name's line only. */
export async function expectInventoryFacts(rows: Locator) {
  await risen(rows.page())
  const indented = await rows.evaluateAll((items) =>
    items
      .filter((row) => {
        const box = row.getBoundingClientRect()
        const style = getComputedStyle(row)
        const facts = row.querySelector(':scope > [data-slot$="-facts"]')?.getBoundingClientRect()
        return (
          !facts ||
          Math.abs(facts.left - box.left - parseFloat(style.paddingLeft)) > 1 ||
          Math.abs(box.right - facts.right - parseFloat(style.paddingRight)) > 1
        )
      })
      .map((row) => row.getAttribute("data-workspace-name")),
  )
  expect(indented).toEqual([])
}

/** Each state menu can be used alongside the second filter on a small phone. */
export async function expectInventoryFilters(
  rows: Locator,
  all: string,
  other: string,
  label: string,
  count: number,
) {
  const page = rows.page()
  const strip = page.getByRole("group", { name: "Filters", exact: true })
  const filters = strip.getByRole("button", { name: /^Filters/ })
  const second = strip.getByRole("button", { name: other, exact: true })
  const option = (name: string) => page.getByRole("menuitemradio", { name: new RegExp("^" + name) })
  const total = await rows.count()
  await expectPressBox(rows.first().locator("[data-workspace-primary]"))
  await expectPressBox(rows.first().getByRole("button", { name: /^More actions for / }))
  await expectPressBox(filters)
  await expectPressBox(second)
  await filters.tap()
  await expect(option(all)).toHaveAttribute("aria-checked", "true")
  await expect(option(label)).toContainText(String(count))
  await option(label).tap()
  await expect(rows).toHaveCount(count)
  await expect(filters).toContainText(label)
  await expect(second).toBeInViewport({ ratio: 1 })
  expect(await strip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await filters.tap()
  await expect(option(label)).toHaveAttribute("aria-checked", "true")
  // Re-selecting an active radio leaves it selected. All clears it.
  await option(label).tap()
  await expect(filters).toContainText(label)
  await filters.tap()
  await expect(option(label)).toHaveAttribute("aria-checked", "true")
  await option(all).tap()
  await expect(rows).toHaveCount(total)
  await expect(filters).toHaveText("Filters")
}
