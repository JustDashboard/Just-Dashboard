"use client"

import { useSyncExternalStore } from "react"

/**
 * Where a portalled surface — a dialog, a menu, a popover, a tooltip — should
 * actually be mounted.
 *
 * Radix portals to `document.body`, which is correct everywhere except inside
 * the browser's real fullscreen: the fullscreen element is the only thing the
 * compositor paints, so a menu appended to `body` is rendered *behind* it and
 * is, from the operator's side, a button that does nothing. That is not a
 * terminal-page problem — it is every portal in the product, and it appears
 * the moment any page offers a fullscreen view — so the fix lives in the
 * primitives rather than at the call sites, and `container` is threaded
 * through each of them from here.
 *
 * Returns `null` when nothing is fullscreen, which is what Radix already
 * treats as "use the body".
 */
export function usePortalContainer(): HTMLElement | null {
  return useSyncExternalStore(subscribe, snapshot, () => null)
}

function subscribe(onChange: () => void) {
  // `fullscreenchange` fires on the element in the standard, but bubbles to
  // the document, so one listener covers whichever element was requested.
  document.addEventListener("fullscreenchange", onChange)
  document.addEventListener("webkitfullscreenchange", onChange)
  return () => {
    document.removeEventListener("fullscreenchange", onChange)
    document.removeEventListener("webkitfullscreenchange", onChange)
  }
}

function snapshot(): HTMLElement | null {
  const el = document.fullscreenElement
  return el instanceof HTMLElement ? el : null
}

type Edges = Record<"top" | "right" | "bottom" | "left", number>

const zero: Edges = { top: 0, right: 0, bottom: 0, left: 0 }
let insets = zero
const listeners = new Set<() => void>()

// Portals are positioned against the viewport, outside the body's safe
// padding. Read the device edges once for all menus, including a rotation
// with a menu open, instead of measuring on every row's render.
function readEdges() {
  const root = getComputedStyle(document.documentElement)
  const edge = (side: keyof Edges) => parseFloat(root.getPropertyValue(`--safe-${side}`)) || 0
  const top = edge("top")
  const bottom = edge("bottom")
  const left = edge("left")
  const right = edge("right")
  if (
    insets.top === top &&
    insets.bottom === bottom &&
    insets.left === left &&
    insets.right === right
  )
    return
  insets = top || right || bottom || left ? { top, right, bottom, left } : zero
  listeners.forEach((notify) => notify())
}

function subscribeEdges(notify: () => void) {
  if (!listeners.size) {
    readEdges()
    window.addEventListener("resize", readEdges)
    window.visualViewport?.addEventListener("resize", readEdges)
    document.addEventListener("fullscreenchange", readEdges)
  }
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
    if (listeners.size) return
    window.removeEventListener("resize", readEdges)
    window.visualViewport?.removeEventListener("resize", readEdges)
    document.removeEventListener("fullscreenchange", readEdges)
    insets = zero
  }
}

export function useCollisionPadding(gap: number | Partial<Edges> = 8) {
  const edges = useSyncExternalStore(
    subscribeEdges,
    () => insets,
    () => zero,
  )
  if (edges === zero) return gap
  const pad = (side: keyof Edges) =>
    edges[side] + (typeof gap === "number" ? gap : (gap[side] ?? 0))
  return { top: pad("top"), right: pad("right"), bottom: pad("bottom"), left: pad("left") }
}
