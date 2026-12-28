"use client"

import { useCallback, useRef, useState } from "react"
import { openerOf } from "@/hooks/use-focus-return"
import type { GitPreview } from "@/components/git/preview-panel"

type Entry = { id: number; preview: GitPreview; returnTo?: HTMLElement | null }

/**
 * Keep the active editor, graph or comparison mounted when inspecting a line
 * or revision inside it. Following commit parents replaces just the commit,
 * so a long walk through history never mounts the whole history.
 */
export function usePreview(activePull?: number) {
  const [entries, setEntries] = useState<Entry[]>(() =>
    activePull ? [{ id: 0, preview: { kind: "pull", number: activePull } }] : [],
  )
  const next = useRef(0)
  const current = entries.at(-1)
  const open = useCallback((preview: GitPreview | null) => {
    setEntries(
      preview ? [{ id: ++next.current, preview, returnTo: openerOf(document.activeElement) }] : [],
    )
  }, [])
  const inspect = useCallback((preview: GitPreview) => {
    const entry = { id: ++next.current, preview, returnTo: openerOf(document.activeElement) }
    setEntries((stack) => {
      const previous = stack.at(-1)
      if (previous?.preview.kind === preview.kind) {
        return [...stack.slice(0, -1), { ...entry, returnTo: previous.returnTo }]
      }
      return [...stack, entry]
    })
  }, [])
  const back = () => {
    if (!current) return false
    setEntries(entries.slice(0, -1))
    requestAnimationFrame(() => {
      if (current.returnTo?.isConnected) current.returnTo.focus({ preventScroll: true })
    })
    return true
  }
  return { entries, preview: current?.preview ?? null, open, inspect, back }
}
