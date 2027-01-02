"use client"

import { useCallback, useState } from "react"
import { useBreakpoint } from "@/lib/breakpoints"

/**
 * The fixed tracks are in rem. A viewport query alone still matches at
 * 200% page text, when those tracks can leave the name no space at all.
 * Measure the pane in the same units before paint, including when it first
 * appears after an empty or failed read.
 */
export function useTableRoom() {
  const [rem, setRem] = useState(0)
  const ref = useCallback((node: HTMLElement | null) => {
    if (!node) return
    const measure = () => {
      const font = parseFloat(getComputedStyle(document.documentElement).fontSize)
      setRem(node.clientWidth / font)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, rem] as const
}

/**
 * One decision for the rows, their placeholders and bulk selection. The
 * widest templates add tracks at 2xl. Leave at least 9rem for the name,
 * its mark and the gap, even with the selection column present.
 */
export function useInventoryLayout() {
  const [ref, rem] = useTableRoom()
  const desktop = useBreakpoint("xl")
  const extra = useBreakpoint("2xl")
  return { ref, wide: desktop && rem >= (extra ? 74 : 58), rem, maxPorts: rem >= 32 ? 2 : 1 }
}
