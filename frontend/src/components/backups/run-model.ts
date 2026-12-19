import { duration } from "@/lib/format"
import type { TranscriptLine } from "@/lib/transcript"
import type { BackupRun } from "@/lib/types"

// Index by the selected run on every poll. A new run can move an older
// selection onto the next page without changing the URL.
export function runPage(runs: BackupRun[], selectedId: number | undefined, size: 3 | 5) {
  const index = Math.max(
    0,
    runs.findIndex((run) => run.id === selectedId),
  )
  const start = Math.floor(index / size) * size
  return {
    start,
    visible: runs.slice(start, start + size),
    newer: runs[start - size],
    older: runs[start + size],
  }
}

export function runTime(run: BackupRun, now: number) {
  if (run.imported) return
  if (run.status !== "running") return run.duration
  const start = Date.parse(run.startedAt)
  if (Number.isFinite(start)) return duration(Math.max(0, (now - start) / 1000))
}

// These are the backup runner's own prefixes. Preserve the rest verbatim,
// including blank lines and paths that happen to look like build commands.
export function backupLines(log: string): TranscriptLine[] {
  if (!log.trim()) return []
  return log
    .replace(/[\r\n]+$/, "")
    .split(/\r?\n/)
    .map((text, index) => ({
      number: index + 1,
      text,
      kind: /^\s*(FAILED|ERROR)\b/i.test(text)
        ? "error"
        : /^\s*(SKIPPED|WARNING):/i.test(text)
          ? "warning"
          : "output",
    }))
}
