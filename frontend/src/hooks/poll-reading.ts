import type { Receipt } from "@/lib/answers"
import { isTransient } from "@/lib/backoff"

/**
 * What a poll has to show at one moment.
 *
 * `answered` says whether the server has said anything of it since the poll set off. Data without
 * it is what the same read said the last time (`lib/recall.ts`): it may be drawn, and nothing may
 * be decided on it.
 */
export type Reading<T> = {
  data?: T
  error?: Error
  lastSuccess?: number
  /** Where its request stands among what this tab asked and did (`nextStep`). None if remembered. */
  asked?: number
  /** What this tab had changed when the request for it set off (`answers.mark`). */
  mark?: number
  receipts?: Receipt[]
  answered: boolean
}

export const stillCurrent = ({ receipts }: Pick<Reading<unknown>, "receipts">) =>
  !receipts || receipts.every((receipt) => receipt.current)

const marks = new WeakMap<object, number>()

/** Notes of an answer what this tab had changed when the request for it set off. */
export function noteMark(answer: unknown, mark: number) {
  if (typeof answer === "object" && answer !== null) marks.set(answer, mark)
}

/**
 * That of an answer, for whoever was handed the answer and not the poll it is from. A form that was
 * saved goes by it: an answer that was asked for before the save had ended may be the picture from
 * before it. One nobody asked for now, as a remembered one, is before everything.
 */
export const markOf = (answer: object | undefined) => (answer && marks.get(answer)) ?? -1

/**
 * Of the answers one form is filled from, the one that was asked for first. What a save did is to be
 * seen in the form once each of them was asked for after it.
 */
export const earliest = (...from: (object | undefined)[]) =>
  from.reduce((first, answer) => (markOf(answer) < markOf(first) ? answer : first))

/**
 * Whether a failed request leaves its question open: nothing came back, or a proxy's bare 502, or
 * the limiter's "not now".
 *
 * A 5xx in the dashboard's own words, one with a code, is an answer. A database that is down is
 * said to be for as long as it is down, and what was read of it before must neither stand in the
 * place of that nor hold back the command that starts it again.
 */
export function leavesOpen(err: unknown): boolean {
  if (!isTransient(err)) return false
  const { status, code } = err as { status?: unknown; code?: unknown }
  if (typeof status !== "number" || status === 429) return true
  return code === undefined || code === "unknown" || code === "bad_response"
}

/**
 * What is left of a reading when the read after it failed.
 *
 * An answer of this poll's own stays, with the failure beside it. So does a remembered one when
 * the server did not get to answer, but a failure is not the server saying that it still holds: it
 * goes on waiting for its answer. One the server refused, or says it cannot read any more, is
 * dropped.
 */
export function afterFailure<T>(last: Reading<T>, err: unknown, asked?: number): Reading<T> {
  const error = err instanceof Error ? err : new Error(String(err))
  // An outage can leave the last reading on screen. Loss of access or disappearance
  // cannot leave it there, or an idle shared poll would offer it to the next page.
  const status = (err as { status?: number } | null)?.status
  if (status === 401 || status === 403 || status === 404 || status === 410)
    return { error, answered: true, asked }
  if (last.answered || last.lastSuccess === undefined)
    return {
      data: last.data,
      lastSuccess: last.lastSuccess,
      asked: last.asked,
      receipts: last.receipts,
      error,
      answered: true,
    }
  if (!leavesOpen(err)) return { error, answered: true }
  return { ...last, error, answered: false }
}

/**
 * Whether a write may be built on this reading, or has to ask for a newer one (`PollState.fresh`):
 * the server said it since the page opened, has not failed to repeat it, that was not long ago, and
 * nothing was changed since it was asked for. The last is the person's own write before this one:
 * the page reads again after it, and until that lands its rows are the ones from before.
 */
export const inHand = (reading: Reading<unknown>, within: number, now: number, changes: number) =>
  reading.answered &&
  !reading.error &&
  reading.mark === changes &&
  now - (reading.lastSuccess ?? 0) < within &&
  stillCurrent(reading)
