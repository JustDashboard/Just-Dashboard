import { plural } from "@/lib/format"
import type { DbFleet, DbFleetEntry, DbTopoEdge, DbTopology } from "@/lib/types"
import type { DbBackupSummary, DbPowerAction } from "@/components/database/fleet/types"

/**
 * The control center's decisions, kept apart from its drawing so they can be
 * tested in a millisecond: what is wrong with each database, how the cards
 * are searched and shelved, and how a map of databases and the things they
 * feed is split into its two lanes.
 */

/** A backup older than this is stale: amber under Backups, on the card and in the table. */
export const STALE_BACKUP_MS = 7 * 24 * 60 * 60 * 1000

/** "Backed up" on the readings means a dump taken inside this window. */
export const FRESH_BACKUP_MS = 24 * 60 * 60 * 1000

/** What a concern is about, which is also what fixes it. */
export type ConcernKind =
  "broken" | "unreachable" | "stopped" | "paused" | "public" | "never-backed-up" | "stale-backup"

export type Concern = {
  kind: ConcernKind
  level: "critical" | "warning" | "notice"
  /** The few words a card's foot or a row's cell can hold. */
  reason: string
}

/** What the fleet's reading of a database says about its backups. */
export type BackupReading = {
  /** When it was last backed up, by hand or by a backup job; undefined for never. */
  newest: string | undefined
  /** A dump, restore or copy is running against it now. */
  running: boolean
  /** Its newest dumps, newest first, where the summary lists them. */
  recent?: { takenAt: string; size: number }[]
}

/** The later of two instants, either of which may be missing. */
function later(a: string | undefined, b: string | undefined): string | undefined {
  if (!a || !b) return a ?? b
  return Date.parse(b) > Date.parse(a) ? b : a
}

/**
 * When each connection was last backed up. The fleet's `lastBackup` counts
 * the backup jobs' runs as well as the dump directory; the summary is the
 * directories' own listing, read every few seconds while a dump runs, so it
 * learns of a new dump first. The later of the two is the answer: were the
 * summary to win, a database a nightly job protects would be as old as the
 * last dump somebody took by hand.
 */
export function backupReadings(
  fleet: DbFleet | undefined,
  summary: DbBackupSummary | undefined,
): Map<number, BackupReading> {
  const out = new Map<number, BackupReading>()
  for (const entry of fleet?.connections ?? []) {
    out.set(entry.id, { newest: entry.lastBackup, running: false })
  }
  for (const row of summary?.connections ?? []) {
    out.set(row.id, {
      newest: later(row.newest?.takenAt, out.get(row.id)?.newest),
      running: row.job?.status === "running",
      recent: row.recent,
    })
  }
  return out
}

/** Whether the server was found down rather than failing: it was not dialled. */
function down(entry: DbFleetEntry) {
  return entry.state === "stopped" || entry.state === "paused"
}

/**
 * Everything wrong with one database, worst first. A database that is public
 * *and* has never been dumped has two things to fix, and the list that showed
 * only the first hid the second until the first was dealt with.
 *
 * `dumps` is whether the engine can be dumped from here at all: a database
 * nothing can back up is not "never backed up".
 */
export function fleetConcerns(
  entry: DbFleetEntry,
  options: { backup?: BackupReading; dumps?: boolean; now?: number } = {},
): Concern[] {
  const now = options.now ?? Date.now()
  const out: Concern[] = []
  if (entry.broken || entry.state === "broken") {
    // Nothing else can be said of a row that cannot be opened.
    return [{ kind: "broken", level: "critical", reason: "cannot be opened" }]
  }
  if (!entry.ok && !down(entry)) {
    out.push({ kind: "unreachable", level: "critical", reason: "cannot be reached" })
  }
  // A stopped server is somebody's decision until something depends on it.
  if (entry.state === "stopped" && entry.consumers > 0) {
    out.push({ kind: "stopped", level: "warning", reason: "stopped while in use" })
  }
  if (entry.state === "paused") {
    out.push({ kind: "paused", level: "warning", reason: "paused" })
  }
  if (entry.exposure === "public") {
    out.push({ kind: "public", level: "warning", reason: "reachable from the internet" })
  }
  if (options.dumps !== false) {
    const newest = options.backup ? options.backup.newest : entry.lastBackup
    if (!newest) {
      out.push({ kind: "never-backed-up", level: "warning", reason: "never backed up" })
    } else if (now - Date.parse(newest) > STALE_BACKUP_MS) {
      // The same weight as none at all, on the tile, the card and the list:
      // a dump nobody has taken for a week protects last week's data.
      out.push({ kind: "stale-backup", level: "warning", reason: "last backup is over a week old" })
    }
  }
  return out
}

const LEVEL_RANK = { critical: 0, warning: 1, notice: 2 } as const

/** How the fleet cards are ordered within each shelf (or across the list). */
export type FleetSort = "attention" | "name" | "size" | "sessions" | "backup"

/** Worst first, then by name — the default order every list in the product takes. */
export function sortFleet(
  entries: DbFleetEntry[],
  concernsOf: (entry: DbFleetEntry) => Concern[] = (entry) => fleetConcerns(entry),
): DbFleetEntry[] {
  const rank = (entry: DbFleetEntry) => {
    const worst = concernsOf(entry)[0]
    return worst ? LEVEL_RANK[worst.level] : 3
  }
  return [...entries].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

/**
 * Order the fleet by the reader's chosen criterion, breaking ties by name.
 * Problems first is the default; size and sessions put unknown/stopped last;
 * oldest backup puts never-backed-up first so gaps surface at the top.
 */
export function orderFleet(
  entries: DbFleetEntry[],
  by: FleetSort,
  options: {
    concernsOf: (entry: DbFleetEntry) => Concern[]
    storedOf: (entry: DbFleetEntry) => number | undefined
    backups: ReadonlyMap<number, BackupReading>
    dumps: (entry: DbFleetEntry) => boolean
  },
): DbFleetEntry[] {
  if (by === "attention") return sortFleet(entries, options.concernsOf)
  if (by === "name") return [...entries].sort((a, b) => a.name.localeCompare(b.name))
  if (by === "size") {
    return [...entries].sort((a, b) => {
      const sa = options.storedOf(a) ?? -1
      const sb = options.storedOf(b) ?? -1
      return sb - sa || a.name.localeCompare(b.name)
    })
  }
  if (by === "sessions") {
    return [...entries].sort((a, b) => {
      const sa = a.ok && a.source !== "file" ? a.sessions : -1
      const sb = b.ok && b.source !== "file" ? b.sessions : -1
      return sb - sa || a.name.localeCompare(b.name)
    })
  }
  // Oldest backup: dumpable databases with no dump first, then oldest timestamp, then non-dumpable.
  const age = (entry: DbFleetEntry) => {
    if (entry.broken || !options.dumps(entry)) return Infinity
    const newest = options.backups.get(entry.id)?.newest ?? entry.lastBackup
    return newest ? Date.parse(newest) : -Infinity
  }
  return [...entries].sort((a, b) => age(a) - age(b) || a.name.localeCompare(b.name))
}

/**
 * How loudly a fact on a card or in a table cell is said: the level of the
 * concern it is about, so the card and the table never give one fact two
 * weights.
 */
export function concernLevel(
  concerns: readonly Concern[],
  ...kinds: ConcernKind[]
): Concern["level"] | undefined {
  return concerns.find((concern) => kinds.includes(concern.kind))?.level
}

/**
 * What a database holds, in bytes: what its engine reported, or — for a file
 * the engine says nothing about — what discovery measured on disk. One answer
 * for the tile, the card, the table and the order they are put in; undefined
 * where nobody knows.
 */
export function storedBytes(
  entry: DbFleetEntry,
  measured?: ReadonlyMap<number, number>,
): number | undefined {
  if (entry.sizesKnown) return entry.bytes
  return measured?.get(entry.id)
}

export function matchesQuery(entry: DbFleetEntry, query: string, engineLabel = ""): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [
    entry.name,
    entry.driver,
    entry.flavor ?? "",
    engineLabel,
    entry.database,
    entry.host,
    // The address as a card prints it, so the port read off one finds it.
    entry.port ? `${entry.host}:${entry.port}` : "",
    entry.container ?? "",
    entry.unit ?? "",
    entry.environment ?? "",
    entry.user,
  ]
    .join(" ")
    .toLowerCase()
    .includes(q)
}

/** How the cards are shelved. */
export type FleetGrouping = "none" | "place" | "engine" | "environment"

export type FleetGroup = {
  key: string
  label: string
  entries: DbFleetEntry[]
}

const PLACES: { key: DbFleetEntry["source"]; label: string }[] = [
  { key: "docker", label: "Containers" },
  { key: "host", label: "On this server" },
  { key: "file", label: "Files" },
  { key: "remote", label: "Remote" },
  { key: "unknown", label: "Cannot be opened" },
]

/**
 * The cards in their shelves, each shelf in the order the cards arrived in.
 * By place the shelves keep a fixed order (containers, this server, files,
 * remote); by engine and by environment they are in name order, with the
 * databases nobody labelled last.
 */
export function groupFleet(
  entries: DbFleetEntry[],
  by: FleetGrouping,
  engineLabel: (entry: DbFleetEntry) => string,
): FleetGroup[] {
  if (by === "none") {
    return entries.length > 0 ? [{ key: "all", label: "", entries }] : []
  }
  if (by === "place") {
    return PLACES.map((place) => ({
      key: place.key,
      label: place.label,
      entries: entries.filter((entry) => entry.source === place.key),
    })).filter((group) => group.entries.length > 0)
  }
  const groups = new Map<string, FleetGroup>()
  for (const entry of entries) {
    const label = by === "engine" ? engineLabel(entry) : (entry.environment ?? "").trim()
    const key = label.toLowerCase()
    const group = groups.get(key) ?? {
      key,
      label: label || "No environment",
      entries: [],
    }
    group.entries.push(entry)
    groups.set(key, group)
  }
  return [...groups.values()].sort(
    (a, b) => Number(a.key === "") - Number(b.key === "") || a.label.localeCompare(b.label),
  )
}

/**
 * Where a connection's server runs, as its card and its table row say it: the
 * literal that tells it from its neighbours, and what kind of thing that is.
 */
export function whereWord(entry: DbFleetEntry): { label: string; text: string; mono: boolean } {
  const address = `${entry.host}${entry.port ? `:${entry.port}` : ""}`
  switch (entry.source) {
    case "docker":
      return {
        label: "Container",
        text: entry.container ?? "a container",
        mono: Boolean(entry.container),
      }
    case "host":
      // A server with no unit of its own is told from its neighbours by its port.
      return entry.unit
        ? { label: "Unit", text: entry.unit, mono: true }
        : { label: "Listens on", text: address, mono: true }
    case "file":
      return { label: "File", text: entry.database, mono: true }
    case "remote":
      return { label: "Address", text: address, mono: true }
    default:
      return { label: "Where", text: "unknown", mono: false }
  }
}

/** Where a database can be reached from, in the words a card's foot has room for. */
export function reachWord(exposure: DbFleetEntry["exposure"]): string {
  switch (exposure) {
    case "local":
      return "this server only"
    case "private":
      return "a private network"
    case "allowlist":
      return "listed addresses"
    case "public":
      return "the internet"
    case "remote":
      return "another machine"
    default:
      return "unknown"
  }
}

/**
 * Which power actions to offer from a list, read off what the fleet says: a
 * server in a container or under a unit of its own can be started when it is
 * down and stopped or restarted when it is up. The connection's own summary
 * has the last word (`power`), and the server refuses what does not apply —
 * this is only what keeps a menu from offering Stop on a remote server.
 */
export function powerOffers(entry: DbFleetEntry): Record<DbPowerAction, boolean> {
  const managed =
    (entry.source === "docker" && Boolean(entry.container)) ||
    (entry.source === "host" && Boolean(entry.unit))
  if (!managed || entry.broken) return { start: false, stop: false, restart: false }
  if (entry.state === "stopped") return { start: true, stop: false, restart: false }
  // A paused container can only be stopped from here.
  if (entry.state === "paused") return { start: false, stop: true, restart: false }
  return { start: false, stop: true, restart: true }
}

/** The figures the identity line says about the whole fleet. */
export function fleetReadings(
  fleet: DbFleet | undefined,
  options: {
    backups?: Map<number, BackupReading>
    dumps?: (entry: DbFleetEntry) => boolean
    /** What each database holds, where it is known: `storedBytes` unless given. */
    storedOf?: (entry: DbFleetEntry) => number | undefined
    now?: number
  } = {},
) {
  const list = fleet?.connections ?? []
  const now = options.now ?? Date.now()
  const running = list.filter((e) => e.ok && e.state === "running").length
  const stopped = list.filter((e) => e.state === "stopped" || e.state === "paused").length
  const failing = list.length - running - stopped
  const storedOf = options.storedOf ?? storedBytes
  const sizes = list.flatMap((e) => storedOf(e) ?? [])
  const answering = list.filter((e) => e.ok)
  const dumpable = list.filter((e) => !e.broken && (options.dumps?.(e) ?? true))
  const newestOf = (e: DbFleetEntry) =>
    options.backups ? options.backups.get(e.id)?.newest : e.lastBackup
  const fresh = dumpable.filter((e) => {
    const newest = newestOf(e)
    return newest !== undefined && now - Date.parse(newest) <= FRESH_BACKUP_MS
  }).length
  return {
    total: list.length,
    running,
    stopped,
    failing,
    /** The sum of the sizes that were reported; `sized` says how many were. */
    bytes: sizes.reduce((sum, size) => sum + size, 0),
    sized: sizes.length,
    /** Open sessions across the servers that answered; `answering` says how many did. */
    sessions: answering.reduce((sum, e) => sum + e.sessions, 0),
    answering: answering.length,
    dumpable: dumpable.length,
    fresh,
    never: dumpable.filter((e) => !newestOf(e)).length,
  }
}

/**
 * What each database feeds, read off the map: the things with a link from
 * it, their names and products for the card's reading, and how many there are.
 */
export function feedsByConnection(
  topology: DbTopology | undefined,
): Map<number, { products: string[]; names: string[]; count: number; sessions: number }> {
  const out = new Map<
    number,
    { products: string[]; names: string[]; count: number; sessions: number }
  >()
  if (!topology) return out
  const byId = new Map(topology.nodes.map((node) => [node.id, node]))
  for (const edge of topology.edges) {
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (!from || !to || from.connId === undefined) continue
    const held = out.get(from.connId) ?? { products: [], names: [], count: 0, sessions: 0 }
    held.count += 1
    held.sessions += edge.sessions
    if (to.name && !held.names.includes(to.name)) held.names.push(to.name)
    if (to.product && !held.products.includes(to.product)) held.products.push(to.product)
    out.set(from.connId, held)
  }
  return out
}

export function edgeRank(status: string) {
  switch (status) {
    case "broken":
    case "failed":
    case "error":
      return 3
    case "stale":
      return 2
    case "pending":
      return 1
  }
  return 0
}

/** One line for how a link is known. */
export function describeEdge(edge: DbTopoEdge): string {
  const parts: string[] = []
  if (edge.via.includes("binding")) parts.push("linked by its deployment")
  if (edge.via.includes("env")) parts.push("named in its environment")
  if (edge.via.includes("stack")) parts.push("same compose stack")
  if (edge.via.includes("network")) parts.push("shares a network")
  if (edge.sessions > 0) parts.push(plural(edge.sessions, "open session"))
  else if (edge.via.includes("session")) parts.push("seen connected")
  return parts.join(" · ")
}

/** A thing a card counts, as one and as many: the pair, never a word with its `s` cut off. */
export type Nouns = { one: string; many: string }

/**
 * What a database holds, in the word its engine uses. The fleet sends the
 * plural; its singular is looked up rather than made by stripping an `s`,
 * which turned "indexes" into "indexe".
 */
const OBJECT_NOUNS: Record<DbFleetEntry["objectWord"], Nouns> = {
  tables: { one: "table", many: "tables" },
  collections: { one: "collection", many: "collections" },
  keys: { one: "key", many: "keys" },
}

/** The pair for what a connection holds; an unknown plural keeps its own word for both. */
export function objectNouns(objectWord: string): Nouns {
  return Object.hasOwn(OBJECT_NOUNS, objectWord)
    ? OBJECT_NOUNS[objectWord as DbFleetEntry["objectWord"]]
    : { one: objectWord, many: objectWord }
}

/** What a card's reading counts: a key–value store has clients, not sessions. */
export function sessionNouns(kind: string): Nouns {
  return kind === "keyvalue"
    ? { one: "client", many: "clients" }
    : { one: "session", many: "sessions" }
}

/** The word for `n` of a thing, without the figure: the figure is drawn in its own weight. */
export function nounFor(n: number, nouns: Nouns): string {
  return n === 1 ? nouns.one : nouns.many
}
