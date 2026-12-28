"use client"

import { useCallback, useState } from "react"

/**
 * Render one set of rows. Even at a desktop viewport the fixed columns can
 * take the whole pane when the reader enlarges the text. Measure in the same
 * units as those columns, including after a change to the page's font size.
 */
export function useComparisonTable(minRem: number) {
  const [fits, setFits] = useState(false)
  const measure = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      const read = () => {
        const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
        setFits(node.clientWidth >= minRem * rem)
      }
      read()
      const observer = new ResizeObserver(read)
      observer.observe(node)
      return () => observer.disconnect()
    },
    [minRem],
  )
  return [measure, fits] as const
}
