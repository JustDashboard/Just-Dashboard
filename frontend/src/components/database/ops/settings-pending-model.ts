import { plural } from "@/lib/format"
import type { DbConnection } from "@/lib/types"
import type { DbConnectionSummary } from "@/components/database/shell/types"

/**
 * What the strip at the head of a database's settings says, worked out from
 * what the pages report. No React.
 */

/** One thing on the strip, in words: its name, what happened to it, where it is changed. */
export type PendingWord = {
  name: string
  /** A literal — a parameter, a library — set in mono. */
  mono?: boolean
  /** `added`, `changed` and `removed` take git's colours; any other word is a plain tag. */
  state: string
  href?: string
  /** Only from the current authorized read, never the previous page. */
  configured?: string
  /** The exact reading behind a rounded label, held for this review only. */
  configuredRaw?: string
}

/** What one section puts on the strip. */
export type PendingReport = {
  /** Stored on the server, and read only when it next starts. */
  waiting?: PendingWord[]
  /**
   * The parameters `waiting` stands for. The page's own read of what waits
   * names a parameter; a section that says the same thing better (the
   * libraries behind `shared_preload_libraries`) takes its place.
   */
  covers?: string[]
  /** Held by a form and not saved. */
  edits?: PendingWord[]
  /** Reads the section's own state again, once a restart has ended. */
  refresh?: () => void
  /** False while the section is still reading what it would report. */
  ready?: boolean
  /** A change to the libraries also invalidates the strip's own parameter read. */
  revision?: number
}

/** The public parts of the saved address. Never retain the connection string here. */
export function settingsAddress(row: DbConnection): string {
  return JSON.stringify([row.id, row.driver, row.host, row.port, row.user, row.database])
}

export type SavedAddress = {
  address: string
  previousRow?: DbConnection
  previous?: DbConnectionSummary
}

/** Both readings must postdate the save, even if the public fields stayed the same. */
function matchingAddress(
  row: DbConnection,
  summary: DbConnectionSummary | undefined,
  saved: SavedAddress | null,
) {
  if (!summary || row === saved?.previousRow || summary === saved?.previous) return
  const address = settingsAddress(row)
  return address === settingsAddress(summary) ? address : undefined
}

/** Another edit can supersede this tab's write before its summary ever arrives. */
export function canReviewAddress(
  row: DbConnection,
  summary: DbConnectionSummary | undefined,
  saved: SavedAddress,
) {
  const address = matchingAddress(row, summary, saved)
  return Boolean(address && address !== saved.address)
}

/** A new password or option can change the target without changing the address fields. */
export function restartTarget(
  conn: DbConnection,
  summary: DbConnectionSummary | undefined,
  saved: SavedAddress | null,
): string | undefined {
  const address = matchingAddress(conn, summary, saved)
  if (!summary || !address || (saved && address !== saved.address)) return
  return JSON.stringify([
    address,
    summary.source,
    summary.container?.id,
    summary.container?.name,
    summary.unit?.name,
  ])
}

/**
 * Everything waiting and everything unsaved, each once: the parameters the
 * server marks, less the ones a section speaks for, then what the sections
 * hold, in the order they reported.
 */
export function pendingItems(
  stored: readonly PendingWord[],
  reports: readonly PendingReport[],
): { waiting: PendingWord[]; edits: PendingWord[] } {
  const covered = new Set(reports.flatMap((report) => report.covers ?? []))
  const waiting: PendingWord[] = []
  const seen = new Set<string>()
  const take = (item: PendingWord) => {
    if (seen.has(item.name)) return
    seen.add(item.name)
    waiting.push(item)
  }
  for (const report of reports) for (const item of report.waiting ?? []) take(item)
  for (const item of stored) if (!covered.has(item.name)) take(item)
  return { waiting, edits: reports.flatMap((report) => report.edits ?? []) }
}

/** The strip's headline: what waits, and what is typed beside it. */
export function pendingHeadline(waiting: number, edits: number): string {
  const stored = `${waiting} waiting for a restart`
  return edits > 0 ? `${stored} · ${plural(edits, "unsaved change")}` : stored
}

/**
 * What waited the last time a settings page of this database knew, kept for
 * as long as the dashboard is open. The strip is drawn from it on the first
 * paint of the next page, so going from one settings page to another does not
 * bring the strip in a moment after the page and push the page down.
 */
const remembered = new Map<number, PendingWord[]>()

export function rememberWaiting(id: number, waiting: readonly PendingWord[]) {
  remembered.set(
    id,
    waiting.map(({ name, mono, state, href }) => ({ name, mono, state, href })),
  )
}

export function rememberedWaiting(id: number): PendingWord[] | undefined {
  return remembered.get(id)
}
