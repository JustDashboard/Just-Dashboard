import { bytes, plural } from "@/lib/format"
import type { DbDriver } from "@/lib/types"
import type { DotTone } from "@/components/status-dot"
import {
  EMPTY_CONNECT_FIELDS,
  composeDsn,
  pastedDsn,
  type ConnectFields,
} from "@/components/database/connect/dsn"
import type {
  DbCopyProgress,
  DbImport,
  DbImportLive,
  DbImportMode,
  DbImportStatus,
  DbSlotLag,
  DbSubscriptionState,
} from "@/components/database/import/types"

/**
 * What the import page says about an import, kept out of the components so it
 * can be tested with no server: the spine's steps, how far along a copy is,
 * and the words for a table's state and for how far behind the target is.
 */

/** What a publication, a subscription and a slot may be called. */
export const IMPORT_NAME = /^[a-z_][a-z0-9_]{0,49}$/

export function importNameProblem(name: string): string | undefined {
  if (IMPORT_NAME.test(name.trim())) return undefined
  return "Lowercase letters, digits and underscores, starting with a letter or an underscore, at most 50."
}

/** The steps of the sequence an import is, from the state the server keeps. */
export function importSteps(mode: DbImportMode): { key: string; label: string }[] {
  const steps = [
    { key: "source", label: "Source" },
    { key: "plan", label: "Plan" },
    { key: "copy", label: "Copy" },
  ]
  return mode === "replication" ? [...steps, { key: "cutover", label: "Cutover" }] : steps
}

/** One answer for the question, progress and command. A poll can fail with
 * yesterday's good reading still on screen. Keep those facts, but never ask
 * for a cutover on their strength. */
export function importStage(
  mode: DbImportMode,
  inspected: boolean,
  live?: DbImportLive,
  read: "current" | "loading" | "failed" = "current",
) {
  const steps = importSteps(live?.import.mode ?? mode)
  const stage = (step: number, question: string, note = "", ready = false) => ({
    steps,
    step,
    question,
    note,
    ready,
  })
  if (!live)
    return inspected
      ? stage(1, "How should it come over?")
      : stage(0, "Where is the database coming from?")
  const { status } = live.import
  if (status === "done") return stage(steps.length, "Is it all here?")
  if (status === "failed" || status === "cancelled") return stage(2, "What happened?")
  const copy = (note: string) => stage(2, "How far has it got?", note)
  if (live.import.mode === "stream" || status === "running")
    return copy("It carries on if you leave this page.")
  if (status === "cutting")
    return stage(
      3,
      "How is the cutover going?",
      "Waiting for the last changes, setting the sequences and removing the subscription.",
    )
  if (read === "loading") return copy("Checking the subscription and lag…")
  if (read === "failed") return copy("Refresh the import before cutting over.")
  const { subscription, lag } = live
  if (canCutOver(live))
    return lag?.bytes === 0
      ? stage(3, "Ready to cut over?", "Stop writes to the source before cutting over.", true)
      : stage(
          3,
          "Ready for the final catch-up?",
          "Stop writes to the source first. Cutover waits up to 15 minutes for the last changes.",
          true,
        )
  if (!subscription?.exists) return copy("Check the subscription on this server before continuing.")
  if (!subscription.enabled || !subscription.applying || (lag?.exists && !lag.active))
    return copy("Replication is paused. Check the subscription and its worker before continuing.")
  const waiting = subscription.tables.length - subscription.ready
  if (waiting > 0)
    return copy(
      `${waiting} ${waiting === 1 ? "table is" : "tables are"} still being copied. Wait for all tables to catch up.`,
    )
  if (!subscription.tables.length) return copy("Waiting for the first tables.")
  if (live.sourceError || !lag?.exists)
    return copy("Wait for the source to report its replication lag.")
  return copy("Wait for the target to confirm its position on the source.")
}

/** The word for where an import is, and the dot it wears. */
export function statusWords(status: DbImportStatus): { word: string; tone: DotTone } {
  switch (status) {
    case "running":
      return { word: "running", tone: "running" }
    case "replicating":
      return { word: "replicating", tone: "running" }
    case "cutting":
      return { word: "cutting over", tone: "notice" }
    case "done":
      return { word: "done", tone: "running" }
    case "failed":
      return { word: "failed", tone: "danger" }
    case "cancelled":
      return { word: "stopped", tone: "stopped" }
  }
}

/** An import is still holding something on a server. */
export function isLive(status: DbImportStatus): boolean {
  return status === "running" || status === "replicating" || status === "cutting"
}

/** Where from, and where to, as a line. */
export function importTitle(imp: Pick<DbImport, "source" | "database">): string {
  const from = imp.source.database
    ? `${imp.source.database} on ${imp.source.address}`
    : imp.source.address
  return `${from} → ${imp.database}`
}

/** What the target's database could be called, from the source's. */
export function suggestedDatabase(source: string, taken: readonly string[]): string {
  const base = source.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "imported"
  const start = /^[A-Za-z_]/.test(base) ? base : `db_${base}`
  const used = new Set(taken.map((name) => name.toLowerCase()))
  if (!used.has(start.toLowerCase())) return start.slice(0, 63)
  for (let n = 2; ; n += 1) {
    const candidate = `${start.slice(0, 55)}_${n}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

const TABLE_WORDS: Record<DbSubscriptionState, string> = {
  waiting: "waiting",
  copying: "copying",
  copied: "copied",
  synchronizing: "catching up",
  ready: "ready",
}

export function tableStateWords(state: DbSubscriptionState): string {
  return TABLE_WORDS[state]
}

export function tableStateTone(state: DbSubscriptionState): DotTone {
  if (state === "ready") return "running"
  if (state === "waiting") return "stopped"
  return "notice"
}

/**
 * How far behind the source the target is: nothing, a figure, or why there is
 * none to give.
 */
export function lagWords(lag: DbSlotLag | undefined): string {
  if (!lag) return "—"
  if (!lag.exists) return "no slot"
  if (!knownLag(lag)) return "waiting for confirmation"
  if (lag.bytes === 0) return "caught up"
  return `${bytes(lag.bytes)} behind`
}

/** The copy as a share of what was expected, 0–100, or `undefined` when nothing says. */
export function copyShare(
  live: Pick<DbImportLive, "import" | "progress" | "subscription">,
): number | undefined {
  const { subscription, progress } = live
  if (live.import.mode === "replication") {
    if (!subscription || subscription.tables.length === 0) return undefined
    return Math.round((subscription.ready / subscription.tables.length) * 100)
  }
  if (!progress) return undefined
  if (progress.estimatedRows > 0) {
    // The planner's count is an estimate and the table can hold more: the bar
    // stops short of full until the job says it is over.
    return Math.min(99, Math.round((progress.rows / progress.estimatedRows) * 100))
  }
  if (progress.tables > 0)
    return Math.min(99, Math.round((progress.tablesDone / progress.tables) * 100))
  return undefined
}

/** What a streamed copy has done so far, in a line. */
export function progressWords(progress: DbCopyProgress | undefined): string {
  if (!progress) return "Starting"
  // An engine whose dump is a file is read whole before it is loaded.
  if (progress.phase === "dumping") return "Reading the source into a dump"
  if (progress.phase === "loading") return `Loading the dump · ${bytes(progress.bytes)}`
  const parts = []
  if (progress.tables > 0)
    parts.push(`${progress.tablesDone} of ${plural(progress.tables, "table")}`)
  if (progress.rows > 0) parts.push(plural(progress.rows, "row"))
  if (progress.bytes > 0) parts.push(`${bytes(progress.bytes)} read`)
  return parts.length > 0 ? parts.join(" · ") : "Starting"
}

/** Every table in a nonempty subscription has been copied. */
export function copyFinished(live: Pick<DbImportLive, "subscription">): boolean {
  const state = live.subscription
  return Boolean(state?.exists && state.tables.length > 0 && state.ready === state.tables.length)
}

function knownLag(lag: DbSlotLag): boolean {
  return Number.isInteger(lag.bytes) && lag.bytes >= 0
}

/** Other databases advance the live WAL position too. A healthy subscription
 * can finish against the fixed position the server takes after confirmation. */
function readyForCatchUp(live: Pick<DbImportLive, "subscription" | "lag">): boolean {
  const { subscription, lag } = live
  return Boolean(
    copyFinished(live) &&
    subscription?.enabled &&
    subscription.applying &&
    lag?.exists &&
    lag.active &&
    knownLag(lag),
  )
}

export function canCutOver(live: DbImportLive): boolean {
  return (
    live.import.mode === "replication" &&
    live.import.status === "replicating" &&
    !live.sourceError &&
    readyForCatchUp(live)
  )
}

/** A table of the subscription as the page draws it: its name, its state, what it has taken. */
export function tableLine(table: { schema: string; name: string }): string {
  return table.schema === "public" ? table.name : `${table.schema}.${table.name}`
}

/**
 * A replication as its rows say it: whether the subscription exists and
 * applies, whether anything is still on its way, how far behind and what is in.
 */
export function replicationPath(live: Pick<DbImportLive, "subscription" | "lag">): {
  /** The subscription is on this server. */
  subscribed: boolean
  /** Its worker applies what it receives. */
  applying: boolean
  /** Rows or changes are still coming. */
  arriving: boolean
  /** Every table is in and nothing waits on the source. */
  settled: boolean
  /** How far behind, in a few words; `note` is why that is a warning. */
  lag: { words: string; tone: "default" | "warning"; note?: string }
  errors: { words?: string; tone: "default" | "danger"; title?: string }
  /** How many tables are in, beside the database they fill. */
  copied: string
} {
  const { subscription, lag } = live
  const subscribed = Boolean(subscription?.exists)
  const total = subscription?.tables.length ?? 0
  const ready = subscription?.ready ?? 0
  const behind = (lag?.bytes ?? 0) > 0
  // A slot nobody reads is a source piling up changes for a target that is not taking them.
  const idle = Boolean(lag && lag.exists && !lag.active)
  const errors = subscription?.errors ?? -1
  return {
    subscribed,
    applying: Boolean(subscription?.applying),
    arriving: subscribed && !idle && (ready < total || behind),
    settled: readyForCatchUp(live) && lag?.bytes === 0,
    lag: idle
      ? { words: lagWords(lag), tone: "warning", note: "the slot is not in use" }
      : { words: lagWords(lag), tone: "default" },
    errors:
      errors > 0
        ? { words: plural(errors, "error"), tone: "danger" }
        : errors === 0
          ? { words: "no errors", tone: "default" }
          : { tone: "default", title: "Errors are counted from PostgreSQL 15" },
    copied: subscribed ? `${ready} of ${plural(total, "table")} copied` : "nothing copied yet",
  }
}

/**
 * A source as the product and version that answered. PostgreSQL's own
 * description of itself opens with its name, which is then not said twice.
 */
export function sourceProduct(source: {
  version?: string
  flavor?: string
  flavorLabel?: string
}): string {
  const label = source.flavorLabel ?? source.flavor ?? ""
  const version = source.version ?? ""
  if (label && version.toLowerCase().startsWith(label.toLowerCase())) return version
  return [label, version].filter(Boolean).join(" ")
}

/**
 * What a source holds, as the plan says it in a line: "84 tables, about
 * 1,204,000 rows, 3.1 GB, 12 sequences". The rows are the planner's estimate,
 * and "at least" where some table was never counted.
 */
export function sourceWords(totals: ReturnType<typeof sourceTotals>, sequences: number): string {
  return [
    plural(totals.tables, "table"),
    `${totals.uncounted ? "at least" : "about"} ${plural(totals.rows, "row")}`,
    bytes(totals.size),
    plural(sequences, "sequence"),
  ].join(", ")
}

/** How much a source holds, from the tables a replication report lists. */
export function sourceTotals(tables: { estimatedRows: number; size: number }[]): {
  tables: number
  rows: number
  size: number
  uncounted: boolean
} {
  let rows = 0
  let size = 0
  let uncounted = false
  for (const table of tables) {
    if (table.estimatedRows >= 0) rows += table.estimatedRows
    else uncounted = true
    size += table.size
  }
  return { tables: tables.length, rows, size, uncounted }
}

/** What is typed for the source: its address as fields, or as a string pasted whole. */
export type SourceDraft = {
  shape: "fields" | "url"
  fields: ConnectFields
  pasted: string
}

export const EMPTY_SOURCE: SourceDraft = {
  shape: "fields",
  fields: EMPTY_CONNECT_FIELDS,
  pasted: "",
}

/** The connection string the draft says, or nothing while it names no host. */
export function sourceDsn(driver: DbDriver, draft: SourceDraft): string {
  if (draft.shape === "url") return pastedDsn(driver, draft.pasted)
  return draft.fields.host.trim() ? composeDsn(driver, draft.fields) : ""
}
