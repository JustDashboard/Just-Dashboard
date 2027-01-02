"use client"

import { useClock } from "@/hooks/use-now"

/**
 * A few words read off the clock ("up 3d 4h", "in 2h 23m"), in a component of their own so the
 * beat draws them and not the row, the list or the page they stand in, and only when they change.
 */
export function ClockText({
  say,
  everyMs = 1000,
}: {
  say: (now: number) => string
  everyMs?: number
}) {
  return <>{useClock(say, everyMs)}</>
}
