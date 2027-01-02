import { expect, type Page } from "@playwright/test"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"

/** A short embedded log still has one complete prompt and a single Export
 * beside its modes, even when the source picker takes a whole line. */
export async function expectLogTools(page: Page, live: boolean) {
  const modes = page.getByRole("navigation", { name: "Log mode", exact: true })
  const command = page.getByRole("button", { name: "Export", exact: true })
  const filter = page.getByRole("textbox", {
    name: live ? "Filter the stream" : "Search this log's history",
  })
  await expect(page.getByLabel("Log lines")).toBeVisible()
  await expect(command).toHaveCount(1)
  await command.scrollIntoViewIfNeeded()
  await risen(page)
  await expectPressBox(command)
  const row = (await modes.boundingBox())!
  const button = (await command.boundingBox())!
  const middle = button.y + button.height / 2
  expect(middle).toBeGreaterThanOrEqual(row.y)
  expect(middle).toBeLessThanOrEqual(row.y + row.height)
  await expect(filter).toHaveAttribute("placeholder", live ? "Filter entries" : "Search logs")
  await expect
    .poll(() =>
      filter.evaluate((input: HTMLInputElement) => {
        const style = getComputedStyle(input)
        const usable =
          input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        const ctx = document.createElement("canvas").getContext("2d")!
        ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        return ctx.measureText(input.placeholder).width - usable
      }),
    )
    .toBeLessThanOrEqual(0)
  await command.tap()
  const dialog = page.getByRole("dialog", { name: /^Export / })
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(command).toBeFocused()
  await modes.getByRole("button", { name: "Insights" }).tap()
  await expect(page.getByRole("textbox", { name: "Search this log's history" })).toHaveAttribute(
    "placeholder",
    "Search logs",
  )
  await expect(command).toHaveCount(1)
  await modes.getByRole("button", { name: "History" }).tap()
  await expect(page.getByLabel("Log lines")).toBeVisible()
}
