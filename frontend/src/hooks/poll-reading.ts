import { isTransient } from "@/lib/backoff"

/**
 * What a poll has to show at one moment.
 *
 * `answered` says whether the server has said anything of it since the poll set off. Data without
 * it is what the same read said the last time (`lib/recall.ts`): it may be drawn, and nothing may
 * be decided on it.
 */
export type Reading<T> = { data?: T; error?: Error; lastSuccess?: number; answered: boolean }

/**
 * What is left of a reading when the read after it failed.
 *
 * An answer of this poll's own stays, with the failure beside it. So does a remembered one when
 * the server did not get to answer, but a failure is not the server saying that it still holds: it
 * goes on waiting for its answer. One the server refused is dropped.
 */
export function afterFailure<T>(last: Reading<T>, err: unknown): Reading<T> {
  const error = err instanceof Error ? err : new Error(String(err))
  if (last.answered || last.lastSuccess === undefined)
    return { data: last.data, lastSuccess: last.lastSuccess, error, answered: true }
  if (!isTransient(err)) return { error, answered: true }
  return { data: last.data, lastSuccess: last.lastSuccess, error, answered: false }
}

/**
 * Whether a write may be built on this reading, or has to ask for a newer one (`PollState.fresh`):
 * the server said it since the page opened, has not failed to repeat it, and that was not long ago.
 */
export const inHand = (
  { answered, error, lastSuccess = 0 }: Reading<unknown>,
  within: number,
  now: number,
) => answered && !error && now - lastSuccess < within
