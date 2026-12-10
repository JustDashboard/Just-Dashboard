import { imageProduct } from "@/components/product-logo"
import { hueFor, LANES } from "@/lib/hue"
import type { BackupResource, VolumeDetail } from "@/lib/types"

/**
 * Where a volume stands with Docker, which is what decides every action on it.
 *
 * The daemon keeps a reference for every container that mounts a volume,
 * running or stopped, and refuses to remove one that has any; its prune takes
 * only the local volumes nothing references. So a stopped stack's data is
 * safe from a prune. What a prune does take is a volume whose containers were
 * *removed*: a stack taken down with `docker compose down`, the anonymous
 * volume of a container deleted without `-v`, a volume made by hand and never
 * mounted. The page says something different about each, so they are told
 * apart here.
 */
export type Standing = "running" | "stopped" | "down" | "loose" | "anonymous"

export const STANDING_ORDER: Standing[] = ["running", "stopped", "down", "loose", "anonymous"]

export const STANDING_LABEL: Record<Standing, string> = {
  running: "In use",
  stopped: "Held by stopped containers",
  down: "Left by a stack",
  loose: "Not mounted",
  anonymous: "Anonymous, not mounted",
}

/** The short word a row carries, where the band's line has the room for a phrase. */
export const STANDING_WORD: Record<Standing, string> = {
  running: "in use",
  stopped: "stopped",
  down: "stack is down",
  loose: "not mounted",
  anonymous: "anonymous",
}

/**
 * Green and amber are readings of state: in use, and a stack's data with
 * nothing left to run it. The other three are kinds of hold — cyan for a
 * container that will start again, violet for a name somebody chose, muted
 * for a hash nobody did — so no kind reads as a second warning.
 */
export const STANDING_COLOR: Record<Standing, string> = {
  running: "var(--success)",
  stopped: "var(--tag-cyan)",
  down: "var(--warning)",
  loose: "var(--tag-violet)",
  anonymous: "color-mix(in oklab, var(--muted-foreground) 45%, transparent)",
}

/** The Volumes span's hue on the Docker overview's disk bar, so a size reads as its share of it. */
export const VOLUME_HUE = "var(--chart-5)"

const UP = new Set(["running", "restarting", "paused"])

export function composeProject(volume: Pick<VolumeDetail, "labels">): string | undefined {
  return volume.labels["com.docker.compose.project"] || undefined
}

/**
 * Docker labels the volumes it makes for a container's unnamed `VOLUME` lines
 * since 23.0; before that the 64-character hash is the only sign.
 */
export function isAnonymous(volume: Pick<VolumeDetail, "name" | "labels">): boolean {
  return "com.docker.volume.anonymous" in volume.labels || /^[0-9a-f]{64}$/.test(volume.name)
}

/**
 * Who mounts a volume is read from the container listing on every poll;
 * Docker's own reference count comes from a disk-usage walk the server caches
 * for minutes. After a `docker compose down` in a shell the count still says
 * held while the listing already says nothing — and the prune deletes it — so
 * the listing is what a volume's standing is read from.
 */
export function standing(volume: Pick<VolumeDetail, "usedBy" | "labels" | "name">): Standing {
  if (volume.usedBy.some((u) => UP.has(u.state))) return "running"
  if (volume.usedBy.length > 0) return "stopped"
  if (composeProject(volume)) return "down"
  if (isAnonymous(volume)) return "anonymous"
  return "loose"
}

/**
 * Whether `docker volume prune --all` takes it: the daemon's own filter is a
 * local volume with no driver options that nothing references. A local volume
 * with options is a remote filesystem or a bind, and pruning one would free
 * nothing, so the daemon skips it — as it skips every other driver.
 */
export function prunable(volume: Pick<VolumeDetail, "usedBy" | "driver" | "mountType">): boolean {
  return volume.usedBy.length === 0 && volume.driver === "local" && !volume.mountType
}

/**
 * What a prune did beside what it was shown to do. Docker decides when it
 * runs, so a volume unmounted after the list was read goes with the rest and
 * one mounted since is kept; either is said rather than left to be found.
 */
export function pruneSurprise(listed: string[], deleted: string[]) {
  return {
    extra: deleted.filter((name) => !listed.includes(name)),
    kept: listed.filter((name) => !deleted.includes(name)),
  }
}

const SECRET_KEY = /pass|secret|token|credential|key/i

/**
 * A driver option as it may be put on a screen: a CIFS share's `o=` carries
 * `password=` among its mount flags, and an option named for a secret is one.
 */
export function redactOption(key: string, value: string): string {
  if (SECRET_KEY.test(key)) return "••••••"
  return value
    .split(",")
    .map((flag) => {
      const [name, ...rest] = flag.split("=")
      return rest.length > 0 && SECRET_KEY.test(name) ? `${name}=••••••` : flag
    })
    .join(",")
}

/**
 * A volume's size, with "not measured" told apart from "empty". Docker fills
 * the figure in from its disk-usage walk, which only local volumes get; a
 * volume that walk has not reached carries no reference count either.
 */
export function sizeReading(
  volume: Pick<VolumeDetail, "size" | "driver" | "refCount" | "mountType">,
): {
  bytes?: number
  word?: "empty" | "not measured" | "not measurable"
} {
  if (volume.size > 0) return { bytes: volume.size }
  // The walk skips a local volume that mounts something else, as it skips
  // every other driver: the bytes are not on this disk to count.
  if (volume.driver !== "local" || volume.mountType) return { word: "not measurable" }
  if (volume.refCount < 0) return { word: "not measured" }
  return { word: "empty" }
}

/**
 * The name as Compose wrote it, the project a step back from the volume:
 * down a column of `shop_pgdata`, `shop_redis`, `shop_uploads` it is the part
 * after the underscore that differs.
 */
export function splitName(volume: Pick<VolumeDetail, "name" | "labels">): {
  prefix: string
  rest: string
} {
  const project = composeProject(volume)
  const own = volume.labels["com.docker.compose.volume"]
  if (project && own && volume.name === `${project}_${own}`) {
    return { prefix: `${project}_`, rest: own }
  }
  return { prefix: "", rest: volume.name }
}

/**
 * The product a volume keeps the data of: that of the first container that
 * mounts it with a logo, or — for one nothing mounts — what its stack or its
 * name says, so a stack's leftover `nextcloud_db` is still drawn as
 * Nextcloud. Words shorter than four letters are passed over in a name,
 * where `x` and `r` are a volume's suffix far more often than a product.
 */
export function volumeProduct(
  volume: Pick<VolumeDetail, "name" | "labels" | "usedBy">,
  productOf: Map<string, string>,
): string | undefined {
  for (const user of volume.usedBy) {
    const product = productOf.get(user.id)
    if (product && product !== "docker") return product
  }
  const words = [
    composeProject(volume),
    ...volume.name.split(/[_.-]/).filter((word) => word.length >= 4),
  ]
  for (const word of words) {
    const product = word ? imageProduct(word) : "docker"
    if (product !== "docker") return product
  }
  return undefined
}

export type Holder = {
  key: string
  name: string
  kind: "stack" | "container" | "none"
  volumes: VolumeDetail[]
  size: number
  /** A stack with none of its containers left. */
  down: boolean
}

/**
 * Who keeps their data in a volume: the stack of the first container that
 * mounts it, or the container itself when it runs on its own, or — for a
 * volume nothing mounts — the stack its Compose labels name. The last is the
 * case worth the join: a stack taken down still owns what it left behind.
 */
export function holderOf(volume: Pick<VolumeDetail, "usedBy" | "labels">): {
  key: string
  name: string
  kind: Holder["kind"]
} {
  const stack = volume.usedBy.find((u) => u.stack)?.stack ?? composeProject(volume)
  if (stack) return { key: `stack:${stack}`, name: stack, kind: "stack" }
  const first = volume.usedBy[0]
  if (first) return { key: `container:${first.name}`, name: first.name, kind: "container" }
  return { key: "none", name: "Nothing", kind: "none" }
}

export function holders(volumes: VolumeDetail[]): Holder[] {
  const map = new Map<string, Holder>()
  for (const volume of volumes) {
    const { key, name, kind } = holderOf(volume)
    const holder = map.get(key) ?? { key, name, kind, volumes: [], size: 0, down: true }
    holder.volumes.push(volume)
    holder.size += Math.max(volume.size, 0)
    holder.down &&= kind === "stack" && volume.usedBy.length === 0
    map.set(key, holder)
  }
  return [...map.values()].sort((a, b) => b.size - a.size || a.name.localeCompare(b.name))
}

/** A stack keeps the lane hue the Stacks and Containers pages give it; nothing is muted. */
export function holderHue(holder: Pick<Holder, "kind" | "name">): string {
  if (holder.kind === "none") return "color-mix(in oklab, var(--muted-foreground) 45%, transparent)"
  return hueFor(holder.name, LANES)
}

export type Backup = {
  state: "protected" | "paused" | "none"
  jobs: { id: number; name: string; enabled: boolean }[]
  lastAt?: string
}

/**
 * What the Backups page says about a volume: covered by a job that runs,
 * covered only by paused ones, or by nothing.
 */
export function backupOf(resource: BackupResource | undefined): Backup | undefined {
  if (!resource) return undefined
  const jobs = resource.coveredBy.map((c) => ({
    id: c.jobId,
    name: c.jobName,
    enabled: c.enabled,
  }))
  if (resource.protected) return { state: "protected", jobs, lastAt: resource.lastBackupAt }
  if (resource.coveredBy.length > 0) return { state: "paused", jobs, lastAt: resource.lastBackupAt }
  return { state: "none", jobs }
}

/**
 * The volume list with each user's state as the containers socket last said,
 * so a dot changes the moment Docker's does rather than at the next poll of
 * the list.
 */
export function withLiveStates(volumes: VolumeDetail[], states: Map<string, string>) {
  if (states.size === 0) return volumes
  return volumes.map((volume) => {
    if (!volume.usedBy.some((u) => states.has(u.id) && states.get(u.id) !== u.state)) return volume
    return {
      ...volume,
      usedBy: volume.usedBy.map((u) => {
        const state = states.get(u.id)
        return state && state !== u.state ? { ...u, state } : u
      }),
    }
  })
}

export type Show = "all" | "running" | "stopped" | "unmounted" | "prunable" | "unprotected"

export type SortKey = "name" | "mounted" | "standing" | "size" | "created"
export type VolumeSort = { key: SortKey; desc: boolean }

/** The way each column reads first: figures largest first, words from the top of the alphabet. */
export const FIRST_DIRECTION: Record<SortKey, boolean> = {
  name: false,
  mounted: true,
  standing: false,
  size: true,
  created: true,
}

export function matches(volume: VolumeDetail, needle: string): boolean {
  if (!needle) return true
  const haystack = [
    volume.name,
    holderOf(volume).name,
    ...volume.usedBy.flatMap((u) => [u.name, u.destination]),
  ]
  return haystack.some((text) => text.toLowerCase().includes(needle))
}

export function inShow(volume: VolumeDetail, show: Show, backup: Backup | undefined): boolean {
  const s = standing(volume)
  switch (show) {
    case "all":
      return true
    case "running":
      return s === "running"
    case "stopped":
      return s === "stopped"
    case "unmounted":
      return s === "down" || s === "loose" || s === "anonymous"
    case "prunable":
      return prunable(volume)
    case "unprotected":
      return backup !== undefined && backup.state !== "protected"
  }
}

export function visibleVolumes(
  volumes: VolumeDetail[],
  options: {
    query: string
    show: Show
    standing: Standing | ""
    holder: string
    sort: VolumeSort
    backups: Map<string, Backup>
  },
): VolumeDetail[] {
  const needle = options.query.trim().toLowerCase()
  const kept = volumes.filter(
    (volume) =>
      matches(volume, needle) &&
      inShow(volume, options.show, options.backups.get(volume.name)) &&
      (!options.standing || standing(volume) === options.standing) &&
      (!options.holder || holderOf(volume).key === options.holder),
  )
  const sign = options.sort.desc ? -1 : 1
  const by = (a: VolumeDetail, b: VolumeDetail): number => {
    switch (options.sort.key) {
      case "name":
        return a.name.localeCompare(b.name)
      case "mounted":
        return a.usedBy.length - b.usedBy.length
      case "standing":
        return STANDING_ORDER.indexOf(standing(a)) - STANDING_ORDER.indexOf(standing(b))
      case "size":
        return a.size - b.size
      case "created":
        return Date.parse(a.createdAt || "0") - Date.parse(b.createdAt || "0")
    }
  }
  return kept.sort((a, b) => sign * by(a, b) || a.name.localeCompare(b.name))
}

/** What a prune would take right now: the volumes and the bytes Docker measured in them. */
export function pruneShare(volumes: VolumeDetail[]) {
  const taken = volumes.filter(prunable)
  return { volumes: taken, size: taken.reduce((sum, v) => sum + Math.max(v.size, 0), 0) }
}

/** A volume's views, the first the one its page opens on. */
export const VOLUME_TABS = ["files", "mounts", "backups", "configuration"] as const
export type VolumeTab = (typeof VOLUME_TABS)[number]

/** A volume's own page, opened on one of its views. */
export function volumeHref(name: string, tab?: string): string {
  const base = `/docker/volumes/${encodeURIComponent(name)}`
  return tab && tab !== VOLUME_TABS[0] ? `${base}?tab=${encodeURIComponent(tab)}` : base
}

/** The Volumes table's filters and order, which a volume's rail reads as its own. */
export const VOLUME_FILTER_KEYS = {
  query: "docker.volumes.query",
  show: "docker.volumes.show",
  standing: "docker.volumes.standing",
  holder: "docker.volumes.holder",
  sort: "docker.volumes.sort",
} as const

/** The name as a row has room for it: a hash nobody chose is its first twelve characters. */
export function shortName(volume: Pick<VolumeDetail, "name" | "labels">): string {
  return isAnonymous(volume) ? volume.name.slice(0, 12) : volume.name
}

/**
 * Where a volume stands, as the words its row and its page say. What nothing
 * mounts is said as what a prune does to it, since that is why the word is
 * read; `warning` is that it would be deleted.
 */
export function standingWords(
  volume: Pick<VolumeDetail, "usedBy" | "labels" | "name" | "driver" | "mountType">,
  long = true,
): { word: string; warning: boolean } {
  const s = standing(volume)
  if (s === "running" || s === "stopped") return { word: STANDING_WORD[s], warning: false }
  if (prunable(volume)) return { word: long ? "prune deletes it" : "prune deletes", warning: true }
  return { word: "not mounted", warning: false }
}

/**
 * The containers a row names in the lines it has: all of them when they fit,
 * else one fewer and the rest counted on the last line, so a volume six
 * containers mount is as tall as one a single container does.
 */
export function mountLines<T>(users: T[], lines = 2): { shown: T[]; more: number } {
  if (users.length <= lines) return { shown: users, more: 0 }
  return { shown: users.slice(0, lines - 1), more: users.length - (lines - 1) }
}

const ORDER_WORDS: Record<SortKey, [desc: string, asc: string]> = {
  size: ["largest first", "smallest first"],
  name: ["by name, reversed", "by name"],
  mounted: ["most mounted first", "least mounted first"],
  standing: ["by state, reversed", "by state"],
  created: ["newest first", "oldest first"],
}

/** The line under the rail's search: how many it lists, and by what or in what order. */
export function railCaption(options: {
  total: number
  shown: number
  /** What the list is narrowed to, in words; empty when it is not. */
  narrowed: string[]
  sort: VolumeSort
}): string {
  const { total, shown, narrowed, sort } = options
  const count =
    shown === total ? `${total} ${total === 1 ? "volume" : "volumes"}` : `${shown} of ${total}`
  const after = narrowed.length > 0 ? narrowed.join(", ") : ORDER_WORDS[sort.key][sort.desc ? 0 : 1]
  return `${count} · ${after}`
}

/** A filter chip's words, for the rail's caption. */
export const SHOW_LABEL: Record<Show, string> = {
  all: "",
  running: "in use",
  stopped: "stopped",
  unmounted: "not mounted",
  prunable: "a prune would delete",
  unprotected: "not backed up",
}

/** What a share or other mount a local volume's options name is called in a sentence. */
const MOUNT_WORDS: Record<string, string> = {
  nfs: "NFS share",
  nfs4: "NFS share",
  cifs: "SMB share",
  smb3: "SMB share",
  tmpfs: "memory",
  bind: "bound folder",
}

export type VolumeFilesRoot =
  /** The folder the volume's Files view opens, with why it is that one where it is not the mountpoint. */
  | { path: string; why?: string }
  /** Its files are on this server only while a container uses it, and none does now. */
  | { path: null; sentence: string; why: string }

/**
 * Where a volume's files are on this server, for its Files view, or nothing
 * when they never are (another driver's volume with no mountpoint): the page
 * offers the view only when this returns one.
 *
 * A plain local volume's files are its mountpoint's. A bind volume's are the
 * folder it binds (`dataPath`), always there, where the mountpoint is an empty
 * folder until a container starts. A share, memory or another driver's volume
 * is mounted onto the mountpoint only while a container uses it, so the
 * mountpoint is opened only then: an empty folder the rest of the time would
 * say the volume is empty.
 */
export function volumeFilesRoot(
  volume: Pick<VolumeDetail, "driver" | "mountpoint" | "mountType" | "dataPath" | "usedBy">,
): VolumeFilesRoot | undefined {
  const { dataPath, mountpoint } = volume
  if (dataPath) {
    return dataPath === mountpoint
      ? { path: dataPath }
      : {
          path: dataPath,
          why: "Docker binds this folder onto the volume while a container uses it. Its files are here at every moment.",
        }
  }
  if (!mountpoint) return undefined
  const local = volume.driver === "local"
  // A plain local volume, read from a server that does not send `dataPath`.
  if (local && !volume.mountType) return { path: mountpoint }
  const what = local
    ? `The ${MOUNT_WORDS[volume.mountType ?? ""] ?? `${volume.mountType} mount`}`
    : volume.driver
  const mounts = local
    ? `Docker mounts it onto ${mountpoint} when a container that uses the volume starts, and takes it off when the last one stops.`
    : `Docker hands the volume to the ${volume.driver} plugin, which mounts it at ${mountpoint} while a container uses it.`
  if (volume.usedBy.some((user) => UP.has(user.state))) return { path: mountpoint, why: mounts }
  return {
    path: null,
    sentence: local
      ? `${what} is here only while a container uses it.`
      : `${what} keeps this volume: its files are here only while a container uses it.`,
    why: `${mounts} Until then that folder is empty, so nothing is listed rather than an empty folder.`,
  }
}
