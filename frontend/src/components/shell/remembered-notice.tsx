"use client"

import { useEffect } from "react"
import { SAY_AFTER_MS, useOldestAwaited } from "@/lib/remembered"
import { notify } from "@/lib/toast"
import { agoFrom } from "@/components/stale"

/**
 * Says how old a page is when it stands on what it remembers and the server is slow to answer.
 *
 * A page opened again draws its last readings while it asks for new ones. Nearly always the new
 * ones are there before anything could be said; when they are not, a figure from ten minutes ago
 * must not be read as one from now. It goes by itself when the answers land. A read that failed
 * is said by the page itself, beside what it is about (`components/stale.tsx`).
 */
export function RememberedNotice() {
  const at = useOldestAwaited()
  useEffect(() => {
    if (at === undefined) return
    let said: string | number | undefined
    const timer = setTimeout(() => {
      said = notify.info("Waiting for the server", {
        description: `Some of this page was read ${agoFrom(at, Date.now())}. It changes when the server answers.`,
        duration: Infinity,
      })
    }, SAY_AFTER_MS)
    return () => {
      clearTimeout(timer)
      if (said !== undefined) notify.dismiss(said)
    }
  }, [at])
  return null
}
