import { breakpointQuery } from "@/lib/breakpoints"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"

/**
 * Brings one of a flow screen's two columns into view where they are stacked.
 * Side by side, a pick can still hand the keyboard to the form without
 * scrolling the catalogue.
 */
export function reveal(id: string, focusOnDesktop = false) {
  const wide = window.matchMedia(breakpointQuery("xl")).matches
  if (wide && !focusOnDesktop) return
  requestAnimationFrame(() => {
    const panel = document.getElementById(id)
    panel?.focus({ preventScroll: true })
    if (!wide) scrollIntoViewRespectingMotion(panel)
  })
}
