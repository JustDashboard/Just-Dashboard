import type { Page } from "@playwright/test"

/**
 * Every coloured pill on the page: a status or a kind drawn as a filled,
 * coloured, fully rounded badge beside a name. A state is a dot or a glyph and
 * a word; a kind is a plain `Tag` (docs/internal/frontend/foundations/colour.md).
 *
 * A capsule is the shape of what a person presses, so an element that is a
 * control is left out, and so is one that holds controls: the track of a
 * segmented control has text inside it and is as round. A pill standing inside
 * a button or a linked row is still a pill. A neutral fill is not a colour. A
 * `mark` is a search's match inside a word, not a label beside one.
 *
 * Heights are layout heights, so a card on a canvas drawn at a quarter of its
 * size is not read as a small round label.
 */
export function colouredPills(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const control =
      "a, button, input, select, textarea, summary, [role=button], [role=tab], [role=radio], [role=switch], [role=option]"
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1
    const pen = canvas.getContext("2d", { willReadFrequently: true })!
    /** How far the fill is from grey, 0 to 255, whatever syntax it is written in. */
    const colour = (fill: string) => {
      pen.clearRect(0, 0, 1, 1)
      pen.fillStyle = "transparent"
      pen.fillStyle = fill
      pen.fillRect(0, 0, 1, 1)
      const [r, g, b, alpha] = pen.getImageData(0, 0, 1, 1).data
      return alpha < 8 ? 0 : Math.max(r, g, b) - Math.min(r, g, b)
    }
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const height = el.offsetHeight
      if (!height || height > 32 || !(el.textContent ?? "").trim()) continue
      const style = getComputedStyle(el)
      if (parseFloat(style.borderTopLeftRadius) < height / 2) continue
      // A person's face stays round. An editor paints its own marks.
      if (el.dataset.slot === "user-avatar" || el.closest(".monaco-editor, mark")) continue
      if (el.matches(control) || el.querySelector(control)) continue
      const fills = [
        style.backgroundColor,
        ...(style.backgroundImage.match(/[\w-]+\([^()]*\)/g) ?? []),
      ]
      if (fills.some((fill) => colour(fill) > 24)) bad.push(el.outerHTML.slice(0, 140))
    }
    return bad
  })
}
