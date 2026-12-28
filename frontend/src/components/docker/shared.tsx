"use client"

import type { useConfirm } from "@/components/confirm-dialog"
import { surfacePress } from "@/lib/choice-press"

/**
 * The small things every Docker tab needs: the confirmation opener handed down
 * from the page, the inventory row handler and the database warning.
 *
 * The tabs used to live in the page component alongside it — five independent
 * bodies, each with its own poll, dialogs and table, in one 880-line file.
 * They now share the panel primitives with the rest of the product, so what is
 * left here is only what genuinely crosses between them.
 */

/** The confirm() opener from useConfirm, passed down from the page. */
export type ConfirmFn = ReturnType<typeof useConfirm>["confirm"]

/** Wide inventories delegate presses to the row group. Narrow rows use the same item key. */
export function pressInventoryRow(
  event: React.MouseEvent<HTMLElement>,
  onOpen: (id: string) => void,
  prefix = "",
) {
  const row = (event.target as Element).closest<HTMLElement>("[data-workspace-item]")
  const item = row?.dataset.workspaceItem
  if (!row || !item || !item.startsWith(prefix) || !event.currentTarget.contains(row)) return
  // Only a row named by a link has a destination for a modified click.
  const link = row.querySelector("a[data-workspace-primary]")
  surfacePress(event, () => onOpen(item.slice(prefix.length)), {
    href: link?.getAttribute("href") ?? undefined,
  })
}

/**
 * Names that suggest storage holds a database's own files.
 *
 * A guess, and treated as one: it decides whether a warning is shown, never
 * whether an action is allowed. Getting it wrong in one direction costs a
 * sentence somebody did not need; in the other it costs a corrupted database,
 * so it leans towards warning.
 */
const DATABASE_HINTS =
  /(postgres|mysql|mariadb|mongo|redis|elastic|clickhouse|cassandra|influx|couch)/i

export function looksLikeDatabase(...hints: (string | undefined)[]): boolean {
  return hints.some((hint) => hint !== undefined && DATABASE_HINTS.test(hint))
}
