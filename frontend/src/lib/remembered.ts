"use client"

import { useEffect, useState, useSyncExternalStore } from "react"

/**
 * The readings on screen that are remembered ones, still waiting for the server to answer again.
 *
 * `usePoll` draws what a read said the last time while it asks again (`lib/answers.ts`). For the
 * tenth of a second that usually takes, nothing needs to say so. This is for when it takes
 * longer: the shell says how old what is on screen is (`RememberedNotice`), and a confirmation
 * does not carry out something that was decided on a picture the server has not confirmed yet
 * (`useSettledPicture`).
 */

/** How long a page may stand on what it remembers before it says so. */
export const SAY_AFTER_MS = 3000

/** An answer this recent is as good as a poll's own last one, and nothing to remark on. */
const RECENT_MS = 60_000

/** How long a confirmation waits for the page behind it: a read that hangs must not lock it. */
export const WAIT_AT_MOST_MS = 4000

const awaited = new Map<object, number>()
const listeners = new Set<() => void>()
let oldest: number | undefined

const settle = () => {
  const next = awaited.size > 0 ? Math.min(...awaited.values()) : undefined
  if (next === oldest) return
  oldest = next
  for (const listener of [...listeners]) listener()
}

/** Something draws an answer given at `at` while the next is on its way. Returns what ends that. */
export function awaitAfter(at: number): () => void {
  if (Date.now() - at < RECENT_MS) return () => {}
  const mine = {}
  awaited.set(mine, at)
  settle()
  return () => {
    if (awaited.delete(mine)) settle()
  }
}

/** The same for a component, for as long as it is given a time. */
export function useAwaited(at: number | undefined) {
  useEffect(() => (at === undefined ? undefined : awaitAfter(at)), [at])
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** When the oldest reading still waiting for its new answer was given, if there is one. */
export const useOldestAwaited = () =>
  useSyncExternalStore(
    subscribe,
    () => oldest,
    () => undefined,
  )

/** Whether what is on screen has been answered again, or has been waited for long enough. */
export function usePictureSettled(): boolean {
  const awaiting = useOldestAwaited() !== undefined
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!awaiting) return
    const timer = setTimeout(() => setWaited(true), WAIT_AT_MOST_MS)
    return () => clearTimeout(timer)
  }, [awaiting])
  return waited || !awaiting
}
