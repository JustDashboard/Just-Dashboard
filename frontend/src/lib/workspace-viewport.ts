/** The shell has already cleared its header, any cutout and the home indicator. */
export function workspaceInsets(
  { top, bottom }: Pick<DOMRect, "top" | "bottom">,
  viewport: Pick<VisualViewport, "scale" | "offsetTop" | "height">,
) {
  const height = bottom - top
  // Pinch zoom pans across the existing content without resizing the editor or terminal.
  if (viewport.scale !== 1) return { above: 0, below: 0, height, zoomed: true }
  const above = Math.min(height, Math.max(0, viewport.offsetTop - top))
  const below = Math.min(height - above, Math.max(0, bottom - viewport.offsetTop - viewport.height))
  return { above, below, height: height - above - below, zoomed: false }
}

/**
 * A touch keyboard can pan only the visual viewport. Pad the workbench inside
 * its existing border box, so fitting it does not trigger another resize.
 */
export function watchWorkspaceViewport(
  frame: HTMLElement,
  onFit: (room: ReturnType<typeof workspaceInsets>) => void,
) {
  const viewport = window.visualViewport
  if (!viewport || !window.matchMedia("(pointer: coarse)").matches) return
  const fit = () => {
    const room = workspaceInsets(frame.getBoundingClientRect(), viewport)
    frame.style.paddingTop = room.above ? `${room.above}px` : ""
    frame.style.paddingBottom = room.below ? `${room.below}px` : ""
    onFit(room)
  }
  const resize = new ResizeObserver(fit)
  resize.observe(frame, { box: "border-box" })
  // An embedded shell also moves when its project header scrolls away.
  const page = frame.closest("[data-workspace-shell-scroll]")
  page?.addEventListener("scroll", fit)
  viewport.addEventListener("resize", fit)
  viewport.addEventListener("scroll", fit)
  fit()
  return () => {
    resize.disconnect()
    page?.removeEventListener("scroll", fit)
    viewport.removeEventListener("resize", fit)
    viewport.removeEventListener("scroll", fit)
  }
}
