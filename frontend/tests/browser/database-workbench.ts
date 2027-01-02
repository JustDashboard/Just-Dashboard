import { expect, type Page } from "@playwright/test"
import { expectPressBoxes } from "./press-box"

/**
 * The chrome the four workbenches of a database share (Data, Query, Schema,
 * Diagram): one head in the frame, with one menu, and on a phone one pane
 * with a bar at the foot.
 */

/** The frame's head: which database, the page's verbs, the one menu. */
export const head = (page: Page) => page.locator("[data-slot=database-strip][data-head=workbench]")

/** A rotated phone keeps each command beside the database, even when only its icon fits. */
export async function expectCompactHead(page: Page, labels: string[]) {
  const strip = head(page)
  const commands = strip.locator("[data-slot=workbench-verbs]")
  const links = commands.getByRole("link")
  const buttons = commands.getByRole("button")
  const actions = links.or(buttons)
  await expect(actions).toHaveCount(labels.length)
  for (const [i, label] of labels.entries())
    await expect(actions.nth(i)).toHaveAccessibleName(label)
  await expectPressBoxes(actions)
  const identity = strip.getByRole("button", { name: /^Database: / })
  const box = (await identity.boundingBox())!
  const row = (await commands.boundingBox())!
  expect(row.y).toBeLessThan(box.y + box.height)
  expect(row.x).toBeGreaterThanOrEqual(box.x + box.width)
}

/**
 * Presses a verb of the head's menu: the icon-only controls live there as
 * words. `opens: "dialog"` names a verb that opens a dialog, which keeps the
 * focus the menu would hand back.
 */
export async function headMenu(
  page: Page,
  name: string | RegExp,
  { opens }: { opens?: "dialog" } = {},
) {
  const trigger = head(page).getByRole("button", { name: /^Actions for / })
  await trigger.click()
  await page.getByRole("menuitem", { name }).click()
  // The menu hands focus back to its trigger in a timer Radix starts once the
  // menu has unmounted, so no menu on screen is not yet the end of it: on a
  // loaded runner the focus came back after the next press had opened a
  // popover, and the popover closed on losing it. The next press waits for
  // focus to be where the verb leaves it: on the trigger, or in the dialog it
  // opened, whose trap takes focus back from the trigger.
  await expect(page.getByRole("menu")).toHaveCount(0)
  if (opens === "dialog") {
    await expect(
      page.locator("[role=dialog]:focus-within, [role=alertdialog]:focus-within"),
    ).toHaveCount(1)
  } else {
    await expect(trigger).toBeFocused()
  }
}

/** The bar at the foot of the frame on a phone. */
export const paneBar = (page: Page) => page.locator("[data-slot=pane-bar]")

/** Shows one of the frame's panes on a phone. */
export async function showPane(page: Page, name: string) {
  await paneBar(page).getByRole("button", { name, exact: true }).click()
}

/** A full-width side pane leaves drafts mounted but unavailable to the keyboard. */
export async function expectOnlyPane(page: Page) {
  const columns = page.locator("[data-slot=workbench-columns]")
  const pane = columns.locator("[data-slot=workbench-side][data-over]")
  await expect(pane).toBeVisible()
  const hidden = await pane.evaluate((pane) => {
    const controls = pane.parentElement!.querySelectorAll<HTMLElement>(
      'button:enabled,a[href],input:enabled,textarea:enabled,[tabindex="0"]',
    )
    const covered = Array.from(controls).filter(
      (el) => !pane.contains(el) && el.tabIndex >= 0 && el.getClientRects().length,
    )
    return covered.map((el) => {
      el.focus({ preventScroll: true })
      return el.closest("[inert]") !== null && document.activeElement !== el
    })
  })
  expect(hidden.length).toBeGreaterThan(0)
  expect(hidden.every(Boolean)).toBe(true)
  const focused = pane
    .locator("button:enabled,input:enabled,a[href]")
    .filter({ visible: true })
    .first()
  await focused.focus()
  await expect(focused).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  expect(
    await pane.evaluate(
      (pane) =>
        !pane.parentElement!.contains(document.activeElement) ||
        pane.contains(document.activeElement),
    ),
  ).toBe(true)
}
