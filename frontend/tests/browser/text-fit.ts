import { expect, type Locator } from "@playwright/test"

/**
 * A label can be visible while its text runs under an ellipsis or onto a
 * hidden line. Measure the words against each ancestor that clips them.
 */
export async function expectTextFits(locator: Locator, { scroll = false } = {}) {
  // A reading in a long list must be reachable in its scroll region. Keep
  // placement checks strict for controls expected on screen on arrival.
  if (scroll) {
    await locator.scrollIntoViewIfNeeded()
    await expect(locator).toBeInViewport()
  }
  await expect(locator).toBeVisible()
  await expect
    .poll(
      () =>
        locator.evaluate((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const lines = [...range.getClientRects()]
          if (!lines.length) return "no text"
          for (let parent: Element | null = node; parent; parent = parent.parentElement) {
            const { overflowX, overflowY } = getComputedStyle(parent)
            const clipX = overflowX === "hidden" || overflowX === "clip"
            const clipY = overflowY === "hidden" || overflowY === "clip"
            if (!clipX && !clipY) continue
            const box = parent.getBoundingClientRect()
            for (const line of lines) {
              // Fonts can extend beyond line-height. The middle of every line
              // must still fall inside the visible area.
              const middle = (line.top + line.bottom) / 2
              if (
                (clipX && (line.left < box.left - 1 || line.right > box.right + 1)) ||
                (clipY && (middle < box.top - 1 || middle > box.bottom + 1))
              ) {
                return `${node.textContent} clipped by ${parent.getAttribute("data-slot") ?? parent.className}`
              }
            }
          }
          return null
        }),
      { message: `Text fits in ${locator}` },
    )
    .toBeNull()
}
