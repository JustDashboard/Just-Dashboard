import type { DockerImage, ImageUpdateStatus } from "@/lib/types"

/** The first tag that names something; an untagged layer has none. */
export function primaryTag(image: Pick<DockerImage, "repoTags">): string | undefined {
  return image.repoTags.find((t) => t && t !== "<none>:<none>")
}

/** The handle `docker` prints, without the digest's algorithm in front of it. */
export function shortId(id: string) {
  return id.replace(/^sha256:/, "").slice(0, 12)
}

/** The image's own tag or digest, as a confirmation names it. */
export function imagePhrase(image: Pick<DockerImage, "id" | "repoTags">): string {
  return primaryTag(image) ?? shortId(image.id)
}

/**
 * A reference in its three parts, as a registry reads it: `ghcr.io/acme/api:main`
 * is ghcr.io's `acme/api` at `main`. A first segment is a registry only when it
 * could be a host — it has a dot or a port, or is `localhost` — which is
 * Docker's own rule; `grafana/grafana` is Docker Hub's.
 */
export function splitReference(reference: string): {
  registry?: string
  repository: string
  tag?: string
  digest?: string
} {
  const [named, digest] = reference.split("@")
  const slash = named.indexOf("/")
  const first = slash === -1 ? "" : named.slice(0, slash)
  const hosted =
    first !== "" && (first.includes(".") || first.includes(":") || first === "localhost")
  const path = hosted ? named.slice(slash + 1) : named
  const colon = path.lastIndexOf(":")
  return {
    registry: hosted ? first : undefined,
    repository: colon === -1 ? path : path.slice(0, colon),
    tag: colon === -1 ? undefined : path.slice(colon + 1),
    digest,
  }
}

/** Where a reference is pulled from, in the words its operator would use. */
export function registryName(reference: string) {
  const { registry } = splitReference(reference)
  return registry ?? "Docker Hub"
}

/**
 * The version the publisher stamped on the image, when they did. The tag is
 * often `latest` or a major line, and the OCI label is the one place the
 * release it actually is gets written down.
 */
export function imageVersion(image: Pick<DockerImage, "labels">): string | undefined {
  return image.labels?.["org.opencontainers.image.version"] || undefined
}

/**
 * What the registry, or the lack of one, says about an image — one word per
 * image, so the toolbar can count them and the list can narrow to them.
 *
 * Only images a container runs are checked, so an image nothing uses is
 * `unused` rather than `unknown`: nobody asked, and a stale layer nothing
 * references is not news.
 */
export type Freshness =
  "outdated" | "current" | "pinned" | "local" | "unknown" | "unused" | "untagged"

export function freshness(image: DockerImage, update: ImageUpdateStatus | undefined): Freshness {
  if (image.dangling || !primaryTag(image)) return "untagged"
  if (update) {
    if (update.state === "outdated") return "outdated"
    if (update.state === "current") return "current"
    if (update.state === "pinned") return "pinned"
    if (update.state === "local") return "local"
    return "unknown"
  }
  if (image.containers === 0) return "unused"
  return image.repoDigests.length === 0 ? "local" : "unknown"
}

export function imageFreshness(
  image: DockerImage,
  updates: Record<string, ImageUpdateStatus> | undefined,
): Freshness {
  const readings = [...new Set([...image.repoTags, ...image.repoDigests])]
    .map((ref) => updates?.[ref])
    .filter((reading): reading is ImageUpdateStatus => Boolean(reading))
  // One image can have several tags in use. A current alias cannot hide an
  // outdated or unreadable alias of the same image.
  for (const state of ["outdated", "unknown", "current", "pinned", "local"] as const) {
    const reading = readings.find((item) => item.state === state)
    if (reading) return freshness(image, reading)
  }
  return freshness(image, undefined)
}

/** The answers in the order they are asked about: what wants doing first. */
export const FRESHNESS_ORDER: Freshness[] = [
  "outdated",
  "current",
  "pinned",
  "local",
  "unknown",
  "unused",
  "untagged",
]

export const FRESHNESS_LABEL: Record<Freshness, string> = {
  outdated: "Update available",
  current: "Current",
  pinned: "Pinned by digest",
  local: "Built here",
  unknown: "Not checked",
  unused: "Not in use",
  untagged: "Untagged",
}

/**
 * The colour of each answer. Green and amber are readings of state; the
 * other three are kinds of reference — pinned and built here are choices
 * somebody made — so they take `--tag-*` hues that cannot be read as one,
 * and no answer is the muted ink.
 */
export const FRESHNESS_COLOR: Record<Freshness, string> = {
  outdated: "var(--warning)",
  current: "var(--success)",
  pinned: "var(--tag-cyan)",
  local: "var(--tag-violet)",
  unknown: "color-mix(in oklab, var(--muted-foreground) 55%, transparent)",
  unused: "color-mix(in oklab, var(--muted-foreground) 30%, transparent)",
  untagged: "color-mix(in oklab, var(--muted-foreground) 18%, transparent)",
}

/**
 * Who uses an image, as the chips narrow by it: "running" is any image a
 * container was made from (the stored word from before the chips were
 * toggles), "unused" a tagged image nothing was made from, "untagged" a layer
 * a rebuild left without a name.
 */
export type Use = "all" | "running" | "unused" | "untagged"

/** The keys the list's filters and order are kept under, which the rail beside an image reads too. */
export const IMAGE_FILTER_KEYS = {
  query: "docker.images.query",
  use: "docker.images.use",
  state: "docker.images.state",
  sort: "docker.images.sort",
} as const

export type ImageSortKey = "name" | "containers" | "registry" | "created" | "size"
export type ImageSort = { key: ImageSortKey; dir: "asc" | "desc" }

/** Largest first: the question an image list is opened with is what is taking the disk. */
export const DEFAULT_IMAGE_SORT: ImageSort = { key: "size", dir: "desc" }

/** The direction a heading sorts in when it is first pressed: figures and news heaviest first. */
export const IMAGE_FIRST_DIR: Record<ImageSortKey, ImageSort["dir"]> = {
  name: "asc",
  containers: "desc",
  registry: "asc",
  created: "desc",
  size: "desc",
}

/** The list's order in words, for the rail's caption; the list says it with its heading's chevron. */
export const IMAGE_SORT_WORDS: Record<ImageSortKey, Record<ImageSort["dir"], string>> = {
  name: { asc: "by name", desc: "by name, Z to A" },
  containers: { asc: "least used first", desc: "most used first" },
  registry: { asc: "updates first", desc: "updates last" },
  created: { asc: "oldest first", desc: "newest first" },
  size: { asc: "smallest first", desc: "largest first" },
}

/**
 * A remembered order, as the list reads it. It is kept as "key:dir" in the
 * same place the one word ("size", "created", "name") was kept before the
 * headings sorted, so a browser that kept a word reads it as that heading's
 * first direction. It stays a string because a stored value is only used
 * while it is the kind its default is (`usable` in `view-state.ts`).
 */
export function imageSortOf(value: unknown): ImageSort {
  if (typeof value !== "string") return DEFAULT_IMAGE_SORT
  const [key, dir] = value.split(":")
  if (!Object.hasOwn(IMAGE_FIRST_DIR, key)) return DEFAULT_IMAGE_SORT
  const column = key as ImageSortKey
  if (dir === undefined) return { key: column, dir: IMAGE_FIRST_DIR[column] }
  return dir === "asc" || dir === "desc" ? { key: column, dir } : DEFAULT_IMAGE_SORT
}

/** An order as it is kept: the heading and its direction. */
export function imageSortWord(sort: ImageSort): string {
  return `${sort.key}:${sort.dir}`
}

/** The answers the Registry menu narrows by: the two that are about use are the chips'. */
export const REGISTRY_ANSWERS: Freshness[] = ["outdated", "current", "pinned", "local", "unknown"]

/** The list's rows, narrowed by the toolbar and in the chosen order. */
export function visibleImages(
  images: DockerImage[],
  {
    query,
    use,
    state,
    sort,
    states,
  }: {
    query: string
    use: Use
    state: Freshness | ""
    sort: ImageSort
    states: Map<string, Freshness>
  },
) {
  const needle = query.trim().toLowerCase()
  const rows = images.filter((image) => {
    if (use === "running" && image.containers <= 0) return false
    if (use === "unused" && (image.containers > 0 || image.dangling)) return false
    if (use === "untagged" && !image.dangling) return false
    if (state && states.get(image.id) !== state) return false
    if (!needle) return true
    return (
      image.repoTags.some((t) => t.toLowerCase().includes(needle)) ||
      shortId(image.id).includes(needle) ||
      (imageVersion(image) ?? "").toLowerCase().includes(needle)
    )
  })
  const sign = sort.dir === "asc" ? 1 : -1
  const rank = (image: DockerImage) => FRESHNESS_ORDER.indexOf(states.get(image.id) ?? "unknown")
  return rows.sort((a, b) => {
    if (sort.key === "name") {
      const an = primaryTag(a)
      const bn = primaryTag(b)
      // Untagged layers have no name to sort by and go last either way.
      if (!an || !bn) return an ? -1 : bn ? 1 : b.size - a.size
      return sign * an.localeCompare(bn)
    }
    const by =
      sort.key === "created"
        ? Date.parse(a.created) - Date.parse(b.created)
        : sort.key === "containers"
          ? Math.max(a.containers, 0) - Math.max(b.containers, 0)
          : sort.key === "registry"
            ? rank(a) - rank(b)
            : a.size - b.size
    // Ties, which a registry's answer and a count of containers have many of,
    // fall to the largest first, so an order is the same each time it is read.
    return sign * by || b.size - a.size || a.id.localeCompare(b.id)
  })
}

/* ------------------------------------------------------------------ bulk -- */

export type ImageBulkAction = "pull" | "remove"

/** Pulled again from where it came from: a tag a registry gave, not one built here or a bare layer. */
export function pullable(image: Pick<DockerImage, "repoTags" | "repoDigests">) {
  return primaryTag(image) !== undefined && image.repoDigests.length > 0
}

/**
 * What one verb over the chosen images reaches, and what it leaves out: a
 * pull reaches the images a registry gave, a removal the images nothing was
 * made from (`inUse`, which also reads the container list, since Docker's own
 * count can miss a stopped container). Docker refuses to remove an image a
 * container needs, and there is no registry to pull one built here from.
 */
export function imageBulkPlan<T extends DockerImage>(
  images: T[],
  action: ImageBulkAction,
  inUse: (image: T) => boolean,
): { apply: T[]; left: T[] } {
  const reaches = (image: T) => (action === "pull" ? pullable(image) : !inUse(image))
  return {
    apply: images.filter(reaches),
    left: images.filter((image) => !reaches(image)),
  }
}

/** A bulk verb's past tense, for the bar's count and the toast. */
export const IMAGE_BULK_DONE: Record<ImageBulkAction, string> = {
  pull: "pulled",
  remove: "removed",
}

/* --------------------------------------------------------------- reclaim -- */

/**
 * The cleanup's categories that this page reclaims, in its order: what the
 * images are, what building them left, and the stopped containers that hold
 * images in use. Unused networks free no disk, and a volume is the data, so
 * neither is offered here (the Docker overview's cleanup has both).
 */
export const RECLAIM_KINDS = ["unused-images", "dangling-images", "build-cache", "containers"]

/**
 * What Reclaim chooses until the reader says otherwise, and the figure its
 * button names: every image nothing uses and the build cache, as the page's
 * one Reclaim always took. Stopped containers are offered, not chosen: what
 * they wrote inside themselves goes with them.
 */
export const RECLAIM_CHOSEN = ["unused-images", "dangling-images", "build-cache"]

/** The page's categories, out of the cleanup preview, in `RECLAIM_KINDS`' order. */
export function reclaimCategories<T extends { key: string }>(categories: T[] | undefined): T[] {
  const byKey = new Map((categories ?? []).map((c) => [c.key, c] as const))
  return RECLAIM_KINDS.flatMap((key) => {
    const category = byKey.get(key)
    return category ? [category] : []
  })
}

/**
 * What the chosen categories give back together, in Docker's own figures,
 * which leave out a layer another image shares: removing both may free more.
 */
export function reclaimTotal(
  categories: { key: string; reclaimable: number; items: number }[],
  chosen: ReadonlySet<string>,
) {
  return categories
    .filter((c) => chosen.has(c.key) && c.items > 0)
    .reduce((sum, c) => sum + Math.max(c.reclaimable, 0), 0)
}

/**
 * What a cleanup removes for the categories chosen. The unused images are
 * pruned with `image prune -a`, which takes the untagged ones too
 * (`RunCleanup` runs it once for both), so choosing them chooses the untagged
 * as well, drawn chosen and counted rather than left to go unsaid.
 */
export function cleanupReach(chosen: ReadonlySet<string>): Set<string> {
  const reach = new Set(chosen)
  if (reach.has("unused-images")) reach.add("dangling-images")
  return reach
}

/** The category another chosen one takes with it, which cannot be left out on its own. */
export function cleanupHeld(key: string, chosen: ReadonlySet<string>) {
  return key === "dangling-images" && chosen.has("unused-images")
}

/**
 * Whether the unused images' prune also takes the images the stopped
 * containers were made from: the containers go first, and those images are
 * unused by the time the images are pruned, beyond any figure the preview gave.
 */
export function cleanupFreesTheirImages(reach: ReadonlySet<string>) {
  return reach.has("containers") && reach.has("unused-images")
}

/**
 * Whether the untagged images' prune, with the unused images' not chosen,
 * also takes an untagged image the stopped containers were made from: the
 * containers go first, and an image only they used is then untagged and
 * unused. Whether there is one the preview cannot say, so it is said where
 * it is asked (a row's `?`, the overview's confirm), not beside the name.
 */
export function cleanupFreesTheirUntagged(reach: ReadonlySet<string>) {
  return reach.has("containers") && reach.has("dangling-images") && !reach.has("unused-images")
}

/**
 * What a category's row says beside its name as the choice stands: the one
 * it goes with (`held`, chosen and not left out alone) or what it takes with
 * it. Said in the row rather than under the list, so a box ticked does not
 * move the boxes around it; `why` is the whole sentence, for the row's `?`.
 */
export type CleanupAside = {
  /** Beside the name; empty when it is only a possibility, said under the `?` alone. */
  words: string
  why: string
  held: boolean
}

export function cleanupAside(key: string, chosen: ReadonlySet<string>): CleanupAside | undefined {
  if (cleanupHeld(key, chosen)) {
    return {
      held: true,
      // Short enough to be read whole beside "Untagged images" in the Reclaim dialog, whose
      // width is the dialog's own at every window; "with the unused images" was cut.
      words: "with the unused",
      why: "Removing the unused images removes these too.",
    }
  }
  if (key === "containers" && cleanupFreesTheirImages(cleanupReach(chosen))) {
    return {
      held: false,
      words: "and their images",
      why: "The containers go first, so the images they were made from go with the unused images.",
    }
  }
  if (key === "containers" && cleanupFreesTheirUntagged(cleanupReach(chosen))) {
    return {
      held: false,
      words: "",
      why: "The containers go first, so any untagged image only they use goes with the untagged images.",
    }
  }
  return undefined
}

/* ------------------------------------------------------------------ pull -- */

export type PullFrame = { id?: string; status: string; progress?: string }

export type PullLayer = {
  id: string
  /** Docker's own word for where the layer is. */
  status: string
  phase: "waiting" | "downloading" | "extracting" | "done" | "cached"
  /** Bytes moved and expected, while Docker says. */
  current?: number
  total?: number
  /**
   * The same two figures as Docker printed them — in its decimal units, so
   * the row reads what the raw output beside it says.
   */
  amounts?: string
}

const UNITS: Record<string, number> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }

/** `41.9MB` as bytes, in Docker's decimal units. */
export function parseSize(text: string): number | undefined {
  const match = /^([\d.]+)\s*([kKMGT]?B)$/.exec(text.trim())
  if (!match) return undefined
  return Number(match[1]) * (UNITS[match[2]] ?? 1)
}

function phaseOf(status: string): PullLayer["phase"] {
  const s = status.toLowerCase()
  if (s.startsWith("already exists")) return "cached"
  if (s.startsWith("pull complete")) return "done"
  if (s.startsWith("extracting")) return "extracting"
  if (s.startsWith("downloading") || s.startsWith("verifying") || s.startsWith("download complete"))
    return "downloading"
  return "waiting"
}

/**
 * The layers a pull is moving, from the frames Docker streams for it.
 *
 * The stream is one line per event and the same layer appears in dozens of
 * them, so the transcript of a large pull is two hundred lines that say where
 * four layers are. Folded by layer id it is four rows, each with the bytes the
 * progress bar Docker draws in text already carries. A frame with no layer id
 * — "Pulling from library/nginx", "Digest: …", "Status: …" — is about the
 * pull as a whole and is the summary line instead.
 */
export function foldPull(frames: PullFrame[]): { layers: PullLayer[]; summary?: string } {
  const layers = new Map<string, PullLayer>()
  let summary: string | undefined
  for (const frame of frames) {
    // A frame whose id is the tag ("Pulling from …" carries it) is not a layer.
    if (!frame.id || !/^[0-9a-f]{12}$/.test(frame.id)) {
      summary = frame.status
      continue
    }
    const previous = layers.get(frame.id)
    const phase = phaseOf(frame.status)
    const amounts = /([\d.]+\s*[kKMGT]?B)\s*\/\s*([\d.]+\s*[kKMGT]?B)/.exec(frame.progress ?? "")
    const next: PullLayer = {
      id: frame.id,
      status: frame.status,
      phase,
      current: amounts ? parseSize(amounts[1]) : undefined,
      total: amounts ? parseSize(amounts[2]) : previous?.total,
      amounts: amounts ? `${amounts[1]} / ${amounts[2]}` : undefined,
    }
    if (phase === "done" || phase === "cached") next.current = next.total
    layers.set(frame.id, next)
  }
  return { layers: [...layers.values()], summary }
}

/** How far through the download a pull is, over the layers whose size is known. */
export function pullShare(layers: PullLayer[]) {
  let moved = 0
  let total = 0
  for (const layer of layers) {
    if (layer.phase === "cached" || !layer.total) continue
    total += layer.total
    // Extracting comes after the bytes are here.
    moved +=
      layer.phase === "downloading"
        ? (layer.current ?? 0)
        : layer.phase === "waiting"
          ? 0
          : layer.total
  }
  return { moved, total }
}

/* ---------------------------------------------------------------- layers -- */

/**
 * A history line as the Dockerfile instruction that wrote it. The classic
 * builder records `/bin/sh -c #(nop) ENV …` for a metadata step and
 * `/bin/sh -c …` for a RUN; BuildKit records the instruction and appends
 * `# buildkit`. Read either way, a layer is a verb and its argument.
 */
export function layerInstruction(createdBy: string): { verb: string; rest: string } {
  let text = createdBy.trim().replace(/\s*# buildkit$/, "")
  if (/^\/bin\/sh -c #\(nop\)\s*/.test(text)) text = text.replace(/^\/bin\/sh -c #\(nop\)\s*/, "")
  else if (/^\/bin\/sh -c /.test(text)) text = `RUN ${text.slice("/bin/sh -c ".length)}`
  text = text.replace(/^RUN \/bin\/sh -c /, "RUN ")
  const match = /^([A-Z]+)\s+([\s\S]*)$/.exec(text)
  return match ? { verb: match[1], rest: match[2] } : { verb: "", rest: text }
}

/* ------------------------------------------------------------- addresses -- */

/**
 * An image's place in an address: the sixty-four hex digits of its id.
 *
 * The id is the one handle every image has and no two share. A tag moves to
 * another image on the next pull, two tags can name one image, and an
 * untagged layer has no name at all. Without its `sha256:` the id needs no
 * escaping in a path, and Docker lets no repository be named with sixty-four
 * hex digits, so a segment of that shape can only be an id.
 */
export function imageKey(id: string) {
  return id.trim().replace(/^sha256:/, "")
}

/** The views of an image's page, in the strip's order; the first needs no saying in an address. */
export const IMAGE_TABS = ["layers", "containers", "history", "configuration"] as const
export type ImageTab = (typeof IMAGE_TABS)[number]

export function imageTab(value: string | null | undefined): ImageTab {
  return (IMAGE_TABS as readonly string[]).includes(value ?? "") ? (value as ImageTab) : "layers"
}

/**
 * An image's page, on the view asked for. Given a reference instead of an id
 * it is that reference as one segment (`ghcr.io%2Facme%2Fapi%3Amain`), which
 * the page resolves and then leaves for the image's own address.
 */
export function imageHref(id: string, tab?: string | null) {
  const path = `/docker/images/${encodeURIComponent(imageKey(id))}`
  const view = imageTab(tab)
  return view === "layers" ? path : `${path}?tab=${view}`
}

/**
 * What a path segment asks Docker for. Sixty-four hex digits are an id, which
 * the engine takes with its `sha256:`; anything else is a reference as it was
 * written. The segment may arrive escaped or not, depending on who read the
 * address, and a reference holds no `%` of its own.
 */
export function imageRequest(segment: string) {
  let text = segment
  try {
    text = decodeURIComponent(segment)
  } catch {
    // A stray `%` is not an escape: the segment is asked for as it stands.
  }
  text = text.trim()
  return /^[0-9a-f]{64}$/.test(text) ? `sha256:${text}` : text
}

/* ----------------------------------------------------------------- steps -- */

export type ImageStep = {
  /** Its place in the build, from 1: the base image's first layer. */
  step: number
  verb: string
  rest: string
  size: number
  created: string
  comment?: string
}

/**
 * An image's history in the order it was built, each line read as the
 * instruction that wrote it. Docker lists the last step first.
 */
export function imageSteps(
  layers: { createdBy: string; comment?: string; size: number; created: string }[],
): ImageStep[] {
  return [...layers].reverse().map((layer, index) => ({
    step: index + 1,
    ...layerInstruction(layer.createdBy || layer.comment || ""),
    size: layer.size,
    created: layer.created,
    comment: layer.comment || undefined,
  }))
}

/** Every name an image answers to, the dangling placeholder left out. */
export function imageNames(image: Pick<DockerImage, "repoTags">) {
  return image.repoTags.filter((tag) => tag && tag !== "<none>:<none>")
}
