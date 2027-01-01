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
  answered: boolean
}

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
export function afterFailure<T>(last: Reading<T>, err: unknown): Reading<T> {
  const error = err instanceof Error ? err : new Error(String(err))
  if (last.answered || last.lastSuccess === undefined)
    return {
      data: last.data,
      lastSuccess: last.lastSuccess,
      asked: last.asked,
      error,
      answered: true,
    }
  if (!leavesOpen(err)) return { error, answered: true }
  return { data: last.data, lastSuccess: last.lastSuccess, error, answered: false }
}

/**
 * Whether a write may be built on this reading, or has to ask for a newer one (`PollState.fresh`):
 * the server said it since the page opened, has not failed to repeat it, that was not long ago, and
 * nothing was changed since it was asked for. The last is the person's own write before this one:
 * the page reads again after it, and until that lands its rows are the ones from before.
 */
export const inHand = (
  { answered, error, lastSuccess = 0, mark }: Reading<unknown>,
  within: number,
  now: number,
  changes: number,
) => answered && !error && mark === changes && now - lastSuccess < within
