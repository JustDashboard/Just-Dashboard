"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useReactFlow, type Node, type Viewport } from "@xyflow/react"
import { motionMs } from "@/lib/motion"
import { useCanvasPinch } from "@/components/canvas-move"
import { diagramArrival, FIT_PADDING, locate } from "./viewport"
import type { DbGraphEdge } from "./types"

export const ZOOM = { min: 0.08, max: 2.5 }
const DURATION = 300

/** A resize moves the centre of the view with its frame, keeping the reader's scale. */
export function useDiagramCamera(
  relations: DbGraphEdge[],
  selected: string | null,
  saved: Viewport | undefined,
) {
  const flow = useReactFlow()
  const canvas = useRef<HTMLDivElement>(null)
  const restored = useRef(false)
  const [entry, setEntry] = useState<string | null>(null)
  useCanvasPinch(canvas, ZOOM)

  const arrive = (nodes: Node[]) => {
    const frame = canvas.current?.getBoundingClientRect()
    if (!frame) return
    const start = diagramArrival(frame, nodes, relations, selected)
    if (!start) return
    setEntry(start.entry)
    const first = !restored.current
    restored.current = true
    void flow.setViewport(first && saved ? saved : start.viewport, {
      duration: first ? 0 : motionMs(DURATION),
    })
  }

  useEffect(() => {
    const el = canvas.current
    if (!el) return
    let width = el.clientWidth
    let height = el.clientHeight
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return
      const dx = (el.clientWidth - width) / 2
      const dy = (el.clientHeight - height) / 2
      width = el.clientWidth
      height = el.clientHeight
      if (!restored.current || (!dx && !dy)) return
      const view = flow.getViewport()
      void flow.setViewport({ ...view, x: view.x + dx, y: view.y + dy })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [flow])

  const panTo = useCallback(
    (id: string) => {
      const frame = canvas.current?.getBoundingClientRect()
      const node = flow.getNode(id)
      if (!frame || !node) return
      setEntry(id)
      void flow.setViewport(locate(frame, [node], flow.getZoom()), { duration: motionMs(DURATION) })
    },
    [flow],
  )

  // Fit is the explicit request for the whole picture, including a tiny one.
  const fit = () => void flow.fitView({ padding: FIT_PADDING, duration: motionMs(DURATION) })
  return { canvas, restored, entry, arrive, panTo, fit }
}
