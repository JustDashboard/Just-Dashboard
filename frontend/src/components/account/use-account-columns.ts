"use client"

import { useCallback, useState } from "react"

/**
 * The name and its menu come first. Move the other readings below them when
 * the column no longer has room for their rem widths. The panel can arrive
 * after a permission check, and its height changes with text size even when
 * the window stays put.
 */
export function useAccountColumns(minRem: number) {
  const [wide, setWide] = useState(false)
  const measure = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      const read = () => {
        const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
        setWide(node.clientWidth >= minRem * rem)
      }
      read()
      const observer = new ResizeObserver(read)
      observer.observe(node)
      return () => observer.disconnect()
    },
    [minRem],
  )
  return [measure, wide] as const
}
