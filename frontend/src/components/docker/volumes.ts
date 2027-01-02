import { backupPaused, coverageReading, currentBackup } from "@/components/backups/coverage-model"
import { imageProduct } from "@/components/product-logo"
import type {
  BackupResource,
  DeploymentSummary,
  VolumeDetail,
  VolumeKeptElsewhere,
} from "@/lib/types"
import type { ContainerOwner, OtherEnvironment } from "@/components/docker/containers"
import { maskLabelValue } from "@/components/docker/container-env"
import { MASK } from "@/components/docker/inspect"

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
export function prunable(
  volume: Pick<VolumeDetail, "usedBy" | "usersUnread" | "driver" | "mountType">,
): boolean {
  return (
    !volume.usersUnread &&
    volume.usedBy.length === 0 &&
    volume.driver === "local" &&
    !volume.mountType
  )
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

/**
 * A driver option as it may be put on a screen, by the rules the server
 * masks it with below an administrator (`maskPairs` in `volume-settings.ts`):
 * an option named for a credential whole, and in any other value the parts
 * that carry one, as a CIFS share's `o=` carries `password=`.
 */
export function redactOption(key: string, value: string): string {
  return maskLabelValue(key, value, MASK).text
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

export type Backup = {
  /** `elsewhere`: no folder here holds its files at every moment, so no backup here can. */
  state: "protected" | "configured" | "paused" | "none" | "elsewhere"
  jobs: BackupResource["coveredBy"]
  word?: string
  lastAt?: string
  /** Where its files are kept, for `elsewhere`. */
  kept?: VolumeKeptElsewhere
  /** Jobs that take only its mountpoint, empty while no container uses it: why they do not count. */
  emptyBy?: string[]
}

/**
 * What the Backups page says about a volume: covered by a job that runs,
 * covered only by paused ones, by nothing, or kept where a backup here cannot
 * reach (a share, memory, another driver).
 */
export function backupOf(resource: BackupResource | undefined): Backup | undefined {
  if (!resource) return undefined
  const emptyBy = resource.emptyBy?.length ? resource.emptyBy.map((c) => c.jobName) : undefined
  if (resource.elsewhere) return { state: "elsewhere", jobs: [], kept: resource.elsewhere, emptyBy }
  const jobs = resource.coveredBy
  if (currentBackup(resource)) return { state: "protected", jobs, lastAt: jobs[0].lastBackupAt }
  if (jobs.length && !backupPaused(jobs[0]))
    return { state: "configured", jobs, word: coverageReading(jobs[0]).word }
  if (jobs.length > 0) return { state: "paused", jobs, emptyBy }
  return { state: "none", jobs, emptyBy }
}

/** Filesystems a local volume mounts from another machine, as the server reads them. */
const SHARE_TYPES = new Set([
  "nfs",
  "nfs4",
  "cifs",
  "smb3",
  "smbfs",
  "ceph",
  "glusterfs",
  "sshfs",
  "fuse.sshfs",
  "9p",
])

type VolumeWhere = Pick<
  VolumeDetail,
  "driver" | "mountpoint" | "mountType" | "dataPath" | "elsewhere"
>

/**
 * The folder a backup of a volume takes its files from: where they are at
 * every moment (`dataPath`, a plain volume's mountpoint or the folder a bind
 * volume binds), or nothing for a volume whose mountpoint is an empty folder
 * whenever no container uses it (a share, memory, another driver's). The
 * Backups coverage suggests the same folder.
 */
export function volumeBackupPath(volume: VolumeWhere): string | undefined {
  if (volume.dataPath) return volume.dataPath
  if (volume.elsewhere) return undefined
  // A plain local volume, read from a server that does not send `dataPath`.
  if (volume.driver === "local" && !volume.mountType && volume.mountpoint) return volume.mountpoint
  return undefined
}

/**
 * The folder Back up… hands the Backups form, or nothing where it is not
 * offered: a running job already covers the volume, or no folder here holds
 * its files at every moment (its backup line says where they are instead).
 */
export function backUpFolder(volume: VolumeWhere, backup: Backup | undefined): string | undefined {
  if (
    backup?.state === "protected" ||
    backup?.state === "configured" ||
    backup?.state === "elsewhere"
  )
    return undefined
  return volumeBackupPath(volume)
}

/**
 * Where a volume's files are kept when no folder here holds them at every
 * moment, as the server says (`elsewhere`), or read from its driver and mount
 * type where the server does not say.
 */
export function volumeKeptElsewhere(volume: VolumeWhere): VolumeKeptElsewhere | undefined {
  if (volume.elsewhere) return volume.elsewhere
  if (volumeBackupPath(volume)) return undefined
  if (volume.driver !== "local") return "driver"
  if (!volume.mountType) return undefined
  if (volume.mountType === "tmpfs" || volume.mountType === "ramfs") return "memory"
  if (SHARE_TYPES.has(volume.mountType)) return "share"
  return "mount"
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

export function matches(volume: VolumeDetail, needle: string, owner?: string): boolean {
  if (!needle) return true
  const haystack = [
    volume.name,
    holderOf(volume).name,
    owner ?? "",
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
      // A volume kept elsewhere is not waiting for a job: none here can take it.
      return backup !== undefined && backup.state !== "protected" && backup.state !== "elsewhere"
  }
}

export function visibleVolumes(
  volumes: VolumeDetail[],
  options: {
    query: string
    show: Show
    /** The owner's key (`VolumeOwner.key`), or "" for every one. */
    holder: string
    sort: VolumeSort
    backups: Map<string, Backup>
    /** Whose a volume is, as the list names it; the holder's own key where nobody is known. */
    ownerOf?: (volume: VolumeDetail) => Pick<VolumeOwner, "key" | "name">
  },
): VolumeDetail[] {
  const needle = options.query.trim().toLowerCase()
  const ownerOf = options.ownerOf ?? holderOf
  const kept = volumes.filter(
    (volume) =>
      matches(volume, needle, ownerOf(volume).name) &&
      inShow(volume, options.show, options.backups.get(volume.name)) &&
      (!options.holder || ownerOf(volume).key === options.holder),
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
export function pruneShare(volumes: readonly VolumeDetail[]) {
  const taken = volumes.filter(prunable)
  return { volumes: taken, size: taken.reduce((sum, v) => sum + Math.max(v.size, 0), 0) }
}

/** A volume's views, the first the one its page opens on. */
export const VOLUME_TABS = ["overview", "files", "configuration"] as const

/** A volume's own page, opened on one of its views. */
export function volumeHref(name: string, tab?: string): string {
  const base = `/docker/volumes/${encodeURIComponent(name)}`
  return tab && tab !== VOLUME_TABS[0] ? `${base}?tab=${encodeURIComponent(tab)}` : base
}

/** Where the Volumes list keeps its filters and order. */
export const VOLUME_FILTER_KEYS = {
  query: "docker.volumes.query",
  show: "docker.volumes.show",
  holder: "docker.volumes.holder",
  sort: "docker.volumes.sort",
  view: "docker.volumes.view",
} as const

/**
 * The longest a remembered holder holds the list in its ghosts for the
 * containers' first frame, which says whose each volume is (as the Stacks
 * list waits, `OWNERS_WAIT_MS`).
 */
export const VOLUME_OWNERS_WAIT_MS = 6_000

/**
 * The holder the list is narrowed to. A holder that has gone since it was
 * chosen is no filter; one that may only not be known yet, while the
 * containers are still to say whose each volume is (`pending`), is kept.
 */
export function holderInForce(holder: string, keys: Iterable<string>, pending: boolean): string {
  if (!holder || pending) return holder
  for (const key of keys) if (key === holder) return holder
  return ""
}

/** Largest first: what a volume is opened for is most often the space it takes. */
export const DEFAULT_VOLUME_SORT: VolumeSort = { key: "size", desc: true }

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
  volume: Pick<VolumeDetail, "usedBy" | "usersUnread" | "labels" | "name" | "driver" | "mountType">,
  long = true,
): { word: string; warning: boolean } {
  if (volume.usersUnread) return { word: "mounts not read", warning: true }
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

/* ----------------------------------------------------------------- owners -- */

/**
 * Whose a volume is, as the list names it and its holder menu groups it: a
 * deployment by its project's name (not the `jd-e12` its compose project is
 * called), the dashboard, a compose project, a container that runs on its
 * own, or nobody. The same reading as the Containers list's owners
 * (`ContainerOwner`), made from the containers that mount the volume, and for
 * one nothing mounts from the compose project its labels name.
 */
export type VolumeOwnerKind = "deployment" | "stack" | "dashboard" | "container" | "none"

export type VolumeOwner = {
  /** What the holder filter keeps: one key for everything of one owner. */
  key: string
  kind: VolumeOwnerKind
  /** What the list calls it. */
  name: string
  /** Its compose project, for a stack's page and its lane hue. */
  stack?: string
  /** The deployment, once the fleet has answered. */
  project?: DeploymentSummary
  /** The container that holds it, for one that runs on its own. */
  container?: string
  preview?: boolean
}

export type VolumeOwnerContext = {
  /** Who a container belongs to, as the Containers list says it; undefined for one it has not seen. */
  ownerOfContainer: (id: string) => ContainerOwner | undefined
  /** The fleet's deployments by the environment their compose projects are named for. */
  environments: ReadonlyMap<number, DeploymentSummary>
  /** A project's staging or preview environments, as the Containers list names them. */
  others?: ReadonlyMap<number, OtherEnvironment>
  /** The dashboard's own compose projects (`dashboardProjects`). */
  own: ReadonlySet<string>
}

/** A deployment's compose project: `jd-e<environment>`, as the deploy runtime names it. */
const DEPLOYMENT_PROJECT = /^jd-e(\d+)$/

/** The dashboard as an owner, under the key the Containers list gives it. */
const DASHBOARD_OWNER = {
  key: "just-dashboard",
  kind: "dashboard",
  name: "Just Dashboard",
} as const

export function volumeOwner(volume: VolumeDetail, context: VolumeOwnerContext): VolumeOwner {
  const holder = holderOf(volume)
  if (holder.kind === "none") return { key: "none", kind: "none", name: "Nothing mounts it" }
  // The container that says whose it is: one of the stack's, or the one that runs on its own.
  const by =
    holder.kind === "stack" ? volume.usedBy.find((u) => u.stack === holder.name) : volume.usedBy[0]
  const known = by ? context.ownerOfContainer(by.id) : undefined
  const stack = holder.kind === "stack" ? holder.name : undefined
  if (known?.kind === "deployment") {
    return {
      key: known.key,
      kind: "deployment",
      name: known.name,
      stack: known.stack ?? stack,
      project: known.project,
      preview: known.preview,
    }
  }
  if (known?.kind === "dashboard" || (stack !== undefined && context.own.has(stack))) {
    return { ...DASHBOARD_OWNER, stack: known?.stack ?? stack }
  }
  if (holder.kind === "container") {
    return { key: holder.key, kind: "container", name: holder.name, container: by?.id }
  }
  // A stack nothing of runs any more: a deployment's is still told by its
  // name, as the Containers list names its environment (a staging one as
  // "shop · Staging"), so its leftover volume and its live ones are one
  // owner by one name. A container of the project that is there says better:
  // one the Containers list does not take for a deployment's (its labels do
  // not say so) makes a hand-named `jd-e5` a compose project like any other.
  const environment = known ? null : DEPLOYMENT_PROJECT.exec(holder.name)
  if (environment) {
    const id = Number(environment[1])
    const production = context.environments.get(id)
    const other = production ? undefined : context.others?.get(id)
    return {
      key: `deployment:${id}`,
      kind: "deployment",
      name: production
        ? production.name
        : other
          ? `${other.project.name} · ${other.name}`
          : holder.name,
      stack: holder.name,
      project: production ?? other?.project,
    }
  }
  return { key: holder.key, kind: "stack", name: holder.name, stack: holder.name }
}

/** The kinds of owner in the order the holder menu lists them. */
export const OWNER_KINDS: VolumeOwnerKind[] = [
  "deployment",
  "stack",
  "dashboard",
  "container",
  "none",
]

export type OwnerShare = {
  owner: VolumeOwner
  count: number
  size: number
  /** A stack or deployment with nothing of it left mounting any of its volumes. */
  down: boolean
}

/**
 * Every owner with how many volumes it holds and the bytes in them, the most
 * first (who holds the most is what the list cut by owner is read for), and
 * the volumes nothing mounts last whatever they hold.
 */
export function ownerShares(
  volumes: VolumeDetail[],
  ownerOf: (volume: VolumeDetail) => VolumeOwner,
): OwnerShare[] {
  const map = new Map<string, OwnerShare>()
  for (const volume of volumes) {
    const owner = ownerOf(volume)
    const share = map.get(owner.key) ?? { owner, count: 0, size: 0, down: true }
    share.count += 1
    share.size += Math.max(volume.size, 0)
    share.down &&= (owner.kind === "stack" || owner.kind === "deployment") && !volume.usedBy.length
    map.set(owner.key, share)
  }
  return [...map.values()].sort(
    (a, b) =>
      Number(a.owner.kind === "none") - Number(b.owner.kind === "none") ||
      b.size - a.size ||
      a.owner.name.localeCompare(b.owner.name),
  )
}

/** The rows cut by owner, the groups in `shares`' order and each group's rows in the list's. */
export function groupByOwner(
  rows: VolumeDetail[],
  shares: OwnerShare[],
  ownerOf: (volume: VolumeDetail) => VolumeOwner,
): { share: OwnerShare; rows: VolumeDetail[] }[] {
  const byKey = new Map<string, VolumeDetail[]>()
  for (const row of rows) {
    const key = ownerOf(row).key
    const group = byKey.get(key)
    if (group) group.push(row)
    else byKey.set(key, [row])
  }
  return shares.flatMap((share) => {
    const own = byKey.get(share.owner.key)
    return own ? [{ share, rows: own }] : []
  })
}

/* ----------------------------------------------------------------- choice -- */

/**
 * Docker refuses to delete a volume a container holds, even a stopped one.
 * Without a creation time or driver we cannot check what now has this name.
 */
export function deletable(volume: VolumeDetail): boolean {
  return (
    Boolean(volume.createdAt && volume.driver) && !volume.usersUnread && volume.usedBy.length === 0
  )
}

/**
 * Whether deleting a volume leaves its files where they are. A local volume
 * with driver options mounts something else, a folder by bind, a share, a
 * disk: Docker's delete unmounts it and removes the empty mount point, and
 * what it mounted is untouched (`docker volume rm` on a bind-backed volume
 * leaves the bound folder's files). A tmpfs is memory, gone with the mount.
 * Another driver's delete is that plugin's to decide, so it is not promised.
 */
export function deleteKeepsFiles(volume: Pick<VolumeDetail, "driver" | "mountType">): boolean {
  return volume.driver === "local" && Boolean(volume.mountType) && volume.mountType !== "tmpfs"
}

/** The same public fields are available on a row and an inspect. Never echo driver credentials. */
export function volumeIdentity(volume: VolumeDetail) {
  const { name, createdAt, driver, scope, mountpoint, mountType = "", dataPath = "" } = volume
  return { name, createdAt, driver, scope, mountpoint, mountType, dataPath }
}

/** A smaller selection changes the count. Reusing a name changes what the reader is deleting. */
export function volumeDeletion(asked: readonly VolumeDetail[], listed: readonly VolumeDetail[]) {
  const current = new Map(listed.map((volume) => [volume.name, volume]))
  const apply: VolumeDetail[] = []
  const skipped: string[] = []
  const replaced: VolumeDetail[] = []
  for (const before of asked) {
    const now = current.get(before.name)
    if (!now) skipped.push(`${before.name} is no longer listed.`)
    else if (now.usersUnread)
      skipped.push(`${now.name} cannot be deleted. Which containers mount it could not be read.`)
    else if (!now.createdAt || !now.driver)
      skipped.push(`${now.name} cannot be deleted. Docker could not identify this volume.`)
    else if (!deletable(now))
      skipped.push(`${now.name} is mounted by ${now.usedBy.map((user) => user.name).join(", ")}.`)
    else {
      apply.push(now)
      if (JSON.stringify(volumeIdentity(before)) !== JSON.stringify(volumeIdentity(now)))
        replaced.push(now)
    }
  }
  const comesTo = replaced.length ? JSON.stringify(replaced.map(volumeIdentity)) : undefined
  return { apply, skipped, replaced, comesTo }
}

/** The bytes Docker measured in some volumes, the unmeasured counted as nothing. */
export function storedIn(volumes: Pick<VolumeDetail, "size">[]): number {
  return volumes.reduce((sum, v) => sum + Math.max(v.size, 0), 0)
}
