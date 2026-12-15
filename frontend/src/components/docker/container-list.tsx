"use client"

import { InOut } from "@/components/in-out"
import Link from "next/link"
import { Box } from "@/components/icons"
import { useArrivals } from "@/hooks/use-arrivals"
import { useNow } from "@/hooks/use-now"
import { HUE } from "@/components/live-figure"
import { DashboardMark } from "@/components/logo"
import { ProductLogo, containerProduct } from "@/components/product-logo"
import { ProjectMark } from "@/components/project-mark"
import { RowLink } from "@/components/row-link"
import { Status, StatusDot } from "@/components/status-dot"
import { Sparkline } from "@/components/sparkline"
import { Skeleton } from "@/components/ui/skeleton"
import { Checkbox } from "@/components/ui/checkbox"
import { INTERACTIVE, ROW_NAME, SortButton, sortState } from "@/components/ui/table"
import { TextShimmer } from "@/components/ui/text-shimmer"

import { cores } from "@/components/procs/shared"
import { bytes, duration, percent, plural, rate } from "@/lib/format"
import { hueFor, LANES } from "@/lib/hue"
import type { Container, ContainerSparkline, ContainerStats } from "@/lib/types"
import { cn } from "@/lib/utils"
import { PortList } from "@/components/docker/exposure"
import {
  ContainerRowActions,
  useContainerVerbs,
  type PendingMap,
} from "@/components/docker/container-actions"
import type { ConfirmFn } from "@/components/docker/shared"
import {
  bucketTone,
  containerBucket,
  containerWord,
  deploymentOf,
  exitCodeOf,
  exitedWhen,
  type ContainerOwner,
  type ContainerSort,
  type NetRate,
  type SortKey,
} from "@/components/docker/containers"
import {
  coresAgainst,
  coresWords,
  exitWords,
  imageShortId,
  imageWords,
} from "@/components/docker/words"
import { useBreakpoint } from "@/lib/breakpoints"

/**
 * The containers, as the page itself rather than a framed table on it.
 *
 * The page is a sheet with its own edge, so the list draws none: a heading
 * row that holds to the top of the sheet while it scrolls, and the containers
 * under it on hairlines across the page's column, their wash a step past it on
 * both sides (`BLEED`). It is still read as a table (`role="table"`), every
 * column saying what it is once in its heading and the sortable ones sorting,
 * but it is laid out as a grid so one template lines every row up, a group can
 * head its own rows, and the heading can stick to the page's scroll rather
 * than a scroll region of its own.
 *
 * From `xl` a row is one line across: the container (its product or its
 * project's mark, its name, and who it belongs to), its state and how long,
 * its processor with the last hour beside it, its memory against its limit,
 * from `2xl` its network, the first port it publishes, and its verbs. Below
 * `xl` the same row is drawn down, its readings a line of words under its
 * state: the processor's last hour is not drawn there, nor below `sm` the
 * network, and nothing is chosen.
 */

export type ListProps = {
  stats: Record<string, ContainerStats>
  rates: Record<string, NetRate>
  trends: Map<string, ContainerSparkline>
  oomKilled: Set<string>
  /** Each container's latest restart loop, in words, by id. */
  loops: Map<string, string>
  pending: PendingMap
  confirm: ConfirmFn
  act: (c: Container, action: string, progressive: string, phrase?: string) => Promise<void>
  onOpen: (id: string, tab?: string) => void
  onChanged: () => void
  /**
   * The feed is arriving (`useFeedDropped`'s `flowing`): a running
   * container's dot breathes only then, and stands still over the last frame
   * once the feed has stopped.
   */
  live?: boolean
  /** Who each container belongs to, which its second line names. */
  ownerOf: (container: Container) => ContainerOwner
  /** Narrows the list to one owner. */
  onOwner: (key: string) => void
  /** The chosen containers, by id; undefined where nothing can be chosen. */
  chosen?: Set<string>
  onChoose?: (ids: string[], on: boolean) => void
}

export type ListGroup = { owner: ContainerOwner; rows: Container[] }

/** One template for the heading and every row, so the columns line up. */
const COLUMNS = {
  chosen:
    "xl:grid-cols-[1.25rem_minmax(0,1fr)_10.5rem_6.5rem_7rem_8.5rem_6.75rem] 2xl:grid-cols-[1.25rem_minmax(0,1fr)_11rem_7.5rem_7.5rem_7.5rem_9.5rem_6.75rem]",
  plain:
    "xl:grid-cols-[minmax(0,1fr)_10.5rem_6.5rem_7rem_8.5rem_6.75rem] 2xl:grid-cols-[minmax(0,1fr)_11rem_7.5rem_7.5rem_7.5rem_9.5rem_6.75rem]",
}

/**
 * 57px: the name's 24px line, the 16px one under it, the padding and the
 * hairline. Said here so a ghost, which has no text to make it that tall,
 * stands at a row's height.
 */
const ROW = "grid min-h-14.25 items-center gap-x-3 border-b border-hairline py-2"

/**
 * The step a row's wash and fill reach past its words on both sides, as a
 * `Row` in a plain panel takes (`ROW_BLEED`). That one applies only under a
 * `Panel plain`, and this list is in no panel (it is the page), so here it is
 * always on: without it the hover and the chosen fill began exactly where
 * the box and the mark did, a bar flush with the text. The page's gutter
 * (20px, 32px from `md`) has the room.
 */
const BLEED = "-mx-3 rounded-md px-3"

/**
 * The same bleed split for a run of rows on a phone, where the run takes the
 * step out and each row only the inset: the run's top hairline and every
 * row's own then reach as far as the wash, and every row is the same height
 * (a first row with a line of its own on top was a pixel taller).
 */
const RUN_BLEED = "-mx-3 border-t border-hairline"
const RUN_ROW = "rounded-md border-b border-hairline px-3"

export function ContainerList({
  rows,
  groups,
  sort,
  onSort,
  loading,
  ...rest
}: ListProps & {
  rows: Container[]
  /** The same rows cut by owner, when the list is grouped. */
  groups?: ListGroup[]
  sort: ContainerSort
  onSort: (key: SortKey) => void
  /** Nothing has been read yet: the rows wait at their own size. */
  loading?: boolean
}) {
  // Each uptime ticks every second between the socket's frames.
  const now = useNow(1000)
  const arrived = useArrivals(rows.map((c) => c.id))
  // One shape, chosen here, rather than a hidden twin of the other: a
  // reading that exists in a hidden copy is two answers to every query (§12).
  const wide = useBreakpoint("xl")
  const widest = useBreakpoint("2xl")
  const sections = groups ?? [{ owner: undefined, rows }]
  if (!wide) {
    return (
      <div data-slot="container-list" className="min-w-0">
        {loading ? (
          <NarrowGhosts />
        ) : (
          sections.map((section) => (
            // Not named: a named section is a landmark, one a project, and
            // each group is reached by its head's `h2` instead.
            <section
              key={section.owner?.key ?? "all"}
              className={cn(section.owner && "mt-4 first:mt-0")}
            >
              {section.owner && (
                <GroupHead owner={section.owner} rows={section.rows} {...rest} narrow />
              )}
              <ul className={RUN_BLEED}>
                {section.rows.map((container) => (
                  <NarrowRow
                    key={container.id}
                    container={container}
                    arrived={arrived.has(container.id)}
                    now={now}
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
  // How many columns a screen reader counts, which a group's one cell spans:
  // Network is a column only from `2xl`, the box only while choosing.
  const span = (choosing ? 1 : 0) + (widest ? 7 : 6)
  return (
    <div
      role="table"
      aria-label="Containers"
      aria-busy={loading || undefined}
      data-slot="container-list"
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
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: each row's name is the button a keyboard opens it by
          <div
            role="rowgroup"
            key={section.owner?.key ?? "all"}
            aria-label={section.owner?.name}
            onClick={(event) => pressRow(event, rest.onOpen)}
          >
            {section.owner && (
              <GroupHead owner={section.owner} rows={section.rows} span={span} {...rest} />
            )}
            {section.rows.map((container) => (
              <WideRow
                key={container.id}
                container={container}
                columns={columns}
                arrived={arrived.has(container.id)}
                now={now}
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
 * them, on the sheet's own ground with a hairline under it. The first cell
 * chooses every row shown.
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
  rows: Container[]
  sort: ContainerSort
  onSort: (key: SortKey) => void
  chosen?: Set<string>
  onChoose?: (ids: string[], on: boolean) => void
}) {
  const by = (column: SortKey) => ({
    active: sort.key === column,
    descending: sort.dir === "desc",
    onSort: () => onSort(column),
  })
  const ids = rows.map((c) => c.id)
  const picked = chosen ? ids.filter((id) => chosen.has(id)).length : 0
  return (
    // The ground reaches as far as the rows' wash does, so a chosen row
    // scrolling under the heading does not show past its ends; the hairline
    // under it runs as far as theirs.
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
              aria-label="Choose every container shown"
              disabled={ids.length === 0}
              checked={picked === 0 ? false : picked === ids.length ? true : "indeterminate"}
              onCheckedChange={() => onChoose?.(ids, picked < ids.length)}
            />
          </div>
        )}
        <SortHeading label="Container" {...by("name")} />
        <SortHeading label="State" {...by("state")} />
        <SortHeading label="CPU" {...by("cpu")} right />
        <SortHeading label="Memory" {...by("memory")} right />
        <div role="columnheader" className="hidden text-right 2xl:block">
          Network
        </div>
        <div role="columnheader">Ports</div>
        <div role="columnheader">
          <span className="sr-only">Actions</span>
        </div>
      </div>
    </div>
  )
}

/** A heading that sorts: the table's own sort button, in a grid's column head. */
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

type RowProps = ListProps & { container: Container; arrived: boolean; now: number }

function useRowVerbs(container: Container, rest: ListProps) {
  return useContainerVerbs({
    container,
    confirm: rest.confirm,
    act: rest.act,
    onOpenTab: (tab) => rest.onOpen(container.id, tab),
    onChanged: rest.onChanged,
  })
}

/**
 * A press on a row's surface opens it. It is caught once, on the rows'
 * group, rather than on each row: a row is not a stop of its own (its name
 * is), and a press that lands on a control in the row (`INTERACTIVE`, the
 * table's own list), or that ends a text selection, is left alone. So is a
 * press in a menu or a confirmation a row opened: those are portalled out of
 * the row, but React still hands their presses up through it.
 */
function pressRow(event: React.MouseEvent<HTMLElement>, onOpen: (id: string) => void) {
  const target = event.target as HTMLElement
  if (!event.currentTarget.contains(target)) return
  if (target.closest(INTERACTIVE)) return
  if (window.getSelection()?.toString()) return
  const row = target.closest<HTMLElement>("[data-workspace-item]")
  if (row?.dataset.workspaceItem) onOpen(row.dataset.workspaceItem)
}

function WideRow({ container, columns, arrived, now, ...rest }: RowProps & { columns: string }) {
  const verbs = useRowVerbs(container, rest)
  const stat = rest.stats[container.id]
  const chosen = rest.chosen?.has(container.id) ?? false
  return (
    // No `aria-selected`: ARIA gives it to the rows of a grid, and in a table
    // a reader either drops it or says "not selected" on every row. The box
    // says whether the row is chosen, and is what a keyboard changes.
    <div
      role="row"
      data-workspace-item={container.id}
      data-workspace-name={container.name}
      data-chosen={chosen || undefined}
      className={cn(
        ROW,
        BLEED,
        columns,
        // A control reached going up stops below the heading that holds to
        // the top of the sheet (36px), not under it.
        "group cursor-pointer transition-colors [&_:is(a,button)]:scroll-mt-10",
        // Hover is a wash, chosen a fill; the wash stays while the row's ⋯
        // menu is open, so the row the menu acts on is still marked.
        chosen ? "bg-accent" : "hover:bg-row-hover has-aria-expanded:bg-row-hover",
        arrived && "animate-rise",
      )}
    >
      {rest.chosen && (
        // The whole cell presses the box, out over the row's padding and
        // half the gap to the name: a box is 16px in a 57px row, and a near
        // miss opened the container and lost the choice.
        <div role="cell" className="-my-2 flex self-stretch">
          <label className="-mr-1.5 -ml-3 flex flex-1 cursor-pointer items-center pr-1.5 pl-3">
            <Checkbox
              aria-label={`Choose ${container.name}`}
              checked={chosen}
              onCheckedChange={(on) => rest.onChoose?.([container.id], on === true)}
            />
          </label>
        </div>
      )}
      <div role="cell" className="min-w-0">
        <Identity container={container} {...rest} />
      </div>
      <div role="cell" className="min-w-0">
        <State
          container={container}
          busy={rest.pending[container.id]}
          now={now}
          oomKilled={rest.oomKilled.has(container.id)}
          loop={rest.loops.get(container.id)}
          live={rest.live}
        />
      </div>
      <div role="cell" className="min-w-0">
        <CpuCell container={container} stat={stat} trend={rest.trends.get(container.name)?.cpu} />
      </div>
      <div role="cell" className="min-w-0">
        <MemoryCell container={container} stat={stat} />
      </div>
      <div role="cell" className="hidden min-w-0 2xl:block">
        <NetworkCell container={container} stat={stat} rate={rest.rates[container.id]} />
      </div>
      <div role="cell" className="min-w-0">
        <PortList ports={container.exposure ?? []} containerId={container.id} max={1} />
      </div>
      <div role="cell" className="flex justify-end">
        {/* Always drawn, quiet until the row is hovered: these own their
            column, and a reserved column left empty reads as a layout bug. */}
        <ContainerRowActions verbs={verbs} reveal={false} dim />
      </div>
    </div>
  )
}

/**
 * A row drawn down rather than across, below `xl`: still a row, on a
 * hairline, with its readings as a line of words under its state.
 */
function NarrowRow({ container, arrived, now, ...rest }: RowProps) {
  const verbs = useRowVerbs(container, rest)
  const stat = rest.stats[container.id]
  const net = rest.rates[container.id]
  const limited = stat && (stat.memLimited || (container.memoryLimit ?? 0) > 0)
  const running = container.state === "running"
  const cpu = stat && cpuAgainstLimit(container, stat)
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: the row's name is the button a keyboard opens it by
    <li
      data-workspace-item={container.id}
      data-workspace-name={container.name}
      className={cn(
        "group flex min-w-0 items-start gap-3 py-3 transition-colors hover:bg-row-hover has-aria-expanded:bg-row-hover",
        RUN_ROW,
        arrived && "animate-rise",
      )}
      onClick={(event) => pressRow(event, rest.onOpen)}
    >
      <Identity container={container} {...rest}>
        <div className="mt-1.5 space-y-1.5 text-hint">
          <State
            container={container}
            busy={rest.pending[container.id]}
            now={now}
            oomKilled={rest.oomKilled.has(container.id)}
            loop={rest.loops.get(container.id)}
            live={rest.live}
            inline
          />
          {/* Always a line, so a stopped container's row is as tall as a
              running one's (list rows never grow). */}
          <p className="numeric flex h-4 min-w-0 items-center gap-x-3 overflow-hidden text-muted-foreground [&>span]:whitespace-nowrap">
            {running && stat ? (
              <>
                {stat.cpuReady !== false && cpu && (
                  <span className={cpuInk(cpu.share, false)}>
                    {cpuWords(stat.cpuPercent, cpu.limit)}
                  </span>
                )}
                <span>
                  {bytes(stat.memUsage)}
                  {limited ? ` of ${bytes(container.memoryLimit || stat.memLimit)}` : ", no limit"}
                </span>
                {net && (
                  <span className="max-sm:hidden">
                    ↓ {rate(net.rx)} ↑ {rate(net.tx)}
                  </span>
                )}
              </>
            ) : (
              <span className="text-faint">
                {running ? "Measuring…" : "No readings while stopped"}
              </span>
            )}
          </p>
          <div className="flex h-5 min-w-0 items-center">
            <PortList ports={container.exposure ?? []} containerId={container.id} max={2} />
          </div>
        </div>
      </Identity>
      <ContainerRowActions verbs={verbs} reveal={false} className="shrink-0" />
    </li>
  )
}

/**
 * The container as what it is (its project's mark, or its image's product),
 * its name, and under them who it belongs to: a deployment by its project's
 * name and the release it runs, a compose project in its lane hue, each a
 * press from being the only one listed, then the image where the image says
 * something.
 */
function Identity({
  container,
  ownerOf,
  onOpen,
  onOwner,
  children,
}: Pick<ListProps, "ownerOf" | "onOpen" | "onOwner"> & {
  container: Container
  /** What a narrow row draws under the name: its state and readings. */
  children?: React.ReactNode
}) {
  const owner = ownerOf(container)
  const release = deploymentOf(container)?.release
  // A container with no project to name and an image that is only a digest
  // says the image's short id, so the line is never empty.
  const image =
    imageWords(container.image) ??
    (owner.kind === "standalone" ? imageShortId(container.image) : undefined)
  const service =
    container.composeService && owner.kind !== "standalone" ? container.composeService : undefined
  // What the owner's button shows: a deployment by its name alone (its
  // service or release follows outside it), a compose project with its service.
  const ownerWords =
    service && owner.kind !== "deployment" ? `${owner.name}/${service}` : owner.name
  return (
    <div className={cn("flex min-w-0 flex-1 gap-3", children ? "items-start" : "items-center")}>
      <OwnerMark container={container} owner={owner} />
      {/* A container of its own, so the second line can drop the image when
          the column is too narrow for both it and the owner. */}
      <div className="@container min-w-0 flex-1">
        <RowLink {...ROW_NAME} title={container.name} onClick={() => onOpen(container.id)}>
          {container.name}
        </RowLink>
        {/* A line's height even when it says nothing (a container started by
            hand from an image whose tag has moved on is only a digest), so
            that row is as tall as the rest (list rows never grow). */}
        <p className="flex h-4 min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
          {owner.kind !== "standalone" && (
            <>
              <button
                type="button"
                // The words it shows first, then what a press does (WCAG 2.5.3):
                // a person who says "shop/api" is understood.
                aria-label={`${ownerWords}, only the ${owner.name} ${KIND_WORD[owner.kind]}`}
                title={`Only the ${owner.name} ${KIND_WORD[owner.kind]}`}
                onClick={(event) => {
                  event.stopPropagation()
                  onOwner(owner.key)
                }}
                className={cn(
                  // Where the image gives way (below), its room is the owner's.
                  "inline-flex max-w-[60%] min-w-0 shrink-0 items-center gap-1 rounded-sm focus-ring hover:text-foreground @max-xs:max-w-full @max-xs:shrink",
                  owner.kind === "deployment" && "text-foreground",
                )}
              >
                {owner.kind === "stack" && (
                  <span
                    aria-hidden
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ background: hueFor(owner.name, LANES) }}
                  />
                )}
                <span className="truncate">{ownerWords}</span>
              </button>
              {owner.kind === "deployment" && (service || release) && (
                <span className="shrink-0 whitespace-nowrap">
                  {service ?? `release ${release}`}
                </span>
              )}
              {image && (
                <span aria-hidden className="@max-xs:hidden">
                  ·
                </span>
              )}
            </>
          )}
          {image && (
            <span
              className={cn(
                "min-w-0 truncate font-mono",
                // Who it belongs to is what the row is scanned for; where
                // there is no room for both, the image is a press away.
                owner.kind !== "standalone" && "@max-xs:hidden",
              )}
              title={container.image}
            >
              {image}
            </span>
          )}
        </p>
        {children}
      </div>
    </div>
  )
}

const KIND_WORD = {
  deployment: "deployment",
  // Its project's services and what it starts beside them.
  dashboard: "containers",
  stack: "stack",
  standalone: "",
} as const

/** The deployment's own mark where the fleet has it, the dashboard's, or the image's product. */
function OwnerMark({ container, owner }: { container: Container; owner: ContainerOwner }) {
  if (owner.project) return <ProjectMark deployment={owner.project} size="sm" />
  if (owner.kind === "dashboard") return <DashboardMark />
  return <ProductLogo id={containerProduct(container)} size="sm" fallback={Box} />
}

/**
 * A group's heading row: who the containers belong to, as a link to its own
 * page, what kind of owner it is, and how many of its containers are up.
 */
function GroupHead({
  owner,
  rows,
  chosen,
  onChoose,
  oomKilled,
  narrow,
  span,
}: Pick<ListProps, "chosen" | "onChoose" | "oomKilled"> & {
  owner: ContainerOwner
  rows: Container[]
  narrow?: boolean
  /** How many columns the table has, which the group's one cell spans. */
  span?: number
}) {
  const running = rows.filter((c) => c.state === "running").length
  const failing = rows.filter((c) => containerBucket(c, oomKilled.has(c.id)) === "failing").length
  const href = ownerHref(owner)
  const ids = rows.map((c) => c.id)
  const picked = chosen ? ids.filter((id) => chosen.has(id)).length : 0
  // `flex-1` so the count reaches the far end in the narrow head too, where
  // the body is an item of the `h2`'s own flex and would otherwise shrink to
  // its words, leaving `ml-auto` nothing to push against.
  const body = (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-hint">
      {chosen && !narrow && (
        <Checkbox
          aria-label={`Choose every container of ${owner.name}`}
          checked={picked === 0 ? false : picked === ids.length ? true : "indeterminate"}
          onCheckedChange={() => onChoose?.(ids, picked < ids.length)}
          className="mr-1"
        />
      )}
      {owner.kind === "stack" && (
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ background: hueFor(owner.name, LANES) }}
        />
      )}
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
        {running} of {plural(rows.length, "container")} running
        {failing > 0 && <span className="text-destructive"> · {failing} failing</span>}
      </span>
    </div>
  )
  // Below `xl` (from `md`, the narrowest the list is cut) the groups are the
  // page's sections under its title, so their heads are the next level down.
  // From `xl` the head is a row of the table whose one cell spans every
  // column, so a reader does not file the group's name under the first
  // column's heading (the box that chooses every row); its link and box stop
  // below the sticky heading going up, as a row's controls do.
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

const GROUP_WORD = {
  deployment: "Deployment",
  dashboard: "This dashboard",
  stack: "Compose project",
  standalone: "Started without a project",
} as const

/** Where an owner's own page is: the deployment's, or the compose project's. */
function ownerHref(owner: ContainerOwner) {
  if (owner.project) return `/deploy/${owner.project.id}`
  if (owner.kind === "stack" || owner.kind === "dashboard") {
    return owner.stack ? `/docker/stacks/${encodeURIComponent(owner.stack)}` : undefined
  }
  return undefined
}

/**
 * The state as a word, and under it how long the container has been in it
 * and whether anything is checking it: up for how long, ticking, beside its
 * health check's verdict or the absence of one; stopped with the exit said in
 * words and when. A verb in flight, a container on its way up or a restart
 * loop shimmers, because it is happening.
 */
function State({
  container,
  busy,
  now,
  oomKilled,
  loop,
  live = true,
  inline,
}: {
  container: Container
  busy?: string
  now: number
  oomKilled: boolean
  /** Its latest restart loop, said in place of how long it has been up. */
  loop?: string
  /** The feed is arriving, so a running container's dot may breathe. */
  live?: boolean
  inline?: boolean
}) {
  const bucket = containerBucket(container, oomKilled)
  const tone = bucketTone(bucket)
  const word = containerWord(container, oomKilled)
  const moving = container.state === "restarting" || bucket === "starting"
  const running = container.state === "running"

  let since: React.ReactNode = null
  if (running && loop) {
    since = <span className="text-warning">{loop}</span>
  } else if (running || container.state === "paused") {
    const started = container.startedAt ? Date.parse(container.startedAt) : NaN
    const seconds = Number.isNaN(started)
      ? container.uptimeSeconds
      : Math.max(0, (now - started) / 1000)
    const check =
      container.health === "healthy"
        ? "healthy"
        : container.health === "unhealthy"
          ? "failing its check"
          : container.health === "starting"
            ? "checking"
            : container.inspected
              ? "no health check"
              : undefined
    since = (
      <>
        {seconds > 0 && `up ${duration(seconds)}`}
        {seconds > 0 && check && " · "}
        {check && (
          <span className={cn(container.health === "unhealthy" && "text-destructive")}>
            {check}
          </span>
        )}
      </>
    )
  } else if (container.state === "exited") {
    const words = exitWords(exitCodeOf(container), oomKilled)
    const when = exitedWhen(container)
    since = (
      <span className={cn(bucket === "failing" && "text-destructive")}>
        {[words, when].filter(Boolean).join(" · ")}
      </span>
    )
  } else if (container.state === "restarting") {
    const words = exitWords(exitCodeOf(container), oomKilled)
    since = <span className="text-destructive">{words ? `${words} · ` : ""}coming back</span>
  } else if (container.state === "created") {
    since = "created, never run"
  }

  const status = busy ? (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium">
      <StatusDot tone="notice" />
      <TextShimmer>{`${busy}…`}</TextShimmer>
    </span>
  ) : (
    <span title={container.status} className="inline-flex">
      <Status
        tone={tone}
        live={live && running && bucket === "running"}
        label={moving ? <TextShimmer>{word}</TextShimmer> : word}
      />
    </span>
  )
  if (inline) {
    return (
      <span className="flex h-5 min-w-0 items-center gap-2">
        {status}
        {since && <span className="numeric truncate text-muted-foreground">{since}</span>}
      </span>
    )
  }
  return (
    <div className="min-w-0" aria-busy={busy ? true : undefined}>
      <div className="flex h-5 items-center">{status}</div>
      {/* A non-breaking space rather than nothing, so a row whose state has
          no second line is exactly as tall as the one above it. */}
      <p
        className="numeric truncate text-hint leading-4 text-muted-foreground"
        title={running && loop ? loop : undefined}
      >
        {since || " "}
      </p>
    </div>
  )
}

/** A container's processor against the limit somebody set on it: none is 0. */
function cpuAgainstLimit(container: Container, stat: ContainerStats) {
  const limit = container.cpuLimit ?? stat.cpuLimit ?? 0
  return { limit, share: limit > 0 ? stat.cpuPercent / limit : 0 }
}

/**
 * The processor in a line of words, "0.12 cores", and against a limit
 * "1.9 of 2 cores" (`coresAgainst`): the limit said, so the tone is never all
 * that tells the row is near it. An idle container is near nothing, and says
 * only that.
 */
function cpuWords(percentOfOneCore: number, limit: number) {
  return coresAgainst(cores(percentOfOneCore), limit)
}

/** The processor's ink: red at its limit, amber past 85% of it, quiet when idle. */
function cpuInk(share: number, idle: boolean) {
  if (share >= 100) return "font-medium text-destructive"
  if (share >= 85) return "text-warning"
  return idle ? "text-muted-foreground" : undefined
}

/**
 * The processor as cores, Docker's percent of one core said the way the
 * Docker overview says it, with "idle" for a container doing nothing, and its
 * last hour under it. Against a limit somebody set, the limit is said there
 * instead ("of 2 cores", as memory says "of 512 MB"), and the figure takes a
 * tone near it: the words say it, the tone backs them. A container with no
 * limit may use the whole machine, and that is not a fault.
 */
function CpuCell({
  container,
  stat,
  trend,
}: {
  container: Container
  stat?: ContainerStats
  trend?: number[]
}) {
  if (container.state !== "running") return <Dash />
  if (!stat || stat.cpuReady === false) {
    return <Dash title="Waiting for a second reading" />
  }
  const { limit, share } = cpuAgainstLimit(container, stat)
  const used = cores(stat.cpuPercent)
  // An idle container is near no limit, so it keeps its last hour, as the
  // narrow line says only "idle": a container that pinned its cores ten
  // minutes ago and settled is the one the last hour is drawn for.
  const against = limit > 0 && used !== "idle"
  return (
    <div
      className="flex flex-col items-end"
      title={
        `${percent(stat.cpuPercent)} of one core` +
        (limit > 0 ? `, ${percent(share)} of its ${coresWords(limit)}` : ", no limit")
      }
    >
      <span
        className={cn(
          "numeric h-5 font-mono text-body leading-5 text-foreground",
          cpuInk(share, used === "idle"),
        )}
      >
        {used}
      </span>
      <span className="flex h-4 items-center">
        {against ? (
          <span
            className={cn(
              "numeric text-hint leading-4 text-muted-foreground",
              share >= 85 && cpuInk(share, false),
            )}
          >
            of {coresWords(limit)}
          </span>
        ) : trend && trend.length > 1 ? (
          <Sparkline
            values={trend}
            width={56}
            height={12}
            label="CPU over the last hour"
            color={HUE.cpu}
          />
        ) : (
          " "
        )}
      </span>
    </div>
  )
}

/**
 * Memory against the container's own limit where it has one — the ceiling the
 * kernel kills it at, amber past 85% — and "no limit" said where it has none,
 * rather than the host's RAM passed off as a budget.
 */
function MemoryCell({ container, stat }: { container: Container; stat?: ContainerStats }) {
  if (container.state !== "running" || !stat) return <Dash />
  const limited = stat.memLimited || (container.memoryLimit ?? 0) > 0
  const limit = container.memoryLimit || stat.memLimit
  const near = limited && stat.memPercent >= 85
  return (
    <div
      className="flex flex-col items-end"
      title={
        limited
          ? `${percent(stat.memPercent)} of its ${bytes(limit)} limit`
          : `No limit${stat.memHostPercent ? ` · ${percent(stat.memHostPercent)} of the host` : ""}`
      }
    >
      <span className={cn("numeric h-5 font-mono text-body leading-5", near && "text-warning")}>
        {bytes(stat.memUsage)}
      </span>
      <span
        className={cn("numeric text-hint leading-4 text-muted-foreground", near && "text-warning")}
      >
        {limited ? `of ${bytes(limit)}` : "no limit"}
      </span>
    </div>
  )
}

/** Bytes a second in and out, in the network section's colours, from the last two frames. */
function NetworkCell({
  container,
  stat,
  rate: net,
}: {
  container: Container
  stat?: ContainerStats
  rate?: NetRate
}) {
  if (!stat || container.state !== "running") return <Dash />
  if (stat.networkAvailable === false) {
    return <p className="text-right text-hint text-muted-foreground">host network</p>
  }
  if (!net) return <Dash />
  return <InOut unit="rate" layout="stacked" rx={net.rx} tx={net.tx} className="justify-end" />
}

function Dash({ title }: { title?: string }) {
  return (
    <p className="text-right font-mono text-faint" title={title}>
      —
    </p>
  )
}

/** Rows that have not arrived, at a row's own height, so nothing moves when they land. */
function WideGhosts({ columns, choosing }: { columns: string; choosing: boolean }) {
  return (
    <div role="rowgroup" aria-hidden data-slot="container-ghosts">
      {GHOSTS.map((width, index) => (
        <div key={index} className={cn(ROW, BLEED, columns)}>
          {choosing && <span />}
          <span className="flex min-w-0 items-center gap-3">
            <Skeleton className="size-8 shrink-0 rounded-lg" />
            <span className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className={cn("h-3 rounded-sm", width)} />
              <Skeleton className="h-2.5 w-48 rounded-sm" />
            </span>
          </span>
          <Skeleton className="h-3 w-24 rounded-sm" />
          <Skeleton className="ml-auto h-3 w-12 rounded-sm" />
          <Skeleton className="ml-auto h-3 w-14 rounded-sm" />
          <span className="hidden 2xl:block" />
          <Skeleton className="h-3 w-20 rounded-sm" />
          <span />
        </div>
      ))}
    </div>
  )
}

/**
 * A narrow row's ghost, line for line: the name, who it belongs to, then the
 * state, the readings and the ports, each a bar in a box of that line's
 * height, so every row lands where its ghost stood.
 */
function NarrowGhosts() {
  const line = (height: string, width: string) => (
    <span className={cn("flex items-center", height)}>
      <Skeleton className={cn("h-2.5 rounded-sm", width)} />
    </span>
  )
  return (
    <ul aria-hidden data-slot="container-ghosts" className={RUN_BLEED}>
      {GHOSTS.slice(0, 5).map((width, index) => (
        <li key={index} className={cn("flex gap-3 py-3", RUN_ROW)}>
          <Skeleton className="size-8 shrink-0 rounded-lg" />
          <span className="min-w-0 flex-1">
            {line("h-6", width)}
            {line("h-4", "w-40")}
            <span className="mt-1.5 block space-y-1.5">
              {line("h-5", "w-28")}
              {line("h-4", "w-44")}
              {line("h-5", "w-20")}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

const GHOSTS = ["w-40", "w-32", "w-48", "w-36", "w-44", "w-28", "w-40", "w-32"]
