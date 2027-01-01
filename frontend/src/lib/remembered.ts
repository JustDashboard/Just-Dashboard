"use client"

import { useEffect, useState, useSyncExternalStore } from "react"
import { askedToWait } from "@/lib/backoff"

/**
 * The readings on screen that are remembered ones, still waiting for the server to answer again.
 *
 * `usePoll` draws what a read said the last time while it asks again (`lib/answers.ts`). For the
 * tenth of a second that usually takes, nothing needs to say so. This is for when it takes
 * longer: the shell says how old what is on screen is (`RememberedNotice`), and a confirmation
 * does not carry out something that was decided on a picture the server has not confirmed yet
 * (`usePicture`).
 */

/** How long a page may stand on what it remembers before it says so. */
export const SAY_AFTER_MS = 3000

/** An answer this recent is as good as a poll's own last one, and nothing to remark on so soon. */
const RECENT_MS = 60_000

/**
 * How long a page may stand on one of those before it says so. The answer grows older as the server
 * takes its time, and a page that says nothing of it reads like one that is up to date.
 */
export const SAY_RECENT_AFTER_MS = 10_000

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
  /** The reader asked for them now (`askAgain`), and one of them has not been heard of since. */
  asking?: true
  /**
   * The server has told every one of them how long to wait: when the first may be asked for again,
   * in epoch milliseconds.
   */
  againAt?: number
}

type Ask = () => void

/** One reading that waits, and how it is asked for now instead of when its schedule says. */
type Waiting = Omit<Awaited, "againAt"> & {
  ask?: Ask
  /** Until when the server told it to wait. */
  until?: number
  /** It was given within the last minute: said after a while, and good enough to decide on. */
  recent?: true
}

const awaited = new Set<Waiting>()
const listeners = new Set<() => void>()
let standing: Awaited | undefined
/** Each of them, as they were when that was last weighed. */
let waiting: readonly Waiting[] = []
/** The reads of this tab that say here when they wait, and whether they are asked for at all. */
const heardOf = new WeakMap<Ask, boolean>()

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
  const all = [...awaited]
  waiting = all
  const againAt = Math.min(...all.map(({ until = 0 }) => until))
  const next: Awaited | undefined =
    all.length === 0
      ? undefined
      : {
          at: Math.min(...all.map(({ at }) => at)),
          failure: all.find(({ failure }) => failure !== undefined)?.failure,
          asking: all.some(({ asking }) => asking) || undefined,
          againAt: againAt > Date.now() ? againAt : undefined,
        }
  // The same failure again is another error with the same words.
  if (
    standing?.at !== next?.at ||
    standing?.asking !== next?.asking ||
    standing?.againAt !== next?.againAt ||
    String(standing?.failure) !== String(next?.failure)
  )
    standing = next
  for (const listener of [...listeners]) listener()
}

/**
 * Something draws an answer given at `at` while the next is on its way, or has failed to come.
 * `ask` asks for it now. Returns what ends that.
 */
export function awaitAfter(at: number, failure?: unknown, ask?: Ask): () => void {
  if (ask) heardOf.set(ask, true)
  const wanted = askedToWait(failure)
  const mine: Waiting = { at, failure, ask, until: wanted && Date.now() + wanted }
  const wait = () => {
    awaited.add(mine)
    changed()
  }
  // However recent, what the server failed to repeat is worth saying.
  const recent = failure === undefined && Date.now() - at < RECENT_MS
  if (recent) mine.recent = true
  const timer = recent ? setTimeout(wait, SAY_RECENT_AFTER_MS - SAY_AFTER_MS) : undefined
  if (!recent) wait()
  return () => {
    clearTimeout(timer)
    if (awaited.delete(mine)) changed()
  }
}

/** Says whether that read is asked for. One that is `off` never waits, and has nothing to say. */
export const readBy = (ask: Ask, off?: boolean) => void heardOf.set(ask, !off)

/** The same for a component, for as long as it is given a time. */
export function useAwaited(at: number | undefined, failure: unknown, ask: Ask, off: boolean) {
  useEffect(() => readBy(ask, off), [ask, off])
  useEffect(() => (at === undefined ? undefined : awaitAfter(at, failure, ask)), [at, failure, ask])
}

/**
 * "Try again": whatever waits is asked for now. A reading counts as asked for until it is answered
 * or fails once more, which puts it here anew. One the server has told how long to wait is left to
 * its schedule until then, and does not count: asking sooner is one more request for the limiter.
 */
export function askAgain() {
  const now = Date.now()
  for (const one of [...awaited]) {
    if (!one.ask || (one.until ?? 0) > now) continue
    one.asking = true
    one.ask()
  }
  changed()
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

/** The reads a decision rests on: the polls themselves, told apart by their `refresh`. */
export type RestsOn = { refresh: Ask } | readonly { refresh: Ask }[]

/**
 * What the server has said of what is on screen since the page was opened: all of it, not yet, or
 * something it was asked for and failed to answer. Of the whole page, or of the reads something
 * `restsOn`: on a page of six, one that cannot be read says nothing about the others' rows.
 */
export type Picture = "answered" | "slow" | "failed"

export function pictureOf(restsOn?: RestsOn): Picture {
  const named = [restsOn ?? []]
    .flat()
    .map(({ refresh }) => refresh)
    .filter((ask) => heardOf.get(ask) !== false)
  // One that is not a poll's own would never be seen waiting, and where none of them is asked for
  // nothing of it is known, so then it is the whole page.
  const all = named.length === 0 || !named.every((ask) => heardOf.has(ask))
  const rests = all ? waiting : waiting.filter(({ ask }) => ask && named.includes(ask))
  if (rests.some(({ failure }) => failure !== undefined)) return "failed"
  return rests.some(({ recent }) => !recent) ? "slow" : "answered"
}

/**
 * Whether something may be carried out that was decided on that. A read that hangs is waited for
 * long enough; one that failed has not been answered, however long ago that was.
 */
export const isSettled = (picture: Picture, waited: boolean) =>
  picture === "answered" || (waited && picture === "slow")

/** The same for what is on screen now. `restsOn` nothing, it is settled. */
export function usePicture(restsOn?: RestsOn | "nothing") {
  const picture = useSyncExternalStore<Picture>(
    subscribe,
    () => (restsOn === "nothing" ? "answered" : pictureOf(restsOn)),
    () => "answered",
  )
  const awaiting = picture !== "answered"
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!awaiting) return
    const timer = setTimeout(() => setWaited(true), WAIT_AT_MOST_MS)
    return () => clearTimeout(timer)
  }, [awaiting])
  return { settled: isSettled(picture, waited), unanswered: picture === "failed" }
}
