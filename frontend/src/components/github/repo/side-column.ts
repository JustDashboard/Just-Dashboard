"use client"

import { useCallback, useState } from "react"
import { listSideMost, listSideWidth } from "@/components/github/repo/model"
import { usePanelSize } from "@/lib/panel-size"

/** A side column's kept width (`base`) and the least and most it may be dragged to. */
export type SideBounds = { base: number; min: number; max: number }

/**
 * A workbench's side column (the Commits' branches, the Actions' workflows,
 * the pull requests' or issues' list) beside the pane read: the width kept
 * for it, drawn inside what the row the two share allows (`listSideWidth`),
 * so a width dragged wide on a wide screen gives way on a narrow desk with
 * the sidebar open, and the pane read keeps `readMin`. At 1024 a kept 480
 * left the history 286px. The row is measured as it is laid out, before it
 * is painted, and again as it resizes; a wider window gives the kept width
 * back.
 */
export function useSideColumn(key: string, bounds: SideBounds, readMin: number) {
  const [width, setWidth, resetWidth] = usePanelSize(key, bounds.base)
  const [row, setRow] = useState(0)
  // A callback ref, not an effect: the Actions workbench draws its row only
  // once it has workflows, and a row drawn later is measured when it lands.
  const rowRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    setRow(el.clientWidth)
    const observer = new ResizeObserver(() => setRow(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const most = listSideMost(row, bounds, readMin)
  return {
    rowRef,
    /** Match the tool breakpoint in phone-panes.tsx when choosing the first row. */
    split: row >= bounds.min + readMin,
    /** The width the column is drawn at. */
    side: listSideWidth(width, row, bounds, readMin),
    /** The most its handle may take it to here. */
    most,
    /** The handle's move, kept inside `most`. */
    resize: (px: number, commit?: boolean) =>
      setWidth(Math.min(Math.max(px, bounds.min), most), commit),
    resetWidth,
  }
}
