"use client"

import { useEffect, useState, useSyncExternalStore } from "react"

/**
 * The readings on screen that are remembered ones, still waiting for the server to answer again.
 *
 * `usePoll` draws what a read said the last time while it asks again (`lib/answers.ts`). For the
 * tenth of a second that usually takes, nothing needs to say so. This is for when it takes
 * longer: the shell says how old what is on screen is (`RememberedNotice`), and a confirmation
 * does not carry out something that was decided on a picture the server has not confirmed yet
 * (`usePictureSettled`).
 */

/** How long a page may stand on what it remembers before it says so. */
export const SAY_AFTER_MS = 3000

/** An answer this recent is as good as a poll's own last one, and nothing to remark on. */
const RECENT_MS = 60_000

/**
 * How long a confirmation waits for the page behind it: a read that hangs must not lock it. One
 * that was asked and failed is no such read. The server has said nothing of what is on screen, and
 * a confirmation waits until it has.
 */
export const WAIT_AT_MOST_MS = 4000

export type Awaited = {
  /** When the oldest reading that is waiting was given, in epoch milliseconds. */
  at: number
  /** Why the last request for one of them has no answer, when it failed. It is asked again. */
  failure?: unknown
}

const awaited = new Map<object, Awaited>()
const listeners = new Set<() => void>()
let standing: Awaited | undefined

/**
 * After the turn, not at each change: a reading that failed once more is taken off and put on
 * again, and nobody is to be told that all was answered in between.
 */
let settling = false
const changed = () => {
  if (settling) return
  settling = true
  queueMicrotask(settle)
}

const settle = () => {
  settling = false
  const all = [...awaited.values()]
  const next: Awaited | undefined =
    all.length === 0
      ? undefined
      : {
          at: Math.min(...all.map(({ at }) => at)),
          failure: all.find(({ failure }) => failure !== undefined)?.failure,
        }
  // The same failure again is another error with the same words.
  if (standing?.at === next?.at && String(standing?.failure) === String(next?.failure)) return
  standing = next
  for (const listener of [...listeners]) listener()
}

/**
 * Something draws an answer given at `at` while the next is on its way, or has failed to come.
 * Returns what ends that.
 */
export function awaitAfter(at: number, failure?: unknown): () => void {
  // However recent, what the server failed to repeat is worth saying.
  if (failure === undefined && Date.now() - at < RECENT_MS) return () => {}
  const mine = {}
  awaited.set(mine, { at, failure })
  changed()
  return () => {
    if (awaited.delete(mine)) changed()
  }
}

/** The same for a component, for as long as it is given a time. */
export function useAwaited(at: number | undefined, failure?: unknown) {
  useEffect(() => (at === undefined ? undefined : awaitAfter(at, failure)), [at, failure])
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** What of the readings on screen still waits for its new answer, if anything does. */
export const readAwaited = () => standing

export const useAwaitedReadings = () =>
  useSyncExternalStore(subscribe, readAwaited, () => undefined)

/** Whether something may be carried out that was decided on what is on screen. */
export const isSettled = (now: Awaited | undefined, waited: boolean) =>
  now === undefined || (waited && now.failure === undefined)

/**
 * Whether what is on screen has been answered again, or has been waited for long enough. A read
 * that failed has not been answered, however long ago that was.
 */
export function usePictureSettled(): boolean {
  const now = useAwaitedReadings()
  const awaiting = now !== undefined
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!awaiting) return
    const timer = setTimeout(() => setWaited(true), WAIT_AT_MOST_MS)
    return () => clearTimeout(timer)
  }, [awaiting])
  return isSettled(now, waited)
}
