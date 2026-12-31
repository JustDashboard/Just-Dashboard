import { currentBackup } from "@/components/backups/coverage-model"
import { healthProblems, type DashboardHealth } from "@/lib/dashboard-health"
import { relativeTime } from "@/lib/format"
import { HOST_ALERT_WORDS, type HostAlerts, type HostAlertKind } from "@/lib/host-alerts"
import type { BackupCoverer, BackupArchiveKey, BackupResourceReport, UpdateRun } from "@/lib/types"

export type Check = {
  title: string
  evidence: string
  href: string
  status: "Urgent" | "Review" | "Unknown" | "Checked"
}

const attention = ["Urgent", "Review", "Unknown", "Checked"]

// A failed read can leave a usable last answer. Count the actual unknown
// checks separately so the source does not become an extra checklist row.
export function recoverySummary(results: Check[], unavailable: number) {
  const unknown = results.filter((item) => item.status === "Unknown").length
  const partial = unknown > 0 || unavailable > 0
  const urgent = results.some((item) => item.status === "Urgent")
  const needsAttention = results.filter(
    (item) => item.status === "Urgent" || item.status === "Review",
  ).length
  const state: Check["status"] = urgent
    ? "Urgent"
    : needsAttention
      ? "Review"
      : partial
        ? "Unknown"
        : "Checked"
  return { partial, state, needsAttention, unknown }
}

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
  const rules = new Map(alerts?.rules?.map((rule) => [rule.id, rule]))
  for (const rule of rules.values()) {
    if (!rule.enabled || !rule.unjudged) continue
    const retained =
      alerts?.subjects?.filter((item) => item.ruleId === rule.id && item.state === "firing") ?? []
    rows.push({
      title: `Check ${HOST_ALERT_WORDS[rule.kind]?.label ?? "host alert"} readings`,
      evidence: [
        rule.unjudged,
        ...retained.map(
          (item) =>
            `Last known alert for ${item.label} · ${item.detail}${item.muted ? " · muted" : ""}`,
        ),
      ].join(" "),
      status: "Unknown",
      href: "/metrics/alerts",
    })
  }
  for (const item of alerts?.subjects ?? []) {
    const rule = rules.get(item.ruleId)
    if (item.state !== "firing" || rule?.unjudged || rule?.enabled === false) continue
    rows.push({
      title: hostAdvice[item.kind] ?? "Review the host alert",
      evidence: `${item.label} · ${item.detail}${item.muted ? " · muted" : ""}`,
      href: "/metrics/alerts",
      status: item.muted ? "Review" : "Urgent",
    })
  }
  return rows.sort((a, b) => attention.indexOf(a.status) - attention.indexOf(b.status))
}

function currentCopy(job: BackupCoverer) {
  return (
    job.enabled &&
    !job.manual &&
    job.runId &&
    job.lastBackupAt &&
    (job.state === "backed_up" || job.state === "verified")
  )
}

// These are separate claims. A retained archive does not prove that a drill
// ran, that a destination is on another machine, or that an exported key is safe.
export function checklist({
  report,
  key,
  update,
}: {
  report?: BackupResourceReport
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
        : cover?.state === "filtered"
          ? `${cover.jobName} needs the suggested exclusions and database snapshots. Check the job and archive.`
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
      ? `Current copies cover ${current.length} of ${resources.length} local resources.${missing.length ? " Discovery incomplete for " + missing.join(", ") + "." : ""}`
      : "No local inventory was reported.",
  })
  // A resource's first job can be healthy while its other copy has
  // never been tested. One archive can also cover several resources.
  const jobs = resources?.flatMap((resource) => resource.coveredBy) ?? []
  const failed = jobs.find(
    (job) => job.enabled && (job.restoreFailed || job.state === "restore_failed"),
  )
  const copies = [...new Map(jobs.filter(currentCopy).map((job) => [job.runId, job])).values()]
  const verified = copies.filter((job) => job.restoreVerified)
  const check = failed ?? copies.find((job) => !job.restoreVerified)
  rows.push({
    title: "Restore tests",
    status: failed
      ? "Urgent"
      : !copies.length
        ? "Unknown"
        : verified.length < copies.length
          ? "Review"
          : incomplete
            ? "Unknown"
            : "Checked",
    href: check?.runId ? `/backups/${check.jobId}?run=${check.runId}` : "/backups",
    evidence: failed
      ? `The restore test failed for ${failed.jobName}. Review that run before relying on it.`
      : copies.length
        ? `Matching restore tests cover ${verified.length} of ${copies.length} current ${copies.length === 1 ? "copy" : "copies"}.${verified.length < copies.length ? " Check untested copies in an isolated restore." : ""}`
        : "There is no current copy to assess.",
  })
  const remoteCopies = dashboard?.coveredBy.filter(currentCopy)
  const remote = remoteCopies?.find((job) => job.remoteTarget)
  const uncertain = remoteCopies?.find((job) => job.remoteUnconfirmed)
  const target = remote ?? uncertain
  rows.push({
    title: "Remote destination",
    status: remote ? "Checked" : !dashboard || uncertain ? "Unknown" : "Review",
    href: target ? `/backups/${target.jobId}` : jobHref,
    evidence: remote
      ? `${remote.jobName} recorded a backup at the configured remote destination. Confirm it survives loss of this server.`
      : uncertain
        ? `Check the copy for ${uncertain.jobName}. The archive cannot confirm the current remote account or server key.`
        : !dashboard
          ? "Destination evidence is unavailable."
          : "No current copy was confirmed at a configured remote destination. Check that a copy is kept off this server.",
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
