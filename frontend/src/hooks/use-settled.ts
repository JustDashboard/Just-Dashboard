"use client"

import { useEffect, useState } from "react"

/**
 * Whether what a part of a page waits for has landed, or the wait is over
 * without it: true once `done` is, or once `waitMs` has passed while it was
 * not, and true from then on.
 *
 * A part drawn only once the reads above it have answered lands under
 * nothing that moves (D11). One whose read hangs (a mount that no longer
 * answers, a socket that opens and says nothing) is drawn anyway after the
 * wait rather than never, and one already drawn is not taken away again
 * when a later read is in flight.
 */
export function useSettled(done: boolean, waitMs: number): boolean {
  const [settled, setSettled] = useState(done)
  if (done && !settled) setSettled(true)
  useEffect(() => {
    if (settled) return
    const timer = window.setTimeout(() => setSettled(true), waitMs)
    return () => window.clearTimeout(timer)
  }, [settled, waitMs])
  return settled || done
}
