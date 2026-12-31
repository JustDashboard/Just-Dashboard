/**
 * Watching a thing at the foot of the screen for a change in how far up it
 * reaches, for the bottom stack (`components/dock.tsx`). Here rather than
 * beside the stack so the rule has a unit test without being one more
 * export of a shared component.
 */

/**
 * Calls `measure` whenever what an occupant reaches can change: its size, the
 * window's, and for a bar its own `style`. A bar is lifted by setting its
 * `bottom`, which changes its reach without changing its size, so a size
 * watch alone kept the reach it had before the lift and the stack's top fell
 * short by the bar under it. With reduced motion every change of a style is a
 * transition of a hundredth of a millisecond (`globals.css`), which the style
 * watch hears at its start, so a bar is measured again at its end. Returns the
 * way to stop watching.
 */
export function watchOccupant(
  element: HTMLElement,
  layer: "bar" | "dock",
  measure: () => void,
  nested = false,
) {
  const sized = new ResizeObserver(measure)
  // Rotating can change just the safe-area padding, leaving the content box unchanged.
  sized.observe(element, { box: "border-box" })
  const styled = layer === "bar" ? new MutationObserver(measure) : null
  styled?.observe(element, { attributes: true, attributeFilter: ["style"] })
  if (styled) element.addEventListener("transitionend", measure)
  window.addEventListener("resize", measure)
  // A keyboard can move the whole pane without resizing its embedded bar.
  const viewport = nested ? window.visualViewport : null
  viewport?.addEventListener("resize", measure)
  viewport?.addEventListener("scroll", measure)
  return () => {
    sized.disconnect()
    styled?.disconnect()
    if (styled) element.removeEventListener("transitionend", measure)
    window.removeEventListener("resize", measure)
    viewport?.removeEventListener("resize", measure)
    viewport?.removeEventListener("scroll", measure)
  }
}
