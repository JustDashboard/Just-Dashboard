"use client"

import { RX, TX } from "@/components/in-out"
import { useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { LockClosed, NetworkDevice, Slash, Warning } from "@/components/icons"
import { membersKnown } from "@/lib/docker-networks"
import { useColumnWidth } from "@/hooks/use-column-width"
import { rate } from "@/lib/format"
import type { Container, DockerNetwork, NetworkDetail, RemoteTask } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Explain } from "@/components/explain"
import { DimActions, IconAction } from "@/components/icon-action"
import { DashboardMark } from "@/components/logo"
import { PaneHeader } from "@/components/panel"
import { ProductLogo, containerProduct } from "@/components/product-logo"
import { SearchInput } from "@/components/search-input"
import { EmptyNote, EmptyState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { INTERACTIVE, ROW_NAME } from "@/components/ui/table"

import { CONFIGURATION_HEADER } from "./detail-views"
import type { ContainerTraffic } from "@/components/docker/network-members"
import {
  bareAddress,
  filterMembers,
  memberCount,
  memberNames,
  networkHref,
  resolvesNames,
  type MemberReading,
} from "@/components/docker/networks"

/**
 * Who is on a network, as a list that is the pane: a strip with a filter and
 * the count where it says something (Attach is the head's, one press away on
 * every view, so the strip does not say it again), over a table whose
 * heading holds to the top as it scrolls (D7, drawn as the Containers list
 * is). With 696px of pane width a row is one line across, read down its columns in the
 * order a reader asks about a member: which container, at what address, by
 * which names, what else it joins this network to, how it is, and where the
 * pane has the room, what it moves.
 * In less space it is two lines (name and state, then address and names) and
 * nothing scrolls sideways.
 *
 * Every row is one height in every state: stopped, unread, its names still
 * on their way. A row opens its container in the same tab; the name is the
 * button a keyboard opens it by.
 *
 * The page gives it the sheet's width and the height left under the view
 * strip (`flex min-h-0 flex-1 flex-col`); it draws no frame of its own and
 * owns its scrolling.
 */
export function NetworkMembersTab({
  network,
  detail,
  inspectFailed,
  members,
  traffic,
  containers,
  canAttach,
  canDetach,
  onAttach,
  onDetach,
  className,
}: {
  network: DockerNetwork
  /** The network's inspect: until it lands the names are not known, and it alone says what failed. */
  detail?: NetworkDetail
  inspectFailed: boolean
  members: MemberReading[]
  traffic: Map<string, ContainerTraffic>
  containers: Map<string, Container>
  canAttach: boolean
  canDetach: boolean
  onAttach: () => void
  onDetach: (member: MemberReading) => void
  className?: string
}) {
  const [query, setQuery] = useState("")
  const named = resolvesNames(network)
  const namesState = detail ? "ready" : inspectFailed ? "failed" : "loading"
  const known = membersKnown(network)
  const shown = useMemo(() => filterMembers(members, query, named), [members, query, named])
  const count = known && members.length > 0 ? memberCount(members, shown.length) : ""
  const filter = useRef<HTMLInputElement>(null)
  const [scroller, width] = useColumnWidth()
  const remote = detail?.remote ?? []
  const row: RowProps = {
    named,
    namesState,
    traffic,
    containers,
    canDetach,
    onDetach,
  }

  return (
    <div
      data-slot="network-members"
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}
    >
      {/* Over nothing the strip would be an empty band: nothing to filter or count. */}
      {(members.length > 0 || remote.length > 0) && (
        <PaneHeader className={CONFIGURATION_HEADER}>
          {members.length > 0 && (
            <SearchInput
              ref={filter}
              clearable
              stopEscape
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter members"
              aria-label="Filter the members by name, address or network"
              containerClassName="min-w-0 flex-1 basis-40 max-sm:basis-40 sm:max-w-72"
            />
          )}
          {count && (
            <span
              data-slot="member-count"
              role="status"
              className="numeric shrink-0 text-hint text-muted-foreground"
            >
              {count}
            </span>
          )}
          {remote.length > 0 && <RemoteCount tasks={remote} />}
        </PaneHeader>
      )}

      {!known && (
        <NoticeLine
          words="Members unread"
          reason={`Docker listed the network but not the containers on it, so it is not shown as unused and cannot be removed until a refresh reads them${network.membersError ? `: ${network.membersError}` : "."}`}
        />
      )}
      {detail?.membersError && (
        <NoticeLine
          words="Details unread"
          reason={`Docker listed who is attached but not the containers themselves, so their states and other networks are unknown: ${detail.membersError}`}
        />
      )}

      <div
        ref={scroller}
        data-slot="member-scroller"
        className="@container min-h-0 flex-1 overflow-y-auto px-(--focus-inset)"
      >
        {members.length === 0 ? (
          known && (
            <EmptyState
              icon={NetworkDevice}
              title="Nothing attached"
              // The pane is the frame: a dashed box flush with the sheet's
              // edges would be a frame in a frame.
              className="border-0 py-12"
              action={
                // Outline: the head's Attach is the page's one brand-faced command.
                canAttach && (
                  <Button size="sm" variant="outline" onClick={onAttach}>
                    Attach
                  </Button>
                )
              }
            />
          )
        ) : shown.length === 0 ? (
          <EmptyNote
            action={{
              label: "Clear filter",
              onClick: () => {
                setQuery("")
                filter.current?.focus()
              },
            }}
          >
            Nothing matches this filter
          </EmptyNote>
        ) : width >= 696 ? (
          <WideTable members={shown} {...row} />
        ) : (
          <NarrowList members={shown} {...row} />
        )}
      </div>
    </div>
  )
}

type NamesState = "loading" | "ready" | "failed"

type RowProps = {
  named: boolean
  namesState: NamesState
  traffic: Map<string, ContainerTraffic>
  containers: Map<string, Container>
  canDetach: boolean
  onDetach: (member: MemberReading) => void
}

/**
 * One template for the heading and every row, so the columns line up:
 * Container, Address, Answers to (only where the network resolves names),
 * Also on, State, Traffic, and the row's verb. Traffic is a column only where
 * the pane itself is 64rem wide: the columns follow the pane, not the window,
 * so a pane with something beside it never pushes a column off its edge.
 */
const COLUMNS = {
  named:
    "grid-cols-[minmax(9rem,1.3fr)_7.5rem_minmax(7rem,1fr)_minmax(6rem,0.8fr)_6rem_2rem] @5xl:grid-cols-[minmax(11rem,1.3fr)_8.5rem_minmax(9rem,1fr)_minmax(8rem,0.8fr)_7rem_10.5rem_2.5rem]",
  plain:
    "grid-cols-[minmax(9rem,1.4fr)_7.5rem_minmax(6rem,1fr)_6rem_2rem] @5xl:grid-cols-[minmax(11rem,1.4fr)_8.5rem_minmax(8rem,1fr)_7rem_10.5rem_2.5rem]",
}

/** 48px: one line, its padding and the hairline under it, in every state. */
const ROW = "grid h-12 items-center gap-x-3 border-b border-hairline"

function WideTable({ members, ...row }: RowProps & { members: MemberReading[] }) {
  const router = useRouter()
  const columns = row.named ? COLUMNS.named : COLUMNS.plain
  return (
    <div role="table" aria-label="Containers on this network" className="min-w-0">
      <div role="rowgroup" className="sticky top-0 z-raised bg-card">
        <div
          role="row"
          className={cn(ROW, "h-9 text-hint font-medium text-muted-foreground", columns)}
        >
          <div role="columnheader">Container</div>
          <div role="columnheader">Address</div>
          {row.named && <div role="columnheader">Answers to</div>}
          <div role="columnheader">Also on</div>
          <div role="columnheader">State</div>
          <div role="columnheader" className="hidden @5xl:block">
            Traffic
          </div>
          <div role="columnheader">
            <span className="sr-only">Actions</span>
          </div>
        </div>
      </div>
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: each row's name is the link a keyboard opens it by */}
      <div
        role="rowgroup"
        onClick={(event) => pressRow(event, (id) => router.push(containerHref({ id })))}
      >
        {members.map((member) => (
          <WideRow key={member.id} member={member} columns={columns} {...row} />
        ))}
      </div>
    </div>
  )
}

function WideRow({
  member,
  columns,
  named,
  namesState,
  traffic,
  containers,
  canDetach,
  onDetach,
}: RowProps & { member: MemberReading; columns: string }) {
  const reading = traffic.get(member.id)
  return (
    <div
      role="row"
      data-workspace-item={member.id}
      data-workspace-name={member.name}
      data-slot="member-row"
      className={cn(
        ROW,
        columns,
        "group cursor-pointer transition-colors hover:bg-row-hover has-aria-expanded:bg-row-hover",
        // A control reached going up stops below the heading held to the top.
        "[&_:is(a,button)]:scroll-mt-10",
      )}
    >
      <div role="cell" className="min-w-0">
        <Identity member={member} container={containers.get(member.id)} />
      </div>
      <div role="cell" className="min-w-0">
        <Address member={member} />
      </div>
      {named && (
        <div role="cell" className="min-w-0">
          <Names member={member} namesState={namesState} />
        </div>
      )}
      <div role="cell" className="min-w-0">
        <AlsoOn member={member} />
      </div>
      <div role="cell" className="min-w-0">
        <Status state={member.state} label={member.state} className="font-normal" truncate />
      </div>
      <div role="cell" className="hidden min-w-0 @5xl:block">
        <Traffic member={member} reading={reading} />
      </div>
      <div role="cell" className="flex justify-end">
        {canDetach && <Detach member={member} onDetach={onDetach} />}
      </div>
    </div>
  )
}

/**
 * In less space, a row drawn down: the name with its state, then its address and
 * the names it answers to. Two lines on every row and every width, so a
 * member is as tall stopped as running and before its names are read.
 */
function NarrowList({ members, ...row }: RowProps & { members: MemberReading[] }) {
  const router = useRouter()
  return (
    <ul aria-label="Containers on this network" className="min-w-0">
      {members.map((member) => (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: the row's name is the link a keyboard opens it by
        <li
          key={member.id}
          data-workspace-item={member.id}
          data-workspace-name={member.name}
          data-slot="member-row"
          className="group flex h-16 min-w-0 cursor-pointer items-center gap-3 border-b border-hairline transition-colors hover:bg-row-hover has-aria-expanded:bg-row-hover"
          onClick={(event) => pressRow(event, (id) => router.push(containerHref({ id })))}
        >
          <Mark member={member} container={row.containers.get(member.id)} />
          <div className="min-w-0 flex-1">
            <div className="flex h-6 min-w-0 items-center gap-2">
              <Name member={member} />
              <Status
                state={member.state}
                label={member.state}
                className="ml-auto shrink-0 text-hint font-normal"
              />
            </div>
            <div className="flex h-5 min-w-0 items-center gap-2 text-hint">
              <span className="max-w-[60%] min-w-0 shrink-0">
                <Address member={member} />
              </span>
              {row.named && (
                <span className="min-w-0 flex-1">
                  <Names member={member} namesState={row.namesState} />
                </span>
              )}
            </div>
          </div>
          {row.canDetach && <Detach member={member} onDetach={row.onDetach} />}
        </li>
      ))}
    </ul>
  )
}

function containerHref(member: Pick<MemberReading, "id">) {
  return `/docker/containers/${encodeURIComponent(member.id)}`
}

/**
 * A press on a row's surface opens its container. A press on a control in
 * the row (its name, a network, a `+n`, the detach), or one that ends a text
 * selection, is left alone; so is one in a popover the row opened, which
 * React still hands up through it.
 */
function pressRow(event: React.MouseEvent<HTMLElement>, open: (id: string) => void) {
  const target = event.target as HTMLElement
  if (!event.currentTarget.contains(target)) return
  if (target.closest(INTERACTIVE)) return
  if (window.getSelection()?.toString()) return
  const row = target.closest<HTMLElement>("[data-workspace-item]")
  if (row?.dataset.workspaceItem) open(row.dataset.workspaceItem)
}

function Mark({ member, container }: { member: MemberReading; container?: Container }) {
  return member.dashboard ? (
    <DashboardMark />
  ) : (
    <ProductLogo id={container ? containerProduct(container) : "docker"} size="sm" />
  )
}

function Name({ member }: { member: MemberReading }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Link
        {...ROW_NAME}
        href={containerHref(member)}
        title={member.name}
        className="min-w-0 truncate rounded-sm text-body font-medium focus-ring hover:underline"
      >
        {member.name}
      </Link>
      {member.dashboard && <Tag className="max-w-1/2 truncate">This dashboard</Tag>}
      {member.ingress && <Tag className="max-w-1/2 truncate">Shared ingress</Tag>}
    </span>
  )
}

function Identity({ member, container }: { member: MemberReading; container?: Container }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <Mark member={member} container={container} />
      <Name member={member} />
    </span>
  )
}

/** Keep the full IPv6 address reachable on touch, even when only IPv4 fits. */
function Address({ member }: { member: MemberReading }) {
  const first = bareAddress(member.ipv4 || member.ipv6)
  const second = member.ipv4 && member.ipv6 ? bareAddress(member.ipv6) : undefined
  if (!first) {
    return (
      <span
        className="font-mono text-hint text-faint"
        title={member.state === "running" ? "No address" : "No address while stopped"}
      >
        —
      </span>
    )
  }
  const style = "block truncate font-mono text-hint text-foreground"
  if (!member.ipv6) return <span className={style}>{first}</span>
  return (
    <Explain
      face="term"
      label={`Addresses for ${member.name}`}
      className={cn(style, "max-w-full")}
      tip={
        <span className="block font-mono break-all">
          {first}
          {second && <span className="block">{second}</span>}
        </span>
      }
    >
      {first}
    </Explain>
  )
}

/**
 * The names it answers to beyond its own, which the Container column already
 * says: the first as a tag and the rest behind a `+n` (two tags in one column
 * squeezed each other to a few letters). Nothing when its own is the only one.
 * A skeleton of one line until read.
 */
function Names({ member, namesState }: { member: MemberReading; namesState: NamesState }) {
  if (namesState === "failed") return <Tag tone="warning">unread</Tag>
  if (member.unread) {
    return (
      <Tag tone="warning" title="Its own inspect failed, so the names it answers to are unknown">
        unread
      </Tag>
    )
  }
  if (namesState === "loading") {
    return (
      <span data-slot="member-names" aria-hidden className="flex h-5 items-center">
        <Skeleton className="h-3 w-20 rounded-sm" />
      </span>
    )
  }
  const names = memberNames(member)
  const extra = names.filter((name) => name !== member.name)
  if (extra.length === 0) return null
  return (
    <span
      data-slot="member-names"
      className="flex min-w-0 items-center gap-1"
      aria-label={`Answers to ${names.join(", ")}`}
    >
      <Tag mono className="min-w-0 shrink" title={extra[0]}>
        <span className="truncate">{extra[0]}</span>
      </Tag>
      {extra.length > 1 && (
        <More label={`Every name ${member.name} answers to`} count={extra.length - 1}>
          <ul className="flex flex-col gap-0.5 px-2 py-1.5 font-mono text-hint">
            {names.map((name) => (
              <li key={name} className="wrap-anywhere">
                {name}
              </li>
            ))}
          </ul>
        </More>
      )}
    </span>
  )
}

/** Its other networks, each a way to that network's page: the first, then a `+n`. */
function AlsoOn({ member }: { member: MemberReading }) {
  const [first, ...rest] = member.others
  if (!first) return null
  const link = "min-w-0 truncate rounded-sm font-mono text-hint focus-ring hover:underline"
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Link href={networkHref(first)} className={cn(link, "text-foreground")} title={first}>
        {first}
      </Link>
      {rest.length > 0 && (
        <More label={`Every other network ${member.name} is on`} count={rest.length}>
          <ul className="flex flex-col">
            {member.others.map((name) => (
              <li key={name}>
                <Link
                  href={networkHref(name)}
                  className="block rounded-md px-2 py-1.5 font-mono text-hint wrap-anywhere focus-ring hover:bg-row-hover"
                >
                  {name}
                </Link>
              </li>
            ))}
          </ul>
        </More>
      )}
    </span>
  )
}

/** A quiet `+n` that opens the whole list, so the row stays one line. */
function More({
  label,
  count,
  children,
}: {
  label: string
  count: number
  children: React.ReactNode
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`+${count} more: ${label}`}
          className="numeric flex h-6 min-w-6 shrink-0 items-center justify-center rounded-sm text-hint text-muted-foreground focus-ring hover:text-foreground"
        >
          +{count}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        className="max-h-64 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto p-1"
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}

/** In and out now, while it runs and Docker has measured it. */
function Traffic({ member, reading }: { member: MemberReading; reading?: ContainerTraffic }) {
  if (member.state !== "running" || !reading) return null
  return (
    <span className="numeric block truncate text-hint">
      <span style={{ color: RX }}>↓ {rate(reading.rx)}</span>{" "}
      <span style={{ color: TX }}>↑ {rate(reading.tx)}</span>
    </span>
  )
}

/**
 * Detach, quiet until the row is hovered or focused. The dashboard's own
 * containers and the shared ingress are refused by the server too; for them
 * the reason stands where the verb would, focusable and not `disabled`, so it
 * is reachable by keyboard and under the pointer.
 */
function Detach({
  member,
  onDetach,
}: {
  member: MemberReading
  onDetach: (member: MemberReading) => void
}) {
  const guard = guardedMember(member)
  return (
    <DimActions>
      {guard ? (
        <IconAction
          label={guard}
          aria-disabled
          className="text-muted-foreground"
          onClick={() => undefined}
        >
          <LockClosed />
        </IconAction>
      ) : (
        <IconAction label={`Detach ${member.name}`} onClick={() => onDetach(member)}>
          <Slash />
        </IconAction>
      )}
    </DimActions>
  )
}

/** Why a member offers no detach: its owner put it there. */
export function guardedMember(member: Pick<MemberReading, "dashboard" | "ingress">) {
  if (member.dashboard) return "Part of the dashboard itself: never detached here"
  if (member.ingress)
    return "The shared public Caddy: deployment routes reach their containers through it"
  return undefined
}

/** One warning line under the strip, its reason behind the mark beside it. */
function NoticeLine({ words, reason }: { words: string; reason: string }) {
  return (
    <p
      data-slot="member-notice"
      className="flex h-9 shrink-0 items-center gap-2 border-b border-hairline px-(--focus-inset) text-hint text-warning"
    >
      <Warning aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{words}</span>
      <Explain label={`Why: ${words}`}>{reason}</Explain>
    </p>
  )
}

/** A swarm overlay's tasks on other nodes: on the network, not on this server. */
function RemoteCount({ tasks }: { tasks: RemoteTask[] }) {
  return (
    <span className="shrink-0 text-hint text-muted-foreground" data-slot="member-remote">
      <Explain face="term" label="Tasks on other nodes" tip={<RemoteList tasks={tasks} />}>
        {tasks.length} on other nodes
      </Explain>
    </span>
  )
}

function RemoteList({ tasks }: { tasks: RemoteTask[] }) {
  return (
    <ul className="flex flex-col gap-0.5 font-mono text-hint">
      {tasks.map((task) => (
        <li key={task.name} className="truncate">
          {task.name}
          {task.ipv4 && <span className="text-muted-foreground"> {task.ipv4}</span>}
          {task.node && <span className="text-muted-foreground"> on {task.node}</span>}
        </li>
      ))}
    </ul>
  )
}
