import type {
  BackupJob,
  DashboardConfigRun,
  DeploymentFleet,
  DeploymentRecentRun,
  Job,
  UpdateRun,
} from "@/lib/types"

export const filters = ["All", "In progress", "Failed", "Finished"] as const
export type OperationFilter = (typeof filters)[number]
type Outcome = Exclude<OperationFilter, "All">

export type Operation = {
  key: string
  kind: "Job" | "Deployment" | "Backup" | "Maintenance"
  title: string
  when: string
  status: string
  outcome: Outcome
  target: { href: string } | { jobId: string }
}

function outcome(status: string): Outcome {
  switch (status) {
    case "failed":
    case "rolled_back":
      return "Failed"
    case "success":
    case "succeeded":
    case "cancelled":
    case "superseded":
      return "Finished"
    default:
      return "In progress"
  }
}

// The fleet, each project's strip and its latest run overlap. Prefer the active
// work record, which also knows about runs waiting for a slot.
export function operations({
  jobs,
  fleet,
  backups,
  update,
  config,
}: {
  jobs?: Job[]
  fleet?: DeploymentFleet
  backups?: BackupJob[]
  update?: UpdateRun
  config?: DashboardConfigRun
}): Operation[] {
  const rows: Operation[] = []
  for (const job of jobs ?? []) {
    rows.push({
      key: `job-${job.id}`,
      kind: "Job",
      title: job.title,
      when: job.endedAt || job.startedAt,
      status: job.status,
      outcome: outcome(job.status),
      target: { jobId: job.id },
    })
  }

  const seen = new Set<number>()
  function deployment(id: number, name: string, run?: DeploymentRecentRun) {
    if (!run || seen.has(run.id)) return
    seen.add(run.id)
    rows.push({
      key: `deploy-${run.id}`,
      kind: "Deployment",
      title: `${name} #${run.runNumber}`,
      when: run.endedAt || run.requestedAt,
      status: run.state,
      outcome: outcome(run.state),
      target: { href: `/deploy/${id}/runs/${run.id}` },
    })
  }
  for (const item of fleet?.activeWork ?? []) {
    deployment(item.run.projectId, item.projectName, item.run)
  }
  for (const project of fleet?.deployments ?? []) {
    deployment(project.id, project.name, project.activeRun)
    deployment(project.id, project.name, project.lastRun)
    for (const run of project.recentRuns ?? []) deployment(project.id, project.name, run)
  }
  for (const job of backups ?? []) {
    const run = job.lastRun
    if (!run || job.imported || run.imported) continue
    rows.push({
      key: `backup-${run.id}`,
      kind: "Backup",
      title: job.name,
      when: run.endedAt || run.startedAt,
      status: run.status,
      outcome: outcome(run.status),
      target: { href: `/backups/${job.id}?run=${run.id}` },
    })
  }
  if (update) {
    rows.push({
      key: `update-${update.id}`,
      kind: "Maintenance",
      title: `Update to ${update.toVersion}`,
      when: update.finishedAt || update.startedAt,
      status: update.status,
      outcome: outcome(update.status),
      target: { href: "/dashboard" },
    })
  }
  if (config) {
    rows.push({
      key: `config-${config.id}`,
      kind: "Maintenance",
      title: {
        apply: "Apply configuration",
        restart: "Restart dashboard",
        rebuild: "Rebuild dashboard",
      }[config.action],
      when: config.finishedAt || config.startedAt,
      status: config.status,
      outcome: outcome(config.status),
      target: { href: "/dashboard/configuration" },
    })
  }
  return rows.sort(
    (a, b) =>
      Number(b.outcome === "In progress") - Number(a.outcome === "In progress") ||
      Date.parse(b.when) - Date.parse(a.when) ||
      a.key.localeCompare(b.key),
  )
}

export function searchOperations(rows: Operation[], search: string) {
  const needle = search.trim().toLowerCase()
  return rows.filter((row) =>
    [row.title, row.kind, row.status.replaceAll("_", " ")].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  )
}
