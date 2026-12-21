import type {
  ComposeService,
  Container,
  ContainerPort,
  ContainerSparkline,
  ContainerStats,
  DockerEvent,
  DockerNetwork,
  PortRoute,
} from "@/lib/types"
import type { DotTone } from "@/components/status-dot"
import { askedExits, foldRestarts, settleAskedExits, type EventEntry } from "@/lib/docker-events"
import { duration } from "@/lib/format"
import { hueFor, LANES } from "@/lib/hue"
import {
  changeWords,
  DELIBERATE_EXITS as DELIBERATE,
  dockerDuration,
  exitWords,
} from "@/components/docker/words"

/**
 * What a stack's page reads off the stack, the containers socket and the
 * stack's events, kept apart from the page so the words and the joins can be
 * tested without a browser.
 *
 * A compose service is three things wearing one name: the service the file
 * declares, the container compose made for it, and that container's live
 * frame. The stack poll knows the first two every ten seconds; the socket
 * knows the container the moment Docker does. So a service is read from the
 * socket's copy of its container where there is one and from the poll
 * otherwise, and its state is read with the event log beside it, because the
 * listing says 137 for a container the kernel killed for memory and for one
 * somebody stopped, and says nothing at all about a restart loop.
 */

/** Where a service sits for the table's chips and the verdict. Every service is in one. */
export type ServiceBucket = "failing" | "starting" | "missing" | "stopped" | "paused" | "running"

/** Worst first, which is the order the table opens in. */
export const BUCKET_RANK: Record<ServiceBucket, number> = {
  failing: 0,
  starting: 1,
  missing: 2,
  stopped: 3,
  paused: 4,
  running: 5,
}

export function bucketTone(bucket: ServiceBucket): DotTone {
  switch (bucket) {
    case "failing":
      return "danger"
    case "starting":
    case "missing":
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
 * The statuses a deliberate stop leaves behind: `docker stop` sends SIGTERM
 * (143) and then SIGKILL (137), Ctrl-C is SIGINT (130). None of them says the
 * service failed — 137 says so only when the OOM killer sent it, which the
 * event log knows and the listing does not.
 */

/** The status in Docker's "Exited (137) 2 hours ago" or "Restarting (1) 8 seconds ago". */
export function exitCodeOf(status: string | undefined): number | undefined {
  const match = status?.match(/^(?:Exited|Restarting)\s*\((-?\d+)\)/i)
  return match ? Number(match[1]) : undefined
}

/** When the listing puts the last exit: "2 hours ago", "a minute ago". */
export function exitedWhen(status: string | undefined): string | undefined {
  const match = status?.match(/^Exited\s*\(-?\d+\)\s*(.+)$/i)
  return (match?.[1] && dockerDuration(match[1])) || undefined
}

/** A run of restarts, from the event log: what the listing's one word cannot say. */
export type RestartLoop = { times: number; since: number; until: number; exitCode?: string }

export type NetRate = { rx: number; tx: number }

export type ServiceReading = {
  /**
   * The row's own name: the compose service's, and for the second replica on
   * of a scaled service its number after it ("web #2"), since a scaled
   * service is a container a replica. Compose's verbs take `service.name`.
   */
  key: string
  /** Which replica of a scaled service this is; none for a service of one. */
  replica?: number
  service: ComposeService
  /** The socket's copy of its container, which moves the moment Docker does. */
  container?: Container
  /** The container's id, from the socket or the poll; none for a service never created. */
  containerId?: string
  stat?: ContainerStats
  rate?: NetRate
  /** The processor's last hour, a bucket a point. */
  trend?: number[]
  memoryTrend?: number[]
  /** Running under this project with no service in the compose file. */
  orphan: boolean
  bucket: ServiceBucket
  /** Docker's state, as the freshest source says it. */
  state: string
  health?: string
  /** The state as one word: Docker's where it is true, a sharper one where it is not. */
  word: string
  exitCode?: number
  oomKilled: boolean
  /**
   * Exited 0 with no stop or kill asked for before it: a job that did its
   * work and ended, which is not a service somebody has to bring back.
   */
  finished: boolean
  loop?: RestartLoop
  /** The service's lane: the hue its name takes here, in the band and in its logs. */
  lane: string
}

/** A service's colour: its name's lane, the one the stack's log draws its lines in. */
export function serviceLane(name: string) {
  return hueFor(name, LANES)
}

/** A loop this long ago is history, not the state the service is in. */
const LOOP_FRESH_MS = 15 * 60_000

/**
 * What the event log says about each container: whether its last exit was
 * the OOM killer's, and the restart loop it is in. Keyed by container id and
 * read from the folded entries newest first, so the latest word wins — with
 * the loop looked for on its own, because a container that is down between
 * two tries has its newest exit as a row of its own after the loop it ends.
 */
export type EventFact = {
  oomKilled: boolean
  started?: boolean
  /** Whether the newest exit answered a stop or a kill somebody asked for; unset with no exit. */
  asked?: boolean
  loop?: RestartLoop
}

export function eventFacts(
  entries: EventEntry[],
  now: number,
  /** The exits somebody asked for (`askedExits`), from the same events. */
  asked: Set<DockerEvent> = new Set(),
): Map<string, EventFact> {
  const facts = new Map<string, EventFact>()
  const fact = (id: string) => {
    const known = facts.get(id) ?? { oomKilled: false }
    facts.set(id, known)
    return known
  }
  const settled = new Set<string>()
  const looped = new Set<string>()
  for (const entry of entries) {
    const event = entry.kind === "loop" ? entry.exit : entry.event
    const id = event.id
    if (!id) continue
    if (entry.kind === "loop" && !looped.has(id)) {
      looped.add(id)
      const until = Date.parse(entry.until)
      if (now - until <= LOOP_FRESH_MS) {
        fact(id).loop = {
          times: entry.times,
          since: Date.parse(entry.since),
          until,
          exitCode: entry.exitCode,
        }
      }
    }
    if (settled.has(id)) continue
    if (entry.kind === "loop") {
      settled.add(id)
      fact(id).oomKilled = entry.oom
      fact(id).asked = asked.has(entry.exit)
      continue
    }
    // A start after the exit means the exit is no longer the latest word.
    if (event.action === "start") {
      settled.add(id)
      fact(id).started = true
      continue
    }
    if (event.action !== "die") continue
    settled.add(id)
    fact(id).oomKilled = Boolean(entry.oom)
    fact(id).asked = asked.has(event)
  }
  return facts
}

function bucketOf(
  state: string,
  health: string | undefined,
  code: number | undefined,
  oomKilled: boolean,
  missing: boolean,
): ServiceBucket {
  if (missing) return "missing"
  switch (state) {
    case "restarting":
    case "dead":
      return "failing"
    case "paused":
      return "paused"
    case "running":
      if (health === "unhealthy") return "failing"
      if (health === "starting") return "starting"
      return "running"
    case "exited":
      if (oomKilled) return "failing"
      return code !== undefined && !DELIBERATE.has(code) ? "failing" : "stopped"
    default:
      return "stopped"
  }
}

function wordOf(
  state: string,
  health: string | undefined,
  code: number | undefined,
  oomKilled: boolean,
  missing: boolean,
  finished: boolean,
): string {
  if (missing) return "Not created"
  if (finished) return "Finished"
  switch (state) {
    case "running":
      if (health === "unhealthy") return "Unhealthy"
      if (health === "starting") return "Starting"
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
    case "exited":
      if (oomKilled) return "Out of memory"
      if (code === undefined || DELIBERATE.has(code)) return "Stopped"
      return "Crashed"
    default:
      return state ? state[0].toUpperCase() + state.slice(1) : "Unknown"
  }
}

/**
 * Bytes a second in and out, from two frames of Docker's cumulative
 * counters. A counter that went backwards is a container that restarted
 * between the frames and a frame too close to the last says nothing, so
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
 * Every service of the stack joined to its live container, worst first and
 * by name within a state, so a row does not move because a reading did.
 */
export function serviceReadings({
  services,
  orphans,
  containers,
  stats,
  rates,
  trends,
  events,
  now,
}: {
  services: ComposeService[]
  orphans: string[]
  /** The containers socket's list; only this stack's are joined. */
  containers: Container[]
  stats: Record<string, ContainerStats>
  rates: Record<string, NetRate>
  /** Each container's last hour, by container name. */
  trends: Map<string, ContainerSparkline>
  events: DockerEvent[]
  now: number
}): ServiceReading[] {
  const byId = new Map(containers.map((c) => [c.id, c]))
  const byService = new Map<string, Container>()
  for (const c of containers) if (c.composeService) byService.set(c.composeService, c)
  // A stop somebody asked for is a stop, as the Events view reads it.
  const settled = settleAskedExits(events)
  const facts = eventFacts(foldRestarts(settled), now, askedExits(settled))
  const orphaned = new Set(orphans)
  const replicas = replicaNumbers(services, byId)

  return services
    .map((service, index): ServiceReading => {
      const missing = Boolean(service.missing)
      const container = missing
        ? undefined
        : ((service.container ? byId.get(service.container) : undefined) ??
          byService.get(service.name))
      const containerId = container?.id ?? (service.container || undefined)
      const state = container?.state ?? service.state
      const health = container ? container.health : service.health
      const status = container?.status ?? service.status
      const code = exitCodeOf(status)
      const fact = containerId ? facts.get(containerId) : undefined
      // The log's word where it holds the exit, Docker's flag on the listing
      // where it does not (a restart of the dashboard, or a log whose latest
      // word is a start the listing has seen past): `oomKilledIds`' rule.
      const oomKilled =
        state === "exited" &&
        (fact && !fact.started ? fact.oomKilled : container?.oomKilled === true)
      const loop = state === "running" && health !== "unhealthy" ? undefined : fact?.loop
      const up = state === "running"
      // Only the log can say nobody asked. The page reads this stack's newest
      // 300 events; where they hold no exit of it, the server's word stands,
      // read from the whole log as the Stacks list reads it
      // (`SettleFinishedJobs`), so a sibling's restart loop cannot push a
      // job's exit out of the page and make it read Stopped beside the list's
      // Finished. Without either, a clean exit is a stop.
      const asked = fact?.asked
      const finished =
        state === "exited" &&
        code === 0 &&
        (asked === undefined ? service.finished === true : asked === false)
      const replica = replicas[index]
      const history = container && trends.get(container.name)
      return {
        key: replica && replica > 1 ? `${service.name} #${replica}` : service.name,
        replica,
        service,
        container,
        containerId,
        stat: up && containerId ? stats[containerId] : undefined,
        rate: up && containerId ? rates[containerId] : undefined,
        trend: history?.cpu,
        memoryTrend: history?.mem,
        orphan: orphaned.has(service.name),
        bucket: bucketOf(state, health, code, oomKilled, missing),
        state,
        health,
        word: wordOf(state, health, code, oomKilled, missing, finished),
        exitCode: code,
        oomKilled,
        finished,
        loop,
        lane: serviceLane(service.name),
      }
    })
    .sort(
      (a, b) =>
        BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket] ||
        a.service.name.localeCompare(b.service.name) ||
        (a.replica ?? 0) - (b.replica ?? 0),
    )
}

/**
 * Each row's replica number where its service has several containers: the
 * number compose ends the container's name with (`shop-web-2`), or its place
 * among them where the name does not say. Undefined for a service of one.
 */
function replicaNumbers(
  services: ComposeService[],
  byId: Map<string, Container>,
): (number | undefined)[] {
  const counts = new Map<string, number>()
  for (const s of services) if (!s.missing) counts.set(s.name, (counts.get(s.name) ?? 0) + 1)
  const taken = new Map<string, Set<number>>()
  const numbers = services.map((s) => {
    if (s.missing || (counts.get(s.name) ?? 0) < 2) return undefined
    const name = byId.get(s.container)?.name
    const n = Number(name?.match(/[-_](\d+)$/)?.[1])
    const used = taken.get(s.name) ?? new Set<number>()
    taken.set(s.name, used)
    if (Number.isInteger(n) && n > 0 && !used.has(n)) {
      used.add(n)
      return n
    }
    return 0
  })
  // The ones the name did not number take the lowest numbers left.
  return numbers.map((n, i) => {
    if (n !== 0) return n
    const used = taken.get(services[i].name)!
    let next = 1
    while (used.has(next)) next++
    used.add(next)
    return next
  })
}

/**
 * The line under a service's state: how long it has been in it and whether
 * anything is checking it, or how it went down and when. Uptime is counted
 * from the start Docker recorded where the socket brought one, so it ticks;
 * otherwise from the listing's figure.
 */
export function stateDetail(
  reading: Pick<
    ServiceReading,
    "bucket" | "state" | "health" | "container" | "service" | "exitCode" | "oomKilled" | "loop"
  >,
  now: number,
): { text: string; tone?: "danger" | "warning" } | undefined {
  const { container } = reading
  if (reading.bucket === "missing") return { text: "in the compose file, never created" }
  switch (reading.state) {
    case "running": {
      const started = container?.startedAt ? Date.parse(container.startedAt) : undefined
      const seconds =
        started !== undefined ? Math.max(0, (now - started) / 1000) : container?.uptimeSeconds
      const parts = seconds ? [`up ${duration(seconds)}`] : []
      if (reading.health === "unhealthy") {
        return { text: ["failing its check", ...parts].join(" · "), tone: "danger" }
      }
      if (reading.health === "starting") parts.push("checking")
      else if (reading.health) parts.push(reading.health)
      else if (container?.inspected && !container.hasHealthcheck) parts.push("no health check")
      return parts.length > 0 ? { text: parts.join(" · ") } : undefined
    }
    case "restarting": {
      const why = reading.loop?.exitCode
        ? `exit ${reading.loop.exitCode}`
        : exitWords(reading.exitCode, reading.oomKilled)
      if (reading.loop) {
        const span = duration((reading.loop.until - reading.loop.since) / 1000)
        return {
          text: [`restarted ×${reading.loop.times} in ${span}`, why].filter(Boolean).join(" · "),
          tone: "danger",
        }
      }
      return { text: why ? `coming back · ${why}` : "coming back", tone: "danger" }
    }
    case "exited": {
      const words = exitWords(reading.exitCode, reading.oomKilled)
      const when = exitedWhen(container?.status ?? reading.service.status)
      const text = [words, when].filter(Boolean).join(" · ")
      return text ? { text, tone: reading.bucket === "failing" ? "danger" : undefined } : undefined
    }
    case "created":
      return { text: "created, never started" }
    case "dead":
      return { text: "Docker could not remove it", tone: "danger" }
    default:
      return undefined
  }
}

/**
 * Where a row sits for the table's chips: its bucket, but Finished for a job
 * that ran and is done, as its row says, rather than Stopped beside it.
 */
export type ServiceChip = ServiceBucket | "finished"

export function chipOf(reading: Pick<ServiceReading, "bucket" | "finished">): ServiceChip {
  return reading.finished ? "finished" : reading.bucket
}

/** How many rows sit under each chip. */
export function chipCounts(readings: ServiceReading[]): Record<ServiceChip, number> {
  const counts: Record<ServiceChip, number> = { ...bucketCounts([]), finished: 0 }
  for (const r of readings) counts[chipOf(r)]++
  return counts
}

/** How many services sit in each bucket. */
export function bucketCounts(readings: ServiceReading[]): Record<ServiceBucket, number> {
  const counts: Record<ServiceBucket, number> = {
    failing: 0,
    starting: 0,
    missing: 0,
    stopped: 0,
    paused: 0,
    running: 0,
  }
  for (const r of readings) counts[r.bucket]++
  return counts
}

/**
 * How many of the stack's services run against how many it has, the line's
 * "4 of 6 running": a scaled service is one service, running while any of
 * its replicas runs, as the server counts them (`countServices`). The rows
 * are a replica each, so counting rows put "5 of 6" beside four services
 * up. An orphan is not a service the file declares.
 */
export function servicesRunning(
  readings: Pick<ServiceReading, "service" | "bucket" | "orphan">[],
): { running: number; total: number } {
  const all = new Set<string>()
  const up = new Set<string>()
  for (const r of readings) {
    if (r.orphan) continue
    all.add(r.service.name)
    if (r.bucket === "running" || r.bucket === "starting") up.add(r.service.name)
  }
  return { running: up.size, total: all.size }
}

/**
 * The services the log reads, one each and in the readings' order (worst
 * first): a scaled service's replicas are one source
 * (`stack:<project>/<service>` merges them), running while any replica runs.
 * One compose never created has no log to read. A row's own name ("web #2")
 * is no service compose or the log knows.
 */
export function logServices(
  readings: Pick<ServiceReading, "service" | "state" | "containerId" | "orphan">[],
): { service: string; state: string }[] {
  const out = new Map<string, { service: string; state: string }>()
  for (const r of readings) {
    if (!r.containerId && !r.orphan) continue
    const known = out.get(r.service.name)
    if (!known) out.set(r.service.name, { service: r.service.name, state: r.state })
    else if (r.state === "running") known.state = "running"
  }
  return [...out.values()]
}

/**
 * The reading a name points at: the row of that name ("web", "web #2"), else
 * the service's lowest-numbered replica, which a scaled service left with
 * only "web #2" and "web #3" after a scale-down has in place of a row called
 * "web". Not the first of its rows: they are worst first, and that is
 * whichever replica happens to be down.
 */
export function readingOf<T extends Pick<ServiceReading, "key" | "service" | "replica">>(
  readings: T[],
  service: string,
): T | undefined {
  const own = readings.find((r) => r.key === service)
  if (own) return own
  let first: T | undefined
  for (const r of readings) {
    if (r.service.name !== service) continue
    if (!first || (r.replica ?? 0) < (first.replica ?? 0)) first = r
  }
  return first
}

/**
 * Each change named by the row it happened to: a scaled service's events
 * carry the service's name, so every replica's crash read "web" and opened
 * the first replica. A change whose container is no longer one of the rows
 * keeps the service's name.
 */
export function rowChanges(
  changes: ServiceChange[],
  readings: Pick<ServiceReading, "key" | "containerId">[],
): ServiceChange[] {
  const keys = new Map<string, string>()
  for (const r of readings) if (r.containerId) keys.set(r.containerId, r.key)
  return changes.map((change) => {
    const key = change.containerId ? keys.get(change.containerId) : undefined
    return key && key !== change.service ? { ...change, service: key } : change
  })
}

export type StackVerdict = {
  tone: DotTone
  label: string
  /** The bucket a press of the verdict narrows the table to, where there is one. */
  bucket?: ServiceBucket
}

function services(n: number) {
  return n === 1 ? "1 service" : `${n} services`
}

// Which of a scaled service's replicas speaks for it: one failing or starting
// is news, then one running, and a replica that ran and ended only when no
// other one is down.
const SPEAKS_FIRST: Record<ServiceBucket, number> = {
  failing: 0,
  starting: 1,
  running: 2,
  stopped: 3,
  paused: 3,
  missing: 5,
}

/**
 * One reading for each service, the replica that says it: a scaled service is
 * one service in the verdict as in the count beside it (`servicesRunning`),
 * so two failing replicas of web are "1 service failing", and web up beside
 * db down is "1 of 2 stopped" however many replicas web runs.
 */
function oneEach(readings: ServiceReading[]): ServiceReading[] {
  const rank = (r: ServiceReading) => SPEAKS_FIRST[r.bucket] + (r.finished ? 1 : 0)
  const chosen = new Map<string, ServiceReading>()
  for (const r of readings) {
    const held = chosen.get(r.service.name)
    if (!held || rank(r) < rank(held)) chosen.set(r.service.name, r)
  }
  return [...chosen.values()]
}

/**
 * The stack in one phrase, for the end of its identity line: the worst thing
 * true of it, counted in services, so "1 service failing" is said before
 * "1 not created" and both before "All 5 running".
 */
export function stackVerdict(all: ServiceReading[], deployed: boolean): StackVerdict {
  const readings = oneEach(all)
  const counts = bucketCounts(readings)
  const present = readings.length - counts.missing
  if (!deployed || present === 0) return { tone: "unknown", label: "Not deployed" }
  if (counts.failing > 0)
    return { tone: "danger", label: `${services(counts.failing)} failing`, bucket: "failing" }
  if (counts.starting > 0)
    return { tone: "warning", label: `${services(counts.starting)} starting`, bucket: "starting" }
  if (counts.missing > 0)
    return { tone: "warning", label: `${services(counts.missing)} not created`, bucket: "missing" }
  const orphans = readings.filter((r) => r.orphan).length
  if (orphans > 0) return { tone: "warning", label: `${services(orphans)} not in the compose file` }
  // A job that ran and ended is done, not down.
  const finished = readings.filter((r) => r.finished).length
  if (finished === present) return { tone: "stopped", label: "Finished" }
  // A verdict opens a single chip. Count only the services it will reveal.
  const stopped = counts.stopped - finished
  if (stopped === present) return { tone: "stopped", label: "Stopped", bucket: "stopped" }
  if (stopped > 0)
    return { tone: "warning", label: `${stopped} of ${present} stopped`, bucket: "stopped" }
  if (counts.paused > 0)
    return {
      tone: "warning",
      label: counts.paused === present ? "Paused" : `${counts.paused} of ${present} paused`,
      bucket: "paused",
    }
  if (finished > 0)
    return { tone: "running", label: `${counts.running} running · ${finished} finished` }
  return { tone: "running", label: present === 1 ? "Running" : `All ${present} running` }
}

/** A change to one of the stack's services, as one line of Recent. */
export type ServiceChange = {
  key: string
  /** Milliseconds since the epoch. */
  at: number
  service: string
  containerId?: string
  verb: string
  tone: DotTone
}

/**
 * What happened to the stack's services lately, newest first: a restart loop
 * is one line, an OOM kill is said on the exit it caused, a health check
 * passing is news only after it had failed, and a create, a kill or a stop is
 * left to the start or the exit that follows, which says what happened.
 */
export function serviceChanges(events: DockerEvent[]): ServiceChange[] {
  // A stop or a restart somebody pressed ends in an exit the server calls an
  // error; it is the stop it was, as the Events view reads it.
  const containers = settleAskedExits(events.filter((e) => e.type === "container"))
  const ordered = [...containers].sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
  const lastHealth = new Map<string, string>()
  const kept: DockerEvent[] = []
  for (const event of ordered) {
    const owner = event.id ?? event.name
    if (event.action.startsWith("health_status")) {
      const previous = lastHealth.get(owner)
      lastHealth.set(owner, event.action)
      if (!event.action.endsWith("unhealthy") && !previous?.endsWith("unhealthy")) continue
    }
    kept.push(event)
  }
  const out: ServiceChange[] = []
  for (const entry of foldRestarts(kept)) {
    if (entry.kind === "loop") {
      const minutes = Math.max(
        1,
        Math.round((Date.parse(entry.until) - Date.parse(entry.since)) / 60_000),
      )
      const why = entry.oom
        ? "killed for memory"
        : entry.exitCode && entry.exitCode !== "0"
          ? `exit ${entry.exitCode}`
          : undefined
      out.push({
        key: entry.key,
        at: Date.parse(entry.until),
        service: entry.exit.service || entry.name,
        containerId: entry.exit.id,
        verb: `restarted ×${entry.times} in ${minutes} min${why ? ` · ${why}` : ""}`,
        tone: "danger",
      })
      continue
    }
    const said = changeWords(entry.event, Boolean(entry.oom))
    if (!said) continue
    out.push({
      key: entry.key,
      at: Date.parse(entry.event.time),
      service: entry.event.service || entry.event.name,
      containerId: entry.event.id,
      ...said,
    })
  }
  return out.sort((a, b) => b.at - a.at)
}

/** Where a published port is bound, in the three answers that differ. */
export type Binding = "all" | "loopback" | "address"

export function bindingOf(ip: string | undefined): Binding {
  if (!ip || ip === "0.0.0.0" || ip === "::") return "all"
  if (ip === "127.0.0.1" || ip === "::1" || ip.startsWith("127.")) return "loopback"
  return "address"
}

/** One way into the stack: a port on the host, and the services that answer it. */
export type WayIn = {
  key: string
  binding: Binding
  /**
   * The address as written, for a binding to one interface; for this server
   * only, its IPv4 half where both are bound, since the two are one way in.
   */
  ip?: string
  hostPort: number
  protocol: string
  /** The services behind it, each with the port inside its container. */
  targets: { service: string; port: number }[]
}

/**
 * The address a way in is bound to, as it is typed in front of its port:
 * nothing for every interface, and an IPv6 address in brackets, since
 * `2001:db8::4:8080` names another address and no port.
 */
export function wayAddress(way: Pick<WayIn, "binding" | "ip">) {
  if (way.binding === "all") return ""
  const ip = way.ip ?? "127.0.0.1"
  return ip.includes(":") ? `[${ip}]:` : `${ip}:`
}

/**
 * A way in as a service's row says it: the port, with the address where it is
 * not every interface and the protocol where it is not TCP, so 53/tcp and
 * 53/udp are two words rather than "53, 53".
 */
export function wayLabel(way: Pick<WayIn, "binding" | "ip" | "hostPort" | "protocol">) {
  const protocol = way.protocol === "tcp" ? "" : `/${way.protocol}`
  return `${wayAddress(way)}${way.hostPort}${protocol}`
}

/**
 * The ways in as a row lists them, a run of ports on one address and
 * protocol said once: Docker lists a published range port by port, and
 * `8000-8100` was a hundred and one words in a cell one line high. In the
 * order the ways come (`waysIn`'s, by port), in one pass.
 */
export function wayRuns(ways: WayIn[]): { key: string; label: string; ways: WayIn[] }[] {
  const runs: { group: string; last: number; ways: WayIn[] }[] = []
  const open = new Map<string, { group: string; last: number; ways: WayIn[] }>()
  for (const way of ways) {
    const group = `${wayAddress(way)}/${way.protocol}`
    const run = open.get(group)
    if (run && run.last === way.hostPort - 1) {
      run.ways.push(way)
      run.last = way.hostPort
      continue
    }
    const next = { group, last: way.hostPort, ways: [way] }
    runs.push(next)
    open.set(group, next)
  }
  return runs.map(({ ways: run }) => {
    const first = run[0]
    const last = run[run.length - 1]
    const ports = last === first ? `${first.hostPort}` : `${first.hostPort}–${last.hostPort}`
    const protocol = first.protocol === "tcp" ? "" : `/${first.protocol}`
    return { key: first.key, label: `${wayAddress(first)}${ports}${protocol}`, ways: run }
  })
}

/**
 * The stack's published ports, one per port on the host. Docker lists a
 * port bound to every interface twice, once for IPv4 and once for IPv6, and
 * the two are one way in.
 */
export function waysIn(readings: Pick<ServiceReading, "key" | "service">[]): WayIn[] {
  const ways = new Map<string, WayIn>()
  for (const reading of readings) {
    for (const port of reading.service.ports as ContainerPort[]) {
      if (!port.publicPort) continue
      const binding = bindingOf(port.ip)
      const key = `${binding === "address" ? port.ip : binding}:${port.publicPort}/${port.type}`
      const way = ways.get(key) ?? {
        key,
        binding,
        ip: binding === "all" ? undefined : port.ip,
        hostPort: port.publicPort,
        protocol: port.type,
        targets: [],
      }
      if (binding === "loopback" && way.ip?.includes(":") && !port.ip?.includes(":"))
        way.ip = port.ip
      if (!way.targets.some((t) => t.service === reading.key && t.port === port.privatePort))
        way.targets.push({ service: reading.key, port: port.privatePort })
      ways.set(key, way)
    }
  }
  return [...ways.values()].sort(
    (a, b) => a.hostPort - b.hostPort || a.protocol.localeCompare(b.protocol),
  )
}

/** A Docker network the stack's containers are on, and which of them. */
export type StackNetwork = { name: string; services: string[] }

/**
 * The networks the stack's containers are attached to, read from the
 * socket's copy of each container. Compose names a project's networks
 * `<project>_<name>`; one shared with other stacks keeps its own name.
 */
export function stackNetworks(readings: Pick<ServiceReading, "key" | "container">[]) {
  const networks = new Map<string, string[]>()
  for (const reading of readings) {
    for (const name of reading.container?.networks ?? []) {
      const list = networks.get(name) ?? []
      list.push(reading.key)
      networks.set(name, list)
    }
  }
  return [...networks.entries()]
    .map(([name, services]): StackNetwork => ({ name, services: services.sort() }))
    .sort((a, b) => b.services.length - a.services.length || a.name.localeCompare(b.name))
}

/** A project's network without the project's prefix: `shop_backend` is `backend` in `shop`. */
export function networkShortName(network: string, stack: string) {
  return network.startsWith(`${stack}_`) ? network.slice(stack.length + 1) : network
}

/** What the stack takes of the server, said as the Overview's two reading lines. */
export type StackUsage = {
  /** Whether any service runs, so there is something to measure. */
  running: boolean
  /** Whether a frame has come for a running service yet. */
  measured: boolean
  /** Processor, in Docker's unit: a hundred is one core busy. */
  cpu: number
  memory: number
  /** The heaviest service on each measure, where one uses any. */
  busiest?: { key: string; cpu: number }
  heaviest?: { key: string; memory: number; limit?: number; share?: number }
  /** The stack's processor over the last hour: its services' lines summed, the newest points aligned. */
  trend: number[]
  memoryTrend: number[]
  cpuReady: boolean
}

/**
 * The stack's share of the machine and the service that takes the most of
 * it, which is what the band beside the table said (`StackUsageBand`, gone
 * with `BarReading`) and what a reader asks first after "is anything down":
 * is it the stack that is heavy, and which of it.
 */
export function stackUsage(
  readings: Pick<
    ServiceReading,
    "key" | "state" | "stat" | "trend" | "memoryTrend" | "container"
  >[],
): StackUsage {
  const running = readings.some((r) => r.state === "running")
  const measured = readings.filter((r) => r.stat)
  let cpu = 0
  let memory = 0
  let busiest: StackUsage["busiest"]
  let heaviest: StackUsage["heaviest"]
  for (const r of measured) {
    const stat = r.stat!
    if (stat.cpuReady !== false) {
      cpu += stat.cpuPercent
      if (stat.cpuPercent > 0 && (!busiest || stat.cpuPercent > busiest.cpu))
        busiest = { key: r.key, cpu: stat.cpuPercent }
    }
    memory += stat.memUsage
    if (stat.memUsage > 0 && (!heaviest || stat.memUsage > heaviest.memory)) {
      const limited = stat.memLimited || (r.container?.memoryLimit ?? 0) > 0
      const limit = limited ? r.container?.memoryLimit || stat.memLimit : undefined
      heaviest = {
        key: r.key,
        memory: stat.memUsage,
        limit,
        share: limit ? (stat.memUsage / limit) * 100 : undefined,
      }
    }
  }
  return {
    running,
    measured: measured.length > 0,
    cpuReady: measured.some((r) => r.stat?.cpuReady !== false),
    cpu,
    memory,
    busiest,
    heaviest,
    trend: sumHistory(readings.map((r) => r.trend ?? [])),
    memoryTrend: sumHistory(readings.map((r) => r.memoryTrend ?? [])),
  }
}

// Newly created services have fewer buckets. Align the newest samples.
function sumHistory(lines: number[][]) {
  const length = Math.max(0, ...lines.map((line) => line.length))
  return Array.from({ length }, (_, i) =>
    lines.reduce((total, line) => total + (line[i - (length - line.length)] ?? 0), 0),
  )
}

/** A published port of the stack's, as a row of its Ports table: the way in and the service behind it. */
export type StackPort = {
  key: string
  binding: Binding
  /** The address and port as the reader types them: `443`, `127.0.0.1:3000`. */
  published: string
  hostPort: number
  protocol: string
  service: string
  containerPort: number
  /** The container behind it, for the trace and for opening it. */
  containerId?: string
  /** The proxy and the firewall's word on it, once the stack's routes are read. */
  route?: PortRoute
}

/**
 * Every way in joined to the service it reaches and the route the server
 * traced for it. One row a service a port: two services behind one port (a
 * scaled service's replicas) are one row, since they are one way in.
 */
export function stackPorts(
  readings: Pick<ServiceReading, "key" | "service" | "containerId">[],
  routes: (PortRoute & { service: string })[] | undefined,
): StackPort[] {
  const container = new Map<string, string | undefined>()
  for (const r of readings) {
    if (!container.has(r.service.name) || !container.get(r.service.name))
      container.set(r.service.name, r.containerId)
  }
  const named = readings.map((r) => ({ key: r.service.name, service: r.service }))
  const out: StackPort[] = []
  for (const way of waysIn(named)) {
    const address = wayAddress(way)
    for (const target of way.targets) {
      const route = routes?.find(
        (r) =>
          r.service === target.service &&
          r.hostPort === way.hostPort &&
          r.protocol === way.protocol &&
          r.containerPort === target.port &&
          bindingOf(r.hostIp) === way.binding &&
          (way.binding !== "address" || r.hostIp === way.ip),
      )
      out.push({
        key: `${way.key}>${target.service}:${target.port}`,
        binding: way.binding,
        published: `${address}${way.hostPort}`,
        hostPort: way.hostPort,
        protocol: way.protocol,
        service: target.service,
        containerPort: target.port,
        containerId: container.get(target.service),
        route,
      })
    }
  }
  return out
}

/** A network of the stack's, as a row of its Networks table. */
export type StackNetworkRow = StackNetwork & {
  /** The name without the project's prefix. */
  short: string
  driver?: string
  internal?: boolean
}

/**
 * The networks the stack's services are on, with the driver and whether it
 * is internal from Docker's network list once that is read. The server's own
 * network and `none` are not networks the services are reached through: the
 * first is said as a warning of its own (`hostNetworked`), the second is
 * nothing.
 */
export function stackNetworkRows(
  readings: Pick<ServiceReading, "key" | "service" | "container">[],
  stack: string,
  networks: Pick<DockerNetwork, "name" | "driver" | "internal">[] | undefined,
): StackNetworkRow[] {
  const byName = new Map((networks ?? []).map((n) => [n.name, n]))
  // One row a service, not a replica.
  const named = new Map<string, Pick<ServiceReading, "key" | "container">>()
  for (const r of readings) {
    if (!named.get(r.service.name)?.container)
      named.set(r.service.name, { key: r.service.name, container: r.container })
  }
  return stackNetworks([...named.values()])
    .filter((n) => n.name !== "host" && n.name !== "none")
    .map((n) => ({
      ...n,
      short: networkShortName(n.name, stack),
      driver: byName.get(n.name)?.driver,
      internal: byName.get(n.name)?.internal,
    }))
}

/** The services on the server's own network, where every port they open is open on the server. */
export function hostNetworked(readings: Pick<ServiceReading, "service" | "container">[]) {
  return [
    ...new Set(
      readings.filter((r) => r.container?.networks.includes("host")).map((r) => r.service.name),
    ),
  ].sort()
}
