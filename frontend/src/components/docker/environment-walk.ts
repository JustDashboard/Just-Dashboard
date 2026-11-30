import type { DeploymentSummary } from "@/lib/types"
import type { UnnamedEnvironment } from "@/components/docker/containers"

/**
 * How the Containers list finds the staging and preview environments the
 * fleet does not name (`use-other-environments.ts`), kept apart from the hook
 * so the walk's choices can be tested without a browser.
 *
 * No read names an environment by its id alone: what there is lists one
 * project's environments (`/deploy/{id}/environments`, production and
 * staging) and its previews (`/deploy/{id}/previews`). So the projects are
 * asked in turn. Three things keep that walk from costing a server with many
 * projects more than it has to:
 *
 * - an id whose containers carry `io.just-dashboard.preview` is looked for
 *   among previews only, and any other among environments only, which is one
 *   read a project rather than two;
 * - a project that has answered for an id is not asked about it again in
 *   this tab, since an environment never changes project: an id nobody named
 *   is asked of nobody until the fleet holds a project that has not answered,
 *   one made since;
 * - the reads go `WALK_BURST` at a time with `WALK_PAUSE_MS` between, well
 *   under the session's API burst (120, refilled at 10 a second), which every
 *   tab's polls share with the walk.
 *
 * A read that failed on the way (a 502 while the backend restarts, a 429) is
 * not an answer: that project is asked again about those ids once
 * `RETRY_MS` is up.
 */

/** One read of the walk: a project's environments or its previews, for the ids it may name. */
export type WalkRead = {
  project: DeploymentSummary
  read: "environments" | "previews"
  ids: number[]
}

/** What a tab has learnt from its walks. */
export type WalkMemory = {
  /** `project:id` pairs whose project answered without naming the id. */
  answered: Set<string>
  /** `project:id` pairs whose project's read failed on the way, and when. */
  failedAt: Map<string, number>
}

/** Reads sent together before the walk waits. */
export const WALK_BURST = 20
/** The wait between one `WALK_BURST` and the next. */
export const WALK_PAUSE_MS = 3_000
/** How long after a failed read its project is asked again. */
export const RETRY_MS = 60_000

export function pairKey(project: number, id: number) {
  return `${project}:${id}`
}

/**
 * The reads still worth making for `wanted`, in the fleet's order, a
 * project's environments before its previews; and when a project skipped
 * because its read failed lately may be asked again.
 */
export function planWalk(
  wanted: UnnamedEnvironment[],
  projects: DeploymentSummary[],
  memory: WalkMemory,
  now: number,
): { reads: WalkRead[]; wakeAt?: number } {
  const reads: WalkRead[] = []
  let wakeAt: number | undefined
  for (const project of projects) {
    for (const read of ["environments", "previews"] as const) {
      const ids: number[] = []
      for (const { id, preview } of wanted) {
        if (preview !== (read === "previews")) continue
        const key = pairKey(project.id, id)
        if (memory.answered.has(key)) continue
        const failed = memory.failedAt.get(key)
        if (failed !== undefined && now - failed < RETRY_MS) {
          wakeAt = Math.min(wakeAt ?? Infinity, failed + RETRY_MS)
          continue
        }
        ids.push(id)
      }
      if (ids.length > 0) reads.push({ project, read, ids })
    }
  }
  return { reads, wakeAt }
}

/** When the walk's `index`-th read may go, for a walk that began at `start`. */
export function readTime(index: number, start: number) {
  return start + Math.floor(index / WALK_BURST) * WALK_PAUSE_MS
}

/**
 * What one read's answer teaches: the ids it was asked for that it did not
 * name are not that project's. A read that failed on the way teaches nothing
 * but when it failed; one the server refused (a project since gone, a reader
 * its Deploy refuses) is that project's answer, and names nothing.
 */
export function noteAnswer(
  memory: WalkMemory,
  read: WalkRead,
  answer: { named: ReadonlySet<number> } | { transient: boolean },
  now: number,
) {
  for (const id of read.ids) {
    const key = pairKey(read.project.id, id)
    if ("transient" in answer && answer.transient) {
      memory.failedAt.set(key, now)
      continue
    }
    memory.failedAt.delete(key)
    if (!("named" in answer) || !answer.named.has(id)) memory.answered.add(key)
  }
}
