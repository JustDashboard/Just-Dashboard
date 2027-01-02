"use client"

import { useCallback, useState } from "react"
import type { PollState } from "@/hooks/use-poll"
import { nextStep } from "@/lib/shared-reads"

type Held<T> = { value: T; step: number }

/** The press's answer while nothing asked after it has come, and otherwise what the poll says. */
export const newerOf = <T>(
  poll: Pick<PollState<T>, "data" | "asked">,
  held: Held<T> | undefined,
): T | undefined => (held && (poll.asked ?? 0) < held.step ? held.value : poll.data)

/**
 * What a poll reads, and what a press answered until the poll has asked again.
 *
 * A route that changes something answers with the state it left, and the page draws that at once.
 * The poll beside it may have a request on its way which the server answered before the press. It
 * lands later and is older, so the two go by the order they were asked in and not by the one they
 * came in: after Cancel the page went back to the request that had just been cancelled until the
 * next round, three seconds later. The clock cannot tell them apart either. Two answers can come
 * within one millisecond, and a clock that is set back would hold the page on the press's answer
 * for as long as it was set back.
 */
export function useAdopted<T>(
  poll: Pick<PollState<T>, "data" | "asked">,
): [T | undefined, (value: T) => void] {
  const [held, setHeld] = useState<Held<T>>()
  // Once superseded, a press must not return if the poll later loses its answer.
  if (held && (poll.asked ?? 0) >= held.step) setHeld(undefined)
  // From now and not from when the press was sent: a read that left in between may have been
  // answered before the press was.
  const adopt = useCallback((value: T) => setHeld({ value, step: nextStep() }), [])
  return [newerOf(poll, held), adopt]
}
