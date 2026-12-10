"use client"

import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import { cleanPath } from "./media"

/**
 * A folder the embedding page asked to show and the entry to choose in it —
 * the side column's press, as `?path=` and `?entry=` are the address's on Files.
 */
export type Reveal = { dir: string; entry: string }

/**
 * The editor's open file, with every way into it — a double-click, Edit, the
 * details pane, quick-open — passing the embedding page first, so a file it
 * opens itself (a stack's compose file, in its own view) is not opened twice.
 */
export function useEditing(handOff?: (path: string) => boolean) {
  const [editing, setEditingState] = useState<string | null>(null)
  const latest = useRef(handOff)
  useEffect(() => {
    latest.current = handOff
  })
  const setEditing = useCallback((next: string | null) => {
    if (next !== null && latest.current?.(next)) return
    setEditingState(next)
  }, [])
  return [editing, setEditing] as const
}

/**
 * The side column's way about the embedded manager: a folder opened, or a
 * file chosen in its folder as Files' own `?entry=` chooses one, and scrolled
 * into sight once that folder is listed — once per press. Returns the folder
 * to go to.
 */
export function useReveal({
  reveal,
  setReveal,
  listingElement,
  listed,
}: {
  reveal: Reveal | null
  setReveal: (next: Reveal | null) => void
  listingElement: RefObject<HTMLElement | null>
  listed: string | undefined
}) {
  const shown = useRef<Reveal | null>(null)
  useEffect(() => {
    if (!reveal || shown.current === reveal || listed !== reveal.dir) return
    shown.current = reveal
    listingElement.current
      ?.querySelector<HTMLElement>(`[data-entry-path="${CSS.escape(reveal.entry)}"]`)
      ?.scrollIntoView({ block: "nearest" })
  }, [reveal, listed, listingElement])
  return (dir: string, entry?: string) => {
    const at = cleanPath(dir)
    setReveal(entry ? { dir: at, entry } : null)
    return at
  }
}
