import { plural } from "@/lib/format"
import type { ErrorReport, ErrorSource } from "@/lib/types"

/**
 * A log the report lists and did not open: the read ran out of time, or had
 * read as much as one report reads across every file (32 MB). The server says
 * so in the source's note, in these words first.
 */
function unread(source: ErrorSource): boolean {
  return Boolean(source.note?.startsWith("Not read"))
}

/**
 * Where the report was read from, on the line under its findings: the one
 * file, or for a read of every log how many were opened (of how many there
 * are, where some were left), each of them and what it held on a pointer.
 */
export function readFrom(
  report: ErrorReport,
  site: string | undefined,
): { text: string; title: string; mono?: boolean } {
  if (report.scope !== "all") {
    const text = report.scope === "shared" ? `${report.path}, ${site}'s lines` : report.path
    return { text, title: report.path, mono: true }
  }
  const sources = report.sources ?? []
  const written = sources.filter((source) => source.exists)
  const opened = written.filter((source) => !unread(source))
  return {
    text:
      opened.length < written.length
        ? `Read from ${opened.length} of ${plural(written.length, "error log")}`
        : `Read from ${plural(written.length, "error log")}`,
    title: sources
      .map((source) => `${source.path}: ${source.note ?? plural(source.lines, "line")}`)
      .join("\n"),
  }
}

/** What the counts leave out, when anything: a cut read or an ungrouped tail. */
export function readNotes(report: ErrorReport): string[] {
  return [
    !report.complete &&
      // A read of every log says in its own note which of the two it was.
      !(report.scope === "all" && report.note) &&
      (report.scope === "all"
        ? "A log was longer than the 8 MB read from its end, so each count is a floor."
        : "Only the log's last 8 MB was read, so each count is a floor."),
    (report.ungrouped ?? 0) > 0 &&
      `${plural(report.ungrouped ?? 0, "line")} of rarer failures are not grouped.`,
    report.note && report.scope === "all" && !report.complete
      ? `${report.note} Each count is a floor.`
      : report.note,
  ].filter((note): note is string => Boolean(note))
}

/** How often, and how far apart, a read of every log is asked again while another is read. */
export const BUSY_TRIES = 4
export const BUSY_WAIT_MS = 2_000
/**
 * How long after the first ask it is asked again at all. The server waits up
 * to 30 seconds for the read under way before it says busy, so four tries
 * were two minutes with the last report drawn as if it were current; past
 * this the busy answer is shown for what it is, about a poll's length late.
 */
export const BUSY_BUDGET_MS = 45_000

/**
 * Asks for the report, and asks again a moment later while the server says
 * it is reading one for another request (503 `busy`). The server already
 * waited for that read before it said so, and the one after it is answered
 * from what that read found, so asking again is all a busy answer means: it
 * is not a failure of the logs, and shown as one it took the findings off
 * the screen for a poll's length. The poll's last report stays drawn while
 * this waits. A busy answer past the last try, or once `budgetMs` has passed
 * since the first ask, is the error it is.
 */
export async function askWhileBusy<T>(
  ask: () => Promise<T>,
  signal: AbortSignal | undefined,
  {
    tries = BUSY_TRIES,
    waitMs = BUSY_WAIT_MS,
    budgetMs = BUSY_BUDGET_MS,
    now = Date.now,
  }: { tries?: number; waitMs?: number; budgetMs?: number; now?: () => number } = {},
): Promise<T> {
  const started = now()
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask()
    } catch (err) {
      const busy = (err as { code?: unknown } | null)?.code === "busy"
      const late = now() - started >= budgetMs
      if (!busy || attempt >= tries || late || signal?.aborted) throw err
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", stop)
        resolve()
      }, waitMs)
      const stop = () => {
        clearTimeout(timer)
        reject(new DOMException("Aborted", "AbortError"))
      }
      signal?.addEventListener("abort", stop, { once: true })
    })
  }
}
