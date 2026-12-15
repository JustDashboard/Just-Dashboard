"use client"

import Link from "next/link"
import { useArrivals } from "@/hooks/use-arrivals"
import { Checkbox } from "@/components/ui/checkbox"
import { Skeleton } from "@/components/ui/skeleton"
import { INTERACTIVE, ROW_NAME, SortButton, sortState } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { StatusDot } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { VerbActions, type Verb } from "@/components/verbs"
import { ImageLogo, ReferenceWords, RegistryState } from "@/components/docker/image-marks"
import {
  imageHref,
  imageVersion,
  primaryTag,
  registryName,
  shortId,
  type Freshness,
  type ImageSort,
  type ImageSortKey,
} from "@/components/docker/images"
import { useBreakpoint } from "@/lib/breakpoints"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import type { Container, DockerImage, ImageUpdateStatus } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * The images, as the page itself rather than a framed table on it: the
 * Containers list's shape (`container-list.tsx`), read the same way, for what
 * the containers are made from.
 *
 * The page is a sheet with its own edge, so the list draws none: a heading
 * row that holds to the top of the sheet while it scrolls, and the images
 * under it on hairlines across the page's column. It is read as a table
 * (`role="table"`), every column saying what it is once in its heading and
 * each sorting, laid out as a grid so one template lines every row up and the
 * heading can stick to the page's scroll.
 *
 * From `xl` a row is one line across: the image (the product it is, its
 * reference, its id and the release its publisher stamped), the containers
 * made from it by name over how many run, the registry's answer over where it
 * comes from, its age, its size (with "reclaimable" under it where nothing
 * uses it, the rows Reclaim gives back), and its verbs. Below `xl` the same
 * row is drawn down, its readings two lines of words under its name, its
 * verbs behind its menu, and nothing is chosen.
 */

export type ImageListProps = {
  /** The containers made from each image, by the image's id. */
  users: Map<string, Container[]>
  states: Map<string, Freshness>
  updates: Record<string, ImageUpdateStatus> | undefined
  /** Whether any container was made from an image: Docker's count, or the container list's. */
  inUse: (image: DockerImage) => boolean
  /** The references a pull is moving right now, so their rows can say so. */
  pulling: ReadonlySet<string>
  verbs: (image: DockerImage) => Verb[]
  onOpen: (id: string) => void
  /** The chosen images, by id; undefined where nothing can be chosen. */
  chosen?: Set<string>
  onChoose?: (ids: string[], on: boolean) => void
}

/** One template for the heading and every row, so the columns line up. */
const COLUMNS = {
  chosen:
    "xl:grid-cols-[1.25rem_minmax(0,1fr)_11rem_9rem_6.5rem_5.5rem_6.75rem] 2xl:grid-cols-[1.25rem_minmax(0,1fr)_14rem_10rem_7rem_6rem_6.75rem]",
  plain:
    "xl:grid-cols-[minmax(0,1fr)_11rem_9rem_6.5rem_5.5rem_6.75rem] 2xl:grid-cols-[minmax(0,1fr)_14rem_10rem_7rem_6rem_6.75rem]",
}

/** 57px, a Containers row's: the name's 24px line, the 16px one under it, the padding and the hairline. */
const ROW = "grid min-h-14.25 items-center gap-x-3 border-b border-hairline py-2"

/** The step a row's wash reaches past its words on both sides, as on the Containers list. */
const BLEED = "-mx-3 rounded-md px-3"
const RUN_BLEED = "-mx-3 border-t border-hairline"
const RUN_ROW = "rounded-md border-b border-hairline px-3"

/** How many containers a wide row names before it counts the rest. */
const NAMED = 2

export function ImageList({
  rows,
  sort,
  onSort,
  loading,
  ...rest
}: ImageListProps & {
  rows: DockerImage[]
  sort: ImageSort
  onSort: (key: ImageSortKey) => void
  /** Nothing has been read yet: the rows wait at their own size. */
  loading?: boolean
}) {
  const arrived = useArrivals(rows.map((image) => image.id))
  const wide = useBreakpoint("xl")
  if (!wide) {
    return (
      <div data-slot="image-list" aria-busy={loading || undefined} className="min-w-0">
        {loading ? (
          <NarrowGhosts />
        ) : (
          <ul aria-label="Images" className={RUN_BLEED}>
            {rows.map((image) => (
              <NarrowRow key={image.id} image={image} arrived={arrived.has(image.id)} {...rest} />
            ))}
          </ul>
        )}
      </div>
    )
  }

  const choosing = rest.chosen !== undefined
  const columns = choosing ? COLUMNS.chosen : COLUMNS.plain
  return (
    <div
      role="table"
      aria-label="Images"
      aria-busy={loading || undefined}
      data-slot="image-list"
      className="min-w-0"
    >
      <Heading
        columns={columns}
        rows={rows}
        sort={sort}
        onSort={onSort}
        chosen={rest.chosen}
        onChoose={rest.onChoose}
      />
      {loading ? (
        <WideGhosts columns={columns} choosing={choosing} />
      ) : (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: each row's name is the link a keyboard opens it by
        <div role="rowgroup" onClick={(event) => pressRow(event, rest.onOpen)}>
          {rows.map((image) => (
            <WideRow
              key={image.id}
              image={image}
              columns={columns}
              arrived={arrived.has(image.id)}
              {...rest}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The column names, held to the top of the sheet as the rows scroll under
 * them. The first cell chooses every image shown.
 */
function Heading({
  columns,
  rows,
  sort,
  onSort,
  chosen,
  onChoose,
}: {
  columns: string
  rows: DockerImage[]
  sort: ImageSort
  onSort: (key: ImageSortKey) => void
  chosen?: Set<string>
  onChoose?: (ids: string[], on: boolean) => void
}) {
  const by = (column: ImageSortKey) => ({
    active: sort.key === column,
    descending: sort.dir === "desc",
    onSort: () => onSort(column),
  })
  const ids = rows.map((image) => image.id)
  const picked = chosen ? ids.filter((id) => chosen.has(id)).length : 0
  return (
    <div role="rowgroup" className="sticky top-0 z-raised -mx-3 bg-background">
      <div
        role="row"
        className={cn(
          "grid h-9 items-center gap-x-3 border-b border-hairline px-3 text-hint font-medium text-muted-foreground",
          columns,
        )}
      >
        {chosen && (
          <div role="columnheader" className="flex items-center">
            <Checkbox
              aria-label="Choose every image shown"
              disabled={ids.length === 0}
              checked={picked === 0 ? false : picked === ids.length ? true : "indeterminate"}
              onCheckedChange={() => onChoose?.(ids, picked < ids.length)}
            />
          </div>
        )}
        <SortHeading label="Image" {...by("name")} />
        <SortHeading label="Containers" {...by("containers")} />
        <SortHeading label="Registry" {...by("registry")} />
        <SortHeading label="Created" {...by("created")} />
        <SortHeading label="Size" {...by("size")} right />
        <div role="columnheader">
          <span className="sr-only">Actions</span>
        </div>
      </div>
    </div>
  )
}

function SortHeading({
  right,
  ...sort
}: {
  label: string
  active: boolean
  descending: boolean
  onSort: () => void
  right?: boolean
}) {
  return (
    <div
      role="columnheader"
      aria-sort={sortState(sort.active, sort.descending)}
      className={cn("min-w-0", right && "text-right")}
    >
      <SortButton {...sort} align={right ? "right" : "left"} />
    </div>
  )
}

/**
 * A press on a row's surface opens it, caught once on the rows' group. A
 * press on a control in the row, one that ends a text selection, or one in a
 * menu or a dialog the row opened, is left alone.
 */
function pressRow(event: React.MouseEvent<HTMLElement>, onOpen: (id: string) => void) {
  const target = event.target as HTMLElement
  if (!event.currentTarget.contains(target)) return
  if (target.closest(INTERACTIVE)) return
  if (window.getSelection()?.toString()) return
  const row = target.closest<HTMLElement>("[data-workspace-item]")
  const item = row?.dataset.workspaceItem
  if (item) onOpen(item)
}

type RowProps = ImageListProps & { image: DockerImage; arrived: boolean }

function WideRow({ image, columns, arrived, ...rest }: RowProps & { columns: string }) {
  const tag = primaryTag(image)
  const chosen = rest.chosen?.has(image.id) ?? false
  const state = rest.states.get(image.id) ?? "unknown"
  const users = rest.users.get(image.id) ?? []
  const used = rest.inUse(image)
  return (
    <div
      role="row"
      data-workspace-item={image.id}
      data-workspace-name={tag ?? shortId(image.id)}
      data-chosen={chosen || undefined}
      className={cn(
        ROW,
        BLEED,
        columns,
        "group cursor-pointer transition-colors [&_:is(a,button)]:scroll-mt-10",
        chosen ? "bg-accent" : "hover:bg-row-hover has-aria-expanded:bg-row-hover",
        arrived && "animate-rise",
      )}
    >
      {rest.chosen && (
        <div role="cell" className="-my-2 flex self-stretch">
          <label className="-mr-1.5 -ml-3 flex flex-1 cursor-pointer items-center pr-1.5 pl-3">
            <Checkbox
              aria-label={`Choose ${tag ?? `untagged ${shortId(image.id)}`}`}
              checked={chosen}
              onCheckedChange={(on) => rest.onChoose?.([image.id], on === true)}
            />
          </label>
        </div>
      )}
      <div role="cell" className="min-w-0">
        <Identity image={image} />
      </div>
      <div role="cell" className="min-w-0" data-image-containers>
        <Users image={image} users={users} />
      </div>
      <div role="cell" className="min-w-0" data-image-registry>
        <Registry
          image={image}
          state={state}
          update={tag ? rest.updates?.[tag] : undefined}
          pulling={tag !== undefined && rest.pulling.has(tag)}
        />
      </div>
      <div
        role="cell"
        className="min-w-0 truncate text-hint text-muted-foreground"
        title={timestamp(image.created)}
      >
        {relativeTime(image.created)}
      </div>
      <div role="cell" className="min-w-0" data-image-size>
        <Size image={image} used={used} />
      </div>
      <div role="cell" className="flex justify-end">
        <VerbActions
          dim
          className="justify-end"
          verbs={rest.verbs(image)}
          menuLabel={`More actions for ${tag ?? shortId(image.id)}`}
        />
      </div>
    </div>
  )
}

/** A row drawn down rather than across, below `xl`: still a row, its readings two lines of words. */
function NarrowRow({ image, arrived, ...rest }: RowProps) {
  const tag = primaryTag(image)
  const state = rest.states.get(image.id) ?? "unknown"
  const users = rest.users.get(image.id) ?? []
  const used = rest.inUse(image)
  const pulling = tag !== undefined && rest.pulling.has(tag)
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: the row's name is the link a keyboard opens it by
    <li
      data-workspace-item={image.id}
      data-workspace-name={tag ?? shortId(image.id)}
      className={cn(
        // The menu stands beside the name only: the readings take the row's
        // whole width under them, and its verbs are words in the menu.
        "group grid min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-start gap-x-3 py-3 transition-colors hover:bg-row-hover has-aria-expanded:bg-row-hover",
        RUN_ROW,
        arrived && "animate-rise",
      )}
      onClick={(event) => pressRow(event, rest.onOpen)}
    >
      <div className="col-span-2 min-w-0">
        <Identity image={image} />
      </div>
      <VerbActions
        className="shrink-0"
        verbs={rest.verbs(image).map((verb) => ({ ...verb, inline: false }))}
        menuLabel={`More actions for ${tag ?? shortId(image.id)}`}
      />
      <div className="col-span-2 col-start-2 mt-1.5 min-w-0 space-y-1 text-hint">
        {/* Who runs it and what its registry says, on a line that is always
            there, so an image nobody uses is as tall as one in use. */}
        <p className="flex h-5 min-w-0 items-center gap-2 overflow-hidden">
          {users.length > 0 ? (
            <span
              className="numeric inline-flex min-w-0 items-center gap-1.5 truncate"
              title={users.map((c) => c.name).join(", ")}
            >
              <StatusDot state={users.some((c) => c.state === "running") ? "running" : "exited"} />
              <span className="truncate">{usersWords(users, image)}</span>
            </span>
          ) : (
            <span className="shrink-0 text-muted-foreground">
              {image.containers > 0 ? plural(image.containers, "container") : "not in use"}
            </span>
          )}
          {state !== "unused" && state !== "untagged" && (
            <>
              <span aria-hidden className="text-faint">
                ·
              </span>
              <RegistryState state={state} pulling={pulling} className="min-w-0" />
            </>
          )}
        </p>
        <p className="numeric flex h-4 min-w-0 items-center gap-x-3 overflow-hidden text-muted-foreground [&>span]:whitespace-nowrap">
          <span className="text-foreground">{bytes(image.size)}</span>
          {!used && <span>reclaimable</span>}
          <span title={timestamp(image.created)}>{relativeTime(image.created)}</span>
        </p>
      </div>
    </li>
  )
}

/**
 * The image as the product it is, its reference (the registry and the tag a
 * step back from the repository, because a column of paths that all begin
 * `ghcr.io/` is read by the part that differs), and under it the id `docker`
 * prints, the release its publisher stamped and how many other names it has.
 * The name is the way to the image's page: a link, so it opens in a tab of its
 * own as any other place does, and not fetched ahead.
 */
function Identity({ image }: { image: DockerImage }) {
  const tag = primaryTag(image)
  const version = imageVersion(image)
  const others = image.repoTags.filter((t) => t !== tag && t !== "<none>:<none>").length
  // The name's line is 24px, and the link takes all of it (`leading-6`): a
  // finger pressing the name presses a box, not a 20px line of text, and
  // `truncate` clips anything drawn past it.
  const link =
    "max-w-full min-w-0 truncate rounded-sm text-left text-body leading-6 font-medium focus-ring hover:underline"
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <ImageLogo image={image} />
      <div className="min-w-0 flex-1">
        <div className="flex h-6 min-w-0 items-center gap-2">
          {tag ? (
            <Link
              {...ROW_NAME}
              href={imageHref(image.id)}
              prefetch={false}
              title={image.repoTags.join(", ")}
              className={cn(link, "font-mono")}
            >
              <ReferenceWords reference={tag} />
            </Link>
          ) : (
            <>
              <Link
                {...ROW_NAME}
                href={imageHref(image.id)}
                prefetch={false}
                aria-label={`untagged ${shortId(image.id)}`}
                className={cn(link, "font-normal text-muted-foreground italic")}
              >
                untagged
              </Link>
              <Tag className="shrink-0">dangling</Tag>
            </>
          )}
        </div>
        <p className="flex h-4 min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
          <span className="shrink-0 font-mono">{shortId(image.id)}</span>
          {version && !tag?.endsWith(`:${version}`) && (
            <>
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate font-mono">v{version.replace(/^v/, "")}</span>
            </>
          )}
          {others > 0 && (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0" title={image.repoTags.slice(1).join(", ")}>
                +{plural(others, "tag")}
              </span>
            </>
          )}
        </p>
      </div>
    </div>
  )
}

/** How many of the containers made from an image run, in words: "2 running", "1 running, 1 stopped". */
function usersWords(users: Container[], image: DockerImage) {
  if (users.length === 0) {
    return image.containers > 0 ? plural(image.containers, "container") : "not in use"
  }
  const running = users.filter((c) => c.state === "running").length
  const other = users.length - running
  if (running === 0) return `${plural(other, "container")}, stopped`
  return other === 0 ? `${running} running` : `${running} running, ${other} stopped`
}

/**
 * Who runs the image, each by name with its state's dot, opening its page,
 * and under them how many of them run. A count alone said an image was in use
 * and not by what, which is the next question before removing or pulling.
 */
function Users({ image, users }: { image: DockerImage; users: Container[] }) {
  if (users.length === 0) {
    return (
      <div className="min-w-0">
        <p className="flex h-5 items-center text-muted-foreground">
          {image.containers > 0 ? plural(image.containers, "container") : "Not in use"}
        </p>
        <p className="h-4 text-hint leading-4"> </p>
      </div>
    )
  }
  const shown = users.slice(0, NAMED)
  return (
    <div className="min-w-0">
      <p className="flex h-5 min-w-0 items-center gap-x-3 overflow-hidden">
        {shown.map((c) => (
          <Link
            key={c.id}
            href={`/docker/containers/${c.id}`}
            title={`${c.name} — ${c.status}`}
            className="inline-flex min-w-0 shrink items-center gap-1.5 rounded-sm focus-ring hover:underline"
          >
            <StatusDot state={c.state} />
            <span className="truncate">{c.name}</span>
          </Link>
        ))}
        {users.length > NAMED && (
          <span
            className="numeric shrink-0 text-muted-foreground"
            title={users
              .slice(NAMED)
              .map((c) => c.name)
              .join(", ")}
          >
            +{users.length - NAMED}
          </span>
        )}
      </p>
      <p className="numeric truncate text-hint leading-4 text-muted-foreground">
        {usersWords(users, image)}
      </p>
    </div>
  )
}

/**
 * The registry's answer for the image, and under it where the image comes
 * from: the registry's name, or that it was built here. The reason an answer
 * is missing is one hover away: "built here" and "not checked" both mean no
 * answer, and the difference between them is the point. An image nothing runs
 * was "not asked", as the image's own picture says: the registries are asked
 * only about the tags in use, which is a different thing from one that would
 * not answer.
 */
function Registry({
  image,
  state,
  update,
  pulling,
}: {
  image: DockerImage
  state: Freshness
  update?: ImageUpdateStatus
  pulling: boolean
}) {
  const tag = primaryTag(image)
  const where = !tag ? " " : image.repoDigests.length > 0 ? registryName(tag) : "no registry"
  const answer =
    state === "untagged" ? (
      <span className="text-xs text-muted-foreground">—</span>
    ) : state === "unused" ? (
      <span className="text-xs font-medium text-muted-foreground">not asked</span>
    ) : (
      <RegistryState state={state} pulling={pulling} />
    )
  return (
    <div className="min-w-0">
      <div className="flex h-5 min-w-0 items-center">
        {update?.reason && !pulling ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex min-w-0 cursor-help">{answer}</span>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">{update.reason}</TooltipContent>
          </Tooltip>
        ) : (
          answer
        )}
      </div>
      <p className="truncate text-hint leading-4 text-muted-foreground" title={where}>
        {where}
      </p>
    </div>
  )
}

/**
 * Its size, a figure at the column's edge: a bar under each made the column
 * a chart of rows, and the order already says which is largest. Under it,
 * where nothing was made from the image, that the space can be given back.
 */
function Size({ image, used }: { image: DockerImage; used: boolean }) {
  return (
    <div className="flex flex-col items-end">
      <span
        className={cn(
          "numeric h-5 font-mono text-body leading-5",
          image.dangling && "text-muted-foreground",
        )}
      >
        {bytes(image.size)}
      </span>
      <span className="text-hint leading-4 text-muted-foreground">
        {used ? " " : "reclaimable"}
      </span>
    </div>
  )
}

/** Rows that have not arrived, at a row's own height, so nothing moves when they land. */
function WideGhosts({ columns, choosing }: { columns: string; choosing: boolean }) {
  return (
    <div role="rowgroup" aria-hidden data-slot="image-ghosts">
      {GHOSTS.map((width, index) => (
        <div key={index} className={cn(ROW, BLEED, columns)}>
          {choosing && <span />}
          <span className="flex min-w-0 items-center gap-3">
            <Skeleton className="size-8 shrink-0 rounded-lg" />
            <span className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className={cn("h-3 rounded-sm", width)} />
              <Skeleton className="h-2.5 w-24 rounded-sm" />
            </span>
          </span>
          <Skeleton className="h-3 w-24 rounded-sm" />
          <Skeleton className="h-3 w-20 rounded-sm" />
          <Skeleton className="h-3 w-16 rounded-sm" />
          <Skeleton className="ml-auto h-3 w-12 rounded-sm" />
          <span />
        </div>
      ))}
    </div>
  )
}

/** A narrow row's ghost, line for line, so every row lands where its ghost stood. */
function NarrowGhosts() {
  const line = (height: string, width: string) => (
    <span className={cn("flex items-center", height)}>
      <Skeleton className={cn("h-2.5 rounded-sm", width)} />
    </span>
  )
  return (
    <ul aria-hidden data-slot="image-ghosts" className={RUN_BLEED}>
      {GHOSTS.slice(0, 5).map((width, index) => (
        <li key={index} className={cn("flex gap-3 py-3", RUN_ROW)}>
          <Skeleton className="size-8 shrink-0 rounded-lg" />
          <span className="min-w-0 flex-1">
            {line("h-6", width)}
            {line("h-4", "w-24")}
            <span className="mt-1.5 block space-y-1">
              {line("h-5", "w-36")}
              {line("h-4", "w-28")}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

const GHOSTS = ["w-32", "w-24", "w-40", "w-28", "w-36", "w-24"]
