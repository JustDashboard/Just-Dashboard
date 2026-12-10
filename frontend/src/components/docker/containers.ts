import type { DotTone } from "@/components/status-dot"
import { foldRestarts, spanWords, type EventEntry } from "@/lib/docker-events"
import type { Container, ContainerStats, DeploymentSummary, DockerEvent } from "@/lib/types"
import { dashboardPart, type DashboardPart } from "@/components/docker/dashboard-parts"
import { crashed, dockerDuration } from "@/components/docker/words"
import { plural } from "@/lib/format"

/**
 * The containers page's reading of each container, kept apart from the page
 * so the words and the order can be tested without a browser.
 *
 * Docker's own states are seven words, and two of the questions the page is
 * opened with cut across them: a running container failing its health check
 * is in as much trouble as one in a restart loop, and one the kernel killed
 * for memory is as stopped as one somebody stopped and in a very different
 * way. So the page counts and narrows by five buckets read from the state,
 * the health check, the exit status and the event log together.
 */
export type ContainerBucket = "failing" | "starting" | "running" | "paused" | "stopped"

/** Worst first, which is the order the table opens in. */
export const BUCKET_RANK: Record<ContainerBucket, number> = {
  failing: 0,
  starting: 1,
  running: 2,
  paused: 3,
  stopped: 4,
}

/*
 * The statuses a deliberate stop leaves behind (`DELIBERATE_EXITS`, read
 * through `crashed`): `docker stop` sends SIGTERM (143) and, ten seconds
 * later, SIGKILL (137); Ctrl-C on an attached container is SIGINT (130). None
 * of them says the container failed; 137 says so only when the kernel's OOM
 * killer sent it, which the status cannot say: the event log knows, and
 * Docker's flag on the listing (`oomKilled`) where the log has lost the exit
 * (`oomKilledIds`).
 */

/** The status in Docker's "Exited (137) 2 hours ago", or undefined when it gave none. */
export function exitCodeOf(container: Pick<Container, "status">): number | undefined {
  const match = container.status.match(/^(?:Exited|Restarting)\s*\((-?\d+)\)/i)
  return match ? Number(match[1]) : undefined
}

/** When the listing's status puts the last exit: "2 hours ago", "About a minute ago". */
export function exitedWhen(container: Pick<Container, "status">): string | undefined {
  const match = container.status.match(/^Exited\s*\(-?\d+\)\s*(.+)$/i)
  return (match?.[1] && dockerDuration(match[1])) || undefined
}

export function containerBucket(container: Container, oomKilled = false): ContainerBucket {
  switch (container.state) {
    case "restarting":
    case "dead":
      return "failing"
    case "paused":
      return "paused"
    case "running":
      if (container.health === "unhealthy") return "failing"
      if (container.health === "starting") return "starting"
      return "running"
    case "exited": {
      // The one rule every Docker page reads an exit by (`crashed`, as the
      // overview's cards and Activity do): a stop's statuses are no failure.
      if (oomKilled) return "failing"
      const code = exitCodeOf(container)
      return code !== undefined && crashed(code) ? "failing" : "stopped"
    }
    default:
      return "stopped"
  }
}

export function bucketTone(bucket: ContainerBucket): DotTone {
  switch (bucket) {
    case "failing":
      return "danger"
    case "starting":
      return "warning"
    case "running":
      return "running"
    case "paused":
      return "notice"
    case "stopped":
      return "stopped"
  }
}

/**
 * The state as one word: Docker's own where it says what is true, a sharper
 * one where it does not. "Exited" is three different facts — a job that
 * finished, a service somebody stopped, and a crash — and only the exit
 * status tells them apart.
 */
export function containerWord(container: Container, oomKilled = false): string {
  switch (container.state) {
    case "running":
      if (container.health === "unhealthy") return "Unhealthy"
      if (container.health === "starting") return "Starting"
      return "Running"
    case "restarting":
      return "Restarting"
    case "paused":
      return "Paused"
    case "dead":
      return "Dead"
    case "created":
      return "Never started"
    case "removing":
      return "Being removed"
    case "exited": {
      if (oomKilled) return "Out of memory"
      const code = exitCodeOf(container)
      return code !== undefined && crashed(code) ? "Crashed" : "Stopped"
    }
    default:
      return container.state
  }
}

export type SortKey = "state" | "name" | "cpu" | "memory"
export type SortDir = "asc" | "desc"
export type ContainerSort = { key: SortKey; dir: SortDir }

/** The direction a column sorts in when it is first pressed: figures heaviest first. */
export const FIRST_DIR: Record<SortKey, SortDir> = {
  state: "asc",
  name: "asc",
  cpu: "desc",
  memory: "desc",
}

/**
 * The table's order. By state is the default and puts what is failing first,
 * then by name within a state; by a figure, a container with no reading — not
 * running — goes last in either direction, because "nothing" is neither the
 * heaviest nor the lightest.
 */
export function sortContainers(
  containers: Container[],
  sort: ContainerSort,
  stats: Record<string, ContainerStats>,
  bucketOf: (container: Container) => ContainerBucket,
): Container[] {
  const flip = sort.dir === "asc" ? 1 : -1
  const byName = (a: Container, b: Container) => a.name.localeCompare(b.name)
  const figure = (c: Container) => {
    const stat = stats[c.id]
    if (!stat) return undefined
    if (sort.key === "cpu") return stat.cpuReady === false ? undefined : stat.cpuPercent
    return stat.memUsage
  }
  return [...containers].sort((a, b) => {
    switch (sort.key) {
      case "name":
        return flip * byName(a, b)
      case "state": {
        const rank = BUCKET_RANK[bucketOf(a)] - BUCKET_RANK[bucketOf(b)]
        return rank !== 0 ? flip * rank : byName(a, b)
      }
      default: {
        const x = figure(a)
        const y = figure(b)
        if (x === undefined || y === undefined) {
          if (x === y) return byName(a, b)
          return x === undefined ? 1 : -1
        }
        return x !== y ? flip * (x - y) : byName(a, b)
      }
    }
  })
}

/** Where the Containers page keeps its search, its chips and its order for the session. */
export const CONTAINER_FILTER_KEYS = {
  query: "docker.containers.query",
  state: "docker.containers.state.075",
  stack: "docker.containers.stack",
  sort: "docker.containers.sort",
  /** The list as one, or cut into the projects its containers belong to. */
  view: "docker.containers.view",
} as const

export const DEFAULT_CONTAINER_SORT: ContainerSort = { key: "state", dir: "asc" }

/** The owner key of the containers nobody owns, the project menu's "No project"; brackets are not a project name. */
export const STANDALONE = "(standalone)"

/**
 * The containers a search, a state chip and a project leave, unordered: the
 * Containers list's own filter. `stack` is an owner's key
 * (`ownerKey`): a compose project's name, a deployment's, the dashboard's or
 * `STANDALONE`. `ownerFor` is the list's own owners, so a deployment is found
 * by the project's name as well as by the `jd-e…` its containers are called,
 * and a dashboard under another project name is one owner here too.
 */
export function matchingContainers(
  containers: Container[],
  { query, state, stack }: { query: string; state: ContainerBucket | ""; stack: string },
  bucketOf: (container: Container) => ContainerBucket,
  ownerFor: (container: Container) => Pick<ContainerOwner, "key" | "name"> = unnamed,
): Container[] {
  const needle = query.trim().toLowerCase()
  return containers.filter((c) => {
    if (state && bucketOf(c) !== state) return false
    const owner = ownerFor(c)
    if (stack && owner.key !== stack) return false
    if (!needle) return true
    return (
      c.name.toLowerCase().includes(needle) ||
      c.image.toLowerCase().includes(needle) ||
      c.composeStack?.toLowerCase().includes(needle) === true ||
      owner.name.toLowerCase().includes(needle)
    )
  })
}

/**
 * The release a deployment stamped on a container: its environment, and the
 * release number it ran. Undefined for a container the dashboard did not
 * deploy.
 *
 * The labels alone do not settle it: a container inherits its image's
 * `LABEL`s, so any image built with `io.just-dashboard.managed=true` would
 * be drawn as somebody's deployment, with its mark and a link to it. What an
 * image cannot choose is the name it runs under, and the deployment runtime
 * names everything it starts after the environment: `jd-e110-r7` for a single
 * container and its replicas, the compose project `jd-e111` for a stack's
 * services, `jd-e110-run4-task1` for a release task, `jd-preview-e112-…` for
 * a preview's database. A label that names environment 110 on a container
 * called anything else is not taken at its word. A container named that way
 * by hand still passes; that is attribution, and grants nothing. The other
 * way round, a single container renamed by hand (Rename, `docker rename`)
 * loses its deployment and is listed as nobody's, outside its project's
 * group; a compose deployment's services keep theirs through the compose
 * project. The runtime's own renames, a replaced container parked as
 * `<name>_jd_replaced_…`, keep the prefix.
 */
export function deploymentOf(
  container: Pick<Container, "labels" | "name" | "composeStack">,
): { environment: number; release?: number } | undefined {
  const labels = container.labels ?? {}
  if (labels["io.just-dashboard.managed"] !== "true") return undefined
  const environment = Number(labels["io.just-dashboard.environment-id"])
  if (!Number.isInteger(environment) || environment <= 0) return undefined
  const name = container.name ?? ""
  const named =
    container.composeStack === `jd-e${environment}` ||
    name.startsWith(`jd-e${environment}-`) ||
    name.startsWith(`jd-preview-e${environment}-`)
  if (!named) return undefined
  const release = Number(labels["io.just-dashboard.release-number"])
  return { environment, release: Number.isInteger(release) && release > 0 ? release : undefined }
}

/**
 * Who a container belongs to, which is what the list is filtered and grouped
 * by: a deployment (by its environment, so a compose deployment's services
 * and a single container's replicas are one), else the dashboard itself, else
 * its compose project, else nobody — started by hand. Everything of the
 * dashboard's is one owner, its project's services and what it starts beside
 * them, whatever the project is called.
 */
export function ownerKey(
  container: Pick<Container, "labels" | "name" | "composeStack">,
  own: ReadonlySet<string> = SHIPPED_PROJECT,
): string {
  const deployment = deploymentOf(container)
  if (deployment) return `deployment:${deployment.environment}`
  if (isDashboards(container, own)) return DASHBOARD_STACK
  return container.composeStack || STANDALONE
}

/** The owner by its key alone, for a list that names none. */
function unnamed(container: Container) {
  return { key: ownerKey(container), name: "" }
}

/**
 * Which of the containers the dashboard starts beside its own project this is
 * (`dashboardPart`). A deployment's container is a deployment's, whatever
 * label its image carries.
 */
function partOf(
  container: Pick<Container, "labels" | "name" | "composeStack">,
): DashboardPart | undefined {
  return deploymentOf(container) ? undefined : dashboardPart(container)
}

/**
 * Whether a container is the dashboard's own: a service of its compose
 * project (`dashboardProjects`), or one it starts itself, to change itself or
 * to run one of its features.
 */
export function isDashboards(
  container: Pick<Container, "labels" | "name" | "composeStack">,
  own: ReadonlySet<string> = SHIPPED_PROJECT,
): boolean {
  if (deploymentOf(container)) return false
  if (container.composeStack !== undefined && own.has(container.composeStack)) return true
  return dashboardPart(container) !== undefined
}

export type OwnerKind = "deployment" | "dashboard" | "stack" | "standalone"

export type ContainerOwner = {
  key: string
  kind: OwnerKind
  /** What the list calls it: the project's name, the compose project's, or Standalone. */
  name: string
  /** The deployment's summary, once the fleet has answered. */
  project?: DeploymentSummary
  stack?: string
  environment?: number
  /**
   * A pull request's preview (`io.just-dashboard.preview`), which is opened
   * and closed from its pull request rather than stopped from its page.
   */
  preview?: boolean
}

/** Owners in the order the filter lists them and the groups stand. */
export const OWNER_RANK: Record<OwnerKind, number> = {
  deployment: 0,
  stack: 1,
  dashboard: 2,
  standalone: 3,
}

/**
 * The compose project the dashboard itself runs as: `name:` in the shipped
 * docker-compose.yml. A project of another name is the dashboard too when its
 * containers say so (`dashboardProjects`).
 *
 * Here rather than with the stacks' readings, which read `overview.ts`, which
 * reads this file: a value of theirs used while this one loads is not there
 * yet when the Stacks pages load first (`module-order.test.js`).
 */
export const DASHBOARD_STACK = "just-dashboard"

/**
 * The compose projects the dashboard itself runs as, among these containers.
 *
 * The shipped compose file names the project `just-dashboard`, but
 * `COMPOSE_PROJECT_NAME` and `docker compose -p` override that, and a second
 * dashboard on the same host has to be called something else. The backend
 * finds itself by the data directory it mounts, which the listing carries
 * only as its word (`own`), and a stack page builds containers of its own
 * from its services that carry none. So all the listing says is read here,
 * any one of it enough, because missing the dashboard would let a
 * select-all Stop take down the page doing the stopping:
 *
 * - the label the shipped compose file puts on each of its services,
 *   `io.just-dashboard.role=dashboard`, which holds whatever the project is
 *   called and whatever the image's tag has moved to since (between a
 *   `docker compose pull` and the recreate, the running backend's image reads
 *   as a bare `sha256:…`);
 * - the rule the backend falls back on (`findSelf`): a compose service called
 *   `backend` on the dashboard's backend image. The image is matched by its
 *   repository's own name, not by "says `just-dashboard`": the deployment
 *   runtime tags every image it builds `just-dashboard/deployment-<env>:…`,
 *   so a deployment whose compose file has a `backend` service would
 *   otherwise be the dashboard's;
 * - the server's word (`own`), which knows the dashboard by the data
 *   directory it mounts too and refuses its stack's compose verbs, so a
 *   dashboard nothing above names is still left out here, as the Stacks
 *   pages withhold its verbs.
 *
 * A deployment's containers are a deployment's, whatever they run or carry:
 * an image's own `LABEL`s reach its containers, so a label is no proof the
 * container is the dashboard's. That is safe the way it fails: a project
 * taken for the dashboard's is only left out of the bulk verbs, never put
 * into one.
 */
export function dashboardProjects(
  containers: Pick<
    Container,
    "image" | "labels" | "name" | "composeStack" | "composeService" | "own"
  >[],
): Set<string> {
  const own = new Set<string>([DASHBOARD_STACK])
  for (const c of containers) {
    if (deploymentOf(c)) continue
    const project = c.composeStack || c.labels?.["com.docker.compose.project"]
    if (!project) continue
    const service = c.composeService || c.labels?.["com.docker.compose.service"]
    const labelled = c.labels?.[ROLE_LABEL] === "dashboard"
    if (c.own || labelled || (service === "backend" && SELF_IMAGE.test(c.image))) own.add(project)
  }
  return own
}

/** The label docker-compose.yml puts on the dashboard's own services. */
const ROLE_LABEL = "io.just-dashboard.role"

/** The dashboard's backend image, from any registry, at any tag or digest. */
const SELF_IMAGE = /(^|\/)just-dashboard-backend(:|@|$)/

/**
 * Whether a compose project is the dashboard's own, read off its containers
 * as the Containers list reads it (`dashboardProjects`), so the Stacks pages
 * draw a dashboard run under another name as the dashboard too.
 */
export function isDashboardStack(
  name: string,
  containers: Pick<
    Container,
    "image" | "labels" | "name" | "composeStack" | "composeService" | "own"
  >[],
): boolean {
  return dashboardProjects(containers).has(name)
}

const SHIPPED_PROJECT: ReadonlySet<string> = new Set([DASHBOARD_STACK])

/** A deployment's environment the fleet does not list: staging, or a pull request's preview. */
export type OtherEnvironment = {
  /** The project it belongs to, from the fleet. */
  project: DeploymentSummary
  /** How the list says which of the project's environments it is: "Staging", "preview #12". */
  name: string
}

/** What `ownerOf` reads beyond the container: who the dashboard is, and the fleet's other environments. */
export type OwnerContext = {
  /** The dashboard's own compose projects (`dashboardProjects`). */
  own?: ReadonlySet<string>
  /** Environments that are not a project's production, by id. */
  others?: ReadonlyMap<number, OtherEnvironment>
}

/**
 * The owner as the list draws it. A deployment's production environment is
 * the project's name; its staging or a preview the project's name and which
 * one; an environment nobody could name (a reader Deploy refuses, a project
 * since archived) keeps its compose project's name, or says which
 * environment it is.
 */
export function ownerOf(
  container: Pick<Container, "labels" | "name" | "composeStack">,
  environments: ReadonlyMap<number, DeploymentSummary>,
  { own = SHIPPED_PROJECT, others }: OwnerContext = {},
): ContainerOwner {
  const key = ownerKey(container, own)
  const deployment = deploymentOf(container)
  if (deployment) {
    const production = environments.get(deployment.environment)
    const other = production ? undefined : others?.get(deployment.environment)
    const project = production ?? other?.project
    return {
      key,
      kind: "deployment",
      name: production
        ? production.name
        : other
          ? `${other.project.name} · ${other.name}`
          : (container.composeStack ?? `Environment ${deployment.environment}`),
      project,
      stack: container.composeStack,
      environment: deployment.environment,
      preview: isPreview(container) || undefined,
    }
  }
  if (isDashboards(container, own)) {
    // What the dashboard starts itself is of no project, so it has no page of its own to open.
    const stack = own.has(container.composeStack ?? "") ? container.composeStack : undefined
    return { key, kind: "dashboard", name: "Just Dashboard", stack }
  }
  if (container.composeStack) {
    return { key, kind: "stack", name: container.composeStack, stack: container.composeStack }
  }
  return { key, kind: "standalone", name: "Standalone" }
}

/** The fleet's deployments by the environment their containers are labelled with. */
export function byEnvironment(
  fleet: ReadonlyMap<number, DeploymentSummary>,
): Map<number, DeploymentSummary> {
  return new Map([...fleet.values()].map((project) => [project.environmentId, project]))
}

/** Whether the deployment runtime started this container for a pull request's preview. */
function isPreview(container: Pick<Container, "labels">): boolean {
  return container.labels?.["io.just-dashboard.preview"] === "true"
}

/** An environment still to be named, and whether its containers say it is a preview. */
export type UnnamedEnvironment = { id: number; preview: boolean }

/**
 * The environments the deployments' containers are labelled with that the
 * fleet does not name, which is what is still to be looked up: a preview's
 * among a project's previews, any other among its environments.
 */
export function unnamedEnvironments(
  containers: Pick<Container, "labels" | "name" | "composeStack">[],
  environments: ReadonlyMap<number, DeploymentSummary>,
): UnnamedEnvironment[] {
  const ids = new Map<number, boolean>()
  for (const c of containers) {
    const environment = deploymentOf(c)?.environment
    if (environment === undefined || environments.has(environment)) continue
    ids.set(environment, (ids.get(environment) ?? false) || isPreview(c))
  }
  return [...ids].map(([id, preview]) => ({ id, preview })).sort((a, b) => a.id - b.id)
}

/**
 * The owner a group is headed by, as its containers are read one after
 * another: the dashboard's is the one whose project has a page, not the
 * ingress or the updater that happens to come first.
 */
function headedBy(held: ContainerOwner, next: ContainerOwner): ContainerOwner {
  if (held.kind !== "dashboard" || next.stack === undefined) return held
  return held.stack === undefined || next.stack === DASHBOARD_STACK ? next : held
}

/** Owners by kind, then by name, each with how many containers it has. */
export function ownersOf(
  containers: Container[],
  owner: (container: Container) => ContainerOwner,
): { owner: ContainerOwner; count: number }[] {
  const found = new Map<string, { owner: ContainerOwner; count: number }>()
  for (const c of containers) {
    const each = owner(c)
    const entry = found.get(each.key)
    if (entry) {
      entry.count++
      entry.owner = headedBy(entry.owner, each)
    } else found.set(each.key, { owner: each, count: 1 })
  }
  return [...found.values()].sort(
    (a, b) =>
      OWNER_RANK[a.owner.kind] - OWNER_RANK[b.owner.kind] ||
      a.owner.name.localeCompare(b.owner.name),
  )
}

/**
 * The list cut into its owners, in `ownersOf`'s order, each keeping the order
 * the rows were given in, so a sort still sorts within a group.
 */
export function groupByOwner(
  rows: Container[],
  owner: (container: Container) => ContainerOwner,
): { owner: ContainerOwner; rows: Container[] }[] {
  const groups = new Map<string, { owner: ContainerOwner; rows: Container[] }>()
  for (const c of rows) {
    const each = owner(c)
    const group = groups.get(each.key)
    if (group) {
      group.rows.push(c)
      group.owner = headedBy(group.owner, each)
    } else groups.set(each.key, { owner: each, rows: [c] })
  }
  return [...groups.values()].sort(
    (a, b) =>
      OWNER_RANK[a.owner.kind] - OWNER_RANK[b.owner.kind] ||
      a.owner.name.localeCompare(b.owner.name),
  )
}

export type BulkAction = "start" | "stop" | "restart" | "remove"

/** The verbs in the order the bar offers them. */
export const BULK_ACTIONS: readonly BulkAction[] = ["start", "restart", "stop", "remove"]

/** Each verb as it is said once done, for the toast and the bar's count. */
export const BULK_DONE: Record<BulkAction, string> = {
  start: "started",
  restart: "restarted",
  stop: "stopped",
  remove: "removed",
}

/**
 * Which of the chosen containers an action applies to, and which it leaves
 * out and why: Start only what is stopped, Stop and Restart only what runs,
 * Remove anything. Docker refuses to start a container that is dead or being
 * removed, and to remove one twice, so those are not counted as reached only
 * to come back as failures. The dashboard's own containers (`isDashboards`)
 * are never in a bulk Stop, Restart or Remove — a select-all would otherwise
 * take down the page that is doing the stopping, or the ingress every
 * deployment is reached through — and keep their verbs on their own rows. Its
 * siblings (`dashboardPart`: its updater, its settings restart) are in no bulk
 * verb at all, Start included.
 */
export function bulkPlan(
  chosen: Container[],
  action: BulkAction,
  own: ReadonlySet<string> = SHIPPED_PROJECT,
): { apply: Container[]; own: Container[] } {
  const left: Container[] = []
  const apply: Container[] = []
  for (const c of chosen) {
    const running = c.state === "running" || c.state === "restarting"
    if (action === "start") {
      if (running || ["paused", "dead", "removing"].includes(c.state)) continue
      if (partOf(c)?.sibling) left.push(c)
      else apply.push(c)
      continue
    }
    const reached = action === "remove" ? c.state !== "removing" : running
    if (!reached) continue
    if (isDashboards(c, own)) left.push(c)
    else apply.push(c)
  }
  return { apply, own: left }
}

/** What the bar's verbs leave out: which verbs do, and what they leave. */
export type Skipping = {
  actions: BulkAction[]
  /** The services of the dashboard's own project left out. */
  services: number
  /** What it starts beside them, in the bar's words, each with how many. */
  parts: { words: string; count: number }[]
}

/**
 * Which of these verbs leave one of the dashboard's own containers out of
 * what is chosen, in the bar's order: what its note names, so it says
 * "skipped" only where something is; and what is left out, its project's
 * services counted and the rest named ("ingress", "updater").
 */
export function skippingVerbs(
  chosen: Container[],
  actions: readonly BulkAction[],
  own: ReadonlySet<string> = SHIPPED_PROJECT,
): Skipping {
  const skipping = actions.filter((action) => bulkPlan(chosen, action, own).own.length > 0)
  const left = new Map(
    skipping.flatMap((action) => bulkPlan(chosen, action, own).own.map((c) => [c.id, c])),
  )
  const parts = new Map<string, number>()
  let services = 0
  for (const c of left.values()) {
    // A service of its project is that, whatever else it is called.
    const part = own.has(c.composeStack ?? "") ? undefined : partOf(c)
    if (part) parts.set(part.words, (parts.get(part.words) ?? 0) + 1)
    else services++
  }
  return {
    actions: skipping,
    services,
    parts: [...parts].map(([words, count]) => ({ words, count })),
  }
}

/**
 * The bar's note on what its verbs skip: `by` is the verbs, "Restart, Stop and
 * Remove". The first few are named and the rest counted, so a note of seven
 * kinds stays a note.
 */
export function skippedWords({ services, parts }: Skipping, by: string): string {
  const its = parts.map(({ words, count }) => (count === 1 ? words : plural(count, words)))
  const left = [
    ...(services > 0
      ? [{ said: services === 1 ? "own container" : "own containers", count: services }]
      : []),
    ...parts.map(({ count }, i) => ({
      said: services > 0 ? `its ${its[i]}` : its[i],
      count,
    })),
  ]
  const count = (some: typeof left) => some.reduce((sum, each) => sum + each.count, 0)
  const rest = count(left.slice(NAMED))
  const said = left.slice(0, NAMED).map((each) => each.said)
  const named = rest > 0 ? `${said.join(", ")} and ${rest} more` : listWords(said)
  return `The dashboard's ${named} ${count(left) === 1 ? "is" : "are"} skipped by ${by}`
}

/**
 * What stopping or removing a deployment's containers here does, and where
 * it is done instead, for the confirmation: its own page stops a deployment
 * and keeps that record, and a pull request's preview, which that page
 * cannot stop, is closed from its pull request.
 */
export function deploymentAdvice(
  action: "stop" | "remove",
  owners: Pick<ContainerOwner, "preview">[],
): string {
  const previews = owners.filter((owner) => owner.preview).length
  const instead =
    previews === 0
      ? action === "stop"
        ? "its own page stops it and says so"
        : "its own page stops it instead"
      : previews === owners.length
        ? "it is closed from its pull request instead"
        : action === "stop"
          ? "its own page stops it and says so, and a preview is closed from its pull request"
          : "its own page stops it instead, and a preview is closed from its pull request"
  const what = previews === owners.length ? "a preview" : "a deployment"
  return action === "stop"
    ? `Stopped here, ${what} reads as down rather than stopped on purpose; ${instead}.`
    : `Removed here, ${what} has nothing running until it is deployed again; ${instead}.`
}

/** At most this many names in a toast before "and N more". */
const NAMED = 3

/** Names, the first few and how many more: "web, db, cache and 4 more". */
export function someNames(names: string[], most = NAMED): string {
  if (names.length <= most) return listWords(names)
  return `${names.slice(0, most).join(", ")} and ${names.length - most} more`
}

/** "a", "a and b", "a, b and c". */
export function listWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? ""
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`
}

/**
 * The one toast at the end of a bulk verb that did not all go through: which
 * failed, by name, the first three and how many more; how many went through;
 * and why — the reason when there is one, or that the reasons differ, with the
 * first two of them.
 */
export function bulkFailureWords(
  action: BulkAction,
  failed: { name: string; reason: string }[],
  done: number,
): { title: string; description: string } {
  const title =
    `Could not ${action} ${someNames(failed.map((f) => f.name))}` +
    (done > 0 ? ` (${done} ${BULK_DONE[action]})` : "")
  const reasons = [...new Set(failed.map((f) => f.reason).filter(Boolean))]
  if (reasons.length <= 1) return { title, description: reasons[0] ?? "" }
  const rest = reasons.length - 2
  return {
    title,
    description:
      `For different reasons: ${reasons.slice(0, 2).join(" ")}` +
      (rest > 0 ? ` And ${plural(rest, "other")}.` : ""),
  }
}

export type NetRate = { rx: number; tx: number }

/**
 * Bytes a second in and out, from two frames of Docker's cumulative
 * counters. A counter that went backwards is a container that restarted
 * between the frames, and a frame too close to the last says nothing, so
 * neither has a rate; nor does a container on the host's network, whose
 * traffic Docker cannot attribute.
 */
export function networkRates(
  previous: Record<string, ContainerStats>,
  next: ContainerStats[],
): Record<string, NetRate> {
  const rates: Record<string, NetRate> = {}
  for (const stat of next) {
    const before = previous[stat.id]
    if (!before || stat.networkAvailable === false) continue
    const seconds = (Date.parse(stat.ts) - Date.parse(before.ts)) / 1000
    if (!(seconds >= 0.5)) continue
    const rx = stat.netRx - before.netRx
    const tx = stat.netTx - before.netTx
    if (rx < 0 || tx < 0) continue
    rates[stat.id] = { rx: rx / seconds, tx: tx / seconds }
  }
  return rates
}

/**
 * The container actions worth a line in Recent. The rest of what Docker
 * reports — `exec_start`, `attach`, `top` — is the daemon answering
 * questions, and a feed of those is a feed of this page's own polling.
 */
const RECENT_ACTIONS = new Set([
  "start",
  "die",
  "oom",
  "kill",
  "restart",
  "pause",
  "unpause",
  "destroy",
  "create",
  "health_status: unhealthy",
  "health_status: healthy",
])

/**
 * What happened to the containers lately, newest first, with each restart
 * loop one entry and each OOM kill on the exit it caused. A `stop` and a
 * `kill` say only that an exit is coming, and the exit says it better; a
 * health check passing is news only after it had failed, so a healthy
 * verdict is kept only when the same container's previous one was not.
 */
export function recentEntries(events: DockerEvent[]): EventEntry[] {
  const containers = events.filter((e) => e.type === "container" && RECENT_ACTIONS.has(e.action))
  const ordered = [...containers].sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
  const lastHealth = new Map<string, string>()
  const kept: DockerEvent[] = []
  for (const event of ordered) {
    const owner = event.id ?? event.name
    if (event.action.startsWith("health_status")) {
      const previous = lastHealth.get(owner)
      lastHealth.set(owner, event.action)
      if (event.action === "health_status: healthy" && previous !== "health_status: unhealthy")
        continue
    }
    kept.push(event)
  }
  return foldRestarts(kept).filter(
    (entry) => entry.kind === "loop" || entry.event.action !== "kill",
  )
}

/**
 * The containers whose last exit the kernel's OOM killer caused: from the
 * event log, where a kill sits beside its exit, and else from the listing,
 * which carries Docker's flag for a container that exited 137 (`oomKilled`).
 * The listing's status alone says 137, which `docker stop` also leaves; the
 * log forgets a kill when the dashboard restarts, and Docker does not. But
 * Docker's flag is any process the kernel killed in the run, a child's too,
 * and a stop after a child's kill is a 137 it marks: where the log holds the
 * exit, its word wins. The one set is every page's rule (`containerBucket`
 * and `containerWord` read only what the caller passes from it).
 */
export function oomKilledIds(
  entries: EventEntry[],
  containers: Pick<Container, "id" | "state" | "oomKilled">[] = [],
): Set<string> {
  const ids = new Set<string>()
  const settled = new Set<string>()
  // A start as the log's latest word beside a listing that says exited: the
  // log has not seen that exit yet (the Stacks page polls its log every 15 s
  // while the listing comes every 2), and Docker's flag is the only answer.
  const started = new Set<string>()
  for (const entry of entries) {
    const event = entry.kind === "loop" ? entry.exit : entry.event
    const id = event.id
    if (!id || settled.has(id)) continue
    if (entry.kind === "event" && event.action !== "die") {
      // A start after the exit means the exit is no longer the latest word.
      if (event.action === "start") {
        settled.add(id)
        started.add(id)
      }
      continue
    }
    settled.add(id)
    if (entry.kind === "loop" ? entry.oom : Boolean(entry.oom)) ids.add(id)
  }
  for (const c of containers) {
    if (c.state !== "exited" || c.oomKilled !== true) continue
    if (!settled.has(c.id) || started.has(c.id)) ids.add(c.id)
  }
  return ids
}

/** A kill explains the exit that follows it this soon, as the backend's event store holds too. */
const KILL_EXPLAINS_EXIT_MS = 30_000

/**
 * Whether every exit in a loop was asked for through Docker: each `die` came
 * within thirty seconds of a `kill`, which is what `docker restart`, `docker
 * stop` and the row's Restart send and what a container falling over never
 * does. The signal is not read: a stop sends whatever the image names as its
 * `STOPSIGNAL` (TERM, postgres's INT, nginx's QUIT, haproxy's USR1, httpd's
 * WINCH), and a reload's HUP followed by a crash a minute later is still a
 * crash, by the time alone. The backend's event store keeps the same 30 s
 * window (`noteRequest`), though it lets one `kill` or `stop` explain every
 * `die` inside it, where each `die` here needs a `kill` of its own: a restart
 * whose new process crashes twenty seconds on is asked for there and a crash
 * here. Two Restarts pressed in the same ten minutes fold into
 * a loop as readily as two crashes, and are no alarm. A watchdog that
 * restarts a container through Docker (autoheal) reads the same, since
 * Docker does not say who asked. The `stop` event comes after the exit it
 * belongs to, so it explains nothing here.
 */
function askedFor(loop: Extract<EventEntry, { kind: "loop" }>): boolean {
  let killedAt: number | undefined
  // The loop keeps its events newest first.
  for (const event of [...loop.events].reverse()) {
    if (event.action === "kill") killedAt = Date.parse(event.time)
    else if (event.action === "die") {
      const at = Date.parse(event.time)
      if (killedAt === undefined || at - killedAt > KILL_EXPLAINS_EXIT_MS) return false
      killedAt = undefined
    }
  }
  return true
}

/** How long after its last restart a loop is still said on its container's row. */
export const LOOP_SAID_MS = 10 * 60_000

/**
 * The containers that keep coming back, by id: each one's latest restart loop
 * in the event log as words, "restarted ×4 in 3 min · exit 1". A container
 * that is running again reads as up and fine on its state alone, which is the
 * loop hiding behind its last good moment, so its row says this instead —
 * while the loop is recent. The event log holds the last two hundred events,
 * which on a quiet server reach back days; said with no time, an old loop
 * would stand in place of the uptime for as long as the log kept it. A loop
 * of restarts somebody asked for (`askedFor`) is not said at all.
 */
export function restartLoops(entries: EventEntry[], now = Date.now()): Map<string, string> {
  const out = new Map<string, string>()
  const seen = new Set<string>()
  for (const entry of entries) {
    if (entry.kind !== "loop") continue
    const id = entry.exit.id
    if (!id || seen.has(id)) continue
    seen.add(id)
    // The latest loop decides: an old one is no news, and neither is any before it.
    if (now - Date.parse(entry.until) > LOOP_SAID_MS) continue
    if (askedFor(entry)) continue
    const why = entry.oom
      ? "killed for memory"
      : entry.exitCode && entry.exitCode !== "0"
        ? `exit ${entry.exitCode}`
        : undefined
    const span = spanWords(Date.parse(entry.until) - Date.parse(entry.since))
    out.set(id, [`restarted ×${entry.times} in ${span}`, why].filter(Boolean).join(" · "))
  }
  return out
}
