import type { DockerEvent, DockerNetwork } from "@/lib/types"
import { dedupeEvents } from "@/lib/docker-events"
import {
  hostCapacity,
  joinedNetworks,
  wayOut,
  type MemberReading,
} from "@/components/docker/networks"

/**
 * What a network's Overview says, worked out apart from how it is drawn: the
 * way out where it is not the expected one, the subnet where it is worth a
 * word, the default bridge's names, the networks its members join it to, and
 * its own events in its own words.
 */

/** The way out, said only where it is not a plain bridge's NAT through this server. */
export type WayOutLine =
  | { kind: "internal"; words: string }
  | { kind: "parent"; words: string; device?: string }
  | { kind: "host"; words: string }
  | { kind: "none"; words: string }

export function wayOutLine(
  network: Pick<DockerNetwork, "driver" | "internal" | "gateway">,
  options?: Record<string, string>,
): WayOutLine | undefined {
  const way = wayOut({ ...network, options })
  switch (way.kind) {
    case "internal":
      return { kind: "internal", words: "No way out: members reach only each other" }
    case "parent":
      return way.device
        ? { kind: "parent", words: "Straight onto", device: way.device }
        : { kind: "parent", words: "Straight onto a network card" }
    case "host":
      return { kind: "host", words: "On the server's own addresses and ports" }
    case "none":
      return { kind: "none", words: "No interface: nothing in, nothing out" }
    default:
      return undefined
  }
}

/** A subnet this small is one where the count of addresses is worth reading. */
const SMALL = 253
/** A share taken past which a subnet is nearly full. */
const NEARLY_FULL = 0.8

export type AddressReading = { taken: number; capacity: number; full: boolean }

/**
 * How many of its IPv4 subnet's addresses its members take, only where that
 * is worth saying: a /24 or smaller, where a few dozen containers fill it, or
 * one four-fifths taken. A compose default's /16 holds 65,533; "3 of 65,533
 * taken" says nothing the member count has not, and Configuration has it.
 */
export function addressReading(
  network: Pick<DockerNetwork, "subnets">,
  members: Pick<MemberReading, "ipv4">[],
): AddressReading | undefined {
  const v4 = network.subnets.find((subnet) => !subnet.includes(":"))
  const capacity = v4 ? hostCapacity(v4) : 0
  if (capacity <= 0) return undefined
  const taken = members.filter((member) => member.ipv4).length
  const full = taken / capacity >= NEARLY_FULL
  if (capacity > SMALL && !full) return undefined
  return { taken, capacity, full }
}

/**
 * Whether members cannot call each other by name: on Docker's default bridge
 * only, where a connection string has to carry an address that changes on a
 * recreate. Everywhere else names work, which is the expected answer.
 */
export function namesWarning(network: Pick<DockerNetwork, "name" | "driver">) {
  return network.name === "bridge" && network.driver === "bridge"
}

/** How many members a Joined to row names before it counts the rest. */
export const THROUGH_SHOWN = 3

export type JoinedRow = {
  name: string
  /** The members it is joined through, the first few. */
  through: string[]
  /** How many more beyond those. */
  more: number
}

/** The other networks its members are on, most-joined first, each with whom it goes through. */
export function joinedRows(
  members: Pick<MemberReading, "name" | "others" | "state">[],
  shown = THROUGH_SHOWN,
): JoinedRow[] {
  return joinedNetworks(members).map((joined) => ({
    name: joined.name,
    through: joined.through.slice(0, shown),
    more: Math.max(joined.through.length - shown, 0),
  }))
}

// --------------------------------------------------------------- recent ---

/** The container a join or a leave moved, named where it is still known. */
export type Mover = { id: string; name?: string }

export type RecentEntry =
  | {
      kind: "event"
      key: string
      event: DockerEvent
      /** Who joined or left; absent for the network's own create and remove. */
      mover?: Mover
      /** What happened, after the mover's name where there is one. */
      words: string
    }
  | {
      kind: "cycle"
      key: string
      mover: Mover
      /** How many times it left and came back. */
      times: number
      since: string
      until: string
    }

/** As many rows as Recent shows. */
export const RECENT_SHOWN = 6

/** Two of a container's comings and goings further apart than this are two stories. */
const CYCLE_GAP_MS = 10 * 60_000

/** A leave and a rejoin this many times in a row is one row. */
const CYCLE_MIN = 2

const VERBS: Record<string, string> = {
  connect: "joined",
  disconnect: "left",
  create: "Created",
  destroy: "Removed",
}

/** A container's short id, the way Docker prints one. */
export function shortId(id: string) {
  return id.slice(0, 12)
}

function moverOf(event: DockerEvent, names: Map<string, string>): Mover | undefined {
  if (!event.container) return undefined
  return { id: event.container, name: names.get(event.container) }
}

function single(event: DockerEvent, names: Map<string, string>): RecentEntry {
  const mover = moverOf(event, names)
  return {
    kind: "event",
    key: `${event.time}|${event.action}|${event.container ?? ""}`,
    event,
    mover,
    words: VERBS[event.action] ?? event.message,
  }
}

/**
 * A network's own events, newest first, as Recent reads them: "web joined",
 * "db left", "Created", each with the container named from what the page
 * knows (`names`, id → name) and its short id where nothing does.
 *
 * Docker connects a container to each of its networks every time it starts
 * and disconnects it every time it stops, so a container in a restart loop
 * is a column of joined, left, joined. A run of one container leaving and
 * coming back is one row ("web left and rejoined ×5"), as a restart loop is
 * on a container's page; a leave that ended the run, if it stayed away,
 * stays a row of its own above it. A run follows its own container past the
 * others' joins and leaves, since two services failing together loop side
 * by side, and ends at the network's own create or remove.
 */
export function networkRecent(
  events: DockerEvent[],
  names: Map<string, string>,
  limit = RECENT_SHOWN,
): RecentEntry[] {
  const ordered = dedupeEvents(events).filter((event) => event.type === "network")
  const runOf = runsOf(ordered)
  const used = new Set<number>()
  // Each row stands where its newest event does, so the times read down in
  // order: a loop found past another container's leave is drawn under it.
  const rows: { at: number; entry: RecentEntry }[] = []
  for (let i = 0; i < ordered.length; i++) {
    // A row found from here on stands at i or below, so once `limit` stand
    // above i the list is settled.
    if (rows.filter((row) => row.at < i).length >= limit) break
    if (used.has(i)) continue
    const event = ordered[i]
    const run = runOf(i)
    // The newest of the run is a leave: it stayed away, and that is a row.
    const head = run.length > 0 && ordered[run[0]].action === "disconnect" ? 1 : 0
    const cycle = run.slice(head).map((at) => ordered[at])
    const times = cycle.filter((one) => one.action === "disconnect").length
    if (times >= CYCLE_MIN) {
      if (head) rows.push({ at: i, entry: single(event, names) })
      for (const at of run) used.add(at)
      rows.push({
        at: run[head],
        entry: {
          kind: "cycle",
          key: `cycle|${cycle[0].time}|${event.container}`,
          mover: moverOf(event, names)!,
          times,
          since: cycle.at(-1)!.time,
          until: cycle[0].time,
        },
      })
      continue
    }
    rows.push({ at: i, entry: single(event, names) })
  }
  return rows
    .sort((a, b) => a.at - b.at)
    .slice(0, limit)
    .map((row) => row.entry)
}

/**
 * For each join or leave, the run of its container's joins and leaves from
 * it on, by position in `ordered`: each the other action from the one before,
 * within the gap of it, and with no create or remove of the network between
 * them. Other containers' events between two of its own do not end it. Each
 * run's length is worked out in one pass over each container's events, and a
 * run is listed only when it is asked for, so a host-sized feed costs its
 * length.
 */
function runsOf(ordered: DockerEvent[]): (at: number) => number[] {
  // How many of the network's own creates and removes come before each event.
  const story: number[] = []
  const own = new Map<string, number[]>()
  let stories = 0
  ordered.forEach((event, at) => {
    story.push(stories)
    if (event.action === "create" || event.action === "destroy") stories++
    if (!event.container || (event.action !== "connect" && event.action !== "disconnect")) return
    const list = own.get(event.container)
    if (list) list.push(at)
    else own.set(event.container, [at])
  })
  // Where each event stands in its container's list, and how long its run is.
  const place = new Map<number, { list: number[]; k: number; length: number }>()
  for (const list of own.values()) {
    let length = 0
    for (let k = list.length - 1; k >= 0; k--) {
      const at = list[k]
      const next = list[k + 1]
      const joins =
        next !== undefined &&
        ordered[next].action !== ordered[at].action &&
        story[next] === story[at] &&
        Date.parse(ordered[at].time) - Date.parse(ordered[next].time) <= CYCLE_GAP_MS
      length = joins ? length + 1 : 1
      place.set(at, { list, k, length })
    }
  }
  return (at) => {
    const found = place.get(at)
    return found ? found.list.slice(found.k, found.k + found.length) : []
  }
}
