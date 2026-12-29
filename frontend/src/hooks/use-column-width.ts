"use client"

import { useLayoutEffect, useRef, useState } from "react"

/**
 * The width of the column a list is drawn in — for a row that sets its
 * readings beside its name when there is room and under it when there is not.
 *
 * The window is the wrong thing to ask. A settings page's fields column is
 * what is left of the window once the navigation has taken its share, and
 * never more than 48rem, so at 768 a list that "is on a tablet" is 450 pixels wide
 * and a row that laid its readings out for the window lost its name to them.
 * The choice is still made once and drawn once (§12): a reading that exists
 * in a hidden copy is two answers to every query a test or a screen reader
 * makes. The column is measured before the first paint, so a list never lands
 * in the narrow shape and then flips while it is still rising into place.
 * Use rem for columns whose names, readings and actions grow with the text.
 */
export function useColumnWidth<T extends HTMLElement = HTMLDivElement>(unit: "px" | "rem" = "px") {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    // Text can grow without resizing the column. Watch a single rem too,
    // including font changes made by a style sheet rather than on <html>.
    const ruler = unit === "rem" ? document.createElement("span") : null
    if (ruler) {
      ruler.style.cssText =
        "position:fixed;inset:0 auto auto 0;width:1rem;height:0;visibility:hidden"
      document.body.append(ruler)
    }
    let pixels = node.getBoundingClientRect().width
    const measure = () => setWidth(pixels / (ruler?.getBoundingClientRect().width || 1))
    measure()
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === node) pixels = entry.contentRect.width
      }
      measure()
    })
    observer.observe(node)
    if (ruler) observer.observe(ruler)
    return () => {
      observer.disconnect()
      ruler?.remove()
    }
  }, [unit])
  return [ref, width] as const
}

/**
 * A workbench with pixel widths saved for the panes and rems in their contents
 * needs both measures. Enlarging the type can leave the frame the same size.
 * Keep the saved widths in pixels and scale only the space the work needs.
 */
export function useColumnRoom<T extends HTMLElement = HTMLDivElement>() {
  const [frame, width] = useColumnWidth<T>()
  const scale = useTextScale()
  return [frame, width, scale] as const
}

/** For a surface with its own viewport observer and pixel-based geometry. */
export function useTextScale() {
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const root = document.documentElement
    const read = () => setScale(Math.max(1, parseFloat(getComputedStyle(root).fontSize) / 16))
    read()
    const changes = new MutationObserver(read)
    changes.observe(root, { attributeFilter: ["class", "style"] })
    window.addEventListener("resize", read)
    return () => {
      changes.disconnect()
      window.removeEventListener("resize", read)
    }
  }, [])
  return scale
}
