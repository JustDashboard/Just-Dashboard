import { answers, mayKeep } from "@/lib/answers"

/**
 * One request for one question, however many components ask it at the same moment, and the answer
 * kept for the next page that asks (`lib/answers.ts`).
 *
 * `hooks/poll-share.ts` does this for the polls that name their request with a `key`, timer and
 * all. This is the layer under it, for every poll: each keeps its own schedule and its own
 * result, and two whose requests are for the same address and out at the same time are one
 * request. Only a poll's reads take part, known by their signal (`readerSignal`): a one-off `get`
 * after a button is asked for its own sake and is always its own.
 *
 * A read is joined only while its answer would be the answer to the newcomer too: not one that
 * left before this tab changed something, and not one that left before the newcomer had a reason
 * to ask again (`Reader.since`).
 */

/** Counts what sets off and what asks again, so that which came first can be told. */
let step = 0
export const nextStep = () => ++step

export type Reader = {
  /**
   * The moment before which an answer is no answer to this reader: when it was told to ask again
   * (`refresh`, or an identity that changed under it). Nothing for one that has just arrived,
   * which is served by whatever is on its way or has only just landed.
   */
  since?: number
  /** Characters of JSON its requests have brought, for what is kept of them. */
  size: number
  /** When the oldest answer of this round was given, if it was there before it was asked for. */
  at?: number
  /** What each address said in this round of the poll and in the one before (`sameAsBefore`). */
  said?: Said
  before?: Said
}

type Said = Map<string, { text: string; value: unknown }>

/** The next round of a poll begins: its answers are weighed against the last round's. */
export function newRound(reader: Reader) {
  reader.size = 0
  reader.at = undefined
  reader.before = reader.said
  reader.said = new Map()
}

/**
 * An answer read for this poll. One that says letter for letter what it said a round ago is the
 * same object again, so nothing drawn from it is worked out or drawn anew. Only from round to
 * round: a reader that asked again on purpose is a new one, and is always handed a new object.
 */
export function sameAsBefore<T>(reader: Reader, address: string, text: string, parse: () => T): T {
  const last = reader.before?.get(address)
  const value = last?.text === text ? (last.value as T) : parse()
  reader.said?.set(address, { text, value })
  return value
}

const readers = new WeakMap<AbortSignal, Reader>()

/** Marks a poll's signal, so its reads are shared and remembered. */
export function readerSignal(signal: AbortSignal, reader: Reader): Reader {
  readers.set(signal, reader)
  return reader
}

export const readerOf = (signal: AbortSignal | null | undefined): Reader | undefined =>
  signal ? readers.get(signal) : undefined

type Flight<A> = {
  mark: number
  left: number
  aboard: number
  landed: boolean
  controller: AbortController
  answer: Promise<A>
  /** The one it set off beside, for the same address, if that one was still out. */
  before?: Flight<A>
  /** One that set off later has landed first: this one's answer is the older of the two. */
  overtaken?: boolean
}

/** `send` makes the request; `path` and `query` are its own business. */
export function createFlights<A extends { text: string; tag?: string }, Q>(
  send: (path: string, query: Q, signal: AbortSignal) => Promise<A>,
  kept: Pick<typeof answers, "mark" | "keep"> = answers,
) {
  const flights = new Map<string, Flight<A>>()

  const depart = (
    address: string,
    ask: (signal: AbortSignal, flight: () => Flight<A>) => Promise<A & { at?: number }>,
  ): Flight<A> => {
    const controller = new AbortController()
    const flight: Flight<A> = {
      mark: kept.mark(),
      left: nextStep(),
      aboard: 0,
      landed: false,
      controller,
      answer: ask(controller.signal, () => flight),
      before: flights.get(address),
    }
    flights.set(address, flight)
    const land = () => {
      flight.landed = true
      if (flights.get(address) === flight) flights.delete(address)
    }
    flight.answer.then(({ text, tag, at }: A & { at?: number }) => {
      land()
      // Those still out from before it are slower, not newer, and may not take its place.
      for (let one = flight.before; one; one = one.before) one.overtaken = true
      if (text && !flight.overtaken && mayKeep(address))
        kept.keep(
          address,
          { text, tag, size: text.length, ...(at && { at, early: flight.aboard === 0 }) },
          flight.mark,
        )
    }, land)
    return flight
  }

  return {
    join(
      address: string,
      path: string,
      query: Q,
      signal: AbortSignal,
      { since = 0 }: { since?: number } = {},
    ): Promise<A> {
      if (signal.aborted) return Promise.reject(signal.reason)
      const under = flights.get(address)
      const flight =
        under && under.mark === kept.mark() && under.left > since
          ? under
          : depart(address, (signal) => send(path, query, signal))
      flight.aboard++
      return new Promise<A>((resolve, reject) => {
        const leave = () => {
          flight.aboard--
          reject(signal.reason)
          // A moment later, not now: a page handing over to the next takes its reader away an
          // instant before the new one arrives, often to ask the same thing.
          setTimeout(() => {
            if (flight.aboard > 0 || flight.landed) return
            if (flights.get(address) === flight) flights.delete(address)
            flight.controller.abort()
          }, 0)
        }
        signal.addEventListener("abort", leave, { once: true })
        flight.answer.then(
          (answer) => {
            signal.removeEventListener("abort", leave)
            resolve(answer)
          },
          (err) => {
            signal.removeEventListener("abort", leave)
            reject(err)
          },
        )
      })
    },
    /**
     * A read that was sent before this code ran (`lib/early-reads.ts`), with the moment it was
     * answered. One that failed is asked again, properly, if somebody is waiting for it by then.
     */
    adopt(address: string, started: Promise<{ answer: A; at: number }>) {
      depart(address, (signal, flight) =>
        started.then(
          ({ answer, at }) => ({ ...answer, at }),
          (err) => {
            if (flight().aboard === 0) throw err
            return send(address, undefined as Q, signal)
          },
        ),
      )
    },
    /** For tests: how many are on their way. */
    out: () => flights.size,
  }
}

let left = Infinity

/** What an answer said is left of the account's allowance (`RateLimit-Remaining`). */
export function noteAllowance(header: string | null) {
  if (header !== null && /^\d+$/.test(header)) left = Number(header)
}

/** How many requests the account may still make at once, as the server last said. */
export const allowanceLeft = () => left
