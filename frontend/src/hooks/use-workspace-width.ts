"use client"

import { useCallback, useRef, useState } from "react"

/**
 * A workspace can mount after a loading or permission screen. Start measuring
 * when the row itself arrives, before a width saved on a different monitor
 * can push the working pane out of the first frame.
 */
export function useWorkspaceWidth() {
  const element = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  const rowRef = useCallback((node: HTMLDivElement | null) => {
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
  return [rowRef, width, element] as const
}
