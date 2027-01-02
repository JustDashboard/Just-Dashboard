"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The ground a switcher's choices stand on: a capsule, a step up from what is
 * under it. The corner is half of the tallest one-line track rather than all
 * of the height, so a track that has to break into two rows keeps it, where a
 * true capsule would cut into its first and last choice. A reader who asks
 * for more contrast gets the edge as well.
 */
const trackClasses =
  "relative rounded-[1.375rem] bg-track contrast-more:inset-ring contrast-more:inset-ring-faint"

type Box = { x: number; y: number; w: number; h: number }

const same = (a: Box | null, b: Box | null) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)

/**
 * The lighter fill of the chosen segment, tab or view: one element measured
 * onto the choice, which is what lets it slide to the next one. Draw what it
 * returns as the track's first child; the track is positioned and so is each
 * choice after it, so the choices are drawn over the face without a z-index.
 *
 * Until it has been measured, and wherever several choices can be on at once,
 * each chosen one draws its own fill, so a switcher never shows nothing chosen.
 * That fill steps aside for a sliding one: `[[data-slot$=-face]~&]:…:bg-transparent`
 * on the choice.
 *
 * The face takes the choice's padding box: a tab that keeps a clear border as
 * its press box keeps that border clear of the fill too. Reduced motion makes
 * the slide a jump (the root rule in `globals.css`).
 */
function useChosenFace(
  track: React.RefObject<HTMLElement | null>,
  /** What marks the chosen child: `[data-state=on]`. */
  chosen: string,
  {
    on = true,
    slot = "chosen-face",
    className,
    onMeasure,
  }: {
    on?: boolean
    slot?: `${string}-face`
    /** The choice's own corner, where it is not a capsule. */
    className?: string
    /** Hears every measure, to keep the choice in view. Keep it stable. */
    onMeasure?: (choice: HTMLElement) => void
  } = {},
) {
  const [box, setBox] = React.useState<Box | null>(null)
  const [sliding, setSliding] = React.useState(false)

  React.useLayoutEffect(() => {
    const el = track.current
    if (!on || !el) return
    const measure = () => {
      const choice = el.querySelector<HTMLElement>(`:scope > ${chosen}`)
      const next = choice && {
        x: choice.offsetLeft + choice.clientLeft,
        y: choice.offsetTop + choice.clientTop,
        w: choice.clientWidth,
        h: choice.clientHeight,
      }
      setBox((last) => (same(last, next) ? last : next))
      if (choice) onMeasure?.(choice)
    }
    const resize = new ResizeObserver(measure)
    // A count that lands in one choice moves the ones after it without
    // changing the track, so each is watched, and again when they change.
    const watch = () => {
      resize.disconnect()
      resize.observe(el)
      // A track wider than its scroller keeps its size when the window turns.
      if (onMeasure && el.parentElement) resize.observe(el.parentElement)
      for (const child of el.children)
        if (!child.matches("[data-slot$=-face]")) resize.observe(child)
    }
    measure()
    watch()
    // Placed first without a transition, then allowed to slide.
    const frame = requestAnimationFrame(() => setSliding(true))
    const mutate = new MutationObserver((changes) => {
      if (changes.some((change) => change.type === "childList" && change.target === el)) watch()
      measure()
    })
    mutate.observe(el, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-state", "aria-pressed", "aria-current"],
    })
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      mutate.disconnect()
    }
  }, [track, chosen, on, onMeasure])

  if (!on || !box) return null
  return (
    <span
      aria-hidden
      data-slot={slot}
      className={cn(
        "pointer-events-none absolute top-0 left-0 rounded-full bg-chosen",
        // Forced colours repaint the chosen fill as the page: the system's
        // selection there, kept from the repaint.
        "forced-colors:bg-[Highlight] forced-colors:forced-color-adjust-none",
        sliding && "transition-[transform,width,height] duration-base ease-snappy",
        className,
      )}
      style={{ width: box.w, height: box.h, transform: `translate(${box.x}px, ${box.y}px)` }}
    />
  )
}

export { trackClasses, useChosenFace }
