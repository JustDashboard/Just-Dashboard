import { expect, type Locator, type Page } from "@playwright/test"
import { PHONE_SCREEN } from "../../src/lib/breakpoints"

export type LiveGlass = {
  /** The element that blurs: its tag, its `data-slot` and the head of its classes. */
  surface: string
  /** The glass it stands in, which it may not. */
  inside?: string
}

/**
 * Every element on screen, in the whole page or in one element of it, that
 * blurs what is behind it by a `backdrop-filter` of its own or of its
 * `::before` or `::after`. Each one is composited again on every frame that
 * anything under it changes.
 */
export function liveGlass(scope: Page | Locator): Promise<LiveGlass[]> {
  const root = "goto" in scope ? scope.locator("body") : scope
  return root.evaluate((root) => {
    const all = [root as HTMLElement, ...root.querySelectorAll<HTMLElement>("*")]
    const live = all.filter((element) => {
      const blurs = [undefined, "::before", "::after"].some((part) => {
        const style = getComputedStyle(element, part)
        return style.backdropFilter !== "none" && (!part || style.content !== "none")
      })
      if (!blurs) return false
      const box = element.getBoundingClientRect()
      const onScreen =
        box.width > 0 &&
        box.height > 0 &&
        box.right > 0 &&
        box.bottom > 0 &&
        box.left < innerWidth &&
        box.top < innerHeight
      return (
        onScreen && element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
    })
    const name = (element: HTMLElement) =>
      `${element.tagName.toLowerCase()}${element.dataset.slot ? `[data-slot=${element.dataset.slot}]` : ""} ${(element.getAttribute("class") ?? "").slice(0, 80)}`
    return live.map((element) => {
      const holder = live.find((other) => other !== element && other.contains(element))
      return { surface: name(element), ...(holder && { inside: name(holder) }) }
    })
  })
}

/**
 * The budget (docs/internal/frontend/foundations/surfaces.md): one floating bar
 * at rest, and one menu or dialog over it. A phone's bar is two shapes, the
 * tabs and the search button beside them. No glass stands in glass.
 */
export async function expectGlassBudget(
  page: Page,
  where: string,
  { open = false }: { open?: boolean } = {},
) {
  const phone = await page.evaluate((query) => matchMedia(query).matches, PHONE_SCREEN)
  const limit = (phone ? 2 : 1) + (open ? 1 : 0)
  const live = await liveGlass(page)
  expect(
    live.filter((glass) => glass.inside),
    `glass in glass: ${where}`,
  ).toEqual([])
  expect(live.length > limit ? live : [], `more than ${limit} live: ${where}`).toEqual([])
  return live
}
