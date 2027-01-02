import { pollLoop, type PollFailure, type PollHandle, type PollPage } from "@/hooks/poll-loop"
import {
  afterFailure,
  leavesOpen,
  noteMark,
  stillCurrent,
  type Reading,
} from "@/hooks/poll-reading"
import { answers, type Receipt } from "@/lib/answers"
import { newRound, nextStep, readerSignal, type Reader } from "@/lib/shared-reads"

/**
 * One request, one timer and one last answer per key, however many components
 * read it.
 *
 * Every `usePoll` used to own its data, so two components that needed the same
 * reading fetched it twice and kept two timers: the Overview read `/assistant`
 * three times within 12 ms, a page with a job console read `/jobs` on two
 * parallel five-second loops, and coming back to a page drew its skeleton
 * again although the answer had been in hand a moment before. A poll that
 * names its request with `key` joins the others that named the same one:
 *
 *  - one loop runs for the key, at the fastest cadence any of its readers
 *    asked for, and stops once the last of them has left (a moment after, so
 *    one page handing a key to the next is not a stop and a start);
 *  - a reader that arrives while a request is in flight, or within
 *    `FRESH_MS` of the last answer, is given that answer and asks nothing;
 *    one that arrives later asks once, for everybody;
 *  - the last answer outlives its readers for `KEEP_MS`, so a page that is
 *    opened again draws it at once, with `loading` true until the new answer
 *    replaces it (what `seed` did by hand);
 *  - `refresh` aborts what is in flight and asks again, as it does for a poll
 *    of one, because the caller has usually just changed what the answer is.
 *
 * A reader and its answer belong to the session that asked. A change of session retires both
 * immediately, even for a key that never stops being read. The new session joins in its own
 * time, so nothing is asked by the old reader during sign-out or a recheck.
 */

/** An answer this young is not asked for again by a reader that has just arrived. */
export const FRESH_MS = 2000

/** How long an answer nobody is reading is kept for whoever opens the page again. */
export const KEEP_MS = 5 * 60_000

/** `answered`: the server has spoken since readers last arrived at an idle key. */
export type SharedSnapshot = Reading<unknown>

/**
 * What one reader brings: its cadence, its fetcher, whether it must not back off, and whether it
 * draws an answer it remembers by itself (`lib/recall.ts`) until this key has one.
 */
export type SharedReader = {
  interval: () => number
  fetch: (signal: AbortSignal) => Promise<unknown>
  steady?: () => boolean
  remembers?: () => boolean
  retainOnChange?: boolean
  /** What this reader draws from the address cache before the shared request lands. */
  drawing?: (answer: SharedSnapshot) => SharedSnapshot
}

const EMPTY: SharedSnapshot = { answered: false }

type Clock = { now: () => number; random: () => number }

class SharedPoll {
  private snapshot: SharedSnapshot = EMPTY
  private readers = new Set<SharedReader>()
  private forms = new Map<SharedReader, SharedSnapshot>()
  private listeners = new Set<() => void>()
  private loop: PollHandle | undefined
  private controller: AbortController | undefined
  /** Set while an answer from before it would not do: what asked again (`Reader.since`). */
  private since: number | undefined
  private refreshing = false
  private rest: ReturnType<typeof setTimeout> | undefined
  private drop: ReturnType<typeof setTimeout> | undefined

  constructor(
    private page: () => PollPage,
    private clock: Clock,
  ) {}

  /** For `useSyncExternalStore`: the same object until something changes. */
  read = (reader?: SharedReader): SharedSnapshot => {
    const form = reader && this.forms.get(reader)
    // One that expired must not hide what the key has to say since, such as an outage.
    if (form && stillCurrent(form)) return form
    return stillCurrent(this.snapshot) ? this.snapshot : EMPTY
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** A reader arrives. Returns what takes it away again. */
  join(reader: SharedReader): () => void {
    clearTimeout(this.rest)
    clearTimeout(this.drop)
    if (!stillCurrent(this.snapshot)) this.set(EMPTY)
    this.readers.add(reader)
    // The address cache outlives an idle poll. Remember what this reader
    // already sees before a write retires its receipts and notifies us.
    if (reader.retainOnChange && this.snapshot.lastSuccess === undefined) {
      const drawing = reader.drawing?.(this.snapshot)
      if (drawing?.lastSuccess !== undefined) this.forms.set(reader, drawing)
    }
    if (!this.loop) {
      this.start()
    } else {
      this.loop.retime()
      // The loop itself declines while a request is in flight or a failure's
      // wait is running, so this only ever adds the one request a stale
      // answer is owed.
      const answered = this.snapshot.lastSuccess
      if (answered === undefined || this.clock.now() - answered >= FRESH_MS) this.loop.poke()
    }
    return () => this.leave(reader)
  }

  /** A reader's cadence changed. */
  retime() {
    this.loop?.retime()
  }

  /** Ask again now, for every reader, dropping whatever was in flight. */
  refresh = () => {
    if (this.refreshing || this.readers.size === 0) return
    // Nine readers hearing one "settings saved" event are one request.
    const current = this.controller
    this.refreshing = true
    queueMicrotask(() => {
      this.refreshing = false
      // An invalidation can stop the old loop during this turn. Only a
      // replacement already running can take over the queued refresh.
      if (this.readers.size === 0 || (this.controller && current !== this.controller)) return
      this.halt()
      this.since = nextStep()
      this.start()
    })
  }

  /** Nobody in the next session may be served by a reader or an answer from this one. */
  clear() {
    clearTimeout(this.rest)
    clearTimeout(this.drop)
    this.readers.clear()
    this.halt()
    // The address cache already discarded older reads. A later link may have asked afresh.
    this.since = undefined
    if (this.snapshot !== EMPTY || this.forms.size) this.set(EMPTY)
  }

  /** A change reaches even keys that never go idle, such as the shell's folder colours. */
  invalidate(reason: "change" | "refusal", retired?: ReadonlySet<Receipt>) {
    if (this.readers.size === 0) return this.clear()
    // Let a refused request deliver its error and observe its normal wait. A
    // refresh here would make each 401 or 404 start another request.
    if (reason === "change") {
      // Withdrawing the shared answer must not unmount a form that is saving.
      // Only its current readers may keep drawing it. With no mark or receipts
      // and answered false it can never stand in for a fresh read before a write.
      // A returning reader can already be showing a running job while the
      // first read after an idle spell is still outstanding.
      for (const reader of this.readers) {
        if (!reader.retainOnChange) continue
        const drawing = this.forms.get(reader) ?? this.snapshot
        const { data, lastSuccess, receipts } = drawing
        const stale = receipts?.some((input) => !input.current && !retired?.has(input))
        if (lastSuccess === undefined || stale) this.forms.delete(reader)
        else this.forms.set(reader, { data, lastSuccess, answered: false })
      }
      this.halt()
      this.since = nextStep()
      this.refresh()
    }
    if (this.snapshot !== EMPTY || this.forms.size) this.set(EMPTY, reason === "change")
  }

  private leave(reader: SharedReader) {
    if (!this.readers.delete(reader)) return
    this.forms.delete(reader)
    if (this.readers.size > 0) {
      this.loop?.retime()
      return
    }
    // Not yet: navigating from one page that reads this key to another takes
    // the old reader away an instant before the new one arrives.
    this.rest = setTimeout(() => this.idle(), 0)
  }

  /** Nobody is reading: stop asking, and keep the answer for whoever comes back. */
  private idle() {
    if (this.readers.size > 0) return
    this.halt()
    if (!stillCurrent(this.snapshot)) return this.set(EMPTY)
    // What is kept is the answer, not the failure: whoever comes back asks again.
    if (this.snapshot !== EMPTY)
      this.set({
        data: this.snapshot.data,
        lastSuccess: this.snapshot.lastSuccess,
        asked: this.snapshot.asked,
        ...(this.snapshot.receipts?.length && { receipts: this.snapshot.receipts }),
        answered: false,
      })
    this.drop = setTimeout(() => this.set(EMPTY), KEEP_MS)
  }

  private start() {
    const controller = new AbortController()
    this.controller = controller
    const asking = readerSignal(controller.signal, { since: this.since, size: 0 })
    this.since = undefined
    this.loop = pollLoop(
      () => this.fetchOnce(controller, asking),
      () => this.fastest(),
      this.page(),
      {
        steady: () => [...this.readers].some((reader) => reader.steady?.()),
        now: this.clock.now,
        random: this.clock.random,
      },
    )
  }

  private halt() {
    this.controller?.abort()
    this.controller = undefined
    this.loop?.()
    this.loop = undefined
  }

  /** The fastest cadence asked for; 0 when every reader only wants the one read. */
  private fastest(): number {
    let fastest = 0
    for (const reader of this.readers) {
      const every = reader.interval()
      if (every > 0 && (fastest === 0 || every < fastest)) fastest = every
    }
    return fastest
  }

  private async fetchOnce(
    controller: AbortController,
    asking: Reader,
  ): Promise<void | PollFailure> {
    // Every reader of a key asks the same question, so any one's fetcher will do.
    const [reader] = this.readers
    if (!reader) return
    newRound(asking)
    const mark = answers.mark()
    const asked = nextStep()
    try {
      const data = await reader.fetch(controller.signal)
      if (controller.signal.aborted) return
      // Another reader may have replaced one input while the others were outstanding.
      // Ask again even for a key with no regular timer.
      if (!stillCurrent(asking)) return { failed: new Error("The reading changed"), owed: true }
      // The next round is the cadence's own and is owed a new answer.
      asking.since ??= nextStep()
      noteMark(data, mark)
      this.set({
        data,
        lastSuccess: asking.at ?? this.clock.now(),
        asked,
        mark,
        receipts: asking.receipts,
        answered: true,
      })
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof DOMException && err.name === "AbortError") return
      // What is no longer fit to draw is not carried on beside the error, which it would hide.
      for (const [reader, drawing] of this.forms)
        if (!stillCurrent(drawing)) this.forms.delete(reader)
      const last = stillCurrent(this.snapshot) ? this.snapshot : EMPTY
      const next = afterFailure(last, err, asked)
      // The refresh can fail before the server answers. The open form stays put
      // through that wait. An actual refusal retires it like any other reading.
      const waiting = this.forms.size > 0 && leavesOpen(err)
      if (waiting) {
        for (const [reader, drawing] of this.forms)
          this.forms.set(reader, afterFailure(drawing, err, asked))
      }
      this.set(next, waiting)
      const remembered = () => [...this.readers].some((reader) => reader.remembers?.())
      return {
        failed: err,
        owed:
          waiting ||
          !next.answered ||
          (next.lastSuccess === undefined && leavesOpen(err) && remembered()),
      }
    }
  }

  private set(next: SharedSnapshot, keepForms = false) {
    if (!keepForms) this.forms.clear()
    this.snapshot = next
    for (const listener of [...this.listeners]) listener()
  }
}

/** The keys in use, and a way to make a set of them a test owns. */
export function createPollShare(
  page: () => PollPage = () => document,
  clock: Clock = { now: Date.now, random: Math.random },
) {
  const polls = new Map<string, SharedPoll>()
  return {
    /**
     * The shared poll for a key, made on first use and kept: a component holds
     * on to the one it was given, so a key must never come to mean two of them.
     * What is dropped after `KEEP_MS` is the answer.
     */
    of(key: string): SharedPoll {
      let poll = polls.get(key)
      if (!poll) {
        poll = new SharedPoll(page, clock)
        polls.set(key, poll)
      }
      return poll
    },
    /** A new session joins afresh, including polls that stay mounted across a change of role. */
    forget() {
      for (const poll of polls.values()) poll.clear()
    },
    changed(
      reached: (key: string) => boolean,
      reason: "change" | "refusal" = "change",
      retired?: ReadonlySet<Receipt>,
    ) {
      for (const [key, poll] of polls) if (reached(key)) poll.invalidate(reason, retired)
    },
  }
}

const shared = createPollShare()

// The answers kept here and the ones kept by address (`lib/answers.ts`) go together.
answers.onDropped((reached, session, reason, retired) => {
  if (session) shared.forget()
  else shared.changed(reached, reason, retired)
})

export const sharedPoll = (key: string) => shared.of(key)

/** The snapshot of a poll nobody has keyed, and of any poll during server rendering. */
export const NO_SHARED_ANSWER = EMPTY
