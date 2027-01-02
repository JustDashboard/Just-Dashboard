import type { PollState } from "@/hooks/use-poll"
import { openWhenRead } from "@/lib/opening"

/**
 * One row of a list as the server has it now, for whatever sends it back or fills a form with it.
 *
 * A page is drawn with what it said the last time while its reads are on their way, and a list
 * that polls is always a little old. A switch that saves its whole row would put back every field
 * somebody changed since, and so would a form filled from it. So neither takes the row on screen:
 * it asks for the row when it is pressed, and gets the one in hand while that is new enough
 * (`PollState.fresh`).
 */
export type CurrentRow<R> = (row: R, wanted?: "write" | "editor") => Promise<R>

export const GONE = "It was removed since this page read it"

/** The rows of a poll by what tells them apart, their `id` unless `key` says otherwise. */
export function currentRow<T, R>(
  { fresh }: Pick<PollState<T>, "fresh">,
  rows: (answer: T) => readonly R[] | null | undefined,
  key: (row: R) => unknown = (row) => (row as { id: unknown }).id,
): CurrentRow<R> {
  return async (row, wanted) => {
    const now = rows(await fresh(wanted))?.find((one) => key(one) === key(row))
    if (!now) throw new Error(GONE)
    return now
  }
}

/**
 * The same row as the list on screen has it now, for the words of a question that was asked on it.
 * One that is gone from the list is said as it was: whatever is sent for it is refused.
 */
export const asListed = <R>(
  rows: readonly R[] | null | undefined,
  row: R,
  key: (row: R) => unknown = (row) => (row as { id: unknown }).id,
): R => rows?.find((one) => key(one) === key(row)) ?? row

/** Opens an editor on a row as the server has it, for the press that is being handled. */
export const editCurrent = <R>(current: CurrentRow<R>, row: R, open: (row: R) => void) =>
  openWhenRead(() => current(row, "editor"), open)

/**
 * A list somebody edited, sent as what they did to it: what they added and took away is done to
 * the list as it is now. The list they started from may have gained or lost a line since.
 */
export function reapply<T>(before: readonly T[], edited: readonly T[], now: readonly T[]): T[] {
  const removed = before.filter((one) => !edited.includes(one))
  const added = edited.filter((one) => !before.includes(one) && !now.includes(one))
  return [...now.filter((one) => !removed.includes(one)), ...added]
}
