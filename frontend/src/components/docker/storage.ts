import type { ContainerDetail, FileChange, FileEntry, WritableLayerReport } from "@/lib/types"

export type Mount = ContainerDetail["mounts"][number]

/**
 * What a mount's source is on this server, as far as the file manager is
 * concerned: a folder it can hold the listing in, a single file it can open,
 * or one of the reasons it cannot be opened at all.
 */
export type MountState =
  "folder" | "file" | "memory" | "socket" | "device" | "missing" | "outside" | "unknown"

/** Stable across reads of the container, unlike an index. */
export const mountKey = (mount: Mount) => `${mount.type}:${mount.destination}`

/**
 * Every mount laid over the container's own filesystem: Docker's list, and
 * the memory mounts given as `--tmpfs` (compose's `tmpfs:`), which Docker
 * keeps apart from it. One is as much a mount as a `--mount type=tmpfs`, so
 * it is listed as one, and what is written there is kept by it.
 */
export function containerMounts(detail: Pick<ContainerDetail, "mounts" | "tmpfs">): Mount[] {
  if (!detail.tmpfs?.length) return detail.mounts
  const listed = new Set(detail.mounts.map((mount) => mount.destination))
  const memory = detail.tmpfs
    .filter((destination) => !listed.has(destination))
    .map((destination) => ({ type: "tmpfs", source: "", destination, mode: "", rw: true }))
  return [...detail.mounts, ...memory]
}

/**
 * The quiet second line of a mount: where it really is, in the form a person
 * would go looking for it. A volume by its name — the handle every other
 * screen and command uses, not the directory Docker keeps it in.
 */
export function mountWhere(mount: Mount): string {
  if (mount.type === "volume") return mount.name || mount.source
  if (mount.type === "tmpfs") return "Memory"
  if (isSocket(mount)) return "Docker's own socket"
  return mount.source
}

export const isSocket = (mount: Mount) => mount.type === "bind" && /\.sock$/.test(mount.source)

/** What can be read without asking the server: memory and sockets are never openable. */
export function knownState(mount: Mount): MountState | null {
  if (mount.type === "tmpfs" || !mount.source) return "memory"
  if (isSocket(mount)) return "socket"
  if (mount.type !== "volume" && mount.type !== "bind") return "unknown"
  return null
}

/**
 * Whether a stat's mode is a device, a pipe or a socket: Go writes those as
 * `D`, `c`, `p`, `S` (or `?`) before the nine permission letters.
 */
export function isSpecialMode(mode: string | undefined): boolean {
  return mode !== undefined && /[DcpS?]/.test(mode.slice(0, Math.max(0, mode.length - 9)))
}

/**
 * What a mount's source is, from `/files/stat` of it. The stat is of the
 * source itself, not what it points at, so a link says where it leads by
 * `isDir`: `/etc/localtime` is a link to a zone file on most servers, and
 * reading every link as a folder opened that bind as a listing that failed.
 * What a link to something that is not a folder ends at is `target`, the
 * stat of its end.
 *
 * Only a file is opened as one. A device bound in (`/dev/urandom` as the
 * container's `/dev/random`, `/dev/fuse`), a pipe, or a socket not named
 * `.sock` read as a file sent the editor to read it: a device never ends,
 * and a pipe never starts.
 */
export function sourceState(
  entry: Pick<FileEntry, "isDir" | "linkBroken" | "isSymlink" | "mode">,
  target?: Pick<FileEntry, "mode">,
): MountState {
  if (entry.isDir) return "folder"
  if (entry.linkBroken) return "missing"
  return isSpecialMode(entry.isSymlink ? target?.mode : entry.mode) ? "device" : "file"
}

export const openable = (state: MountState | undefined) => state === "folder" || state === "file"

/** Why a mount cannot be opened, said on hover. */
export function whyClosed(state: MountState | undefined): string | undefined {
  switch (state) {
    case "memory":
      return "Memory inside the container: nothing on this server's disk to open"
    case "socket":
      return "A socket, not a folder"
    case "device":
      return "A device, a pipe or a socket: nothing to read as a file"
    case "missing":
      return "Its source is not on this server's disk"
    case "outside":
      return "Outside the folders this dashboard may open (JD_FILE_ROOTS)"
    case "unknown":
      return "Its source could not be read"
  }
}

/** The mount opened with the tab: the first folder there is, else the first file. */
export function firstOpen(mounts: Mount[], states: (MountState | undefined)[]): number {
  const folder = states.findIndex((state) => state === "folder")
  return folder >= 0 ? folder : states.findIndex((state) => state === "file")
}

/** The key Not kept goes by beside the mounts' keys. */
export const NOT_KEPT = "not-kept"

/**
 * What the tab shows, and whether it has settled on it. The place picked,
 * while the container still has it; else the first folder mount; else Not
 * kept, when anything is not kept. Until the reads it chooses between are in
 * it shows nothing, so it never opens on Not kept for a moment and then on a
 * mount. `states` is undefined until the mounts' sources are read.
 */
export function shownPlace(input: {
  chosen: string | null
  mounts: Mount[]
  states: (MountState | undefined)[] | undefined
  /** Unknown after a failed read. Keep the place available for retry. */
  notKept: number | undefined
  changesRead: boolean
}): { current: string | null; settled: boolean } {
  const { chosen, mounts, states, notKept, changesRead } = input
  const opened = states ? firstOpen(mounts, states) : -1
  const folder = states && states[opened] === "folder" ? mountKey(mounts[opened]) : null
  const settled = states !== undefined && (folder !== null || changesRead)
  const kept = chosen === NOT_KEPT ? notKept !== 0 : mounts.some((m) => mountKey(m) === chosen)
  if (chosen !== null && kept) return { current: chosen, settled }
  if (!settled) return { current: null, settled }
  return { current: folder ?? (notKept !== 0 ? NOT_KEPT : null), settled }
}

/** Where a container writes as a matter of course, and nobody means to keep. */
const NOISE =
  /^\/(tmp|run|proc|sys|dev|var\/(run|log|cache|tmp|lib\/(apt|dpkg))|etc\/(hosts|hostname|resolv\.conf|mtab))(\/|$)/

export type NotKept = { path: string; kind: "added" | "modified" }

const isUnder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)

/**
 * What a container has written into its own filesystem with nothing keeping
 * it, from `docker diff`, said as few paths as say it. `mounted` is where its
 * mounts sit (`containerMounts`).
 *
 * `docker diff` lists every folder above a change as changed too — `/home`,
 * `/home/node`, `/home/node/.cache` for one new cache folder — so a folder is
 * dropped when it is changed only by what is under it, and an added folder
 * stands for everything added inside it: fifty files under a new
 * `/var/lib/postgresql/data` is one fact, not fifty.
 *
 * It lists every mount point as added too (`A /vol` for a volume, a bind's
 * and a tmpfs's alike), and the folders Docker made to hold one (`A /data`
 * for a volume at `/data/anon`). A mount keeps what is at or under it, and a
 * folder made only to hold mount points holds nothing written: listed, a
 * volume read as not kept, and Plan offered to move it onto a volume.
 */
export function notKeptPaths(
  changes: FileChange[],
  mounted: string[] = [],
  limit = 200,
): NotKept[] {
  const points = mounted.map((destination) => destination.replace(/\/+$/, "")).filter(Boolean)
  const holdsMount = (path: string) => points.some((point) => point.startsWith(`${path}/`))
  const live = changes.filter(
    (c) =>
      c.kind !== "deleted" &&
      !NOISE.test(c.path) &&
      !points.some((point) => isUnder(c.path, point)),
  )
  // The folders above something written that is not a mount's holder.
  const holdsWritten = new Set<string>()
  for (const change of live) {
    if (holdsMount(change.path)) continue
    for (let at = change.path.lastIndexOf("/"); at > 0; at = change.path.lastIndexOf("/", at - 1)) {
      holdsWritten.add(change.path.slice(0, at))
    }
  }
  const madeForMounts = (path: string) => holdsMount(path) && !holdsWritten.has(path)
  const added = new Set(live.filter((c) => c.kind === "added").map((c) => c.path))
  // Every change marks the folders above it, the noise and the deletions too:
  // `/var` changed only by a log under `/var/log` is not a path of its own.
  const ancestors = new Set<string>()
  for (const change of changes) {
    for (let at = change.path.lastIndexOf("/"); at > 0; at = change.path.lastIndexOf("/", at - 1)) {
      ancestors.add(change.path.slice(0, at))
    }
  }
  const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/"
  return live
    .filter((c) =>
      c.kind === "added"
        ? !added.has(parentOf(c.path)) && !madeForMounts(c.path)
        : !ancestors.has(c.path),
    )
    .map((c) => ({ path: c.path, kind: c.kind as NotKept["kind"] }))
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, limit)
}

/**
 * The listed paths in groups whose query stays short. Measure sends them as
 * `?path=` each, and a proxy in front of the dashboard refuses a request line
 * past its buffer (8 KB is nginx's default): 200 long paths, escaped, run past
 * that.
 */
export function measureGroups(paths: string[], budget = 4000): string[][] {
  const groups: string[][] = []
  let group: string[] = []
  let length = 0
  for (const path of paths) {
    const cost = encodeURIComponent(path).length + "path=&".length
    if (group.length > 0 && length + cost > budget) {
      groups.push(group)
      group = []
      length = 0
    }
    group.push(path)
    length += cost
  }
  if (group.length > 0) groups.push(group)
  return groups
}

/**
 * The groups' measurements as one: every group's rows, what they add up to,
 * and Docker's total once. With none measured, the first says why.
 */
export function joinReports(reports: WritableLayerReport[]): WritableLayerReport | null {
  const measured = reports.filter((report) => report.state === "measured")
  if (measured.length === 0) return reports[0] ?? null
  return {
    ...measured[0],
    entries: measured.flatMap((report) => report.entries),
    accounted: measured.reduce((sum, report) => sum + report.accounted, 0),
  }
}
