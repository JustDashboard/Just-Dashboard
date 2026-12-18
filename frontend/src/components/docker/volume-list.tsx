"use client"

import Link from "next/link"
import { CheckCircle, Database } from "@/components/icons"
import { useArrivals } from "@/hooks/use-arrivals"
import { emptyMountpointWhy, KEPT_ELSEWHERE, whyTitle } from "@/components/backups/shared"
import { ProductLogo } from "@/components/product-logo"
import { ProjectMark } from "@/components/project-mark"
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
  STANDING_COLOR,
  deletable,
  holderHue,
  holderOf,
  isAnonymous,
  mountLines,
  prunable,
  sizeReading,
  splitName,
  standing,
  standingWords,
  volumeHref,
  volumeProduct,
  type Backup,
  type OwnerShare,
  type SortKey,
  type VolumeOwner,
  type VolumeSort,
} from "@/components/docker/volumes"

/**
 * The volumes, as the page itself rather than a framed table on it: the
 * Containers list's shape (`container-list.tsx`), read the same way, for
 * storage.
 *
 * The page is a sheet with its own edge, so the list draws none: a heading
 * row that holds to the top of the sheet while it scrolls, and the volumes
 * under it on hairlines across the page's column. It is read as a table
 * (`role="table"`), every column saying what it is once in its heading and
 * each one sorting, laid out as a grid so one template lines every row up, a
 * group can head its own rows, and the heading can stick to the page's scroll.
 *
 * From `xl` a row is one line across: the volume (the product whose data it
 * holds, its name, and whose it is), the containers that mount it and where,
 * where it stands and whether a backup covers it, from `2xl` when it was
 * made, its size, and its verbs. Below `xl` the same row is drawn down, where
 * it stands and its size a line under its name, and nothing is chosen.
 */

export type VolumeListProps = {
  productOf: Map<string, string>
  backups: Map<string, Backup>
  /** Whose each volume is, which its second line names. */
  ownerOf: (volume: VolumeDetail) => VolumeOwner
  /** Narrows the list to one owner. */
  onHolder: (key: string) => void
  verbs: (volume: VolumeDetail) => Verb[]
  /** The volume a removal is in flight for, so its row can say so. */
  removing?: string
  onOpen: (name: string) => void
  /** Reclaim is pointed at: the rows it would take are marked. */
  hint?: boolean
  /** The chosen volumes, by name; undefined where nothing can be chosen. */
  chosen?: Set<string>
  onChoose?: (names: string[], on: boolean) => void
}

export type VolumeGroup = { share: OwnerShare; rows: VolumeDetail[] }

/** One template for the heading and every row, so the columns line up. */
const COLUMNS = {
  chosen:
    "xl:grid-cols-[1.25rem_minmax(0,1.15fr)_minmax(0,1fr)_10rem_6rem_4.5rem] 2xl:grid-cols-[1.25rem_minmax(0,1.15fr)_minmax(0,1fr)_10.5rem_7rem_6.5rem_4.5rem]",
  plain:
    "xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_10rem_6rem_4.5rem] 2xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_10.5rem_7rem_6.5rem_4.5rem]",
}

/** 57px, a Containers row's: the name's 24px line, the 16px one under it, the padding and the hairline. */
const ROW = "grid min-h-14.25 items-center gap-x-3 border-b border-hairline py-2"

/** The step a row's wash and fill reach past its words on both sides, as on the Containers list. */
const BLEED = "-mx-3 rounded-md px-3"
const RUN_BLEED = "-mx-3 border-t border-hairline"
const RUN_ROW = "rounded-md border-b border-hairline px-3"

/** The mark's box, so every name starts on one edge. */
const MARK = "flex w-8 shrink-0 items-center"

export function VolumeList({
  rows,
  groups,
  sort,
  onSort,
  loading,
  ...rest
}: VolumeListProps & {
  rows: VolumeDetail[]
  /** The same rows cut by owner, when the list is grouped. */
  groups?: VolumeGroup[]
  sort: VolumeSort
  onSort: (key: SortKey) => void
  /** Nothing has been read yet: the rows wait at their own size. */
  loading?: boolean
}) {
  const arrived = useArrivals(rows.map((v) => v.name))
  // One shape, chosen here, rather than a hidden twin of the other (§12).
  const wide = useBreakpoint("xl")
  const widest = useBreakpoint("2xl")
  const sections: { share?: OwnerShare; rows: VolumeDetail[] }[] = groups ?? [{ rows }]
  if (!wide) {
    return (
      <div data-slot="volume-list" aria-busy={loading || undefined} className="min-w-0">
        {loading ? (
          <NarrowGhosts />
        ) : (
          sections.map((section) => (
            // Not named: each group is reached by its head's `h2` instead.
            <section
              key={section.share?.owner.key ?? "all"}
              className={cn(section.share && "mt-4 first:mt-0")}
            >
              {section.share && <GroupHead share={section.share} rows={section.rows} narrow />}
              <ul aria-label={section.share ? undefined : "Volumes"} className={RUN_BLEED}>
                {section.rows.map((volume) => (
                  <NarrowRow
                    key={volume.name}
                    volume={volume}
                    arrived={arrived.has(volume.name)}
                    {...rest}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    )
  }

  const choosing = rest.chosen !== undefined
  const columns = choosing ? COLUMNS.chosen : COLUMNS.plain
  // How many columns a screen reader counts, which a group's one cell spans.
  const span = (choosing ? 1 : 0) + (widest ? 6 : 5)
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
        sections.map((section) => (
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: each row's name is the link a keyboard opens it by
          <div
            role="rowgroup"
            key={section.share?.owner.key ?? "all"}
            aria-label={section.share?.owner.name}
            onClick={(event) => pressRow(event, rest.onOpen)}
          >
            {section.share && (
              <GroupHead
                share={section.share}
                rows={section.rows}
                span={span}
                chosen={rest.chosen}
                onChoose={rest.onChoose}
              />
            )}
            {section.rows.map((volume) => (
              <WideRow
                key={volume.name}
                volume={volume}
                columns={columns}
                widest={widest}
                arrived={arrived.has(volume.name)}
                {...rest}
              />
            ))}
          </div>
        ))
      )}
    </div>
  )
}

/**
 * The column names, held to the top of the sheet as the rows scroll under
 * them. The first cell chooses every volume shown that can be chosen.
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
  const names = rows.filter(deletable).map((v) => v.name)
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
              aria-label="Choose every volume shown that nothing mounts"
              disabled={names.length === 0}
              checked={picked === 0 ? false : picked === names.length ? true : "indeterminate"}
              onCheckedChange={() => onChoose?.(names, picked < names.length)}
            />
          </div>
        )}
        <SortHeading label="Volume" {...by("name")} />
        <SortHeading label="Mounted by" {...by("mounted")} />
        <SortHeading label="State" {...by("standing")} />
        <div role="columnheader" className="hidden min-w-0 2xl:block">
          <SortButton label="Created" {...by("created")} align="left" />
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
 * A press on a row's surface opens it, caught once on the rows' group. A
 * press on a control in the row, one that ends a text selection, or one in a
 * menu or a confirmation the row opened, is left alone.
 */
function pressRow(event: React.MouseEvent<HTMLElement>, onOpen: (name: string) => void) {
  const target = event.target as HTMLElement
  if (!event.currentTarget.contains(target)) return
  if (target.closest(INTERACTIVE)) return
  if (window.getSelection()?.toString()) return
  const name = target.closest<HTMLElement>("[data-workspace-item]")?.dataset.workspaceItem
  if (name) onOpen(name)
}

type RowProps = VolumeListProps & { volume: VolumeDetail; arrived: boolean }

/** The row's ground: chosen, marked by Reclaim, or washed under the pointer. */
function rowGround(chosen: boolean, marked: boolean) {
  if (chosen) return "bg-accent"
  if (marked) return "bg-wash-warning"
  return "hover:bg-row-hover has-aria-expanded:bg-row-hover"
}

function WideRow({
  volume,
  columns,
  widest,
  arrived,
  ...rest
}: RowProps & { columns: string; widest: boolean }) {
  const name = volume.name
  const chosen = rest.chosen?.has(name) ?? false
  const can = deletable(volume)
  const backup = rest.backups.get(name)
  const marked = Boolean(rest.hint) && prunable(volume)
  return (
    <div
      role="row"
      data-workspace-item={name}
      data-workspace-name={name}
      data-chosen={chosen || undefined}
      data-reclaimable={prunable(volume) || undefined}
      className={cn(
        ROW,
        BLEED,
        columns,
        "group cursor-pointer transition-colors [&_:is(a,button)]:scroll-mt-10",
        rowGround(chosen, marked),
        arrived && "animate-rise",
      )}
    >
      {rest.chosen && (
        <div role="cell" className="-my-2 flex self-stretch">
          <label
            className={cn(
              "-mr-1.5 -ml-3 flex flex-1 items-center pr-1.5 pl-3",
              can && "cursor-pointer",
            )}
            title={can ? undefined : heldReason(volume)}
          >
            <Checkbox
              aria-label={`Choose ${name}`}
              aria-description={can ? undefined : heldReason(volume)}
              checked={chosen}
              disabled={!can}
              onCheckedChange={(on) => rest.onChoose?.([name], on === true)}
            />
          </label>
        </div>
      )}
      <div role="cell" className="min-w-0">
        <Identity volume={volume} widest={widest} {...rest} />
      </div>
      <div role="cell" className="min-w-0" data-volume-mounts>
        <MountedBy volume={volume} owner={rest.ownerOf(volume)} />
      </div>
      <div role="cell" className="min-w-0" data-volume-state>
        <div className="flex h-5 items-center">
          <StandingWord volume={volume} strong />
        </div>
        <p className="flex h-4 min-w-0 items-center text-hint">
          {backup ? <BackupWord backup={backup} /> : " "}
        </p>
      </div>
      <div
        role="cell"
        className="hidden min-w-0 truncate text-hint text-muted-foreground 2xl:block"
        title={volume.createdAt ? timestamp(volume.createdAt) : undefined}
      >
        {volume.createdAt ? relativeTime(volume.createdAt) : "—"}
      </div>
      <div role="cell" className="numeric min-w-0 text-right" data-volume-size>
        {rest.removing === name ? <TextShimmer>Removing…</TextShimmer> : <Size volume={volume} />}
      </div>
      <div role="cell" className="flex justify-end">
        <VerbActions dim verbs={rest.verbs(volume)} menuLabel={`More actions for ${name}`} />
      </div>
    </div>
  )
}

/** Why a row has no box to tick: Docker refuses to delete what a container holds. */
function heldReason(volume: VolumeDetail) {
  return `Mounted by ${plural(volume.usedBy.length, "container")}: Docker deletes only a volume nothing mounts`
}

/** A row drawn down rather than across, below `xl`: its name, whose it is, and where it stands. */
function NarrowRow({ volume, arrived, ...rest }: RowProps) {
  const backup = rest.backups.get(volume.name)
  const marked = Boolean(rest.hint) && prunable(volume)
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: the row's name is the link a keyboard opens it by
    <li
      data-workspace-item={volume.name}
      data-workspace-name={volume.name}
      data-reclaimable={prunable(volume) || undefined}
      className={cn(
        "group grid min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-start gap-x-3 py-3 transition-colors",
        RUN_ROW,
        rowGround(false, marked),
        arrived && "animate-rise",
      )}
      onClick={(event) => pressRow(event, rest.onOpen)}
    >
      <div className="col-span-2 min-w-0">
        <Identity volume={volume} widest={false} {...rest} />
      </div>
      <VerbActions
        verbs={rest.verbs(volume).map((v) => ({ ...v, inline: false }))}
        menuLabel={`More actions for ${volume.name}`}
        className="shrink-0"
      />
      <p
        data-slot="volume-facts"
        className="col-span-2 col-start-2 mt-1.5 flex h-5 min-w-0 items-center gap-1.5 text-hint text-muted-foreground"
      >
        <StandingWord volume={volume} />
        {backup && (
          <>
            <span aria-hidden className="text-faint">
              ·
            </span>
            <BackupWord backup={backup} short />
          </>
        )}
        <span className="numeric ml-auto shrink-0 text-foreground">
          {rest.removing === volume.name ? (
            <TextShimmer>Removing…</TextShimmer>
          ) : (
            <Size volume={volume} />
          )}
        </span>
      </p>
    </li>
  )
}

/**
 * The volume as the product whose data it holds, then its name (a Compose
 * project's prefix a step back, because down a column of `shop_*` it is the
 * part after the underscore that differs), and under it whose it is, how it
 * is stored and, below `2xl`, how old it is.
 */
function Identity({
  volume,
  widest,
  productOf,
  ownerOf,
  onHolder,
}: Pick<VolumeListProps, "productOf" | "ownerOf" | "onHolder"> & {
  volume: VolumeDetail
  widest: boolean
}) {
  const { prefix, rest } = splitName(volume)
  const anonymous = isAnonymous(volume)
  const owner = ownerOf(volume)
  const facts: React.ReactNode[] = []
  if (anonymous) facts.push(<span key="anon">anonymous</span>)
  if (volume.driver !== "local") {
    facts.push(
      <span key="driver" className="font-mono">
        {volume.driver}
      </span>,
    )
  } else if (volume.mountType) {
    facts.push(
      <span key="mount" className="font-mono">
        {volume.mountType} mount
      </span>,
    )
  }
  if (!widest && volume.createdAt) {
    facts.push(
      <span key="created" className="whitespace-nowrap" title={timestamp(volume.createdAt)}>
        {relativeTime(volume.createdAt)}
      </span>,
    )
  }
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <span className={MARK}>
        <ProductLogo id={volumeProduct(volume, productOf)} fallback={Database} size="sm" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex h-6 min-w-0 items-center">
          <Link
            href={volumeHref(volume.name)}
            {...ROW_NAME}
            title={volume.name}
            className={cn(
              "max-w-full min-w-0 truncate rounded-sm font-mono text-body font-medium focus-ring hover:underline",
              anonymous && "text-muted-foreground",
            )}
          >
            {anonymous ? (
              // Its name is the whole hash, to a screen reader as to Docker;
              // the eye gets the twelve characters `docker volume ls` shows.
              <>
                {volume.name.slice(0, 12)}
                <span aria-hidden className="text-faint">
                  …
                </span>
                <span className="sr-only">{volume.name.slice(12)}</span>
              </>
            ) : (
              <>
                {prefix && <span className="text-muted-foreground">{prefix}</span>}
                {rest}
              </>
            )}
          </Link>
        </div>
        {/* A line's height even when it says nothing, so every row is one height. */}
        <p className="flex h-4 min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
          <OwnerWords owner={owner} onHolder={onHolder} />
          {facts.map((fact, index) => (
            <span key={index} className="inline-flex min-w-0 shrink-0 items-center gap-1.5">
              <span aria-hidden className="text-faint">
                ·
              </span>
              {fact}
            </span>
          ))}
        </p>
      </div>
    </div>
  )
}

/** Whose it is, pressable to narrow the list to it; a volume nothing mounts says so. */
function OwnerWords({ owner, onHolder }: { owner: VolumeOwner; onHolder: (key: string) => void }) {
  if (owner.kind === "none") return <span className="shrink-0">nothing mounts it</span>
  return (
    <button
      type="button"
      // The words it shows first, then what a press does (WCAG 2.5.3).
      aria-label={`${owner.name}, only the volumes ${owner.name} holds`}
      title={`Only the volumes ${owner.name} holds`}
      onClick={(event) => {
        event.stopPropagation()
        onHolder(owner.key)
      }}
      className={cn(
        "inline-flex max-w-[60%] min-w-0 shrink items-center gap-1 rounded-sm focus-ring hover:text-foreground",
        (owner.kind === "deployment" || owner.kind === "dashboard") && "text-foreground",
      )}
    >
      {owner.kind === "stack" && (
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full"
          style={{ background: holderHue({ kind: "stack", name: owner.name }) }}
        />
      )}
      <span className="truncate">{owner.name}</span>
    </button>
  )
}

/**
 * The containers mounting it, each by name with its state's dot and the path
 * it sees the volume at, opening its page; two lines, the second the rest
 * counted when there are more. A volume nothing mounts says why that might
 * be, since the answer decides whether its data is wanted.
 */
function MountedBy({ volume, owner }: { volume: VolumeDetail; owner: VolumeOwner }) {
  if (volume.usedBy.length === 0) {
    const s = standing(volume)
    // Named as the row names it: a deployment taken down by its project, not `jd-e110`.
    const holder = owner.kind === "none" ? holderOf(volume) : owner
    return (
      <p className="flex h-5 min-w-0 items-center truncate text-xs text-muted-foreground">
        {s === "down" ? (
          <>
            nothing —&nbsp;<span className="truncate text-warning">{holder.name} is down</span>
          </>
        ) : s === "anonymous" ? (
          "nothing — its container was removed"
        ) : (
          "nothing"
        )}
      </p>
    )
  }
  const { shown, more } = mountLines(volume.usedBy)
  return (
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
            href={volumeHref(volume.name)}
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
 * Where it stands, in its standing's colour. What is unmounted is said as
 * what a prune does to it, since that is the reason the word is read.
 */
function StandingWord({ volume, strong }: { volume: VolumeDetail; strong?: boolean }) {
  const s = standing(volume)
  const { word, warning } = standingWords(volume, Boolean(strong))
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5",
        strong && "text-xs font-medium",
        warning && "text-warning",
        s === "running" && strong && "text-foreground",
      )}
      title={
        s === "stopped"
          ? "A stopped container still holds it; a prune leaves it alone."
          : !strong && volume.usedBy.length > 0
            ? `${plural(volume.usedBy.length, "container")}: ${volume.usedBy.map((u) => u.name).join(", ")}`
            : undefined
      }
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: STANDING_COLOR[s] }}
      />
      {word}
    </span>
  )
}

/**
 * Whether a backup covers it; `short` is the phone's line, which has room for
 * two words. A volume kept where no backup here reaches says so, quietly, with
 * the reason on hover: it is not waiting for a job.
 */
function BackupWord({ backup, short }: { backup: Backup; short?: boolean }) {
  if (backup.state === "elsewhere") {
    const kept = KEPT_ELSEWHERE[backup.kept ?? "mount"]
    return (
      <span
        className="truncate text-muted-foreground"
        title={whyTitle(kept.why, emptyMountpointWhy(backup.emptyBy))}
      >
        {short ? (backup.kept === "memory" ? "in memory" : "kept elsewhere") : kept.word}
      </span>
    )
  }
  const jobs = backup.jobs.map((j) => j.jobName).join(", ")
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
  if (backup.state === "configured" || backup.state === "paused") {
    return (
      <span className="truncate text-warning" title={jobs}>
        {backup.word ?? "backup paused"}
      </span>
    )
  }
  return (
    <span className="truncate text-muted-foreground" title={emptyMountpointWhy(backup.emptyBy)}>
      {short ? "no backup" : "not backed up"}
    </span>
  )
}

function Size({ volume }: { volume: VolumeDetail }) {
  const reading = sizeReading(volume)
  if (reading.bytes === undefined) {
    return <span className="text-hint text-muted-foreground">{reading.word}</span>
  }
  return <span className="font-mono text-body">{bytes(reading.bytes)}</span>
}

/**
 * A group's heading: who holds the volumes, as a link to its own page, what
 * kind of holder it is, and how many volumes it holds and the bytes in them;
 * a stack or deployment with nothing of it left mounting them says so.
 */
function GroupHead({
  share,
  rows,
  chosen,
  onChoose,
  narrow,
  span,
}: Pick<VolumeListProps, "chosen" | "onChoose"> & {
  share: OwnerShare
  rows: VolumeDetail[]
  narrow?: boolean
  /** How many columns the table has, which the group's one cell spans. */
  span?: number
}) {
  const { owner } = share
  const href = ownerHref(owner)
  const names = rows.filter(deletable).map((v) => v.name)
  const picked = chosen ? names.filter((name) => chosen.has(name)).length : 0
  const body = (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-hint">
      {chosen && !narrow && (
        <Checkbox
          aria-label={`Choose every volume of ${owner.name} that nothing mounts`}
          disabled={names.length === 0}
          checked={picked === 0 ? false : picked === names.length ? true : "indeterminate"}
          onCheckedChange={() => onChoose?.(names, picked < names.length)}
          className="mr-1"
        />
      )}
      <OwnerMark owner={owner} />
      {href ? (
        <Link
          href={href}
          className="truncate rounded-sm text-body font-medium text-foreground focus-ring hover:underline"
        >
          {owner.name}
        </Link>
      ) : (
        <span className="truncate text-body font-medium text-foreground">{owner.name}</span>
      )}
      <span className="shrink-0 text-faint">{GROUP_WORD[owner.kind]}</span>
      <span className="numeric ml-auto shrink-0 text-muted-foreground">
        {plural(rows.length, "volume")}
        {share.size > 0 && ` · ${bytes(share.size)}`}
        {share.down && <span className="text-warning"> · nothing of it runs</span>}
      </span>
    </div>
  )
  if (narrow) return <h2 className={cn("flex h-10 items-center", BLEED)}>{body}</h2>
  return (
    <div
      role="row"
      className={cn("flex h-11 items-end pb-2 [&_:is(a,button)]:scroll-mt-10", BLEED)}
    >
      <div role="cell" aria-colspan={span} className="min-w-0 flex-1">
        {body}
      </div>
    </div>
  )
}

const GROUP_WORD: Record<VolumeOwner["kind"], string> = {
  deployment: "Deployment",
  stack: "Compose project",
  dashboard: "This dashboard",
  container: "Container",
  none: "",
}

/** The deployment's mark or a compose project's lane hue; the dashboard's head says its name. */
function OwnerMark({ owner }: { owner: VolumeOwner }) {
  if (owner.project) return <ProjectMark deployment={owner.project} size="xs" />
  if (owner.kind === "stack") {
    return (
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ background: holderHue({ kind: "stack", name: owner.name }) }}
      />
    )
  }
  return null
}

/** Where an owner's own page is: the deployment's, the compose project's, or the container's. */
function ownerHref(owner: VolumeOwner) {
  if (owner.project) return `/deploy/${owner.project.id}`
  if (owner.kind === "stack" || owner.kind === "dashboard") {
    return owner.stack ? `/docker/stacks/${encodeURIComponent(owner.stack)}` : undefined
  }
  if (owner.kind === "container" && owner.container) {
    return `/docker/containers/${encodeURIComponent(owner.container)}`
  }
  return undefined
}

/** Rows that have not arrived, at a row's own height, so nothing moves when they land. */
function WideGhosts({ columns, choosing }: { columns: string; choosing: boolean }) {
  return (
    <div role="rowgroup" aria-hidden data-slot="volume-ghosts">
      {GHOSTS.map((width, index) => (
        <div key={index} className={cn(ROW, BLEED, columns)}>
          {choosing && <span />}
          <span className="flex min-w-0 items-center gap-3">
            <span className={MARK}>
              <Skeleton className="size-7 shrink-0 rounded-md" />
            </span>
            <span className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className={cn("h-3 rounded-sm", width)} />
              <Skeleton className="h-2.5 w-32 rounded-sm" />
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
  const line = (height: string, width: string, end?: boolean) => (
    <span className={cn("flex items-center", height, end && "justify-between")}>
      <Skeleton className={cn("h-2.5 rounded-sm", width)} />
      {end && <Skeleton className="h-2.5 w-12 rounded-sm" />}
    </span>
  )
  return (
    <ul aria-hidden data-slot="volume-ghosts" className={RUN_BLEED}>
      {GHOSTS.slice(0, 6).map((width, index) => (
        <li key={index} className={cn("flex gap-3 py-3", RUN_ROW)}>
          <span className={MARK}>
            <Skeleton className="size-7 shrink-0 rounded-md" />
          </span>
          <span className="min-w-0 flex-1">
            {line("h-6", width)}
            {line("h-4", "w-32")}
            <span className="mt-1.5 block">{line("h-5", "w-28", true)}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

const GHOSTS = ["w-28", "w-36", "w-24", "w-32", "w-40", "w-28", "w-36", "w-24"]
