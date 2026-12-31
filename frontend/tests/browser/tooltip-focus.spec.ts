import { expect, test } from "@playwright/test"
import { mockProject } from "./deploy-fixture"
import { mockProxy } from "./proxy-fixtures"

const pauseExplanationExit =
  '[data-slot="explain-content"][data-state="closed"] { animation-play-state: paused }'

test("hovering another mark leaves the pinned explanation open", async ({ page }) => {
  await mockProject(page)
  await page.goto("/deploy/7/settings/runtime")
  const marks = page.locator('button[data-slot="explain"]:visible')
  const first = marks.first()
  const last = marks.last()
  await expect(first).toBeVisible()
  expect(await marks.count()).toBeGreaterThan(1)
  await last.press("Enter")
  const dialog = page.locator('[data-slot="explain-content"][role="dialog"]')
  await expect(dialog).toBeVisible()
  await first.hover()
  // Wait through the hover delay to prove the earlier press stays pinned.
  await page.waitForTimeout(250)
  await expect(last).toHaveAttribute("aria-expanded", "true")
  await expect(dialog).toBeVisible()
  await page.mouse.move(1, 1)
  await page.keyboard.press("Escape")
  await expect(last).toBeFocused()
  await first.hover()
  await expect(page.getByRole("tooltip")).toBeVisible()
})

test("focus returning after Escape leaves the next explanation under the pointer open", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/7/settings/runtime")
  const marks = page.locator('button[data-slot="explain"]:visible')
  const first = marks.first()
  const pinned = marks.nth(1)
  await expect(first).toBeInViewport()
  await expect(pinned).toBeInViewport()

  // Hold the exit until the next hover has opened, even on a slow worker.
  await page.addStyleTag({ content: pauseExplanationExit })
  await pinned.click()
  const dialog = page.locator('[data-slot="explain-content"][role="dialog"]')
  await dialog.press("Escape")
  await expect(dialog).toHaveAttribute("data-state", "closed")
  await first.hover()
  const tip = page.getByRole("tooltip")
  await expect(tip).toBeVisible()
  await dialog.evaluate((node) => node.getAnimations().forEach((animation) => animation.finish()))
  await expect(pinned).toBeFocused()
  await expect(tip).toBeVisible()
  await expect(first).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("Escape")
  await expect(tip).toBeHidden()
})

test.describe("touch help", () => {
  test.use({ hasTouch: true })

  for (const pin of ["tap", "Enter"]) {
    test(`a long explanation scrolls by keyboard after ${pin}`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 560 })
      await mockProxy(page, { included: true })
      await page.goto("/proxy/ports")
      await page.addStyleTag({ content: "html { font-size: 200% !important }" })
      const mark = page.getByRole("button", { name: "Search syntax" })
      await mark.evaluate((button) => button.scrollIntoView({ block: "center" }))
      if (pin === "tap") {
        await mark.tap()
      } else {
        await mark.focus()
        await expect(page.getByRole("tooltip")).toBeVisible()
        await mark.press("Enter")
      }

      const dialog = page.getByRole("dialog", { name: "Search syntax" })
      await expect(dialog).toBeInViewport({ ratio: 1 })
      await expect(dialog.locator(":focus")).toHaveCount(1)
      const last = dialog.getByText("pid:812", { exact: true })
      await expect(last).not.toBeInViewport()
      await page.keyboard.press("End")
      await expect(last).toBeInViewport({ ratio: 1 })
      await page.keyboard.press("Escape")
      await expect(mark).toBeFocused()
      await expect(mark).toHaveAttribute("aria-expanded", "false")
    })
  }

  test("Escape returns to the pinned explanation without reopening it", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/settings/runtime")
    const mark = page.locator('button[data-slot="explain"]').first()
    await mark.tap()
    const dialog = page.locator('[data-slot="explain-content"][role="dialog"]')
    await expect(dialog).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(mark).toBeFocused()
    await expect(mark).toHaveAttribute("aria-expanded", "false")
    await expect(page.getByRole("tooltip")).toHaveCount(0)
    await page.keyboard.press("Tab")
    await page.keyboard.press("Shift+Tab")
    await expect(mark).toBeFocused()
    await expect(page.getByRole("tooltip")).toBeVisible()
  })
})

/**
 * A tooltip opened by the keyboard stays open while the page scrolls to it.
 *
 * Tabbing to an info mark below the fold focuses it, which opens its tooltip,
 * and scrolls the page to it. Radix closes a tooltip when anything around its
 * trigger scrolls, so that scroll closed the tooltip a frame after it opened
 * and a keyboard reader never read it (`components/ui/tooltip.tsx`).
 */
test("tabbing to an info mark below the fold shows its tooltip, and it stays", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 })
  await mockProject(page)
  await page.goto("/deploy/7/settings/runtime")
  await expect(page.locator("[data-slot=setting]").first()).toBeVisible()

  // The first info mark the window does not show, and the control before it
  // in the tab order, which takes the focus without the page moving.
  const before = await page.evaluate(() => {
    const tabbable = [
      ...document.querySelectorAll<HTMLElement>(
        "a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])",
      ),
    ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
    const index = tabbable.findIndex(
      (el) =>
        el.dataset.slot === "explain" &&
        el.querySelector("svg") !== null &&
        el.getBoundingClientRect().top > window.innerHeight + 40,
    )
    if (index < 1) return null
    tabbable[index - 1].focus({ preventScroll: true })
    const mark = tabbable[index]
    mark.dataset.underTest = "true"
    return { top: mark.getBoundingClientRect().top, height: window.innerHeight }
  })
  expect(before, "an info mark below the fold").not.toBeNull()

  await page.keyboard.press("Tab")
  const mark = page.locator("[data-under-test=true]")
  await expect(mark).toBeFocused()
  // The page did scroll to it: this is the scroll that used to close it.
  await expect
    .poll(() => mark.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(before!.height)
  const tooltip = page.getByRole("tooltip")
  await expect(tooltip).toBeVisible()
  // And it is still there once the scroll has long settled.
  // Fixed wait for a non-event: the tooltip stays once the scroll has settled.
  await page.waitForTimeout(600)
  await expect(tooltip).toBeVisible()
  await expect(mark).toHaveAttribute("data-state", /open/)

  // What closes a tooltip still does: Escape, and the focus moving on.
  await page.keyboard.press("Escape")
  await expect(tooltip).toHaveCount(0)
  await page.keyboard.press("Shift+Tab")
  await page.keyboard.press("Tab")
  await expect(tooltip).toBeVisible()
  await page.keyboard.press("Tab")
  await expect(mark).not.toBeFocused()
  await expect(mark).toHaveAttribute("data-state", "closed")
})

test("Tab pressed as an explanation leaves still loops inside the dialog", async ({ page }) => {
  await mockProject(page)
  await page.goto("/deploy/7/settings/domains")
  await page.getByRole("button", { name: "Add domain", exact: true }).press("Enter")
  const task = page.getByRole("dialog", { name: "Add domain", exact: true })
  const mark = task.getByRole("button", { name: "What this setting does" }).first()
  await expect(task.locator(':scope > [tabindex="-1"]')).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(mark).toBeFocused()
  await expect(page.getByRole("tooltip")).toBeVisible()

  // The dialog's own loop resumes in a timeout after the tip has gone. An
  // observer's callback runs before any timeout, so this Tab always lands
  // where a fast typist's only sometimes does.
  const watch = await page.evaluateHandle(() => ({
    tab: new Promise<{ from: string | null; kept: boolean }>((resolve) => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-slot="explain-content"]')) return
        observer.disconnect()
        const from = document.activeElement
        const press = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
        from?.dispatchEvent(press)
        resolve({ from: from?.textContent ?? null, kept: press.defaultPrevented })
      })
      observer.observe(document.body, { childList: true, subtree: true })
    }),
  }))
  await page.keyboard.press("Shift+Tab")
  expect(await watch.evaluate(({ tab }) => tab)).toEqual({ from: "Close", kept: true })
  await expect(mark).toBeFocused()
})

for (const width of [390, 1440]) {
  test.describe(`field help at ${width}`, () => {
    test.use({ hasTouch: width === 390, viewport: { width, height: 844 } })

    test("a first explanation keeps Tab inside the open task", async ({ page }) => {
      await mockProject(page)
      for (const [path, action, title] of [
        ["domains", "Add domain", "Add domain"],
        ["variables", "Import .env", "Import a .env"],
      ]) {
        await page.goto(`/deploy/7/settings/${path}`)
        // A tooltip left behind on blur would swallow Escape until its fade finished.
        await page.addStyleTag({ content: pauseExplanationExit })
        const opener = page.getByRole("button", { name: action, exact: true })
        await opener.focus()
        await opener.press("Enter")
        const task = page.getByRole("dialog", { name: title, exact: true })
        await expect(task.locator(':scope > [tabindex="-1"]')).toBeFocused()
        const mark = task.getByRole("button", { name: "What this setting does" }).first()
        await page.keyboard.press("Tab")
        await expect(mark).toBeFocused()
        await expect(page.getByRole("tooltip")).toBeVisible()
        await page.keyboard.press("Shift+Tab")
        await expect(task.getByRole("button", { name: "Close", exact: true })).toBeFocused()
        await page.keyboard.press("Tab")
        await expect(mark).toBeFocused()
        await page.keyboard.press("Tab")
        await expect(
          path === "domains"
            ? task.getByRole("textbox", { name: "Hostname" })
            : task.getByRole("button", { name: "Choose a file" }),
        ).toBeFocused()
        await expect(page.getByRole("tooltip")).toHaveCount(0)
        await page.keyboard.press("Escape")
        await expect(task).toHaveCount(0)
        await expect(opener).toBeFocused()
      }
    })
  })
}
