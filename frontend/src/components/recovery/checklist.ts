import { currentBackup } from "@/components/backups/coverage-model"
import { healthProblems, type DashboardHealth } from "@/lib/dashboard-health"
import { relativeTime } from "@/lib/format"
import type { HostAlerts, HostAlertKind } from "@/lib/host-alerts"
import type { BackupArchiveKey, BackupJob, BackupResourceReport, UpdateRun } from "@/lib/types"

export type Check = {
  title: string
  evidence: string
  href: string
  status: "Urgent" | "Review" | "Unknown" | "Checked"
}

const attention = ["Urgent", "Review", "Unknown", "Checked"]
const hostAdvice: Record<HostAlertKind, string> = {
  cpu_high: "Find the busiest processes",
  memory_high: "Review memory use",
  disk_filling: "Free disk space",
  container_down: "Inspect the stopped container",
  backup_failed: "Check the failed backup",
  image_vulnerable: "Review the affected image",
  tunnel_down: "Check the tunnel connector",
  account_changed: "Review the account change",
}

export function recommendations(health?: DashboardHealth, alerts?: HostAlerts): Check[] {
  const rows: Check[] = healthProblems(health).map((problem) => ({
    title: problem.title,
    evidence: problem.body,
    href: problem.key === "backup_scheduler" ? "/backups" : "/",
    status: problem.tone === "danger" ? "Urgent" : "Review",
  }))
  for (const item of alerts?.subjects ?? []) {
    if (item.state !== "firing") continue
    rows.push({
      title: hostAdvice[item.kind] ?? "Review the host alert",
      evidence: `${item.label} · ${item.detail}${item.muted ? " · muted" : ""}`,
      href: "/metrics/alerts",
      status: item.muted ? "Review" : "Urgent",
    })
  }
  return rows.sort((a, b) => attention.indexOf(a.status) - attention.indexOf(b.status))
}

// These are separate claims. A retained archive does not prove that a drill
// ran, that a destination is on another machine, or that an exported key is safe.
export function checklist({
  report,
  jobs,
  key,
  update,
}: {
  report?: BackupResourceReport
  jobs?: BackupJob[]
  key?: BackupArchiveKey
  update?: UpdateRun
}): Check[] {
  const rows: Check[] = []
  const resources = report?.resources?.filter((resource) => !resource.elsewhere)
  const missing = Object.keys(report?.unavailable ?? {})
  const dashboard = resources?.find((r) => r.kind === "dashboard")
  const cover = dashboard?.coveredBy[0]
  const dashboardCurrent = dashboard && cover && currentBackup(dashboard)
  const jobHref = cover
    ? `/backups/${cover.jobId}`
    : dashboard
      ? `/backups/new?resource=${encodeURIComponent("dashboard:" + dashboard.id)}`
      : "/backups"
  rows.push({
    title: "Dashboard data",
    status: !dashboard ? "Unknown" : dashboardCurrent ? "Checked" : "Urgent",
    href: jobHref,
    evidence: !dashboard
      ? "The dashboard data directory was not reported."
      : dashboardCurrent
        ? `${cover.jobName} · backed up ${relativeTime(cover.lastBackupAt)}`
        : cover
          ? `Review ${cover.jobName}. There is no current scheduled copy.`
          : "Create a job for settings, accounts and deployment records.",
  })
  const current = resources?.filter(currentBackup) ?? []
  const gaps = resources?.filter((resource) => !currentBackup(resource)) ?? []
  const incomplete = !resources?.length || missing.length > 0
  rows.push({
    title: "Scheduled coverage",
    href: "/backups#coverage",
    status: gaps.length ? "Review" : incomplete ? "Unknown" : "Checked",
    evidence: resources?.length
      ? `${current.length} of ${resources.length} local resources have a current copy.${missing.length ? " Discovery incomplete for " + missing.join(", ") + "." : ""}`
      : "No local inventory was reported.",
  })
  const failed = resources?.find((resource) => resource.coveredBy[0]?.state === "restore_failed")
  const verified = current.filter((resource) => resource.coveredBy[0]?.restoreVerified)
  const check =
    failed?.coveredBy[0] ??
    current.find((resource) => !resource.coveredBy[0]?.restoreVerified)?.coveredBy[0]
  rows.push({
    title: "Restore tests",
    status: failed
      ? "Urgent"
      : !current.length
        ? "Unknown"
        : verified.length < current.length
          ? "Review"
          : incomplete
            ? "Unknown"
            : "Checked",
    href: check?.runId ? `/backups/${check.jobId}?run=${check.runId}` : "/backups",
    evidence: failed
      ? `The restore test failed for ${failed.name}. Review that run before relying on it.`
      : current.length
        ? `${verified.length} of ${current.length} current resources have a matching restore test.${verified.length < current.length ? " Check untested copies in an isolated restore." : ""}`
        : "There is no current copy to assess.",
  })
  const remoteIds = new Set(
    jobs
      ?.filter((job) => !job.imported && ["s3", "b2", "sftp", "rclone"].includes(job.targetKind))
      .map((job) => job.id),
  )
  const remote = dashboard?.coveredBy.find(
    (job) =>
      remoteIds.has(job.jobId) &&
      job.enabled &&
      !job.manual &&
      job.lastBackupAt &&
      (job.state === "backed_up" || job.state === "verified"),
  )
  rows.push({
    title: "Remote destination",
    status: !jobs || !dashboard ? "Unknown" : remote ? "Checked" : "Review",
    href: remote ? `/backups/${remote.jobId}` : jobHref,
    evidence: remote
      ? `${remote.jobName} is set to a remote target. Verify a copy exists there and survives loss of this server.`
      : !jobs || !dashboard
        ? "Destination evidence is unavailable."
        : "No current remote target was found. Check that a copy is kept off this server.",
  })
  if (!key || key.encryptedArchives || key.encryptingJobs) {
    rows.push({
      title: "Backup key export",
      href: "/backups#backup-key",
      status: !key ? "Unknown" : !key.exists ? "Urgent" : key.exportedAt ? "Checked" : "Review",
      evidence: !key
        ? "Key status is unavailable."
        : !key.exists
          ? "Check which keys can open the encrypted archives."
          : key.exportedAt
            ? `Exported ${relativeTime(key.exportedAt)}. Confirm the file is safe off this server.`
            : "Export the backup key and keep it separately from the archives.",
    })
  }
  if (update?.databaseCopyError || update?.databaseCopy)
    rows.push({
      title: "Pre-update database copy",
      href: "/dashboard",
      status: update.databaseCopyError ? "Review" : "Checked",
      evidence: update.databaseCopyError
        ? "The last update could not copy the database. Check the reason on Version."
        : "The last update recorded a local database copy. Check the path on Version.",
    })
  return rows.sort((a, b) => attention.indexOf(a.status) - attention.indexOf(b.status))
}
