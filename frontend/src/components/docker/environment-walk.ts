import { isTransient } from "@/lib/backoff"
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
 * - a project whose read has answered for an id is not asked about it again
 *   by that read in this tab, since an environment never changes project: an
 *   id nobody named is asked of nobody until the fleet holds a project that
 *   has not answered, one made since, or until its containers say it is a
 *   preview after all;
 * - the reads go `WALK_BURST` at a time with `WALK_PAUSE_MS` between, well
 *   under the session's API burst (120, refilled at 10 a second), which every
 *   tab's polls share with the walk.
 *
 * A read that failed on the way (a 502 while the backend restarts, a 429) is
 * not an answer: it is asked again `RETRY_MS` later, then twice that, up to
 * `RETRY_MAX_MS`, and after `RETRIES` failures in a row not again in the tab.
 * The tab forgets all of it when its account signs out (`forgetTab`).
 */

/** One read of the walk: a project's environments or its previews, for the ids it may name. */
export type WalkRead = {
  project: DeploymentSummary
  read: "environments" | "previews"
  ids: number[]
}

/** What a tab has learnt from its walks. */
export type WalkMemory = {
  /** `project:read:id` keys whose read answered without naming the id. */
  answered: Set<string>
  /** `project:read:id` keys whose read failed on the way: when it last did, and how many times in a row. */
  failed: Map<string, { at: number; count: number }>
}

/** An environment a walk named: which project's, as the fleet had it then, and which of its environments. */
export type NamedEnvironment = { projectId: number; project: DeploymentSummary; name: string }

/**
 * Everything a tab keeps between walks, and which account's it is: `forgetTab`
 * bumps `generation`, and a walk that began before it writes nothing after.
 */
export type TabMemory = WalkMemory & { named: Map<number, NamedEnvironment>; generation: number }

/** Reads sent together before the walk waits. */
export const WALK_BURST = 20
/** The wait between one `WALK_BURST` and the next. */
export const WALK_PAUSE_MS = 3_000
/** How long after a failed read it is asked again, the first time. */
export const RETRY_MS = 60_000
/** The longest wait between two tries of a read that keeps failing. */
export const RETRY_MAX_MS = 15 * 60_000
/** Failures in a row after which a read is not tried again in the tab. */
export const RETRIES = 5

export function createTabMemory(): TabMemory {
  return { named: new Map(), answered: new Set(), failed: new Map(), generation: 0 }
}

/** Drops what a tab learnt: the next account to sign in may read what this one could not, or not. */
export function forgetTab(tab: TabMemory) {
  tab.named.clear()
  tab.answered.clear()
  tab.failed.clear()
  tab.generation += 1
}

/**
 * Keeps a name a read found, unless the tab was forgotten since the walk
 * began (`generation`): an answer asked for by the account that signed out
 * is not the next one's. Whether it was kept.
 */
export function rememberName(
  tab: TabMemory,
  generation: number,
  id: number,
  named: NamedEnvironment,
): boolean {
  if (tab.generation !== generation) return false
  tab.named.set(id, named)
  return true
}

export function pairKey(project: number, read: WalkRead["read"], id: number) {
  return `${project}:${read}:${id}`
}

/** How long after its `count`-th failure in a row a read is tried again: doubling, to a ceiling. */
export function retryAfter(count: number) {
  return Math.min(RETRY_MS * 2 ** Math.max(count - 1, 0), RETRY_MAX_MS)
}

/**
 * The reads still worth making for `wanted`, in the fleet's order, a
 * project's environments before its previews; and when a read skipped
 * because it failed lately may be tried again.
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
        const key = pairKey(project.id, read, id)
        if (memory.answered.has(key)) continue
        const failed = memory.failed.get(key)
        if (failed !== undefined) {
          if (failed.count >= RETRIES) continue
          const due = failed.at + retryAfter(failed.count)
          if (now < due) {
            wakeAt = Math.min(wakeAt ?? Infinity, due)
            continue
          }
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
 * What a read that threw teaches (`noteAnswer`): nothing for a 401, which is
 * the session gone (a sign-out racing the walk, a session that ran out), no
 * refusal of this project, and noted as one it hid the name from the same
 * account signed in again; else whether it failed on the way.
 */
export function failedAnswer(error: unknown): { transient: boolean } | undefined {
  if ((error as { status?: unknown } | null)?.status === 401) return undefined
  return { transient: isTransient(error) }
}

/**
 * What one read's answer teaches: the ids it was asked for that it did not
 * name are not that project's. A read that failed on the way teaches nothing
 * but when it failed, and how many times; one the server refused (a project
 * since gone, a reader its Deploy refuses) is that project's answer, and
 * names nothing.
 */
export function noteAnswer(
  memory: WalkMemory & { generation?: number },
  read: WalkRead,
  answer: { named: ReadonlySet<number> } | { transient: boolean },
  now: number,
  generation = memory.generation,
) {
  // Asked for by an account that has signed out since: no answer of this one's.
  if (generation !== memory.generation) return
  for (const id of read.ids) {
    const key = pairKey(read.project.id, read.read, id)
    if ("transient" in answer && answer.transient) {
      memory.failed.set(key, { at: now, count: (memory.failed.get(key)?.count ?? 0) + 1 })
      continue
    }
    memory.failed.delete(key)
    if (!("named" in answer) || !answer.named.has(id)) memory.answered.add(key)
  }
}
