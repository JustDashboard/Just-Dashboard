import type { Page } from "@playwright/test"

/**
 * Elements whose words are faded with opacity at rest, but for a control that cannot be used.
 * The lint `word-fade` reads a fade off the file it is written in; this reads it off the page,
 * where a fade and its words come from two files.
 */
export const fadedText = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const opacity = Number(getComputedStyle(el).opacity)
      if (!(opacity > 0 && opacity < 1) || el.getClientRects().length === 0) continue
      if (!(el.innerText ?? "").trim()) continue
      if (el.closest(":disabled, [aria-disabled=true], [data-disabled]")) continue
      // A block on its way in (`animate-rise`) is mid-fade, which is motion, not an ink.
      if (el.getAnimations().some((pass) => pass.playState === "running")) continue
      out.push(`${opacity} ${el.outerHTML.slice(0, 140)}`)
    }
    return out
  })
