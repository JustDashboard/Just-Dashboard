"use client"

import { useCallback, useEffect, useState } from "react"
import { usePathname } from "next/navigation"

/**
 * A part of the shell whose code comes when it is first `wanted`, and may not come.
 *
 * The shell stands above the page's error screen, so a part of it that throws takes the window and
 * whatever is running in it: a tab left open over an update asks for files the new build does not
 * have. `next/dynamic` throws then, and keeps the failure. Here a part that did not arrive is only
 * missing. It is asked for again on the next page, when the line is back, and with `again`.
 *
 * `load` is a function of the module, not one made while drawing.
 */
export function useLatePart<Part>(load: () => Promise<Part>, wanted: boolean) {
  const pathname = usePathname()
  // In a box: a part is a component, which a state setter would call.
  const [part, setPart] = useState<{ is: Part }>()
  const [failed, setFailed] = useState(false)
  const [turn, setTurn] = useState(0)
  const again = useCallback(() => setTurn((turns) => turns + 1), [])
  const missing = wanted && !part

  useEffect(() => {
    if (!missing) return
    let over = false
    load().then(
      (is) => {
        if (!over) setPart({ is })
      },
      (error) => {
        if (over) return
        console.error("a part of the dashboard could not be loaded", error)
        setFailed(true)
      },
    )
    return () => {
      over = true
    }
  }, [missing, load, pathname, turn])

  useEffect(() => {
    if (!missing) return
    window.addEventListener("online", again)
    return () => window.removeEventListener("online", again)
  }, [missing, again])

  return { part: part?.is, failed: failed && missing, again }
}
