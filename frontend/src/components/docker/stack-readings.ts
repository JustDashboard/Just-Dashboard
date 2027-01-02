import type { ComposeService, ComposeStack, Container, ContainerStats } from "@/lib/types"
import { hueFor, LANES } from "@/lib/hue"
import { duration, plural } from "@/lib/format"
import { crashed } from "@/components/docker/overview"
import { waysIn } from "@/components/docker/stack-service-readings"
import {
  DASHBOARD_STACK,
  dashboardProjects,
  exitedWhen,
  someNames,
  type ContainerOwner,
} from "@/components/docker/containers"

/**
 * What the Stacks page reads off the stack list and the containers socket:
 * which chip a stack is counted under, each stack's services joined to their
 * live containers and summed, who it belongs to, the list's order, and which
 * of the chosen stacks a verb reaches.
 */

/**
 * A stack's colour: its name's lane, the same on every visit. A compose
 * project is a namespace, which is what lanes name (§15), and it is what ties
 * a stack's containers on the Containers page to its name here.
 */
export function stackLane(stack: string) {
  return hueFor(stack, LANES)
}

/**
 * Where a stack sits for the page's state chips. Every stack is in exactly
 * one: failing where one of its services is (`serviceSegments`: crashed,
 * killed for memory, restarting, failing its check), else running where
 * anything of it runs, finished where its row says Finished (every service
 * a job that ran and is done), stopped where it was deployed, and never
 * deployed. Failing is the containers' own state, as the Containers page's
 * chip counts it, not a finding: a leftover container or a service stopped
 * on purpose leaves a stack where its running puts it.
 */
export type StackBucket = "failing" | "running" | "stopped" | "finished" | "undeployed"

export function stackBucket(
  stack: Pick<ComposeStack, "services" | "declared" | "running" | "deployed" | "orphans" | "state">,
  oomKilled?: ReadonlySet<string>,
): StackBucket {
  const leftover = new Set(stack.orphans ?? [])
  if (
    serviceSegments(stack, oomKilled).some((s) => s.state === "failing" && !leftover.has(s.name))
  ) {
    return "failing"
  }
  if (stack.running > 0) return "running"
  // As the row's word says it (`stack.state`), so the chip it is counted
  // under and the row agree.
  if (stack.deployed) return stack.state === "finished" ? "finished" : "stopped"
  return "undeployed"
}

/** Worst first: a stack that is down before one whose jobs are done. */
const BUCKET_RANK: Record<StackBucket, number> = {
  failing: 0,
  running: 1,
  stopped: 2,
  finished: 3,
  undeployed: 4,
}

/** One row under a stack: the compose service, and its container where one exists. */
export type ServiceLine = {
  /** The container's id, or the stack and service for one compose never created. */
  key: string
  service: ComposeService
  /** The socket's copy, which moves the moment Docker does; the stack list polls. */
  container?: Container
  stat?: ContainerStats
  /** Running under this project name with no service in the compose file. */
  orphan: boolean
  state: string
  health?: string
}

/** The containers a stack's services run as, where they exist. */
export function stackContainers(line: Pick<StackLine, "lines">): Container[] {
  return line.lines.flatMap((each) => (each.container ? [each.container] : []))
}

export type StackLine = {
  stack: ComposeStack
  bucket: StackBucket
  lines: ServiceLine[]
  /** Each service the project declares, as the strip draws it, read off the socket's states. */
  segments: ServiceSegment[]
  /** Percent of one core, summed over the stack's measured containers. */
  cpu: number
  /** Zero is a reading. A stack without any sample has no memory figure. */
  memory: number | undefined
  /** Whether any running container has a reading yet. */
  measured: boolean
}

/** Worst first: failing its check, then down, then never created, then up. */
function serviceRank(line: ServiceLine) {
  if (line.health === "unhealthy") return 0
  if (line.service.missing) return 2
  if (line.state !== "running") return 1
  return 3
}

/**
 * Every stack with its services joined to the containers socket, worst first:
 * the stacks failing, then those running, those stopped, and the compose
 * files never deployed — each in name order, so a stack does not move
 * because a reading did. A service's state is the socket's where it has the
 * container, so a crash reads on the stack's row the moment Docker says it,
 * not at the list's next poll.
 */
export function stackLines(
  stacks: ComposeStack[],
  containers: Container[],
  stats: Record<string, ContainerStats>,
  oomKilled?: ReadonlySet<string>,
): StackLine[] {
  const byId = new Map(containers.map((c) => [c.id, c]))
  return stacks
    .map((stack) => {
      const orphans = new Set(stack.orphans)
      const lines = stack.services
        .map((service): ServiceLine => {
          const container = service.container ? byId.get(service.container) : undefined
          return {
            key: service.container || `${stack.name}/${service.name}`,
            service,
            container,
            stat: service.container ? stats[service.container] : undefined,
            orphan: orphans.has(service.name),
            state: container?.state ?? service.state,
            health: container ? container.health : service.health,
          }
        })
        .sort(
          (a, b) => serviceRank(a) - serviceRank(b) || a.service.name.localeCompare(b.service.name),
        )
      const live = {
        ...stack,
        services: stack.services.map((service) => {
          const container = service.container ? byId.get(service.container) : undefined
          return container
            ? {
                ...service,
                state: container.state,
                status: container.status,
                health: container.health,
              }
            : service
        }),
      }
      let cpu = 0
      let memory: number | undefined
      let measured = false
      for (const line of lines) {
        if (line.state !== "running" || !line.stat) continue
        memory = (memory ?? 0) + line.stat.memUsage
        if (line.stat.cpuReady === false) continue
        cpu += line.stat.cpuPercent
        measured = true
      }
      return {
        stack,
        bucket: stackBucket(live, oomKilled),
        lines,
        segments: serviceSegments(live, oomKilled),
        cpu,
        memory,
        measured,
      }
    })
    .sort(
      (a, b) =>
        BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket] || a.stack.name.localeCompare(b.stack.name),
    )
}

/** Where the Stacks page keeps its search, its chips and its order, which a stack's rail reads too. */
export const STACK_FILTER_KEYS = {
  query: "docker.stacks.query",
  state: "docker.stacks.state.075",
  kind: "docker.stacks.kind",
  sort: "docker.stacks.sort",
} as const

/** Who runs a stack, which the kind menu narrows by. */
export type StackKind = "deployment" | "stack" | "dashboard"

export const STACK_KINDS: readonly StackKind[] = ["deployment", "stack", "dashboard"]

/**
 * Who a stack belongs to, as the Containers list names its containers'
 * owners (`useContainerOwners`): a deployment's compose project is the
 * deployment, by the project's name rather than the `jd-e111` it runs as;
 * the dashboard's own project is the dashboard, whatever it is called; the
 * rest are compose projects of their own. A stack with nothing created is
 * read by its name alone.
 *
 * The dashboard's own is read off the stack list's services too (a
 * `backend` on the dashboard's image, `dashboardProjects`' rule), so a
 * dashboard run under another project name is not taken for a compose
 * project of its own, and so offered to a bulk Stop, before the containers
 * socket's first frame, or while the socket is down; and the server's word
 * (`own`) is taken where it knows the dashboard by its data directory, which
 * no listing here carries, and refuses the verbs.
 */
export function stackOwner(
  line: Pick<StackLine, "stack" | "lines">,
  ownerFor: (container: Container) => ContainerOwner,
  own: ReadonlySet<string>,
): ContainerOwner {
  return stackOwnerOf(line.stack, stackContainers(line), ownerFor, own)
}

/** `stackOwner` for a stack read with its containers beside it, as its own page reads it. */
export function stackOwnerOf(
  stack: Pick<ComposeStack, "name" | "services" | "own">,
  containers: Container[],
  ownerFor: (container: Container) => ContainerOwner,
  own: ReadonlySet<string>,
): ContainerOwner {
  const name = stack.name
  for (const container of containers) {
    const owner = ownerFor(container)
    if (owner.kind === "deployment" || owner.kind === "dashboard") return owner
  }
  if (stack.own || own.has(name) || runsTheDashboard(stack))
    return { key: DASHBOARD_STACK, kind: "dashboard", name: "Just Dashboard", stack: name }
  return { key: name, kind: "stack", name, stack: name }
}

/** Whether a stack's own services say it is the dashboard, as its containers would. */
function runsTheDashboard(stack: Pick<ComposeStack, "name" | "services">) {
  return dashboardProjects(
    stack.services.map((service) => ({
      image: service.image,
      labels: {},
      name: service.name,
      composeStack: stack.name,
      composeService: service.name,
    })),
  ).has(stack.name)
}

/** What the row calls a stack: a deployment by its project's name, every other by its own. */
export function stackName(line: Pick<StackLine, "stack">, owner: ContainerOwner) {
  return owner.kind === "deployment" && owner.project ? owner.name : line.stack.name
}

/** The kind a stack is counted under: the dashboard's, a deployment's, or a compose project. */
export function stackKind(owner: Pick<ContainerOwner, "kind">): StackKind {
  return owner.kind === "deployment" || owner.kind === "dashboard" ? owner.kind : "stack"
}

/**
 * The stacks a search, a state chip and a kind leave, in the order they
 * came. A stack found by one of its services or their images says which
 * (`matched`), since the row does not list them; a deployment is found by its
 * project's name too.
 */
export function matchingStacks(
  lines: StackLine[],
  { query, state, kind }: { query: string; state?: StackBucket | ""; kind?: StackKind | "" },
  ownerOf?: (line: StackLine) => ContainerOwner,
): { line: StackLine; matched?: string[] }[] {
  const needle = query.trim().toLowerCase()
  return lines.flatMap((line) => {
    if (state && line.bucket !== state) return []
    const owner = ownerOf?.(line)
    if (kind && (owner ? stackKind(owner) : "stack") !== kind) return []
    if (
      !needle ||
      line.stack.name.toLowerCase().includes(needle) ||
      (owner?.kind === "deployment" && owner.name.toLowerCase().includes(needle))
    ) {
      return [{ line }]
    }
    const matched = line.lines
      .filter(
        (s) =>
          s.service.name.toLowerCase().includes(needle) ||
          s.service.image.toLowerCase().includes(needle),
      )
      .map((s) => s.service.name)
    return matched.length > 0 ? [{ line, matched }] : []
  })
}

export type StackSortKey = "state" | "name" | "cpu" | "memory"
export type StackSort = { key: StackSortKey; dir: "asc" | "desc" }

export const DEFAULT_STACK_SORT: StackSort = { key: "state", dir: "asc" }

/** The direction a column sorts in when it is first pressed: figures heaviest first. */
export const STACK_FIRST_DIR: Record<StackSortKey, StackSort["dir"]> = {
  state: "asc",
  name: "asc",
  cpu: "desc",
  memory: "desc",
}

/** The list's order in words, for the rail's caption; the list says it with its heading's chevron. */
export const STACK_SORT_WORDS: Record<StackSortKey, Record<StackSort["dir"], string>> = {
  state: { asc: "failing first", desc: "failing last" },
  name: { asc: "by name", desc: "by name, Z to A" },
  cpu: { asc: "by processor, lightest first", desc: "by processor" },
  memory: { asc: "by memory, lightest first", desc: "by memory" },
}

/**
 * The order the session holds, as one the list knows: a key or a direction
 * it does not (an older build's, or storage edited by hand) is the default,
 * not an order that sorts by memory under a caption that says nothing.
 */
export function stackSortOf(value: unknown): StackSort {
  const sort = value as Partial<StackSort> | null | undefined
  if (
    sort &&
    typeof sort === "object" &&
    typeof sort.key === "string" &&
    Object.hasOwn(STACK_FIRST_DIR, sort.key) &&
    (sort.dir === "asc" || sort.dir === "desc")
  ) {
    return { key: sort.key, dir: sort.dir }
  }
  return DEFAULT_STACK_SORT
}

/**
 * The list's order. By state is the default and puts what is failing first,
 * then by name within a state; by a figure, a stack with nothing running goes
 * last in either direction, because "nothing" is neither the heaviest nor the
 * lightest. `nameOf` is what the row is called, so a deployment sorts by its
 * project's name.
 */
export function sortStacks<T extends { line: StackLine }>(
  rows: T[],
  sort: StackSort,
  nameOf: (line: StackLine) => string = (line) => line.stack.name,
): T[] {
  const flip = sort.dir === "asc" ? 1 : -1
  const byName = (a: T, b: T) => nameOf(a.line).localeCompare(nameOf(b.line))
  const figure = ({ line }: T) => {
    if (line.stack.running === 0) return undefined
    if (sort.key === "cpu") return line.measured ? line.cpu : undefined
    return line.memory
  }
  return [...rows].sort((a, b) => {
    switch (sort.key) {
      case "name":
        return flip * byName(a, b)
      case "state": {
        const rank = BUCKET_RANK[a.line.bucket] - BUCKET_RANK[b.line.bucket]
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

/**
 * The declared services that are up. `running` counts containers, so a stack
 * still running a service its file dropped read "3 of 2 services up".
 */
export function declaredUp(line: Pick<StackLine, "stack" | "segments">) {
  return line.segments.filter((s) => s.up && !line.stack.orphans.includes(s.name)).length
}

/**
 * The line under a stack's state: what is wrong where something is (the
 * first failing service and what it is doing, and how many more), how long
 * it has been whole while it runs, which of it is stopped while part of it
 * runs, when it stopped, or that it never ran. `now` makes the time tick.
 */
export function stateDetail(
  line: StackLine,
  now: number,
): { words: string; tone?: "danger" } | undefined {
  // A leftover container is said on the row apart (its orphan count), and a
  // deploy removes it: it is not what is wrong with the stack, nor down.
  const declared = line.segments.filter((s) => !line.stack.orphans.includes(s.name))
  const failing = declared.filter((s) => s.state === "failing")
  if (failing.length > 0) {
    const [first] = failing
    const more = failing.length > 1 ? ` · ${failing.length - 1} more` : ""
    return { words: `${first.name} ${first.word}${more}`, tone: "danger" }
  }
  const { stack } = line
  if (!stack.deployed) return { words: "never deployed" }
  if (stack.running > 0) {
    const down = declared.filter((s) => s.state === "stopped" || s.state === "missing")
    if (down.length > 0) {
      return {
        words: `${someNames(
          down.map((s) => s.name),
          2,
        )} ${down.length === 1 ? "is" : "are"} down`,
      }
    }
    // Whole since the last of it started: the youngest container's uptime.
    let youngest = Infinity
    for (const container of stackContainers(line)) {
      if (container.state !== "running") continue
      const started = container.startedAt ? Date.parse(container.startedAt) : NaN
      const seconds = Number.isNaN(started)
        ? container.uptimeSeconds
        : Math.max(0, (now - started) / 1000)
      youngest = Math.min(youngest, seconds)
    }
    return Number.isFinite(youngest) && youngest > 0
      ? { words: `up ${duration(youngest)}` }
      : undefined
  }
  // Stopped, or every job of it ran and is done: when the last of it did, as
  // Docker's status says it. With no time to say, nothing: the state word
  // above already says "Stopped" or "Finished".
  const verb = stack.state === "finished" ? "finished" : "stopped"
  let last: { when: string; ago: number } | undefined
  for (const container of stackContainers(line)) {
    const when = exitedWhen(container)
    if (!when) continue
    const ago = agoSeconds(when)
    if (!last || ago < last.ago) last = { when, ago }
  }
  return last ? { words: `${verb} ${last.when}` } : undefined
}

const AGO_UNITS: Record<string, number> = {
  second: 1,
  minute: 60,
  hour: 3600,
  day: 86_400,
  week: 604_800,
  month: 2_592_000,
  year: 31_536_000,
}

/**
 * Docker's "2 hours ago", "a minute ago", "less than a second ago" as
 * seconds, to tell which of a stack's exits was the last; Infinity for words
 * it does not know, which then never counts as the latest.
 */
export function agoSeconds(words: string): number {
  const text = words.toLowerCase()
  if (text.startsWith("less than")) return 0
  const match = text.match(/^(\d+|an?)\s+(second|minute|hour|day|week|month|year)s?\b/)
  if (!match) return Infinity
  const count = /^\d+$/.test(match[1]) ? Number(match[1]) : 1
  return count * AGO_UNITS[match[2]]
}

/**
 * The ports the stacks' running services publish, each way in once: Docker
 * lists a port published on every interface twice, for 0.0.0.0 and for ::,
 * and the stack's own page counts it once (`waysIn`).
 */
export function publishedCount(lines: Pick<StackLine, "lines">[]) {
  return lines.reduce(
    (n, line) =>
      n +
      waysIn(
        line.lines
          .filter((s) => s.state === "running")
          .map((s) => ({ key: s.key, service: s.service })),
      ).length,
    0,
  )
}

/**
 * The services line: how many of the declared are up, and how many are jobs
 * that ran and are done, or how many are defined.
 */
export function servicesWords(line: Pick<StackLine, "stack" | "segments">) {
  const declared = declaredCount(line)
  if (!line.stack.deployed) return `${plural(declared, "service")} defined`
  const finished = line.segments.filter(
    (s) => s.state === "finished" && !line.stack.orphans.includes(s.name),
  ).length
  const up = `${declaredUp(line)} of ${declared} up`
  return finished > 0 ? `${up} · ${finished} finished` : up
}

/** The services the file declares, which a leftover container it runs is not one of. */
export function declaredCount(line: Pick<StackLine, "stack" | "segments">) {
  return line.segments.filter((s) => !line.stack.orphans.includes(s.name)).length
}

/** A segment of a stack's strip: what its service is doing, as the strip draws it. */
export type ServiceSegment = {
  name: string
  state: "missing" | "running" | "starting" | "failing" | "stopped" | "finished"
  word: string
  /** Whether any of its containers is up (running or starting), which the "of … up" counts. */
  up: boolean
}

// Which of a scaled service's containers speaks for it, as on the stack's
// own page (`stackVerdict`): one failing or starting is news, then one
// running, and one that ran and ended only when no other one is down.
const SPEAKS_FIRST: Record<ServiceSegment["state"], number> = {
  failing: 0,
  starting: 1,
  running: 2,
  stopped: 3,
  finished: 4,
  missing: 5,
}

/**
 * Each service the project declares, once, in the order it declares them:
 * up, starting, failing, stopped, or not created. A service whose container
 * exited reads as the container cards and Activity read the exit
 * (`crashed`): a stop is grey, and a failure or a kill for memory red.
 * `oomKilled` is the ids the kernel killed for memory (`oomKilledIds`: the
 * event log, and Docker's flag on the listing where the log has lost the
 * exit), which a 137's status alone cannot tell from `docker stop`'s.
 *
 * A scaled service is one segment, read as its page reads it: by the replica
 * that says the most, and up while any replica is, so a finished replica
 * beside a stopped one is stopped, and a crashed one beside a running one is
 * failing and still counted up, whichever of them the list sent last.
 */
export function serviceSegments(
  stack: Pick<ComposeStack, "services" | "declared">,
  oomKilled: ReadonlySet<string> = new Set(),
): ServiceSegment[] {
  const byName = new Map<string, ServiceSegment>()
  for (const service of stack.services) {
    const segment = segmentOf(service, oomKilled)
    const held = byName.get(service.name)
    if (!held) byName.set(service.name, segment)
    else {
      const speaks = SPEAKS_FIRST[segment.state] < SPEAKS_FIRST[held.state] ? segment : held
      byName.set(service.name, { ...speaks, up: held.up || segment.up })
    }
  }
  // The backend always sends the list; a stack handed over without one still draws its services.
  const names = [...new Set([...(stack.declared ?? []), ...stack.services.map((s) => s.name)])]
  return names.map(
    (name) => byName.get(name) ?? { name, state: "missing", word: "not created", up: false },
  )
}

/** One container's segment, as `serviceSegments` reads it. */
function segmentOf(service: ComposeService, oomKilled: ReadonlySet<string>): ServiceSegment {
  const name = service.name
  const of = (state: ServiceSegment["state"], word: string): ServiceSegment => ({
    name,
    state,
    word,
    up: state === "running" || state === "starting",
  })
  if (service.missing) return of("missing", "not created")
  if (service.state === "running") {
    return service.health === "unhealthy"
      ? of("failing", "failing its check")
      : service.health === "starting"
        ? of("starting", "starting")
        : of("running", "running")
  }
  if (service.state === "restarting" || service.state === "dead") {
    return of("failing", service.state)
  }
  if (service.state === "exited" && oomKilled.has(service.container)) {
    return of("failing", "killed for memory")
  }
  if (crashed(service)) return of("failing", crashWords(service.status))
  // A job that ran and exited 0 unasked, as the server settles it from the
  // event log: done, as the stack's own page says, not down.
  return service.finished && service.state === "exited"
    ? of("finished", "finished")
    : of("stopped", service.status || service.state)
}

/** "Exited (1) 3 minutes ago" as the strip and the state line say it: "exited with 1". */
function crashWords(status: string) {
  const match = status.match(/^Exited\s*\((-?\d+)\)/i)
  return match ? `exited with ${match[1]}` : status
}

/** The compose verbs that can be run over several stacks at once. */
export type StackBulkAction = "up" | "restart" | "stop"

export const STACK_BULK_DONE: Record<StackBulkAction, string> = {
  up: "deployed",
  restart: "restarted",
  stop: "stopped",
}

/**
 * Whether a stack can be chosen at all: one with a compose file this
 * dashboard reaches, and not the dashboard's own, which a bulk verb never
 * reaches (Stop would take down the page doing the stopping, and a deploy of
 * it is the updater's).
 */
export function choosable(line: Pick<StackLine, "stack">, owner: Pick<ContainerOwner, "kind">) {
  return line.stack.managed && owner.kind !== "dashboard"
}

/** A different Compose project may take a name while a selection or question is open. */
export function stackDefinition(stack: ComposeStack) {
  return JSON.stringify([stack.name, stack.workingDir, stack.configFiles])
}

/**
 * Which of the chosen stacks a verb reaches: Deploy whatever is not wholly
 * running (it starts what is stopped and creates what is missing), Restart
 * and Stop whatever runs. Never one that cannot be chosen. A stack whose jobs
 * all ran and are done is whole: Deploy would run them again.
 */
export function stackBulkPlan<T extends { line: StackLine; owner: ContainerOwner }>(
  chosen: T[],
  action: StackBulkAction,
): T[] {
  return chosen.filter(({ line, owner }) => {
    if (!choosable(line, owner)) return false
    if (action === "up") {
      const whole = line.stack.state === "running" || line.stack.state === "finished"
      return !whole || line.bucket === "failing"
    }
    return line.stack.running > 0
  })
}

/**
 * The toast at the end of a bulk verb that did not all go through: which
 * stacks, the first three by name and how many more; how many went through;
 * and why, where the reasons agree.
 */
export function stackFailureWords(
  action: StackBulkAction,
  failed: { name: string; reason: string }[],
  done: number,
): { title: string; description: string } {
  const verb = action === "up" ? "deploy" : action
  const title =
    `Could not ${verb} ${someNames(failed.map((f) => f.name))}` +
    (done > 0 ? ` (${done} ${STACK_BULK_DONE[action]})` : "")
  const reasons = [...new Set(failed.map((f) => f.reason).filter(Boolean))]
  return { title, description: reasons.length === 1 ? reasons[0] : "" }
}

/**
 * The longest a remembered kind holds the list, or the rail beside a stack,
 * in its ghosts for the containers' first frame, which says who owns a stack.
 */
export const OWNERS_WAIT_MS = 6_000
