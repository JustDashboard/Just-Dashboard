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
