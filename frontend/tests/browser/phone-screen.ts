import { expect, type Locator } from "@playwright/test"
import { expectPressBox } from "./press-box"

/** One leading arrow. It closes an inspector or goes back inside a task. */
export async function expectPhoneBack(
  screen: Locator,
  name: "Close" | "Back" | "Back to editing" = "Back",
) {
  const back = screen.getByRole("button", {
    name: name === "Close" ? /^Close$/ : /^Back(?: to editing)?$/,
  })
  await expect(back).toHaveCount(1)
  await expect(back).toHaveAccessibleName(name)
  await expect(back).toHaveAttribute("data-screen-close", "")
  await expect(screen.locator("[data-screen-close]")).toHaveCount(1)
  await expectPressBox(back)
  return back
}

/** A screen follows the visible viewport, including the area behind a cutout.
 * Check its actual box after the entry transition and its usable content width. */
export async function expectPhoneScreen(
  screen: Locator,
  kind: "task" | "search" | "navigation" | "destinations",
  width: number,
  height: number,
  y = 0,
) {
  await expect(screen).toHaveAttribute("data-phone-screen", kind)
  await expect.poll(() => screen.boundingBox()).toEqual({ x: 0, y, width, height })
  await expect
    .poll(() => screen.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1)
}
