"use client"

import { InOut } from "@/components/in-out"
import { useArrivals } from "@/hooks/use-arrivals"
import { useClock } from "@/hooks/use-now"
import { DashboardMark } from "@/components/logo"
import { Layers } from "@/components/icons"
import { ProductLogo, ProductLogos } from "@/components/product-logo"
import { ProjectMark } from "@/components/project-mark"
import { RowLink } from "@/components/row-link"
import { PendingStatus } from "@/components/pending-status"
import { Status } from "@/components/status-dot"
import { GhostLine, NarrowInventoryGhosts, WideInventoryGhosts } from "./inventory-ghosts"
import { Skeleton } from "@/components/ui/skeleton"
import { Checkbox } from "@/components/ui/checkbox"
import { ROW_NAME } from "@/components/ui/table"
import {
  BLEED,
  ROW,
  RUN_BLEED,
  RUN_FACTS,
  RUN_NAME,
  RUN_ROW,
  rowGround,
  MissingReading,
  RUN_USAGE,
} from "@/components/docker/owned-row"
import { INVENTORY_FOCUS, InventoryHeading, SortHeading } from "@/components/docker/sort-heading"
import { VerbActions, VerbMenu } from "@/components/verbs"

import { cores } from "@/components/procs/shared"
import { bytes, percent } from "@/lib/format"
import type { PortExposure } from "@/lib/types"
import { cn } from "@/lib/utils"
import { PortList } from "@/components/docker/exposure"
import { pressInventoryRow } from "@/components/docker/shared"
import type { NetRate } from "@/components/docker/containers"
import { stackLabel, stackTone } from "@/components/docker/stack-state"
import { ServiceStrip, stackProducts } from "@/components/docker/stack-row"
import {
  useStackRowVerbs,
  type StackAct,
  type StackPending,
} from "@/components/docker/stack-actions"
import type { StackConfirm, StackRow } from "@/components/docker/stack-bulk"
import {
  choosable,
  stackDefinition,
  servicesWords,
  stackContainers,
  stateDetail,
  type StackLine,
  type StackSort,
  type StackSortKey,
} from "@/components/docker/stack-readings"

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
 * A wide row is one line across: the stack (what it is made of as its
 * services' products, or its deployment's mark, its name, and whose it is),
 * its state and what is wrong or how long it has been whole, its services as
 * a strip of their states over how many are up, the processor its containers
 * take together, their memory as a share of the host,
 * from `2xl` their network and the first port they publish, and its verbs.
 * In a compact list the same row is drawn down, its readings a line of words under
 * its state, and nothing is chosen.
 */

export type StackListProps = {
  pending: StackPending
  waiting?: string
  confirm: StackConfirm
  act: StackAct
  onOpen: (name: string) => void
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
    "xl:grid-cols-[1.25rem_minmax(0,1fr)_clamp(11rem,18%,13.5rem)_clamp(6.5rem,11.5%,8.5rem)_6.5rem_6.5rem_8.5rem] 2xl:grid-cols-[1.25rem_minmax(0,1fr)_clamp(11rem,12.5%,13.5rem)_clamp(7rem,8%,8.5rem)_6.5rem_6.5rem_7.5rem_11rem_8.5rem]",
  plain:
    "xl:grid-cols-[minmax(0,1fr)_clamp(11rem,18%,13.5rem)_clamp(6.5rem,11.5%,8.5rem)_6.5rem_6.5rem_8.5rem] 2xl:grid-cols-[minmax(0,1fr)_clamp(11rem,12.5%,13.5rem)_clamp(7rem,8%,8.5rem)_6.5rem_6.5rem_7.5rem_11rem_8.5rem]",
}

/** A fixed box for a stack's marks, so every name starts on one edge whether it is one product or four. */
const MARKS = "flex w-[4.25rem] shrink-0 items-center"
/** A narrow row's one mark, as a container's row and the stack rail draw it: the room is the readings'. */
const MARK = "flex w-8 shrink-0 items-center"

export function StackList({
  wide,
  maxPorts,
  rows,
  sort,
  onSort,
  loading,
  ...rest
}: StackListProps & {
  wide: boolean
  maxPorts: number
  rows: StackRow[]
  sort: StackSort
  onSort: (key: StackSortKey) => void
  /** Nothing has been read yet: the rows wait at their own size. */
  loading?: boolean
}) {
  const arrived = useArrivals(rows.map((row) => row.line.stack.name))
  if (!wide) {
    return (
      <div
        data-slot="stack-list"
        data-compact-inventory=""
        aria-busy={loading || undefined}
        className="@container/owned-list min-w-0"
      >
        {loading ? (
          <NarrowInventoryGhosts
            slot="stack-ghosts"
            widths={GHOSTS.slice(0, 5)}
            detail="w-40"
            lines={[NAME_LINE, PATH_LINE]}
          >
            <span className={cn(RUN_FACTS, "space-y-1.5")}>
              <GhostLine height="h-5" width="w-28" />
              <GhostLine height="h-4" width="w-44" />
              <GhostLine height="h-5" width="w-20" />
            </span>
          </NarrowInventoryGhosts>
        ) : (
          <ul aria-label="Stacks" className={RUN_BLEED}>
            {rows.map((row) => (
              <NarrowRow
                key={row.line.stack.name}
                maxPorts={maxPorts}
                row={row}
                arrived={arrived.has(row.line.stack.name)}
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
        <WideInventoryGhosts
          slot="stack-ghosts"
          widths={GHOSTS}
          columns={columns}
          choosing={choosing}
          detail="w-40"
          mark={
            <span className={MARKS}>
              <Skeleton className="size-8 shrink-0 rounded-lg" />
            </span>
          }
        >
          <Skeleton className="h-3 w-24 rounded-sm" />
          <Skeleton className="h-1 w-full rounded-full" />
          <Skeleton className="ml-auto h-3 w-12 rounded-sm" />
          <Skeleton className="ml-auto h-3 w-14 rounded-sm" />
          <span className="hidden 2xl:block" />
          <span className="hidden 2xl:block" />
        </WideInventoryGhosts>
      ) : (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: each row's name is the link a keyboard opens it by
        <div role="rowgroup" onClick={(event) => pressInventoryRow(event, rest.onOpen, "stack:")}>
          {rows.map((row) => (
            <WideRow
              key={row.line.stack.name}
              row={row}
              columns={columns}
              arrived={arrived.has(row.line.stack.name)}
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
  return (
    <InventoryHeading
      columns={columns}
      label="Choose every stack shown"
      ids={names}
      chosen={chosen}
      onChoose={onChoose}
    >
      <SortHeading label="Stack" {...by("name")} />
      <SortHeading label="State" {...by("state")} />
      <div role="columnheader">Services</div>
      <SortHeading label="CPU" {...by("cpu")} align="right" />
      <SortHeading label="Memory" {...by("memory")} align="right" />
      <div role="columnheader" className="hidden text-right 2xl:block">
        Network
      </div>
      <div role="columnheader" className="hidden 2xl:block">
        Ports
      </div>
    </InventoryHeading>
  )
}

type RowProps = StackListProps & { row: StackRow; arrived: boolean }

function useRowVerbs(row: StackRow, rest: StackListProps) {
  return useStackRowVerbs({
    stack: row.line.stack,
    label: row.name,
    own: row.owner.kind === "dashboard",
    failing: row.line.bucket === "failing",
    busy: rest.pending[row.line.stack.name] ?? rest.waiting,
    confirm: (command, question) =>
      rest.confirm(({ rows, waiting, act, pending }) => {
        const request = question(act)
        const name = row.line.stack.name
        const current = rows.find((one) => one.line.stack.name === name)
        const eligible =
          current &&
          stackDefinition(current.line.stack) === stackDefinition(row.line.stack) &&
          choosable(current.line, current.owner) &&
          (command === "restart" || command === "stop"
            ? current.line.stack.running > 0
            : current.line.stack.deployed)
        const blocked =
          waiting ||
          pending[name] ||
          (!eligible && "This stack is no longer available for this command.")
        return blocked ? { ...request, held: true, description: blocked } : request
      }),
    act: rest.act,
  })
}

function WideRow({ row, columns, arrived, ...rest }: RowProps & { columns: string }) {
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
        "group cursor-pointer transition-colors",
        INVENTORY_FOCUS,
        rowGround(chosen),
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
        <State line={line} busy={rest.pending[name]} live={rest.live} />
      </div>
      <div role="cell" className="min-w-0" data-stack-services>
        <Services line={line} />
      </div>
      <div role="cell" className="min-w-0" data-stack-cpu>
        <CpuCell line={line} />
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
        <VerbActions mode="dim" verbs={verbs} menuLabel={`More actions for ${row.name}`} />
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

const NAME_LINE = cn(
  "in-data-[compact-inventory]:h-6 in-data-[compact-inventory]:pointer-coarse:h-11",
  RUN_NAME,
  "@max-3xs/owned-list:col-span-full @max-3xs/owned-list:row-start-2",
)
const PATH_LINE =
  "col-span-full row-start-2 flex h-4 min-w-0 items-center gap-1.5 text-hint text-muted-foreground in-data-[compact-inventory]:mt-1 @max-3xs/owned-list:row-start-3"

/** A compact row: still a row, its readings a line of words. */
function NarrowRow({ row, arrived, maxPorts, ...rest }: RowProps & { maxPorts: number }) {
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
        "group transition-colors",
        rowGround(false),
        RUN_ROW,
        arrived && "animate-rise",
      )}
      onClick={(event) => pressInventoryRow(event, rest.onOpen, "stack:")}
    >
      <Identity row={row} {...rest} compact />
      <VerbMenu verbs={verbs} label={`More actions for ${row.name}`} />
      <div data-slot="stack-facts" className={cn(RUN_FACTS, "space-y-1.5")}>
        <State line={line} busy={rest.pending[name]} live={rest.live} inline />
        {/* Reserve a line even while stopped. Large text can wrap the readings. */}
        <p className={RUN_USAGE}>
          <span>
            {servicesWords(line)}
            {orphans > 0 && <span className="text-warning"> · {orphanWords(orphans)}</span>}
          </span>
          {running && line.measured && <span>{cores(line.cpu)}</span>}
          {running && line.memory !== undefined && <span>{bytes(line.memory)}</span>}
        </p>
        <div className="flex h-5 min-w-0 items-center">
          <Ports line={line} max={maxPorts} inline />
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
    <div className="flex min-w-0 flex-1 items-center gap-3 in-data-[compact-inventory]:contents">
      <span className={compact ? MARK : MARKS}>
        {owner.project ? (
          <ProjectMark deployment={owner.project} size="sm" />
        ) : owner.kind === "dashboard" ? (
          <DashboardMark />
        ) : compact ? (
          <ProductLogo id={stackProducts(stack)[0]} size="sm" fallback={Layers} />
        ) : (
          // The ring cuts each tile from the one under it in the row's own
          // ground, which a hover washes and a choice fills. Both are thin
          // whites, so the ring lays them over the page's ground as the row
          // does: alone they let the tile under show through the cut.
          <ProductLogos
            ids={stackProducts(stack)}
            ring={cn(
              "shadow-[0_0_0_2px_var(--background)]",
              filled
                ? "ring-chosen"
                : "ring-transparent group-hover:ring-row-hover group-has-aria-expanded:ring-row-hover",
            )}
            room={3}
          />
        )}
      </span>
      <div className="min-w-0 flex-1 in-data-[compact-inventory]:contents">
        <RowLink
          {...ROW_NAME}
          className={NAME_LINE}
          title={row.name === stack.name ? stack.name : `${row.name} (${stack.name})`}
          onClick={() => onOpen(stack.name)}
        >
          {row.name}
        </RowLink>
        <p className={PATH_LINE}>
          {owner.kind === "deployment" && (
            <>
              <span className="shrink-0 text-foreground">
                {owner.preview ? "Preview" : "Deployment"}
              </span>
              <span aria-hidden>·</span>
              {matches || <span className="min-w-0 truncate font-id">{stack.name}</span>}
            </>
          )}
          {owner.kind === "dashboard" && (
            <>
              <span className="shrink-0 text-foreground">This dashboard</span>
              <span aria-hidden>·</span>
              {matches || (
                <span className="min-w-0 truncate font-id" title={where}>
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
                <span className="min-w-0 truncate font-id" title={where}>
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
  live = true,
  inline,
}: {
  line: StackLine
  busy?: string
  live?: boolean
  inline?: boolean
}) {
  const { stack } = line
  const failing = line.bucket === "failing"
  const tone = failing ? "danger" : stackTone(stack.state)
  const word = failing ? "Failing" : stackLabel(stack.state)
  // "Up for" ticks between the socket's frames, and only its words are read
  // off the clock, so a row is drawn again when they change.
  const words = useClock((now) => stateDetail(line, now)?.words)
  const danger = useClock((now) => stateDetail(line, now)?.tone === "danger")
  const status = busy ? (
    <PendingStatus verb={busy} />
  ) : (
    <span title={stack.summary} className="inline-flex">
      <Status tone={tone} live={live && stack.state === "running" && !failing} label={word} />
    </span>
  )
  const since = words && <span className={cn(danger && "text-destructive")}>{words}</span>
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
      <p className="numeric truncate text-hint leading-4 text-muted-foreground" title={words}>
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

/** The total CPU use of the stack's containers, in cores. */
function CpuCell({ line }: { line: StackLine }) {
  if (line.stack.running === 0) return <MissingReading />
  if (!line.measured) return <MissingReading reason="Waiting for a second reading" />
  const used = cores(line.cpu)
  return (
    <span
      className={cn(
        "numeric block text-right font-id text-body leading-5",
        used === "idle" ? "text-muted-foreground" : "text-foreground",
      )}
      title={`${percent(line.cpu)} of one core, summed over its containers`}
    >
      {used}
    </span>
  )
}

/**
 * The memory its containers hold together, and that as a share of the host:
 * a stack has no one limit to be measured against, and "which application is
 * using the memory" is the question the column answers.
 */
function MemoryCell({ line, hostMemory }: { line: StackLine; hostMemory?: number }) {
  if (line.stack.running === 0 || line.memory === undefined) return <MissingReading />
  const share = hostMemory ? (line.memory / hostMemory) * 100 : undefined
  return (
    <div className="flex flex-col items-end" title="Memory, summed over its containers">
      <span className="numeric h-5 font-id text-body leading-5">{bytes(line.memory)}</span>
      <span className="numeric text-hint leading-4 text-muted-foreground">
        {share === undefined ? " " : `${percent(share)} of host`}
      </span>
    </div>
  )
}

function NetworkCell({ line, rate: net }: { line: StackLine; rate?: NetRate }) {
  if (line.stack.running === 0 || !net) return <MissingReading />
  return <InOut unit="rate" layout="stacked" rx={net.rx} tx={net.tx} className="justify-end" />
}

/**
 * The ports the stack's running containers publish, the first few and how
 * many more. The tailnet offer on a loopback port is a container's, so it is
 * made only where one container publishes them all.
 */
function Ports({ line, max, inline }: { line: StackLine; max: number; inline?: boolean }) {
  const running = stackContainers(line).filter((c) => c.state === "running")
  const ports: PortExposure[] = running.flatMap((c) => c.exposure ?? [])
  const publishers = running.filter((c) => (c.exposure ?? []).some((p) => p.hostPort))
  if (line.stack.running === 0) {
    // Under no heading a dash alone says nothing, so there it is in words.
    return (
      <span className={cn("text-hint", inline ? "text-muted-foreground" : "text-faint")}>
        {inline ? "No ports while stopped" : "—"}
      </span>
    )
  }
  return (
    <PortList
      ports={ports}
      containerId={publishers.length === 1 ? publishers[0].id : undefined}
      max={max}
    />
  )
}

const GHOSTS = ["w-28", "w-24", "w-32", "w-20", "w-28", "w-24"]
