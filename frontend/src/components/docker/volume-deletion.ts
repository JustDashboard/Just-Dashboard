import { answers } from "@/lib/answers"
import { ApiError, del, get, post } from "@/lib/api"
import { writes } from "@/lib/in-turn"
import type { VolumeDetail } from "@/lib/types"
import { pruneShare, volumeDeletion, volumeIdentity } from "@/components/docker/volumes"

const list = "/docker/volumes/"
const pathOf = (volume: VolumeDetail) => list + encodeURIComponent(volume.name)

/** Unlike individual deletion, Docker's prune cannot leave out an unreviewed volume. */
export function pruneProblem(reviewed: readonly VolumeDetail[], current: readonly VolumeDetail[]) {
  if (current.some((v) => v.usersUnread)) return "Docker could not check which volumes are mounted."
  const { volumes } = pruneShare(current)
  if (volumes.some((v) => !v.createdAt)) return "Docker could not identify every unused volume."
  const { skipped, comesTo } = volumeDeletion(reviewed, volumes)
  if (!reviewed.length || skipped.length || comesTo || reviewed.length !== volumes.length)
    return "The unused volumes changed. Cancel and review Reclaim again."
}

export async function pruneReviewedVolumes(reviewed: VolumeDetail[], phrase?: string) {
  const session = answers.session()
  const current = await writes.inTurn(
    [list],
    (signal) => get<VolumeDetail[]>(list, undefined, signal),
    { session, mark: answers.mark },
  )
  const problem = pruneProblem(reviewed, current)
  if (problem) throw new Error(problem)
  session.throwIfAborted()
  return post<{ spaceReclaimed: number; items: string[] }>("/docker/volumes/prune", undefined, {
    confirm: phrase,
    signal: session,
  })
}

/**
 * Docker deletes by name. Check all the names on the question before acting on any of them.
 * The second and later removals, including retries after a rate limit, may have waited a long
 * time since that check, so inspect each again in its own turn.
 */
export async function prepareVolumeDeletion(
  confirmed: VolumeDetail[],
  refresh: () => void,
  fromList = false,
) {
  const session = answers.session()
  // Keep the reviewed rows for the entire paced run. Its caller supplies
  // which name goes next, never another identity for that name.
  const reviewed = new Map(confirmed.map((row) => [row.name, { ...row }]))
  const changed = "The volumes changed. Review them before deleting."
  if (!reviewed.size || reviewed.size !== confirmed.length) throw new Error(changed)
  const check = async (rows: VolumeDetail[], useList: boolean) => {
    try {
      // Check the page's own address so a newer poll can supersede this read,
      // including a refusal or a replacement of the only row chosen.
      const current = await writes.inTurn(
        [list],
        async (signal) =>
          useList
            ? get<VolumeDetail[]>(list, undefined, signal)
            : [await get<VolumeDetail>(pathOf(rows[0]), undefined, signal)],
        { session, mark: answers.mark },
      )
      const { skipped, comesTo } = volumeDeletion(rows, current)
      if (skipped.length || comesTo) throw new Error(changed)
    } catch (error) {
      if (!session.aborted) refresh()
      throw error
    }
  }
  await check([...reviewed.values()], fromList || reviewed.size > 1)
  let first = true
  return async ({ name }: VolumeDetail, phrase?: string) => {
    const volume = reviewed.get(name)
    if (!volume) throw new Error(changed)
    if (!first) await check([volume], false)
    first = false
    session.throwIfAborted()
    try {
      return await del(pathOf(volume), {
        body: { expected: volumeIdentity(volume) },
        confirm: phrase,
        signal: session,
      })
    } catch (error) {
      // A budget refusal precedes the handler. The retry checks the name itself.
      if (!session.aborted && !(error instanceof ApiError && error.status === 429)) refresh()
      throw error
    }
  }
}
