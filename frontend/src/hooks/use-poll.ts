"use client"

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { pollLoop, type PollHandle } from "@/hooks/poll-loop"
import { afterFailure, inHand, noteMark, type Reading } from "@/hooks/poll-reading"
import {
  NO_SHARED_ANSWER,
  sharedPoll,
  type SharedReader,
  type SharedSnapshot,
} from "@/hooks/poll-share"
import { answers } from "@/lib/answers"
import { writes } from "@/lib/in-turn"
import {
  addressesOf,
  nameOf,
  recall,
  rememberMade,
  type Asked,
  type Recollection,
} from "@/lib/recall"
import { useAwaited } from "@/lib/remembered"
import { newRound, nextStep, readerSignal } from "@/lib/shared-reads"

/**
 * `data` with `loading` still true is what this read answered the last time it was made in this
 * tab (`lib/recall.ts`), drawn while the new answer is on its way; `lastSuccess` is when that
 * was. `loading` alone means nothing is known yet. So a skeleton is for `loading && !data`, and
 * anything that must not act on an old reading waits for `!loading`.
 *
 * With an `error` as well, the server failed to answer and is asked again. The old answer may stay
 * on screen, and `loading` stays true: that is no answer. One that says in the dashboard's own
 * words why there is nothing to read is, and takes the old one's place (`leavesOpen`).
 */
export type PollState<T> = {
  data: T | undefined
  error: Error | undefined
  loading: boolean
  lastSuccess?: number
  /** Where the request for `data` stands among what this tab asked and did (`hooks/use-adopted.ts`). */
  asked?: number
  refresh: () => void
  /**
   * What this read says at the moment it is called, for a write that sends back what was read: a
   * switch that saves its whole row, a list saved without one of its lines. It is the answer in
   * hand while that is young (`IN_HAND_MS`) and nothing was changed since it was asked for, and
   * otherwise asked for. Two such writes to one thing take turns: the second is given its answer
   * once the first has ended (`lib/in-turn.ts`). So it is called when the write is sent and right
   * before it: a page may stand on a remembered answer, which is never in hand, and a confirmation
   * on what the page said when it opened.
   *
   * `"editor"` is for a form that is filled from the answer: it may be a little older, and holds
   * nobody else up. It rejects when the server does not answer.
   */
  fresh: (wanted?: "write" | "editor") => Promise<T>
}

/** How old an answer may be for a write to be built on it, or an editor filled, without asking. */
const IN_HAND_MS = { write: 5000, editor: 60_000 }

type PollOptions<T> = {
  /**
   * Whether to fetch at all. False leaves the last result in place and makes
   * no request.
   *
   * `useSocket` has always had this and `usePoll` did not, which turned out to
   * matter: a detail panel that is closed still renders, and a fetcher built
   * as `/docker/stacks/${id ?? ""}` with no id addresses the *list* endpoint —
   * so a closed panel quietly received an array, rendered `data.services.map`
   * on it, and took the whole page down with a TypeError. Guarding each call
   * site with a ternary would have worked; a hook that can be switched off is
   * the version the next panel gets for free.
   */
  enabled?: boolean
  /**
   * A reading to draw until the first answer lands: what the same read said
   * the last time the page was open. A page the reader comes back to is drawn
   * at once rather than as its skeleton, and `loading` stays true until the
   * new answer replaces it.
   */
  seed?: T
  /**
   * Keep the cadence through a failure that names no wait: for the few reads
   * that watch the dashboard through its own restart (an update, a settings
   * restart, an uninstall), where a 502 is the expected answer for a while and
   * the page must notice the moment it ends. Every other poll backs off
   * (`pollLoop`). A 429's `Retry-After` is waited out either way.
   */
  steady?: boolean
  /**
   * The request's name, when other components make the same one: its path,
   * and its query when it has one (`"/assistant"`, `"/deploy/traffic"`).
   * Every poll that gives the same key shares one request, one timer at the
   * fastest cadence any of them asked for, and one last answer, which is also
   * what a page opened again draws until the new answer lands, with `loading`
   * true as for `seed` (`hooks/poll-share.ts`). `refresh` asks again for all
   * of them.
   *
   * The key is the resource's whole identity, so `deps` are not read: a
   * fetcher whose answer depends on anything must have it in the key. Without
   * a key a poll is its own, as it always was.
   */
  key?: string
  /**
   * False for a read that fills a form in or that something is decided by: its
   * first draw then waits for the server instead of showing what was read the
   * last time. A field takes its value once, when it is drawn, and one filled
   * from an old answer would be saved as if the person had typed it. The server
   * is asked for it whatever another page was told a second ago, so a component
   * that is mounted again to check something once more does check it.
   */
  remember?: boolean
}

const noSubscription = () => () => {}
const noSharedAnswer = () => NO_SHARED_ANSWER
const NOTHING: Recollection<never> = {}

/** `pollLoop` as a hook: the latest result, and a way to ask again. */
export function usePoll<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  intervalMs = 5000,
  deps: unknown[] = [],
  { enabled = true, seed, steady = false, key, remember = true }: PollOptions<T> = {},
): PollState<T> {
  // A different resource must never borrow the previous resource's rows or
  // permissions while it loads. Refreshes of the same resource retain data.
  // Callers supply a fixed-length list of resource identity dependencies.
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/use-memo -- deps is the caller's fixed-length identity list
  const resource = useMemo(() => ({ step: nextStep() }), deps)
  // The one it was mounted with. An identity that changes under a component is a
  // reason to ask again (a counter bumped by an event is spelled that way too), so
  // it is never served by a request from before the change. Nor is a read that may
  // not be remembered, from its first one on.
  const [first] = useState(remember ? resource : undefined)
  const [result, setResult] = useState<Result<T>>()
  // The same, for the loop: what a failure leaves of it says whether to ask again.
  const latest = useRef<Result<T> | undefined>(undefined)
  const [tick, setTick] = useState({ step: 0 })
  // The fetcher is closed over by the interval, so it is kept in a ref that
  // is synced after render rather than assigned during it — writing a ref
  // mid-render is what makes a component's output depend on when it ran.
  const fetcherRef = useRef(fetcher)
  const steadyRef = useRef(steady)
  // So is the cadence: a caller's `busy ? 2_000 : 30_000` flipping is a new
  // schedule for the same loop, not a reason to abort and fetch again.
  const intervalRef = useRef(intervalMs)
  const loop = useRef<PollHandle | undefined>(undefined)

  // Whether the caller has ever looked at `lastSuccess`, or at `asked`, which moves with it.
  const dated = useRef(false)

  // What this read said the last time, for the first draw. Looked up once per
  // resource, by running the fetcher against memory: nothing is sent, and on the
  // server, which has no memory, nothing is run.
  const remembered = useMemo<Recollection<T>>(
    () =>
      enabled && remember && answers.held().count > 0 ? recall(fetcher, [key, ...deps]) : NOTHING,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the resource is the deps, and the fetcher is its own
    [resource, enabled, remember, key],
  )

  const rememberedRef = useRef<Recollection<T>>(NOTHING)
  const identity = useRef<readonly unknown[]>([])
  useEffect(() => {
    fetcherRef.current = fetcher
    steadyRef.current = steady
    intervalRef.current = intervalMs
    rememberedRef.current = remembered
    identity.current = [key, ...deps]
  })

  // A keyed poll is a reader of the one shared with every component that
  // gave the same key; the loop below is then not run at all.
  const shared = useMemo(() => (key === undefined ? undefined : sharedPoll(key)), [key])
  const answer = useSyncExternalStore(
    shared ? shared.subscribe : noSubscription,
    shared ? shared.read : noSharedAnswer,
    noSharedAnswer,
  )
  const reader = useRef<SharedReader>({
    interval: () => intervalRef.current,
    fetch: (signal) => fetcherRef.current(signal),
    steady: () => steadyRef.current,
    remembers: () => rememberedRef.current.at !== undefined,
  })
  useEffect(() => {
    if (!shared || !enabled) return
    return shared.join(reader.current)
  }, [shared, enabled])

  const refresh = useCallback(() => {
    if (shared) shared.refresh()
    else setTick({ step: nextStep() })
  }, [shared])

  useEffect(() => {
    if (!enabled || shared) return
    let cancelled = false
    const controller = new AbortController()
    const asked = Math.max(tick.step, resource === first ? 0 : resource.step)
    const reader = readerSignal(controller.signal, { since: asked || undefined, size: 0 })
    let making: Asked | null | undefined
    const settle = (next: Result<T>) => {
      latest.current = next
      setResult(next)
    }
    const known = (): Reading<T> => {
      if (latest.current?.resource === resource) return latest.current
      return fromMemory(rememberedRef.current)
    }

    const stop = pollLoop(
      async () => {
        const mark = answers.mark()
        newRound(reader)
        const order = nextStep()
        try {
          const next = await fetcherRef.current(controller.signal)
          if (cancelled) return
          // The next round is the cadence's own and is owed a new answer.
          reader.since ??= nextStep()
          if (making === undefined) making = nameOf(fetcherRef.current, identity.current) ?? null
          if (making) rememberMade(making, next, reader, mark)
          noteMark(next, mark)
          const last = latest.current
          const lastSuccess = reader.at ?? Date.now()
          // The same answer again is nothing to draw, unless somebody draws when it came. After a
          // change it is: a form that was saved waits for a read from after that, whatever it says.
          const again = last?.resource === resource && last.data === next && last.mark === mark
          if (again && !last.error && !dated.current)
            Object.assign(last, { lastSuccess, asked: order, mark })
          else settle({ resource, data: next, lastSuccess, asked: order, mark, answered: true })
        } catch (err) {
          if (cancelled || controller.signal.aborted) return
          if (err instanceof DOMException && err.name === "AbortError") return
          const next = afterFailure(known(), err)
          settle({ resource, ...next })
          return { failed: err, owed: !next.answered }
        }
      },
      () => intervalRef.current,
      document,
      { steady: () => steadyRef.current },
    )
    loop.current = stop

    return () => {
      cancelled = true
      controller.abort()
      stop()
      loop.current = undefined
    }
  }, [tick, enabled, resource, shared, first])

  useEffect(() => {
    loop.current?.retime()
    shared?.retime()
  }, [intervalMs, shared])

  // A disabled poll is not loading: nothing is in flight, and reporting
  // otherwise would leave a caller showing a skeleton forever.
  const known: Reading<T> = shared
    ? // The kept answer of a key nobody was reading is drawn like a remembered
      // one: there at once, and loading until this arrival's read has landed.
      sharedReading<T>(answer, remembered)
    : result?.resource === resource
      ? result
      : fromMemory(remembered)
  const standing = useRef(known)
  useEffect(() => {
    standing.current = known
  })
  const fresh = useCallback((wanted: "write" | "editor" = "write") => {
    const read = async () => {
      if (inHand(standing.current, IN_HAND_MS[wanted], Date.now(), answers.mark()))
        return standing.current.data as T
      const { signal } = new AbortController()
      readerSignal(signal, { size: 0 })
      return fetcherRef.current(signal)
    }
    const asked = addressesOf(fetcherRef.current)
    return wanted === "write" ? writes.inTurn(asked, read) : writes.afterWrites(asked, read)
  }, [])
  // Of the result itself, which a round that changed nothing has only dated anew.
  const dateOf = () => {
    dated.current = true
    return !shared && result?.resource === resource ? result : known
  }
  const loading = enabled && !known.answered
  useAwaited(
    loading ? known.lastSuccess : undefined,
    loading ? known.error : undefined,
    refresh,
    !enabled,
  )
  return {
    data: known.answered || known.lastSuccess !== undefined ? known.data : seed,
    error: known.error,
    get lastSuccess() {
      return dateOf().lastSuccess
    },
    get asked() {
      return dateOf().asked
    },
    loading,
    refresh,
    fresh,
  }
}

/** What one resource has said, or failed to say. */
type Result<T> = Reading<T> & { resource: object }

const fromMemory = <T>({ data, at }: Recollection<T>): Reading<T> => ({
  data,
  lastSuccess: at,
  answered: false,
})

/** A key with no answer yet, and a reader that remembers one. */
export function sharedReading<T>(answer: SharedSnapshot, remembered: Recollection<T>): Reading<T> {
  const own = answer as Reading<T>
  if (own.lastSuccess !== undefined || remembered.at === undefined) return own
  const before = fromMemory(remembered)
  return own.error ? afterFailure(before, own.error) : before
}
