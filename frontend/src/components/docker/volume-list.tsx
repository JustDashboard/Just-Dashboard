"use client"

import Link from "next/link"
import { CheckCircle, Database } from "@/components/icons"
import { useArrivals } from "@/hooks/use-arrivals"
import { ProductLogo } from "@/components/product-logo"
import { StatusDot } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { VerbActions, type Verb } from "@/components/verbs"
import { Checkbox } from "@/components/ui/checkbox"
import { Skeleton } from "@/components/ui/skeleton"
import { INTERACTIVE, ROW_NAME, SortButton, sortState } from "@/components/ui/table"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { useBreakpoint } from "@/lib/breakpoints"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import type { VolumeDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import {
  holderHue,
  holderOf,
  isAnonymous,
  mountLines,
  sizeReading,
  splitName,
  volumeHref,
  volumeProduct,
  volumeState,
  volumeTint,
  type Backup,
  type SortKey,
  type VolumeSort,
} from "@/components/docker/volumes"

/**
 * The volumes, as the page itself rather than a framed table on it: the
 * Containers list's shape (`container-list.tsx`) and the Stacks list's, read
 * the same way, for storage.
 *
 * The page is a sheet with its own edge, so the list draws none: a heading row
 * that holds to the top of the sheet while it scrolls, and the volumes under
 * it on hairlines across the page's column. It is read as a table
 * (`role="table"`), every column saying what it is once in its heading and the
 * sortable ones sorting, laid out as a grid so one template lines every row up.
 *
 * From `xl` a row is one line across: the volume (the product whose data it
 * keeps, or the Database glyph in its holder's lane hue; its name; and who
 * holds it, in that hue, a press narrowing to them), the containers that mount
 * it by name, state and path, where it stands in its colour over whether a
 * backup covers it, from `2xl` when it was made, its size, and its verbs.
 * Below `xl` the same row keeps its name over where it stands and its backup,
 * its size and its menu, and nothing is chosen.
 */

export type VolumeListProps = {
  productOf: Map<string, string>
  backups: Map<string, Backup>
  /** The volume a removal is in flight for, so its row can say so. */
  removing?: ReadonlySet<string>
  verbs: (volume: VolumeDetail) => Verb[]
  onOpen: (name: string) => void
  onHolder: (key: string) => void
  /** The chosen volumes, by name; undefined where nothing can be chosen. */
  chosen?: Set<string>
  onChoose?: (names: string[], on: boolean) => void
}

/** One template for the heading and every row, so the columns line up. */
const COLUMNS = {
  chosen:
    "xl:grid-cols-[1.25rem_minmax(0,1.15fr)_minmax(0,1fr)_10.5rem_6rem_4.5rem] 2xl:grid-cols-[1.25rem_minmax(0,1.15fr)_minmax(0,1fr)_11rem_7rem_6.5rem_4.5rem]",
  plain:
    "xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_10.5rem_6rem_4.5rem] 2xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_11rem_7rem_6.5rem_4.5rem]",
}

/**
 * 57px, a Containers row's and a Stacks row's: the name's 24px line, the 16px
 * one under it, the padding and the hairline. Two containers stand in the same
 * room, and a ghost, which has no text to make it that tall, stands at it too.
 */
const ROW = "grid min-h-14.25 items-center gap-x-3 border-b border-hairline py-2"

/** The step a row's wash and fill reach past its words on both sides, as on the Containers list. */
const BLEED = "-mx-3 rounded-md px-3"
const RUN_BLEED = "-mx-3 border-t border-hairline"
const RUN_ROW = "rounded-md border-b border-hairline px-3"

export function VolumeList({
  rows,
  sort,
  onSort,
  loading,
  ...rest
}: VolumeListProps & {
  rows: VolumeDetail[]
  sort: VolumeSort
  onSort: (key: SortKey) => void
  /** Nothing has been read yet: the rows wait at their own size. */
  loading?: boolean
}) {
  const arrived = useArrivals(rows.map((row) => row.name))
  const wide = useBreakpoint("xl")
  if (!wide) {
    return (
      <div data-slot="volume-list" aria-busy={loading || undefined} className="min-w-0">
        {loading ? (
          <NarrowGhosts />
        ) : (
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: each row's name is the link a keyboard opens it by
          <ul
            aria-label="Volumes"
            className={RUN_BLEED}
            onClick={(event) => pressRow(event, rest.onOpen)}
          >
            {rows.map((volume) => (
              <NarrowRow
                key={volume.name}
                volume={volume}
                arrived={arrived.has(volume.name)}
                {...rest}
              />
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
      aria-label="Volumes"
      aria-busy={loading || undefined}
      data-slot="volume-list"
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
          {rows.map((volume) => (
            <WideRow
              key={volume.name}
              volume={volume}
              columns={columns}
              arrived={arrived.has(volume.name)}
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
 * them. The first cell chooses every volume shown.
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
  rows: VolumeDetail[]
  sort: VolumeSort
  onSort: (key: SortKey) => void
  chosen?: Set<string>
  onChoose?: (names: string[], on: boolean) => void
}) {
  const by = (column: SortKey) => ({
    active: sort.key === column,
    descending: sort.desc,
    onSort: () => onSort(column),
  })
  const names = rows.map((row) => row.name)
  const picked = chosen ? names.filter((name) => chosen.has(name)).length : 0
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
              aria-label="Choose every volume shown"
              disabled={names.length === 0}
              checked={picked === 0 ? false : picked === names.length ? true : "indeterminate"}
              onCheckedChange={() => onChoose?.(names, picked < names.length)}
            />
          </div>
        )}
        <SortHeading label="Volume" {...by("name")} />
        <SortHeading label="Mounted by" {...by("mounted")} />
        <SortHeading label="State" {...by("standing")} />
        <div
          role="columnheader"
          aria-sort={sortState(sort.key === "created", sort.desc)}
          className="hidden min-w-0 2xl:block"
        >
          <SortButton label="Created" {...by("created")} />
        </div>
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
 * A press on a row's surface opens it, caught once on the rows' group. A press
 * on a control in the row, one that ends a text selection, or one in a menu or
 * a confirmation the row opened, is left alone.
 */
function pressRow(event: React.MouseEvent<HTMLElement>, onOpen: (name: string) => void) {
  const target = event.target as HTMLElement
  if (!event.currentTarget.contains(target)) return
  if (target.closest(INTERACTIVE)) return
  if (window.getSelection()?.toString()) return
  const row = target.closest<HTMLElement>("[data-workspace-item]")
  const item = row?.dataset.workspaceItem
  if (item) onOpen(item)
}

type RowProps = VolumeListProps & { volume: VolumeDetail; arrived: boolean }

function WideRow({ volume, columns, arrived, ...rest }: RowProps & { columns: string }) {
  const chosen = rest.chosen?.has(volume.name) ?? false
  const backup = rest.backups.get(volume.name)
  const removing = rest.removing?.has(volume.name) ?? false
  return (
    <div
      role="row"
      data-workspace-item={volume.name}
      data-workspace-name={volume.name}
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
              aria-label={`Choose ${volume.name}`}
              checked={chosen}
              onCheckedChange={(on) => rest.onChoose?.([volume.name], on === true)}
            />
          </label>
        </div>
      )}
      <div role="cell" className="min-w-0">
        <Identity volume={volume} productOf={rest.productOf} onHolder={rest.onHolder} wide />
      </div>
      <div role="cell" className="min-w-0" data-volume-mounts>
        <MountedBy volume={volume} />
      </div>
      <div role="cell" className="min-w-0" data-volume-state>
        <State volume={volume} backup={backup} removing={removing} />
      </div>
      <div
        role="cell"
        className="hidden min-w-0 text-hint text-muted-foreground 2xl:block"
        title={volume.createdAt ? timestamp(volume.createdAt) : undefined}
      >
        {volume.createdAt ? relativeTime(volume.createdAt) : "—"}
      </div>
      <div role="cell" className="min-w-0 text-right" data-volume-size>
        <Size volume={volume} />
      </div>
      <div role="cell" className="flex justify-end">
        <VerbActions
          dim
          className="justify-end"
          verbs={rest.verbs(volume)}
          menuLabel={`More actions for ${volume.name}`}
        />
      </div>
    </div>
  )
}

/**
 * A row below `xl`: the name over where it stands and whether a backup covers
 * it, the size at its end and the menu. Two lines whatever it holds, the
 * Containers row's height, so the row under it is where it was.
 */
function NarrowRow({ volume, arrived, ...rest }: RowProps) {
  const backup = rest.backups.get(volume.name)
  const removing = rest.removing?.has(volume.name) ?? false
  const state = volumeState(volume)
  return (
    <li
      data-workspace-item={volume.name}
      data-workspace-name={volume.name}
      className={cn(
        "group flex min-h-14.25 min-w-0 items-center gap-3 py-2 transition-colors hover:bg-row-hover has-aria-expanded:bg-row-hover",
        RUN_ROW,
        arrived && "animate-rise",
      )}
    >
      <Mark volume={volume} productOf={rest.productOf} />
      <div className="min-w-0 flex-1">
        <Name volume={volume} />
        <p
          data-slot="volume-facts"
          className="flex h-4 min-w-0 items-center gap-1 overflow-hidden text-hint whitespace-nowrap text-muted-foreground"
        >
          {removing ? (
            <TextShimmer>Removing…</TextShimmer>
          ) : (
            <>
              <StateWord state={state} short />
              {backup && (
                <>
                  <span aria-hidden className="text-faint">
                    ·
                  </span>
                  <BackupWord backup={backup} short />
                </>
              )}
            </>
          )}
        </p>
      </div>
      <span className="numeric shrink-0 text-right">
        <Size volume={volume} />
      </span>
      <VerbActions
        className="shrink-0"
        verbs={rest.verbs(volume).map((verb) => ({ ...verb, inline: false }))}
        menuLabel={`More actions for ${volume.name}`}
      />
    </li>
  )
}

/**
 * The volume as what it keeps: the product whose data it is, or the Database
 * glyph washed in its holder's lane hue, so a stack's volumes read as one
 * family down the list; a hash nobody named keeps the plain tile.
 */
function Mark({ volume, productOf }: { volume: VolumeDetail; productOf: Map<string, string> }) {
  const product = volumeProduct(volume, productOf)
  const tint = volumeTint(volume)
  if (product || !tint) return <ProductLogo id={product} fallback={Database} size="sm" />
  return (
    <span
      aria-hidden
      data-slot="volume-tint"
      className="flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4"
      style={{ color: tint, background: `color-mix(in oklab, ${tint} 14%, transparent)` }}
    >
      <Database />
    </span>
  )
}

/**
 * Its name, a Compose project's prefix a step back, because down a column of
 * `shop_*` it is the part after the underscore that differs; a hash nobody
 * chose is its first twelve characters.
 */
function Name({ volume }: { volume: VolumeDetail }) {
  const { prefix, rest } = splitName(volume)
  const anonymous = isAnonymous(volume)
  return (
    <div className="flex h-6 min-w-0 items-center">
      <Link
        href={volumeHref(volume.name)}
        {...ROW_NAME}
        title={volume.name}
        // A hash nobody chose is named by its first twelve characters, Docker's
        // short form and what is drawn (its name has to hold what is drawn);
        // the whole hash is in the title.
        aria-label={anonymous ? undefined : volume.name}
        className={cn(
          "max-w-full min-w-0 truncate rounded-sm font-mono text-body font-medium focus-ring hover:underline",
          anonymous && "text-muted-foreground",
        )}
      >
        {anonymous ? (
          <>
            {volume.name.slice(0, 12)}
            <span aria-hidden className="text-faint">
              …
            </span>
          </>
        ) : (
          <>
            {prefix && <span className="text-muted-foreground">{prefix}</span>}
            {rest}
          </>
        )}
      </Link>
    </div>
  )
}

/** The mark, the name, and under it who holds it in their hue and how it is kept. */
function Identity({
  volume,
  productOf,
  onHolder,
  wide,
}: {
  volume: VolumeDetail
  productOf: Map<string, string>
  onHolder: (key: string) => void
  wide?: boolean
}) {
  const holder = holderOf(volume)
  const facts: React.ReactNode[] = []
  if (holder.kind !== "none") {
    const hue = holderHue(holder)
    facts.push(
      <button
        key="holder"
        type="button"
        aria-label={`${holder.name}, only the volumes ${holder.name} holds`}
        title={`Only the volumes ${holder.name} holds`}
        onClick={() => onHolder(holder.key)}
        className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm font-medium focus-ring hover:underline"
        style={{ color: hue }}
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: hue }} />
        <span className="truncate">{holder.name}</span>
      </button>,
    )
  }
  if (isAnonymous(volume)) facts.push(<span key="anon">anonymous</span>)
  if (volume.driver !== "local") {
    facts.push(
      <span key="driver" className="truncate font-mono">
        {volume.driver}
      </span>,
    )
  } else if (volume.mountType) {
    facts.push(
      <span key="mount" className="truncate font-mono">
        {volume.mountType} mount
      </span>,
    )
  }
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Mark volume={volume} productOf={productOf} />
      <div className="min-w-0 flex-1">
        <Name volume={volume} />
        {/* A line's height even when it says nothing, so every row is one height. */}
        <p
          data-slot="volume-facts"
          className="flex h-4 min-w-0 items-center gap-1.5 overflow-hidden text-hint whitespace-nowrap text-muted-foreground"
        >
          {facts.map((fact, i) => (
            <span key={i} className="inline-flex min-w-0 items-center gap-1.5">
              {i > 0 && (
                <span aria-hidden className="text-faint">
                  ·
                </span>
              )}
              {fact}
            </span>
          ))}
          {wide && facts.length === 0 && volume.createdAt && (
            <span className="2xl:hidden" title={timestamp(volume.createdAt)}>
              made {relativeTime(volume.createdAt)}
            </span>
          )}
        </p>
      </div>
    </div>
  )
}

/**
 * The containers mounting it, each by name with its state's dot and the path it
 * sees the volume at, opening its page: two lines at most, the second counting
 * the rest, so a volume six containers mount is as tall as one a single one does.
 */
function MountedBy({ volume }: { volume: VolumeDetail }) {
  if (volume.usedBy.length === 0) {
    return <span className="text-hint text-faint">nothing</span>
  }
  const { shown, more } = mountLines(volume.usedBy)
  return (
    // Two 20px lines and no gap: the 40px a name and its line take, so a
    // volume two containers mount is as tall as the rest.
    <ul className="min-w-0 text-xs">
      {shown.map((u) => (
        <li key={`${u.id}-${u.destination}`} className="flex h-5 min-w-0 items-center gap-2">
          <Link
            href={`/docker/containers/${u.id}`}
            title={`${u.name} — ${u.state}`}
            className="inline-flex max-w-[55%] min-w-0 shrink-0 items-center gap-1.5 rounded-sm focus-ring hover:underline"
          >
            <StatusDot state={u.state} />
            <span className="truncate">{u.name}</span>
          </Link>
          <span
            className="min-w-0 truncate font-mono text-hint text-muted-foreground"
            title={u.destination}
          >
            {u.destination}
          </span>
          {u.readOnly && <Tag className="shrink-0">ro</Tag>}
        </li>
      ))}
      {more > 0 && (
        <li className="numeric flex h-5 items-center text-hint text-muted-foreground">
          <Link
            href={volumeHref(volume.name, "mounts")}
            className="rounded-sm focus-ring hover:text-foreground hover:underline"
          >
            +{plural(more, "more container")}
          </Link>
        </li>
      )}
    </ul>
  )
}

/**
 * Where it stands, as a word in its colour over whether a backup covers it; a
 * volume nothing mounts says why under the word when no backup line is there,
 * since that is what decides whether its data is wanted.
 */
function State({
  volume,
  backup,
  removing,
}: {
  volume: VolumeDetail
  backup?: Backup
  removing: boolean
}) {
  const state = volumeState(volume)
  if (removing) {
    return (
      <div className="flex h-5 items-center text-xs" aria-busy>
        <TextShimmer>Removing…</TextShimmer>
      </div>
    )
  }
  return (
    <div className="min-w-0">
      <div className="flex h-5 items-center">
        <StateWord state={state} />
      </div>
      <p className="flex h-4 min-w-0 items-center text-hint text-muted-foreground">
        {/* What a reclaim would delete says why it is unused, which decides
            whether its data is wanted; a backup of it is beside the point. */}
        {backup && !state.warning ? (
          <BackupWord backup={backup} />
        ) : (
          <span className={cn("truncate", state.warning && "text-warning")} title={state.detail}>
            {state.detail}
          </span>
        )}
      </p>
    </div>
  )
}

function StateWord({ state, short }: { state: ReturnType<typeof volumeState>; short?: boolean }) {
  return (
    <span
      data-volume-standing={state.key}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5",
        !short && "text-xs font-medium",
        state.warning && "text-warning",
      )}
      title={state.title ?? state.detail}
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: state.color }}
      />
      {short ? state.word.toLowerCase() : state.word}
    </span>
  )
}

/** Whether a backup covers it; `short` is the phone's line, which has room for two words. */
function BackupWord({ backup, short }: { backup: Backup; short?: boolean }) {
  const jobs = backup.jobs.map((j) => j.name).join(", ")
  if (backup.state === "protected") {
    const when = backup.lastAt ? `backed up ${relativeTime(backup.lastAt)}` : "backup never ran"
    return (
      <span
        className="inline-flex min-w-0 items-center gap-1 text-success"
        title={short ? `${when} · ${jobs}` : jobs}
      >
        <CheckCircle aria-hidden className="size-3 shrink-0" />
        <span className="truncate">{short ? "backed up" : when}</span>
      </span>
    )
  }
  if (backup.state === "paused") {
    return (
      <span className="truncate text-warning" title={jobs}>
        backup paused
      </span>
    )
  }
  return (
    <span className="truncate text-muted-foreground">{short ? "no backup" : "not backed up"}</span>
  )
}

function Size({ volume }: { volume: VolumeDetail }) {
  const reading = sizeReading(volume)
  if (reading.bytes === undefined) {
    return <span className="text-hint text-muted-foreground">{reading.word}</span>
  }
  return <span className="numeric font-mono text-body">{bytes(reading.bytes)}</span>
}

/** Rows that have not arrived, at a row's own height, so nothing moves when they land. */
function WideGhosts({ columns, choosing }: { columns: string; choosing: boolean }) {
  return (
    <div role="rowgroup" aria-hidden data-slot="volume-ghosts">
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
          <Skeleton className="h-3 w-40 rounded-sm" />
          <Skeleton className="h-3 w-20 rounded-sm" />
          <span className="hidden 2xl:block" />
          <Skeleton className="ml-auto h-3 w-14 rounded-sm" />
          <span />
        </div>
      ))}
    </div>
  )
}

/** A narrow row's ghost, line for line, so every row lands where its ghost stood. */
function NarrowGhosts() {
  return (
    <ul aria-hidden data-slot="volume-ghosts" className={RUN_BLEED}>
      {GHOSTS.slice(0, 5).map((width, index) => (
        <li key={index} className={cn("flex min-h-14.25 items-center gap-3 py-2", RUN_ROW)}>
          <Skeleton className="size-8 shrink-0 rounded-lg" />
          <span className="min-w-0 flex-1">
            <span className="flex h-6 items-center">
              <Skeleton className={cn("h-2.5 rounded-sm", width)} />
            </span>
            <span className="flex h-4 items-center">
              <Skeleton className="h-2.5 w-32 rounded-sm" />
            </span>
          </span>
          <Skeleton className="h-3 w-12 rounded-sm" />
        </li>
      ))}
    </ul>
  )
}

const GHOSTS = ["w-28", "w-24", "w-32", "w-20", "w-28", "w-24"]
