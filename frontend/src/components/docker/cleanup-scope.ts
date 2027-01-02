import { answers } from "@/lib/answers"
import { get, post } from "@/lib/api"
import { writes } from "@/lib/in-turn"
import type { CleanupCategory, CleanupPreview, PruneReport } from "@/lib/types"
import { cleanupReach, RECLAIM_KINDS, reclaimTotal } from "@/components/docker/images"

const cleanup = "/docker/cleanup"
export const cleanupPreview = `${cleanup}/preview`
const kinds = new Set([...RECLAIM_KINDS, "networks", "volumes"])

/** Volumes always need an explicit choice, even if a preview recommends them. */
export function cleanupSelection(
  categories: CleanupCategory[],
  picked: ReadonlySet<string> | null,
) {
  return new Set(
    categories
      .filter(
        (c) =>
          c.items > 0 &&
          (picked ? picked.has(c.key) : c.recommended && !c.destroys && c.key !== "volumes"),
      )
      .map((c) => c.key),
  )
}

/**
 * Draw and submit the same categories. The unused images sweep necessarily includes
 * untagged images, even when that box was left out. It can be empty, but a missing
 * reading, an ambiguous key or an empty category explicitly chosen cannot be confirmed.
 */
export function cleanupScope(
  categories: CleanupCategory[] | undefined,
  selected: ReadonlySet<string>,
) {
  const reach = cleanupReach(selected)
  const rows = (categories ?? []).filter((c) => reach.has(c.key))
  const chosen = rows.filter((c) => c.items > 0)
  const valid =
    chosen.length > 0 &&
    rows.length === reach.size &&
    new Set(rows.map((c) => c.key)).size === reach.size &&
    rows.every(
      (c) =>
        kinds.has(c.key) &&
        (c.items > 0 || (c.items === 0 && !selected.has(c.key))) &&
        (c.key !== "volumes" || c.destroys),
    )
  // A new estimate or a different order does not change the sweep. The names
  // the preview gives, its warning and the number it can remove do.
  const comesTo = valid
    ? JSON.stringify(
        [...chosen]
          .sort((a, b) => a.key.localeCompare(b.key))
          .map(({ key, label, destroys, cost, items, examples }) => [
            key,
            label,
            destroys,
            cost,
            items,
            [...examples].sort(),
          ]),
      )
    : undefined
  return {
    chosen,
    keys: chosen.map((c) => c.key),
    comesTo,
    total: reclaimTotal(chosen, reach),
    destroys: reach.has("volumes") || chosen.some((c) => c.destroys),
  }
}

export type CleanupScope = ReturnType<typeof cleanupScope>

/** The poll can be minutes old by the time the reader presses Remove. */
export async function sendCleanup(reviewed: CleanupScope, phrase?: string) {
  const changed = "The cleanup changed. Review what will be removed and try again."
  if (!reviewed.comesTo) throw new Error(changed)
  const session = answers.session()
  const current = await writes.inTurn(
    [cleanup],
    (signal) => get<CleanupPreview>(cleanupPreview, undefined, signal),
    { session, mark: answers.mark },
  )
  const checked = cleanupScope(current?.categories, new Set(reviewed.keys))
  if (checked.comesTo !== reviewed.comesTo) throw new Error(changed)
  session.throwIfAborted()
  return post<{ reports: PruneReport[]; reclaimed: number }>(
    cleanup,
    { categories: reviewed.keys },
    { confirm: phrase, signal: session },
  )
}
