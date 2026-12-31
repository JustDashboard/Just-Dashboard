"use client"

import { useEffect, useState } from "react"

/**
 * How long a page waits before its skeletons are seen.
 *
 * Most answers land within a tenth of a second or two. A skeleton drawn for that long is a grey
 * flash between two pages, so it takes its place at once and stays unseen for `GRACE_MS`; what
 * lands sooner is the first thing drawn.
 *
 * The wait is the page's and not each skeleton's: one that gives way to another, as when a list
 * lands and the readings under it start, would begin its own again and the page would go blank
 * between the two. So the time is counted from when the first of them stood, and only a page
 * that has had none for a moment starts a new one.
 */
export const GRACE_MS = 200

/** Skeletons further apart than this are two waits. */
const APART_MS = 150

export function createWait(now: () => number) {
  let standing = 0
  let since = -Infinity
  let gone = -Infinity
  return {
    /** How much of the grace is left to a skeleton that is drawn now. */
    left(): number {
      if (standing === 0 && now() - gone > APART_MS) since = now()
      return Math.max(0, Math.round(GRACE_MS - (now() - since)))
    },
    /** One stands. Returns what says it has gone. */
    stand() {
      standing++
      return () => {
        standing--
        gone = now()
      }
    },
  }
}

const wait = createWait(() => performance.now())

/** For a skeleton's `style`: how long it stays unseen (`animate-bone`, globals.css). */
export function useGrace(): React.CSSProperties {
  // On the server nothing has waited yet, and the first draw in the browser says the same.
  const [left] = useState(() => (typeof window === "undefined" ? GRACE_MS : wait.left()))
  useEffect(() => wait.stand(), [])
  return { "--bone-grace": `${left}ms` } as React.CSSProperties
}
