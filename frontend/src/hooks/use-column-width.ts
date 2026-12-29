"use client"

import { useCallback, useRef, useState, useSyncExternalStore } from "react"

// An enlarged font need not resize the window or the column. One measured
// rem follows browser preferences and style sheets as well as inline changes.
const listeners = new Set<() => void>()
let rem: number | undefined
let stop: (() => void) | undefined

function observeRem(listener: () => void) {
  listeners.add(listener)
  if (!stop) {
    const ruler = document.createElement("span")
    ruler.setAttribute("aria-hidden", "true")
    ruler.style.cssText =
      "position:fixed;inset:0 auto auto 0;width:1rem;height:0;visibility:hidden;pointer-events:none"
    document.body.append(ruler)
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      if (width <= 0 || width === rem) return
      rem = width
      // Firefox can keep the old container queries when only the root text
      // size changes. Give the body and its portals the same measured rem.
      document.body.style.setProperty("--measured-rem", `${width}px`)
      for (const read of listeners) read()
    })
    observer.observe(ruler)
    stop = () => {
      observer.disconnect()
      ruler.remove()
      document.body.style.removeProperty("--measured-rem")
      rem = undefined
    }
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      stop?.()
      stop = undefined
    }
  }
}

const idle = () => () => {}
const normal = () => 16
const current = () =>
  rem ?? (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)

function useRem(enabled = true) {
  return useSyncExternalStore(enabled ? observeRem : idle, enabled ? current : normal, normal)
}

// A workspace can arrive after a loading or permission screen. Measure on
// attachment so a saved width cannot push the main pane out of its first frame.
function useMeasuredColumn<T extends HTMLElement>() {
  const element = useRef<T | null>(null)
  const [width, setWidth] = useState(0)
  const rowRef = useCallback((node: T | null) => {
    if (!node) return
    element.current = node
    setWidth(node.clientWidth)
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(node)
    return () => {
      observer.disconnect()
      element.current = null
    }
  }, [])
  return { rowRef, width, element }
}

/** Choose a row by its own column (§12), in rem when the readings grow with the text. */
export function useColumnWidth<T extends HTMLElement = HTMLDivElement>(unit: "px" | "rem" = "px") {
  const { rowRef, width, element } = useMeasuredColumn<T>()
  const size = useRem(unit === "rem")
  return [rowRef, unit === "rem" ? width / size : width, element] as const
}

/** Keep saved pane widths in pixels, scaling the minimum room their controls need. */
export function useColumnRoom<T extends HTMLElement = HTMLDivElement>() {
  const column = useMeasuredColumn<T>()
  const rem = useRem()
  return { ...column, rem, scale: Math.max(1, rem / 16) }
}

/** For a virtual grid or log with its own viewport observer. */
export function useTextScale() {
  return Math.max(1, useRem() / 16)
}
