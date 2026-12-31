"use client"

import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { clockEvery } from "@/hooks/clock"

/**
 * The time, advancing every `intervalMs`, for a figure that is a distance from now (a countdown, "12
 * s ago", a build's running time). It is state rather than a `Date.now()` in the render because a
 * render has to give the same answer twice; the first value is read once, when the component
 * mounts. `enabled` stops the clock while nothing is in flight, so a page with no countdown on it
 * does not re-render every second.
 *
 * It draws its component again on every beat, whatever that component shows, so a list or a page
 * must not hold it: a figure in a row reads `useClock`.
 */
export function useNow(intervalMs = 1000, enabled = true) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs, enabled])
  return now
}

const still = () => () => {}

/**
 * What `say` makes of the time, read again on every beat and drawn again only when the answer is
 * another one: "3d 4h" is asked for every second and drawn once an hour. `say` gives words, a
 * number or a boolean, never an object made on the spot, which is another answer every time.
 */
export function useClock<T extends string | number | boolean | null | undefined>(
  say: (now: number) => T,
  everyMs = 1000,
  enabled = true,
): T {
  const subscribe = useCallback(
    (listener: () => void) => clockEvery(everyMs).subscribe(listener),
    [everyMs],
  )
  const read = () => say(Date.now())
  return useSyncExternalStore(enabled ? subscribe : still, read, read)
}
