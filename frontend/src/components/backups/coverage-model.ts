import type { BackupCoverer, BackupResource } from "@/lib/types"
import type { DotTone } from "@/components/tone"
import { relativeTime } from "@/lib/format"

/** Older reports marked any enabled job protected, with a time from any job.
 * Only a reading with the job's own evidence can count as current. */
export function currentBackup(resource: BackupResource) {
  const job = resource.coveredBy[0]
  return Boolean(
    resource.protected &&
    job?.enabled &&
    !job.manual &&
    job.lastBackupAt &&
    (job.state === "backed_up" || job.state === "verified"),
  )
}

/** The enabled switch pauses a schedule. A manual job has no schedule to pause. */
export function backupPaused(job: BackupCoverer) {
  return !job.enabled && !job.manual
}

export function coverageCounts(resources: BackupResource[]) {
  const local = resources.filter((r) => !r.elsewhere)
  const current = local.filter(currentBackup).length
  const paused = local.filter(
    (r) => r.coveredBy.length > 0 && r.coveredBy.every(backupPaused),
  ).length
  return { total: local.length, current, paused, needs: local.length - current }
}

export function coverageReading(job: BackupCoverer): {
  word: string
  tone: DotTone
  detail: string
} {
  const when = job.lastBackupAt && relativeTime(job.lastBackupAt)
  const detail = when
    ? job.restoreVerified && job.state !== "verified"
      ? `verified backup ${when}`
      : `backed up ${when}`
    : "no matching backup"
  if (backupPaused(job)) return { word: "backup paused", tone: "warning", detail }
  if (job.state === "failed") return { word: "last run failed", tone: "danger", detail }
  if (job.state === "restore_failed") return { word: "restore test failed", tone: "danger", detail }
  if (job.manual || job.state === "manual") return { word: "manual only", tone: "warning", detail }
  switch (job.state) {
    case "running":
      return { word: "backing up", tone: "notice", detail }
    case "overdue":
      return { word: "backup overdue", tone: "warning", detail }
    case "schedule_pending":
      return { word: "schedule not loaded", tone: "warning", detail }
    case "invalid_schedule":
      return { word: "invalid schedule", tone: "warning", detail }
    case "filtered":
      return { word: "filtered job", tone: "warning", detail: when ? detail : "coverage uncertain" }
    case "verified":
    case "backed_up":
      if (when) {
        return job.restoreVerified
          ? { word: "restore verified", tone: "running", detail }
          : { word: "backed up", tone: "running", detail: when }
      }
  }
  return { word: "configured", tone: "warning", detail }
}
