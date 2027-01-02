import type { Page } from "@playwright/test"

/**
 * The boxes in a page that run along the window's edge.
 *
 * A page held to the window (the maps, the terminal, Files, a database's Data)
 * is one surface: its ground runs to the window's edges and its panes part with
 * hairlines. A box a few pixels in from the edge is a frame in a frame, and
 * nothing else says so, because the page still renders.
 *
 * A box is a border on three sides or four, or a rounded ground of its own. It
 * runs along the window when it is tall and its left or right side lies within
 * `GUTTER` of the page's, or, with a border, when it is wide and its foot lies
 * within `GUTTER` of the end of the page's content. A reading page's groups
 * stand on its 32px gutter and pass. Distances are taken in the scrolled
 * content, so a long table whose foot happens to cross the window's edge is not
 * counted, and what floats (`position: fixed`: a dock, a save bar) is left
 * alone.
 */
export const GUTTER = 20

export type BoxAlongTheWindow = {
  /** The element: its tag, its `data-slot` and the head of its classes. */
  box: string
  /** Which of the page's edges it runs along, and how far in. */
  along: string[]
}

export function boxesAlongTheWindow(page: Page): Promise<BoxAlongTheWindow[]> {
  return page.evaluate((gutter) => {
    const main = document.querySelector<HTMLElement>("[data-workspace-shell-scroll]")
    if (!main) return []
    const edge = main.getBoundingClientRect()
    const left = edge.left + main.clientLeft
    const right = left + main.clientWidth
    const top = edge.top + main.clientTop
    const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!
    const painted = (colour: string) => {
      pen.clearRect(0, 0, 1, 1)
      pen.fillStyle = colour
      pen.fillRect(0, 0, 1, 1)
      return pen.getImageData(0, 0, 1, 1).data[3] > 0
    }
    const drawn = (style: CSSStyleDeclaration, side: string) =>
      parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0 &&
      style.getPropertyValue(`border-${side}-style`) !== "none" &&
      painted(style.getPropertyValue(`border-${side}-color`))
    const near = (side: string, gap: number) =>
      gap >= 0 && gap < gutter && `${side} ${Math.round(gap)}px`
    const found: { box: string; along: string[] }[] = []
    for (const el of main.querySelectorAll<HTMLElement>("*")) {
      const box = el.getBoundingClientRect()
      const tall = box.height >= main.clientHeight * 0.4
      const wide = box.width >= main.clientWidth * 0.4
      if (!tall && !wide) continue
      const style = getComputedStyle(el)
      if (style.visibility !== "visible" || style.position === "fixed") continue
      const bordered =
        ["top", "right", "bottom", "left"].filter((side) => drawn(style, side)).length >= 3
      const rounded = parseFloat(style.borderTopLeftRadius) > 0 && painted(style.backgroundColor)
      if (!bordered && !rounded) continue
      const foot = main.scrollHeight - (box.bottom - top + main.scrollTop)
      const along = [
        tall && near("left", box.left - left),
        tall && near("right", right - box.right),
        bordered && wide && near("foot", foot),
      ].filter((edge): edge is string => Boolean(edge))
      if (along.length === 0) continue
      const slot = el.dataset.slot ? `[data-slot=${el.dataset.slot}]` : ""
      const classes = (el.getAttribute("class") ?? "").slice(0, 120)
      found.push({ box: `${el.tagName.toLowerCase()}${slot} ${classes}`, along })
    }
    return found
  }, GUTTER)
}
