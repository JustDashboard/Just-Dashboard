import { shortens } from "@/components/database/fleet/metrics-export"
import { answers } from "@/lib/answers"
import { get, put } from "@/lib/api"
import { writes } from "@/lib/in-turn"
import type { DbMetricsExport } from "@/lib/types"

const PATH = "/databases/metrics-export"

function checkedReport(report: DbMetricsExport) {
  if (
    !Number.isSafeInteger(report?.retentionDays) ||
    !Array.isArray(report.options) ||
    !report.options.length ||
    report.options.some((option) => !Number.isSafeInteger(option?.days) || option.days <= 0) ||
    (report.retentionDays !== 0 &&
      !report.options.some(({ days }) => days === report.retentionDays))
  )
    throw new Error("The server did not return a valid history window.")
  return report
}

export function readRetention(signal: AbortSignal) {
  return get<DbMetricsExport>(PATH, undefined, signal).then(checkedReport)
}

/**
 * An apparent increase may delete history by now. Check at the choice and again at confirmation.
 * The question covers only the window it named, regardless of how many samples have arrived since.
 */
export async function changeRetention(days: number, session: AbortSignal, reviewed?: number) {
  const report = await writes.inTurn([PATH], (signal) => readRetention(signal), {
    session,
    mark: answers.mark,
  })
  if (!report.options.some((option) => option.days === days))
    throw new Error("That history window is no longer available. Choose another one.")
  if (reviewed !== undefined && reviewed !== report.retentionDays)
    return { kind: "changed", report } as const
  if (days === report.retentionDays) return { kind: "unchanged", report } as const
  if (reviewed === undefined && shortens(report, days)) return { kind: "review", report } as const
  return {
    kind: "saved",
    report: await put<DbMetricsExport>(PATH, { retentionDays: days }, { signal: session }).then(
      checkedReport,
    ),
  } as const
}
