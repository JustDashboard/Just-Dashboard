import type { PollState } from "@/hooks/use-poll"
import { get, post } from "@/lib/api"
import { GONE } from "@/lib/current-row"
import type { GitResult, GitStash, GitStatus } from "@/lib/types"
import { changesTarget, checkChanges } from "./change-target"

/**
 * The number a stash has by now, for the verb that is being sent for it. Git counts stashes from
 * the newest, so one that was made since the list was read moves each of them on by one, and the
 * old number drops another one's work.
 */
export async function stashPlace(path: string, stash: Pick<GitStash, "sha">, signal: AbortSignal) {
  const now = (await get<GitStash[]>("/git/stashes", { path }, signal)).find(
    (one) => one.sha === stash.sha,
  )
  signal.throwIfAborted()
  if (!stash.sha || !now) throw new Error(GONE)
  return now.index
}

export async function stashDiff(path: string, stash: GitStash, signal: AbortSignal) {
  const index = await stashPlace(path, stash, signal)
  // The number may have been reused since the previous preview, even in this tab.
  return get<{ diff: string }>("/git/stash/diff", { path, index, sha: stash.sha }, signal)
}

export async function applyStash(
  path: string,
  status: PollState<GitStatus>,
  session: AbortSignal,
  stash: GitStash,
  action: "apply" | "pop" | "latest",
) {
  const index = await stashPlace(path, stash, session)
  if (action === "latest" && index !== 0)
    throw new Error("The latest stash changed. Review the list before trying again.")
  const query = { ...(await checkChanges(path, status, session, changesTarget)), sha: stash.sha }
  return action === "latest"
    ? post<GitResult>("/git/stash/pop", undefined, { query })
    : post<GitResult>("/git/stash/apply", { index, pop: action === "pop" }, { query })
}
