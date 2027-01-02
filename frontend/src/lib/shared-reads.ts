import { answers, mayKeep, type Receipt } from "@/lib/answers"
import { isTransient } from "@/lib/backoff"
import { turnInputs } from "@/lib/in-turn"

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
  /** Whether the inputs to this reading still hold when it is used or remembered. */
  receipts?: Receipt[]
}

type Said = Map<string, { text: string; value: unknown }>

/** The next round of a poll begins: its answers are weighed against the last round's. */
export function newRound(reader: Reader) {
  reader.size = 0
  reader.receipts = []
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
  left: number
  current: () => boolean
  aboard: number
  landed: boolean
  controller: AbortController
  answer: Promise<A>
}

/** `send` makes the request; `path` and `query` are its own business. */
export function createFlights<A extends { text: string; tag?: string; receipt?: Receipt }, Q>(
  send: (path: string, query: Q, signal: AbortSignal) => Promise<A>,
  kept: Pick<typeof answers, "mark" | "key" | "keep" | "refused"> &
    Partial<Pick<typeof answers, "receipt" | "transientReceipt" | "retire">> = answers,
) {
  const flights = new Map<string, Flight<A>>()
  // Only identical URLs can share a request. But two URLs that write to the same cache entry
  // (notably a refresh and an ordinary read) have to agree which answer came from the later ask.
  type Group = { out: number; latest: number; refusal?: { left: number; error: unknown } }
  const pending = new Map<string, Group>()

  const track = <T>(
    address: string,
    signal: AbortSignal | undefined | null,
    ask: () => Promise<T>,
    remember?: (value: T, name: string, mark: number, valid: boolean) => void,
  ) => {
    const name = kept.key(address)
    const session = address === "/auth/session"
    const probe = session && !turnInputs(signal)
    const group: Group = pending.get(name) ?? { out: 0, latest: 0 }
    group.out++
    pending.set(name, group)
    const left = nextStep()
    const mark = kept.mark(address)
    const current = () => !signal?.aborted && mark === kept.mark(address) && left > group.latest
    const run = async () => {
      try {
        const value = await ask()
        // Attach validity at settlement. A second response can evict this answer
        // before any of the waiting readers get their next turn.
        if (!probe && group.refusal && group.refusal.left > left) throw group.refusal.error
        const valid = current()
        if (valid) group.latest = left
        if (remember) remember(value, name, mark, valid)
        else if (valid) {
          const inputs = turnInputs(signal)
          if (inputs && kept.transientReceipt) inputs.push(kept.transientReceipt(name))
          else kept.retire?.(name)
        } else if (!probe && group.latest > left)
          throw new Error("The data changed while it was being read. Try again.")
        return value
      } catch (err) {
        // A refusal passes older requests just as a valid answer does. A lost connection,
        // malformed body or rate limit says nothing about what they will find.
        const status = (err as { status?: number } | null)?.status
        if (current() && status !== undefined && !isTransient(err)) {
          group.latest = left
          group.refusal = { left, error: err }
          // useAuth decides what a refused probe means for the current
          // account. Only withdraw this input from a pending workspace save.
          if (session) kept.retire?.(name)
          else kept.refused(name, { status })
        }
        throw err
      } finally {
        if (--group.out === 0) pending.delete(name)
      }
    }
    return { left, current, answer: run() }
  }

  const depart = (
    address: string,
    ask: (signal: AbortSignal, flight: () => Flight<A>) => Promise<A & { at?: number }>,
  ): Flight<A> => {
    const controller = new AbortController()
    const flight: Flight<A> = {
      aboard: 0,
      landed: false,
      controller,
      ...track(
        address,
        controller.signal,
        () => ask(controller.signal, () => flight),
        (arrival, name, mark, valid) => {
          if (!valid) {
            arrival.receipt = { current: false }
            return
          }
          const { text, tag, at } = arrival
          if (!text || !mayKeep(address)) {
            arrival.receipt = kept.transientReceipt?.(name)
            return
          }
          kept.keep(
            name,
            {
              text,
              tag,
              size: text.length,
              ...(name !== address && { reads: [address] }),
              ...(at !== undefined && { at, early: flight.aboard === 0 }),
            },
            mark,
          )
          arrival.receipt = kept.receipt?.(name, text) ?? kept.transientReceipt?.(name)
        },
      ),
    }
    flights.set(address, flight)
    const land = () => {
      flight.landed = true
      if (flights.get(address) === flight) flights.delete(address)
    }
    flight.answer.then(land, land)
    return flight
  }

  return {
    /** A one-off GET is never joined or kept, but its refusal also rules out an older answer. */
    single<T>(address: string, signal: AbortSignal | undefined | null, ask: () => Promise<T>) {
      return track(address, signal, ask).answer
    },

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
        under && under.current() && under.left > since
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
            if (flight().aboard === 0 || !flight().current() || !isTransient(err)) throw err
            // A 429 with no wait has no automatic retry. Otherwise the transport honours
            // the document's deadline, just as it does for a reader that joins later.
            if (err?.code === "bad_response" || (err?.status === 429 && !err.retryAfterMs))
              throw err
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
