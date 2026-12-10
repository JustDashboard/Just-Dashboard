"use client"

import { useMemo } from "react"
import { get } from "@/lib/api"
import { bytes, plural } from "@/lib/format"
import type { Container, DockerImage, ImageUpdateStatus } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useSessionState, useViewState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"
import { ImageLogo, ReferenceWords } from "@/components/docker/image-marks"
import {
  FRESHNESS_COLOR,
  FRESHNESS_LABEL,
  REGISTRY_ANSWERS,
  IMAGE_FILTER_KEYS,
  IMAGE_SORT_WORDS,
  imageFreshness,
  imageHref,
  imageSortOf,
  primaryTag,
  shortId,
  visibleImages,
  type Freshness,
  type ImageTab,
  type Use,
} from "@/components/docker/images"
import { Rail, RailFigure, RailLine, RailName, RailRow } from "@/components/rail"
import { StatusDot } from "@/components/status-dot"

const USES = new Set<string>(["running", "unused", "untagged"])

/**
 * The list's images, read for the rail: the search, the chips, the registry
 * menu and the order the list was left on (they are its session's and its
 * view's), at the list's cadence. The reads carry the list's names, so the
 * rail is drawn at once from what the list last read.
 */
export function useImageRail() {
  const [query, setQuery] = useSessionState(IMAGE_FILTER_KEYS.query, "")
  const [rememberedUse, setUse] = useSessionState<string>(IMAGE_FILTER_KEYS.use, "all")
  const use = (USES.has(rememberedUse) ? rememberedUse : "all") as Use
  const [rememberedState, setState] = useSessionState<string>(IMAGE_FILTER_KEYS.state, "")
  const state = (REGISTRY_ANSWERS.includes(rememberedState as Freshness) ? rememberedState : "") as
    Freshness | ""
  const [storedSort] = useViewState(IMAGE_FILTER_KEYS.sort, "size")
  const sort = useMemo(() => imageSortOf(storedSort), [storedSort])
  const images = usePoll(
    (signal) => get<DockerImage[]>("/docker/images/", undefined, signal),
    30_000,
    [],
    { key: "/docker/images/" },
  )
  // One registry request per tag in use, kept half an hour on the server.
  const updates = usePoll(
    (signal) => get<Record<string, ImageUpdateStatus>>("/docker/images/updates", undefined, signal),
    15 * 60_000,
    [],
    { key: "/docker/images/updates" },
  )
  const containers = usePoll(
    (signal) => get<Container[]>("/docker/containers/", undefined, signal),
    30_000,
    [],
    { key: "/docker/containers/" },
  )
  const list = useMemo(() => images.data ?? [], [images.data])
  const states = useMemo(
    () => new Map(list.map((image) => [image.id, imageFreshness(image, updates.data)] as const)),
    [list, updates.data],
  )
  const rows = useMemo(
    () => visibleImages(list, { query, use, state, sort, states }),
    [list, query, use, state, sort, states],
  )
  // Whether any container made from an image runs, for the dot on its tile.
  const running = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const c of containers.data ?? []) {
      map.set(c.imageId, (map.get(c.imageId) ?? false) || c.state === "running")
    }
    return map
  }, [containers.data])
  const filtered = use !== "all" || state !== ""
  const caption = images.data
    ? `${rows.length < list.length ? `${rows.length} of ${plural(list.length, "image")}` : plural(list.length, "image")} · ${IMAGE_SORT_WORDS[sort.key][sort.dir]}`
    : images.error
      ? undefined
      : "Reading the images…"
  const refreshImages = images.refresh
  const refreshUpdates = updates.refresh
  const refreshContainers = containers.refresh
  return {
    rows,
    /** Every image, whatever the filters leave out of the rows. */
    images: list,
    states,
    running,
    updates: updates.data,
    loading: images.loading && !images.data,
    /** The list could not be read: the column says so in place of its rows. */
    error: images.data ? undefined : images.error,
    refreshImages,
    query,
    setQuery,
    filtered,
    clearFilters: () => {
      setUse("all")
      setState("")
    },
    caption,
    refresh: () => {
      refreshImages()
      refreshUpdates()
      refreshContainers()
    },
  }
}

export type ImageRailState = ReturnType<typeof useImageRail>

/**
 * The list, folded into a column beside the image it opened: the same order,
 * the same filters and the same search, so the next image to look at is one
 * press away rather than a trip back to the list. Each row is the image as
 * the product it is, its registry's answer and its size; the one on screen is
 * filled, and the view on screen goes with the reader to the next.
 */
export function ImageRail({
  rail,
  current,
  currentRow,
  tab,
  className,
}: {
  rail: ImageRailState
  /** The id of the image on screen. */
  current?: string
  /** The image on screen, drawn first when the filters leave it out of the list. */
  currentRow?: Pick<DockerImage, "id" | "repoTags" | "size">
  tab: ImageTab
  className?: string
}) {
  return (
    <Rail<Pick<DockerImage, "id" | "repoTags" | "size">>
      slot="image-rail"
      label="Images"
      search={{ placeholder: "Name, version or id", query: rail.query, onQuery: rail.setQuery }}
      rows={rail.rows}
      keyOf={(image) => image.id}
      current={(image) => image.id === current}
      pinned={currentRow}
      row={(image, on) => (
        <ImageRow
          image={image}
          current={on}
          tab={tab}
          state={rail.states.get(image.id)}
          running={rail.running.get(image.id)}
        />
      )}
      loading={rail.loading}
      loadingRows={8}
      error={rail.error}
      onRetry={rail.refreshImages}
      empty="No image matches."
      filtered={rail.filtered}
      onClearFilters={rail.clearFilters}
      caption={rail.caption}
      className={className}
    />
  )
}

function ImageRow({
  image,
  current,
  tab,
  state,
  running,
}: {
  image: Pick<DockerImage, "id" | "repoTags" | "size">
  current: boolean
  tab: ImageTab
  state?: Freshness
  /** A container made from it runs (true), or all of them have stopped (false). */
  running?: boolean
}) {
  const tag = primaryTag(image)
  const coloured = state === "outdated" || state === "pinned" || state === "local"
  return (
    <RailRow
      item={image.id}
      name={tag ?? shortId(image.id)}
      label={tag ?? `untagged ${shortId(image.id)}`}
      current={current}
      href={imageHref(image.id, tab)}
      mark={<ImageLogo image={image} className="size-7 rounded-md [&_img]:size-4" />}
      dot={
        running === undefined ? null : (
          <StatusDot state={running ? "running" : "exited"} className="size-1.5" />
        )
      }
      end={<RailFigure>{bytes(image.size)}</RailFigure>}
    >
      <RailName
        current={current}
        mono={Boolean(tag)}
        className={cn(!tag && "font-normal text-muted-foreground italic")}
      >
        {tag ? <ReferenceWords reference={tag} /> : "untagged"}
      </RailName>
      <RailLine style={state && coloured ? { color: FRESHNESS_COLOR[state] } : undefined}>
        {!tag ? shortId(image.id) : state ? FRESHNESS_LABEL[state].toLowerCase() : " "}
      </RailLine>
    </RailRow>
  )
}
