import { answers, mayKeep, type Kept, type Receipt } from "@/lib/answers"

/**
 * What a read would have said the last time, without asking the server.
 *
 * A poll is given a function that fetches, not an address, so its answer cannot be looked up
 * before it is asked for. `recall` runs that function against memory instead: while it runs, a
 * GET (`lib/api.ts`) answers with what the same address answered last, through a promise that has
 * already settled, and nothing is sent. Whatever the function does to its answer
 * (`get(…).then(pick)`) is done to the remembered one by the function itself, with the values it
 * closes over now, so a page can never be handed a reading of something else.
 *
 * An `async` function cannot be answered in place: what follows its first `await` runs later. It
 * is stopped there for good, before anything it does with an answer, and what it made of its
 * answers the last time is looked up instead, by the addresses it asked for, its own source and
 * the identity its caller gave it (`nameOf`). `rememberMade` is where a poll leaves that.
 *
 * The signal handed over is already aborted, so a function that guards what it does with
 * `if (!signal.aborted)` does none of it here, and a request that is sent past this module by
 * mistake never leaves the browser.
 */

/** The signal a function under recall is given. */
const RECALLING = AbortSignal.abort()

type Probe = {
  reads: string[]
  receipts: Receipt[]
  oldest: number
  open: boolean
  /** Only the addresses are wanted (`nameOf`): nothing is looked up. */
  naming?: boolean
}

/** The recall under way. It is over before anything else can run, so one is all there can be. */
let probe: Probe | undefined

/**
 * A promise as far as its callers can tell: settled while the recall that made it is running, and
 * never again after. An `await` on it asks once the recall is over, and so waits for ever.
 */
class Recalled<T> implements PromiseLike<T> {
  constructor(
    private from: Probe,
    readonly known: boolean,
    readonly value?: T,
  ) {}

  // Never told of a failure, because a remembered answer is never one.
  then<A = T, B = never>(onAnswer?: ((value: T) => A | PromiseLike<A>) | null): Promise<A | B> {
    if (!this.known || !this.from.open || !onAnswer) return this as unknown as Promise<A | B>
    const next = onAnswer(this.value as T)
    if (next instanceof Recalled) return next as unknown as Promise<A | B>
    // A second promise that is not ours has nothing to say yet.
    if (next instanceof Promise) return new Recalled(this.from, false) as unknown as Promise<A | B>
    return new Recalled(this.from, true, next) as unknown as Promise<A | B>
  }

  catch() {
    return this
  }

  finally() {
    return this
  }
}

/** Whether a request is a recall's and must be answered from memory or not at all. */
export const isRecalling = (signal?: AbortSignal | null) =>
  probe !== undefined || signal === RECALLING

/** What `lib/api.ts` answers a request with while a recall runs. */
export function answerFromMemory<T>(address: string | undefined): Promise<T> {
  const from = probe
  // Reached after the recall was over: a function that got past an `await` of something else.
  if (!from) return new Promise<T>(() => {})
  const nothing = new Recalled<T>(from, false) as unknown as Promise<T>
  if (address === undefined) return nothing
  from.reads.push(address)
  const kept = from.naming ? undefined : answers.recall(address)
  if (!kept?.text) return nothing
  const receipt = answers.receipt(address, kept.text)
  if (receipt) from.receipts.push(receipt)
  from.oldest = Math.min(from.oldest, kept.at)
  return new Recalled<T>(from, true, JSON.parse(kept.text) as T) as unknown as Promise<T>
}

/** The name what a function made of its answers is kept under, and what it asked to make it. */
export type Asked = { name: string; reads: string[] }

export type Recollection<T> = {
  /** What was remembered, if anything was. */
  data?: T
  /** When the oldest answer in it was given. */
  at?: number
  receipts?: Receipt[]
}

/** The caller's identity list as words, or nothing when it holds something words cannot name. */
function identityOf(deps: readonly unknown[]): string | undefined {
  const plain = deps.every(
    (dep) => dep === null || ["string", "number", "boolean", "undefined"].includes(typeof dep),
  )
  return plain ? JSON.stringify(deps.map((dep) => (dep === undefined ? "\u0000" : dep))) : undefined
}

/** Runs a fetcher against memory. What it returned, or `probe` alone when it threw. */
function run<T>(ask: (signal: AbortSignal) => Promise<T>, naming: boolean) {
  const mine: Probe = { reads: [], receipts: [], oldest: Infinity, open: true, naming }
  // One recall inside another would be a fetcher that renders.
  if (probe) return { mine }
  probe = mine
  try {
    const out: unknown = ask(RECALLING)
    // An async function that refused before it asked anything has a rejection nobody is owed.
    if (out instanceof Promise) out.catch(() => {})
    return { mine, out }
  } catch {
    return { mine }
  } finally {
    probe = undefined
    mine.open = false
  }
}

function askedBy(
  { reads }: Probe,
  out: unknown,
  deps: readonly unknown[],
  ask: (signal: AbortSignal) => unknown,
): Asked | undefined {
  // Answered in place: its answers are all there is to keep.
  if (out === undefined || out instanceof Recalled || reads.length === 0) return undefined
  const identity = identityOf(deps)
  if (identity === undefined) return undefined
  return { name: [...reads, identity, ask.toString()].join("\n"), reads }
}

export function recall<T>(
  ask: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): Recollection<T> {
  const { mine, out } = run(ask, false)
  if (out instanceof Recalled)
    return out.known && mine.oldest !== Infinity
      ? { data: out.value as T, at: mine.oldest, receipts: mine.receipts }
      : {}
  const asked = askedBy(mine, out, deps, ask)
  const kept: Kept | undefined = asked && answers.recall(asked.name)
  return kept ? { data: kept.made as T, at: kept.at, receipts: kept.inputs } : {}
}

/**
 * Where `rememberMade` keeps what this function makes of its answers. Nothing for one that is
 * answered in place, or whose identity holds something words cannot name.
 */
export function nameOf(
  ask: (signal: AbortSignal) => Promise<unknown>,
  deps: readonly unknown[],
): Asked | undefined {
  const { mine, out } = run(ask, true)
  return askedBy(mine, out, deps, ask)
}

/** What a fetcher asks for, as far as it can be told without an answer. Nothing is sent. */
export const addressesOf = (ask: (signal: AbortSignal) => Promise<unknown>) =>
  run(ask, true).mine.reads

/** Keeps what an async function made of its answers, for the page that asks the same again. */
export function rememberMade(
  asked: Asked,
  made: unknown,
  {
    size,
    at = Date.now(),
    said,
  }: { size: number; at?: number; said?: ReadonlyMap<string, unknown> },
  mark: number,
) {
  // The naming probe stops at the first await. The live reader also saw the
  // requests that depended on an earlier answer, such as a port's trace.
  const reads = [...new Set([...asked.reads, ...(said?.keys() ?? [])])]
  if (made !== undefined && reads.every(mayKeep))
    answers.keep(asked.name, { made, size, at, reads }, mark)
}
