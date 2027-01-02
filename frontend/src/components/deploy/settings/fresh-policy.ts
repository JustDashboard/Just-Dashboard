import { answers } from "@/lib/answers"
import { ApiError, errorMessage, get } from "@/lib/api"
import { writes } from "@/lib/in-turn"

// These forms project the policy to scalar fields. Unlike a plan with omitted defaults, an
// absent answer for a switch is not evidence that the switch is still off.
type Terms = Record<string, boolean | string | number>

/**
 * These PUTs replace every term without a revision check. Ask the server even when the poll has
 * just answered, in the same turn as the write. Compare only what the form replaces: a scan or a
 * watch may have moved on without its policy changing. A refusal leaves the draft for review.
 */
export async function freshPolicy<T>(
  path: string,
  saved: Terms,
  terms: (answer: T) => Terms | undefined,
  {
    writePath = path,
    session = answers.session(),
  }: { writePath?: string; session?: AbortSignal } = {},
): Promise<T> {
  const paths = path === writePath ? [path] : [path, writePath]
  let answer: T
  let current: Terms | undefined
  try {
    answer = await writes.inTurn(paths, (signal) => get<T>(path, undefined, signal), {
      session,
      mark: answers.mark,
    })
    current = answer == null ? undefined : terms(answer)
  } catch (error) {
    // Nothing was sent. Even a dropped GET is a definite refusal to the draft, never a lost PUT.
    throw new ApiError(0, "policy_unread", errorMessage(error))
  }
  if (
    !current ||
    Object.keys(current).length !== Object.keys(saved).length ||
    Object.entries(current).some(([key, value]) => value == null || value !== saved[key])
  )
    throw new ApiError(
      409,
      "policy_changed",
      "Somebody changed it meanwhile. Look at it again, then save.",
    )
  return answer
}
