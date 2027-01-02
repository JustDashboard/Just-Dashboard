"use client"

import { useEffect, useState } from "react"
import { usePathname } from "next/navigation"
import { useMemoryState } from "@/lib/view-state"

/**
 * A visit to History unmounts its caller, and browser Back can remount the
 * whole workbench. Consume the place once, on the matching page and source.
 * Event keys can contain SQL, so these must never enter storage or the URL.
 */
export function useLogBookmark<T>(key: string) {
  const path = usePathname()
  const [saved, remember] = useMemoryState<T | null>(`logs.bookmark.${path}.${key}`, null)
  const [arrival] = useState(saved)
  useEffect(() => {
    if (arrival) remember(null)
  }, [arrival, remember])
  return [arrival, remember] as const
}
