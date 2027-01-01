import { get } from "@/lib/api"
import { GONE } from "@/lib/current-row"
import type { GitStash } from "@/lib/types"

/**
 * The number a stash has by now, for the verb that is being sent for it. Git counts stashes from
 * the newest, so one that was made since the list was read moves each of them on by one, and the
 * old number drops another one's work.
 */
export async function stashPlace(repoPath: string, stash: Pick<GitStash, "sha">): Promise<number> {
  const now = (await get<GitStash[]>("/git/stashes", { path: repoPath })).find(
    (one) => one.sha === stash.sha,
  )
  if (!now) throw new Error(GONE)
  return now.index
}
