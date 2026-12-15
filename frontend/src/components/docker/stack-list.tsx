"use client"

import { InOut } from "@/components/in-out"
import { useArrivals } from "@/hooks/use-arrivals"
import { useNow } from "@/hooks/use-now"
import { HUE } from "@/components/live-figure"
import { DashboardMark } from "@/components/logo"
import { Layers } from "@/components/icons"
import { ProductLogo, ProductLogos } from "@/components/product-logo"
import { ProjectMark } from "@/components/project-mark"
import { RowLink } from "@/components/row-link"
import { Status, StatusDot } from "@/components/status-dot"
import { Sparkline } from "@/components/sparkline"
import { Skeleton } from "@/components/ui/skeleton"
import { Checkbox } from "@/components/ui/checkbox"
import { INTERACTIVE, ROW_NAME, SortButton, sortState } from "@/components/ui/table"
import { TextShimmer } from "@/components/ui/text-shimmer"

import { cores } from "@/components/procs/shared"
import { bytes, percent } from "@/lib/format"
import type { PortExposure } from "@/lib/types"
import { cn } from "@/lib/utils"
import { PortList } from "@/components/docker/exposure"
import { ContainerRowActions } from "@/components/docker/container-actions"
import type { ConfirmFn } from "@/components/docker/shared"
import type { NetRate } from "@/components/docker/containers"
import { stackLabel, stackTone } from "@/components/docker/stack-state"
import { ServiceStrip, stackProducts } from "@/components/docker/stack-row"
import {
  useStackRowVerbs,
  type StackAct,
  type StackPending,
} from "@/components/docker/stack-actions"
import type { StackRow } from "@/components/docker/stack-bulk"
import {
  choosable,
  servicesWords,
  stackContainers,
  stateDetail,
  type StackLine,
  type StackSort,
  type StackSortKey,
} from "@/components/docker/stack-readings"
import { useBreakpoint } from "@/lib/breakpoints"

/**
 * The stacks, as the page itself rather than cards on it: the Containers
 * list's shape (`container-list.tsx`), read the same way, for compose
 * projects.
 *
 * The page is a sheet with its own edge, so the list draws none: a heading
 * row that holds to the top of the sheet while it scrolls, and the stacks
 * under it on hairlines across the page's column. It is read as a table
 * (`role="table"`), every column saying what it is once in its heading and
 * the sortable ones sorting, laid out as a grid so one template lines every
 * row up and the heading can stick to the page's scroll.
 *
 * From `xl` a row is one line across: the stack (what it is made of as its
 * services' products, or its deployment's mark, its name, and whose it is),
 * its state and what is wrong or how long it has been whole, its services as
 * a strip of their states over how many are up, the processor its containers
 * take together with their last hour, their memory as a share of the host,
 * from `2xl` their network and the first port they publish, and its verbs.
 * Below `xl` the same row is drawn down, its readings a line of words under
 * its state, and nothing is chosen.
 */

export type StackListProps = {
  pending: StackPending
  confirm: ConfirmFn
  act: StackAct
  onOpen: (name: string) => void
  /** Each container's last hour of processor, by its name. */
  trends: Map<string, { cpu: number[] }>
  rates: Record<string, NetRate>
  /** The host's memory, which a stack's is a share of; undefined until it is read. */
  hostMemory?: number
  /** The feed is arriving: a running stack's dot breathes only then. */
  live?: boolean
  /** The stacks a search matched by a service, said in place of the directory. */
  matched: Map<string, string[]>
  /** The chosen stacks, by name; undefined where nothing can be chosen. */
  chosen?: Set<string>
  onChoose?: (names: string[], on: boolean) => void
}

/** One template for the heading and every row, so the columns line up. */
const COLUMNS = {
  chosen:
    "xl:grid-cols-[1.25rem_minmax(0,1fr)_11rem_6.5rem_6.5rem_6.5rem_8.5rem] 2xl:grid-cols-[1.25rem_minmax(0,1fr)_11rem_7rem_6.5rem_6.5rem_7.5rem_8.5rem_8.5rem]",
  plain:
    "xl:grid-cols-[minmax(0,1fr)_11rem_6.5rem_6.5rem_6.5rem_8.5rem] 2xl:grid-cols-[minmax(0,1fr)_11rem_7rem_6.5rem_6.5rem_7.5rem_8.5rem_8.5rem]",
}

/** 57px, a Containers row's: the name's 24px line, the 16px one under it, the padding and the hairline. */
const ROW = "grid min-h-14.25 items-center gap-x-3 border-b border-hairline py-2"

/** The step a row's wash reaches past its words on both sides, as on the Containers list. */
const BLEED = "-mx-3 rounded-md px-3"
const RUN_BLEED = "-mx-3 border-t border-hairline"
const RUN_ROW = "rounded-md border-b border-hairline px-3"

/** A fixed box for a stack's marks, so every name starts on one edge whether it is one product or four. */
const MARKS = "flex w-[4.25rem] shrink-0 items-center"
/** A narrow row's one mark, as a container's row and the stack rail draw it: the room is the readings'. */
const MARK = "flex w-8 shrink-0 items-center"

export function StackList({
  rows,
  sort,
  onSort,
  loading,
  ...rest
}: StackListProps & {
  rows: StackRow[]
  sort: StackSort
  onSort: (key: StackSortKey) => void
  /** Nothing has been read yet: the rows wait at their own size. */
  loading?: boolean
}) {
  // Each "up for" ticks every second between the socket's frames.
  const now = useNow(1000)
  const arrived = useArrivals(rows.map((row) => row.line.stack.name))
  const wide = useBreakpoint("xl")
  if (!wide) {
    return (
      <div data-slot="stack-list" aria-busy={loading || undefined} className="min-w-0">
        {loading ? (
          <NarrowGhosts />
        ) : (
          <ul aria-label="Stacks" className={RUN_BLEED}>
            {rows.map((row) => (
              <NarrowRow
                key={row.line.stack.name}
                row={row}
                arrived={arrived.has(row.line.stack.name)}
                now={now}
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
      aria-label="Stacks"
      aria-busy={loading || undefined}
      data-slot="stack-list"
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
          {rows.map((row) => (
            <WideRow
              key={row.line.stack.name}
              row={row}
              columns={columns}
              arrived={arrived.has(row.line.stack.name)}
              now={now}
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
 * them. The first cell chooses every stack shown that can be chosen.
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
  rows: StackRow[]
  sort: StackSort
  onSort: (key: StackSortKey) => void
  chosen?: Set<string>
  onChoose?: (names: string[], on: boolean) => void
}) {
  const by = (column: StackSortKey) => ({
    active: sort.key === column,
    descending: sort.dir === "desc",
    onSort: () => onSort(column),
  })
  const names = rows
    .filter((row) => choosable(row.line, row.owner))
    .map((row) => row.line.stack.name)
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
              aria-label="Choose every stack shown"
              disabled={names.length === 0}
              checked={picked === 0 ? false : picked === names.length ? true : "indeterminate"}
              onCheckedChange={() => onChoose?.(names, picked < names.length)}
            />
          </div>
        )}
        <SortHeading label="Stack" {...by("name")} />
        <SortHeading label="State" {...by("state")} />
        <div role="columnheader">Services</div>
        <SortHeading label="CPU" {...by("cpu")} right />
        <SortHeading label="Memory" {...by("memory")} right />
        <div role="columnheader" className="hidden text-right 2xl:block">
          Network
        </div>
        <div role="columnheader" className="hidden 2xl:block">
          Ports
        </div>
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

type RowProps = StackListProps & { row: StackRow; arrived: boolean; now: number }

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
  const row = target.closest<HTMLElement>("[data-workspace-item]")
  const item = row?.dataset.workspaceItem
  if (item?.startsWith("stack:")) onOpen(item.slice("stack:".length))
}

function useRowVerbs(row: StackRow, rest: StackListProps) {
  return useStackRowVerbs({
    stack: row.line.stack,
    label: row.name,
    own: row.owner.kind === "dashboard",
    failing: row.line.bucket === "failing",
    busy: rest.pending[row.line.stack.name],
    confirm: rest.confirm,
    act: rest.act,
  })
}

function WideRow({ row, columns, arrived, now, ...rest }: RowProps & { columns: string }) {
  const { line } = row
  const name = line.stack.name
  const verbs = useRowVerbs(row, rest)
  const chosen = rest.chosen?.has(name) ?? false
  const can = choosable(line, row.owner)
  return (
    <div
      role="row"
      data-workspace-item={`stack:${name}`}
      data-workspace-name={row.name}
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
          <label
            className={cn(
              "-mr-1.5 -ml-3 flex flex-1 items-center pr-1.5 pl-3",
              can && "cursor-pointer",
            )}
            title={can ? undefined : notChoosable(row)}
          >
            {/* The reason is the box's description too: a title on the label
                alone reached a pointer, never a keyboard or a screen reader. */}
            <Checkbox
              aria-label={`Choose ${row.name}`}
              aria-description={can ? undefined : notChoosable(row)}
              checked={chosen}
              disabled={!can}
              onCheckedChange={(on) => rest.onChoose?.([name], on === true)}
            />
          </label>
        </div>
      )}
      <div role="cell" className="min-w-0">
        <Identity row={row} {...rest} filled={chosen} />
      </div>
      <div role="cell" className="min-w-0" data-stack-state>
        <State line={line} busy={rest.pending[name]} now={now} live={rest.live} />
      </div>
      <div role="cell" className="min-w-0" data-stack-services>
        <Services line={line} />
      </div>
      <div role="cell" className="min-w-0" data-stack-cpu>
        <CpuCell line={line} trend={summedTrend(line, rest.trends)} />
      </div>
      <div role="cell" className="min-w-0" data-stack-memory>
        <MemoryCell line={line} hostMemory={rest.hostMemory} />
      </div>
      <div role="cell" className="hidden min-w-0 2xl:block">
        <NetworkCell line={line} rate={summedRate(line, rest.rates)} />
      </div>
      <div role="cell" className="hidden min-w-0 2xl:block">
        <Ports line={line} max={1} />
      </div>
      <div role="cell" className="flex justify-end">
        <ContainerRowActions
          verbs={verbs}
          reveal={false}
          dim
          menuLabel={`More actions for ${row.name}`}
        />
      </div>
    </div>
  )
}

/** Why a row has no box to tick: the bar's verbs never reach it. */
function notChoosable(row: StackRow) {
  return row.owner.kind === "dashboard"
    ? "The dashboard's own stack is run from its own page"
    : "No compose file this dashboard can reach, so nothing is run on it from here"
}

/** A row drawn down rather than across, below `xl`: still a row, its readings a line of words. */
function NarrowRow({ row, arrived, now, ...rest }: RowProps) {
  const { line } = row
  const name = line.stack.name
  const verbs = useRowVerbs(row, rest)
  const running = line.stack.running > 0
  const orphans = line.stack.orphans.length
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: the row's name is the link a keyboard opens it by
    <li
      data-workspace-item={`stack:${name}`}
      data-workspace-name={row.name}
      className={cn(
        // The verbs stand beside the name only: a stack part up carries four of them, and its
        // readings take the row's whole width under them.
        "group grid min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-start gap-x-3 py-3 transition-colors hover:bg-row-hover has-aria-expanded:bg-row-hover",
        RUN_ROW,
        arrived && "animate-rise",
      )}
      onClick={(event) => pressRow(event, rest.onOpen)}
    >
      <div className="col-span-2 min-w-0">
        <Identity row={row} {...rest} compact />
      </div>
      <ContainerRowActions
        verbs={verbs}
        reveal={false}
        menuLabel={`More actions for ${row.name}`}
        className="shrink-0"
      />
      <div className="col-span-2 col-start-2 mt-1.5 min-w-0 space-y-1.5 text-hint">
        <State line={line} busy={rest.pending[name]} now={now} live={rest.live} inline />
        {/* Always a line, so a stopped stack's row is as tall as a running one's. */}
        <p className="numeric flex h-4 min-w-0 items-center gap-x-3 overflow-hidden text-muted-foreground [&>span]:whitespace-nowrap">
          <span>
            {servicesWords(line)}
            {orphans > 0 && <span className="text-warning"> · {orphanWords(orphans)}</span>}
          </span>
          {running && line.measured && <span>{cores(line.cpu)}</span>}
          {running && line.memory > 0 && <span>{bytes(line.memory)}</span>}
        </p>
        <div className="flex h-5 min-w-0 items-center">
          <Ports line={line} max={2} />
        </div>
      </div>
    </li>
  )
}

/**
 * The stack as what it is: its deployment's mark, the dashboard's, or its
 * services' products; its name (a deployment's project, not the `jd-e111` it
 * runs as); and under it whose it is and where its compose file lives, or
 * which of its services a search found.
 */
function Identity({
  row,
  onOpen,
  matched,
  compact,
  filled,
}: Pick<StackListProps, "onOpen" | "matched"> & {
  row: StackRow
  /** One mark rather than the services' products, on a row drawn down a phone. */
  compact?: boolean
  /** The row is chosen: its fill, which the tiles' cut is drawn in. */
  filled?: boolean
}) {
  const { line, owner } = row
  const { stack } = line
  const found = matched.get(stack.name)
  const where = stack.workingDir || "no compose directory"
  // Which of its services a search found, said on the line in place of where
  // it lives, whoever runs it: a deployment found by its database's image
  // stood in the list with nothing to say why.
  const matches = found && found.length > 0 && (
    <span className="min-w-0 truncate">matches {found.join(", ")}</span>
  )
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <span className={compact ? MARK : MARKS}>
        {owner.project ? (
          <ProjectMark deployment={owner.project} size="sm" />
        ) : owner.kind === "dashboard" ? (
          <DashboardMark />
        ) : compact ? (
          <ProductLogo id={stackProducts(stack)[0]} size="sm" fallback={Layers} />
        ) : (
          // The ring cuts each tile from the one under it in the row's own
          // ground, which a hover washes and a choice fills; in the page's
          // ground it drew a dark ring round each tile on a marked row.
          <ProductLogos
            ids={stackProducts(stack)}
            ring={
              filled
                ? "ring-accent"
                : "ring-background group-hover:ring-row-hover group-has-aria-expanded:ring-row-hover"
            }
            room={3}
          />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <RowLink
          {...ROW_NAME}
          title={row.name === stack.name ? stack.name : `${row.name} (${stack.name})`}
          onClick={() => onOpen(stack.name)}
        >
          {row.name}
        </RowLink>
        <p className="flex h-4 min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
          {owner.kind === "deployment" && (
            <>
              <span className="shrink-0 text-foreground">
                {owner.preview ? "Preview" : "Deployment"}
              </span>
              <span aria-hidden>·</span>
              {matches || <span className="min-w-0 truncate font-mono">{stack.name}</span>}
            </>
          )}
          {owner.kind === "dashboard" && (
            <>
              <span className="shrink-0 text-foreground">This dashboard</span>
              <span aria-hidden>·</span>
              {matches || (
                <span className="min-w-0 truncate font-mono" title={where}>
                  {where}
                </span>
              )}
            </>
          )}
          {owner.kind !== "deployment" && owner.kind !== "dashboard" && (
            <>
              {!stack.managed && <span className="shrink-0 text-foreground">read-only</span>}
              {!stack.managed && <span aria-hidden>·</span>}
              {matches || (
                <span className="min-w-0 truncate font-mono" title={where}>
                  {where}
                </span>
              )}
            </>
          )}
        </p>
      </div>
    </div>
  )
}

/**
 * The state as a word, and under it what is wrong (the first failing
 * service and what it is doing) or how long it has been whole, which of it
 * is down, when it stopped, or that it never ran. A compose command in
 * flight from this list shimmers in its place.
 */
function State({
  line,
  busy,
  now,
  live = true,
  inline,
}: {
  line: StackLine
  busy?: string
  now: number
  live?: boolean
  inline?: boolean
}) {
  const { stack } = line
  const failing = line.bucket === "failing"
  const tone = failing ? "danger" : stackTone(stack.state)
  const word = failing ? "Failing" : stackLabel(stack.state)
  const detail = stateDetail(line, now)
  const status = busy ? (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium">
      <StatusDot tone="notice" />
      <TextShimmer>{`${busy}…`}</TextShimmer>
    </span>
  ) : (
    <span title={stack.summary} className="inline-flex">
      <Status tone={tone} live={live && stack.state === "running" && !failing} label={word} />
    </span>
  )
  const since = detail && (
    <span className={cn(detail.tone === "danger" && "text-destructive")}>{detail.words}</span>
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
      <p
        className="numeric truncate text-hint leading-4 text-muted-foreground"
        title={detail?.words}
      >
        {since || " "}
      </p>
    </div>
  )
}

/**
 * Each declared service as a segment of its state's tone, and under them how
 * many are up, or how many the file defines, with any container it runs that
 * the file no longer declares.
 */
function Services({ line }: { line: StackLine }) {
  const orphans = line.stack.orphans.length
  return (
    <div className="min-w-0">
      <div className="flex h-5 items-center">
        <ServiceStrip segments={line.segments} />
      </div>
      <p className="numeric truncate text-hint leading-4 text-muted-foreground">
        {servicesWords(line)}
        {orphans > 0 && (
          <span
            className="text-warning"
            title={`${line.stack.orphans.join(", ")} ${orphans === 1 ? "runs" : "run"} under this project name and ${orphans === 1 ? "is" : "are"} no longer in the compose file. A deploy removes ${orphans === 1 ? "it" : "them"}.`}
          >
            {" "}
            · {orphanWords(orphans)}
          </span>
        )}
      </p>
    </div>
  )
}

/** A leftover container is counted apart from the services the file declares, on either shape of row. */
function orphanWords(orphans: number) {
  return `${orphans} orphan${orphans === 1 ? "" : "s"}`
}

/**
 * The stack's containers' last hour of processor, added up point by point
 * from the end, so a container started half an hour ago adds to the half hour
 * it ran.
 */
function summedTrend(line: StackLine, trends: Map<string, { cpu: number[] }>) {
  const series = stackContainers(line)
    .filter((c) => c.state === "running")
    .map((c) => trends.get(c.name)?.cpu ?? [])
    .filter((cpu) => cpu.length > 1)
  if (series.length === 0) return undefined
  const length = Math.max(...series.map((cpu) => cpu.length))
  const out = new Array<number>(length).fill(0)
  for (const cpu of series) {
    const offset = length - cpu.length
    cpu.forEach((value, index) => (out[offset + index] += value))
  }
  return out
}

/** Bytes a second in and out over every running container of the stack, from the last two frames. */
function summedRate(line: StackLine, rates: Record<string, NetRate>): NetRate | undefined {
  let found = false
  const sum = { rx: 0, tx: 0 }
  for (const container of stackContainers(line)) {
    const each = rates[container.id]
    if (!each || container.state !== "running") continue
    found = true
    sum.rx += each.rx
    sum.tx += each.tx
  }
  return found ? sum : undefined
}

/** The processor its containers take together, in cores as the Containers list says it, and their last hour. */
function CpuCell({ line, trend }: { line: StackLine; trend?: number[] }) {
  if (line.stack.running === 0) return <Dash />
  if (!line.measured) return <Dash title="Waiting for a second reading" />
  const used = cores(line.cpu)
  return (
    <div
      className="flex flex-col items-end"
      title={`${percent(line.cpu)} of one core, summed over its containers`}
    >
      <span
        className={cn(
          "numeric h-5 font-mono text-body leading-5",
          used === "idle" ? "text-muted-foreground" : "text-foreground",
        )}
      >
        {used}
      </span>
      <span className="flex h-4 items-center">
        {trend ? (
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
 * The memory its containers hold together, and that as a share of the host:
 * a stack has no one limit to be measured against, and "which application is
 * using the memory" is the question the column answers.
 */
function MemoryCell({ line, hostMemory }: { line: StackLine; hostMemory?: number }) {
  if (line.stack.running === 0 || line.memory === 0) return <Dash />
  const share = hostMemory ? (line.memory / hostMemory) * 100 : undefined
  return (
    <div className="flex flex-col items-end" title="Memory, summed over its containers">
      <span className="numeric h-5 font-mono text-body leading-5">{bytes(line.memory)}</span>
      <span className="numeric text-hint leading-4 text-muted-foreground">
        {share === undefined ? " " : `${percent(share)} of host`}
      </span>
    </div>
  )
}

function NetworkCell({ line, rate: net }: { line: StackLine; rate?: NetRate }) {
  if (line.stack.running === 0 || !net) return <Dash />
  return <InOut unit="rate" layout="stacked" rx={net.rx} tx={net.tx} className="justify-end" />
}

/**
 * The ports the stack's running containers publish, the first few and how
 * many more. The tailnet offer on a loopback port is a container's, so it is
 * made only where one container publishes them all.
 */
function Ports({ line, max }: { line: StackLine; max: number }) {
  const running = stackContainers(line).filter((c) => c.state === "running")
  const ports: PortExposure[] = running.flatMap((c) => c.exposure ?? [])
  const publishers = running.filter((c) => (c.exposure ?? []).some((p) => p.hostPort))
  if (line.stack.running === 0) {
    return <span className="text-hint text-faint">—</span>
  }
  return (
    <PortList
      ports={ports}
      containerId={publishers.length === 1 ? publishers[0].id : undefined}
      max={max}
    />
  )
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
    <div role="rowgroup" aria-hidden data-slot="stack-ghosts">
      {GHOSTS.map((width, index) => (
        <div key={index} className={cn(ROW, BLEED, columns)}>
          {choosing && <span />}
          <span className="flex min-w-0 items-center gap-3">
            <span className={MARKS}>
              <Skeleton className="size-8 shrink-0 rounded-lg" />
            </span>
            <span className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className={cn("h-3 rounded-sm", width)} />
              <Skeleton className="h-2.5 w-40 rounded-sm" />
            </span>
          </span>
          <Skeleton className="h-3 w-24 rounded-sm" />
          <Skeleton className="h-1 w-full rounded-full" />
          <Skeleton className="ml-auto h-3 w-12 rounded-sm" />
          <Skeleton className="ml-auto h-3 w-14 rounded-sm" />
          <span className="hidden 2xl:block" />
          <span className="hidden 2xl:block" />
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
    <ul aria-hidden data-slot="stack-ghosts" className={RUN_BLEED}>
      {GHOSTS.slice(0, 5).map((width, index) => (
        <li key={index} className={cn("flex gap-3 py-3", RUN_ROW)}>
          <span className={MARK}>
            <Skeleton className="size-8 shrink-0 rounded-lg" />
          </span>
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

const GHOSTS = ["w-28", "w-24", "w-32", "w-20", "w-28", "w-24"]
