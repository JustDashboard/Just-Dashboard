import type { BackupResource, DeploymentBackupJob } from "@/lib/types"
import { backupPaused, coverageReading } from "@/components/backups/coverage-model"
import { KEPT_ELSEWHERE } from "@/components/backups/shared"
import type { DotTone } from "@/components/status-dot"

/**
 * A declared policy's failure and maximum age still take precedence. Its
 * time has to come from that same job's archive of this volume.
 */
export function volumeBackup(
  resource: BackupResource | undefined,
  declared: DeploymentBackupJob[] | undefined,
): { tone: DotTone; word: string; at?: string; why?: string } | undefined {
  if (resource?.elsewhere) {
    const kept = KEPT_ELSEWHERE[resource.elsewhere]
    return { tone: "notice", word: kept.word[0].toUpperCase() + kept.word.slice(1), why: kept.why }
  }
  const covering = resource?.coveredBy.filter((job) => !backupPaused(job))
  if (!covering?.length) return undefined
  const policy = declared?.find(
    (job) =>
      job.status === "present" && covering.some((entry) => String(entry.jobId) === job.resourceId),
  )
  const job = covering.find((entry) => String(entry.jobId) === policy?.resourceId) ?? covering[0]
  if (policy?.lastStatus === "failed") return { tone: "danger", word: "Last backup failed" }
  if (policy?.lastStatus === "success" && (!policy.lastRunId || policy.lastRunId !== job.runId))
    return {
      tone: "warning",
      word: "Latest backup unconfirmed for this volume",
      at: job.lastBackupAt,
    }
  if (policy?.lastStatus === "success" && !policy.fresh)
    return { tone: "warning", word: "Backup is stale", at: job.lastBackupAt }
  if (policy?.lastStatus === "never run") return { tone: "warning", word: "Never backed up" }
  const { tone, word } = coverageReading(job)
  if (tone === "running") return { tone, word: "Backed up", at: job.lastBackupAt }
  return {
    tone,
    word: word === "configured" ? "Backup configured" : word[0].toUpperCase() + word.slice(1),
  }
}
