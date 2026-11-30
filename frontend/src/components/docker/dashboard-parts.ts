import type { Container } from "@/lib/types"

/*
 * The containers the dashboard starts with Docker itself, outside its own
 * compose project. They carry no project of any kind, so nothing but a label
 * of its own or a name it gives nothing else tells them from a container an
 * operator started by hand. `containers.ts` draws them under "Just Dashboard"
 * and leaves them out of the bulk verbs.
 */

/** What a container the dashboard started beside its own project is. */
export type DashboardPart = {
  /** What the bar calls it: "updater", "ingress". */
  words: string
  /**
   * One of those that change the dashboard itself (its updater, its settings
   * restart, its uninstall), which no bulk verb starts either.
   */
  sibling: boolean
}

/** The label the backend starts its siblings with. */
const SIBLING_ROLE = "com.just-dashboard.role"

/**
 * The siblings by their role: each one's fixed name, and what the bar calls
 * it. The updater (`selfupdate/install.go`), the restart that applies a change
 * of settings (`selfcfg/apply.go`) and the uninstall's second half
 * (`uninstall/service.go`).
 */
const SIBLINGS = new Map([
  ["updater", { name: "just-dashboard-updater", words: "updater" }],
  // Not "restart" alone: the bar's verbs include Restart, and "its restart is
  // skipped by Restart" read as the verb.
  ["reconfigure", { name: "just-dashboard-reconfigure", words: "settings restart" }],
  ["uninstall", { name: "just-dashboard-uninstall", words: "uninstall" }],
])

type Feature = {
  words: string
  /** The label the backend puts on it, and its value where the label has several. */
  label?: [key: string, value?: string]
  /**
   * The name it always runs under. None where the name is made from something
   * of the operator's (a database's, with `-pgbouncer` after it), which an
   * operator's own container may as well be called.
   */
  name?: RegExp
}

/**
 * What the dashboard runs for its features, as the backend creates each one
 * (the file beside it). A new one is added here with the backend's label.
 *
 * What it starts for the operator is not among them: a database it
 * provisioned, a point-in-time copy, a template's or a media stack's
 * containers are the operator's, and what a deployment runs is the
 * deployment's (`deploymentOf`).
 */
const FEATURES: Feature[] = [
  // proxysvc/docker_caddy_provision.go: deployments' public hostnames.
  {
    words: "ingress",
    label: ["com.just-dashboard.ingress", "true"],
    name: /^just-dashboard-ingress$/,
  },
  // proxysvc/tailnet_gate.go
  {
    words: "tailnet gate",
    label: ["com.just-dashboard.tailnet-gate", "true"],
    name: /^just-dashboard-tailnet$/,
  },
  // cftunnel/connector.go
  {
    words: "Cloudflare connector",
    label: ["io.justdashboard.cloudflare-tunnel"],
    name: /^just-dashboard-cloudflared$/,
  },
  // remotedesk/engine.go and stream.go
  {
    words: "remote desktop",
    label: ["io.justdashboard.remote-desktop", "engine"],
    name: /^just-dashboard-remote-desktop$/,
  },
  {
    words: "remote desktop stream",
    label: ["io.justdashboard.remote-desktop", "stream"],
    name: /^just-dashboard-remote-stream$/,
  },
  // dnsservice/provision_docker.go
  { words: "DNS server", label: ["io.justdashboard.dns.owner"], name: /^jd-dns-[a-z0-9]+$/ },
  // api/database_pooler.go
  { words: "connection pooler", label: ["io.just-dashboard.database-pooler"] },
  // The jobs, there while one runs or left by a dashboard that stopped in it:
  // imagescan/scanner.go, deploy/build_railpack.go, dockerx/buildkit_network.go,
  // deploy/runtime_seeds.go, api/backup_recovery.go, api/database_pitr.go and
  // api/database_upgrade.go.
  { words: "image scan", label: ["io.just-dashboard.image-scan"], name: /^jd-image-scan-/ },
  {
    words: "build planner",
    label: ["io.just-dashboard.railpack"],
    name: /^jd-railpack-prepare-/,
  },
  { words: "image builder", name: /^buildx_buildkit_jd-build-/ },
  { words: "seed helper", label: ["io.just-dashboard.seed"] },
  {
    words: "backup check",
    label: ["io.just-dashboard.restore-check"],
    name: /^jd-restore-\d+-/,
  },
  { words: "archive helper", label: ["io.just-dashboard.pitr.role", "run"] },
  { words: "database upgrade helper", label: ["io.just-dashboard.database-upgrade"] },
]

/**
 * Which of the dashboard's own containers this is, by its label or by its
 * name: either is enough, because a container that claims one falsely is only
 * left out of the bulk verbs and drawn under the dashboard, and one missed is
 * stopped under what the dashboard is doing with it. Undefined for any other,
 * and for the dashboard's compose services, which are its project's
 * (`dashboardProjects`).
 *
 * A sibling stopped or removed mid-run leaves its update or its settings half
 * applied, and the rollback that would put them back is its own; started again
 * after a stop like that, it runs its job again from the start, a second
 * upgrade or restart nobody asked for (one that finished, a failed one kept
 * for its logs, refuses at once).
 */
export function dashboardPart(
  container: Pick<Container, "name" | "labels">,
): DashboardPart | undefined {
  const name = container.name ?? ""
  const role = container.labels?.[SIBLING_ROLE]
  const byRole = role === undefined ? undefined : SIBLINGS.get(role)
  const sibling = byRole ?? [...SIBLINGS.values()].find((each) => each.name === name)
  if (sibling) return { words: sibling.words, sibling: true }
  const feature = FEATURES.find(
    (each) => carries(container.labels, each.label) || each.name?.test(name) === true,
  )
  return feature && { words: feature.words, sibling: false }
}

/** Whether these labels have this one, and its value where it names one. */
function carries(labels: Container["labels"], label: Feature["label"]): boolean {
  if (label === undefined) return false
  const [key, value] = label
  const held = labels?.[key]
  return value === undefined ? Boolean(held) : held === value
}
