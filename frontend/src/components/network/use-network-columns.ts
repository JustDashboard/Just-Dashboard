"use client"

import { useCallback, useState } from "react"
import { BREAKPOINTS, type Breakpoint } from "@/lib/breakpoints"

/**
 * Lists that move facts between columns and a second line render each fact
 * once. Their fixed readings are measured in rem, so a wider viewport alone
 * cannot tell us whether there is room for the name beside them.
 */
export function useNetworkColumns(minimum: Breakpoint) {
  const [wide, setWide] = useState(false)
  const ref = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      const measure = () => {
        const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
        setWide(node.clientWidth >= (BREAKPOINTS[minimum] / 16) * rem)
      }
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(node)
      return () => observer.disconnect()
    },
    [minimum],
  )
  return { ref, wide }
}
