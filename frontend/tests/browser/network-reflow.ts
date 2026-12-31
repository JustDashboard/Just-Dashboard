import { expect, type Page } from "@playwright/test"

/** Reproduce a narrow content column on a desktop where media queries still match. */
export async function doubleNetworkText(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addStyleTag({ content: "html { font-size: 32px !important }" })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

/** A stretched card can remain visible with its actual keyboard target at zero width. */
export async function expectNetworkSubjects(page: Page, scope = "") {
  const subjects = page.locator(`${scope} [data-slot=choice-press]`.trim())
  await expect(subjects.first()).toBeVisible()
  await expect
    .poll(() =>
      subjects.evaluateAll((nodes) =>
        nodes.flatMap((node) => {
          const row = node.closest("[data-slot=choice-row], [data-slot=choice-card]")!
          const box = node.getBoundingClientRect()
          const bounds = row.getBoundingClientRect()
          return box.width < 96 ||
            box.left < bounds.left - 1 ||
            box.right > bounds.right + 1 ||
            row.scrollWidth > row.clientWidth + 1
            ? [node.getAttribute("aria-label")]
            : []
        }),
      ),
    )
    .toEqual([])
}
