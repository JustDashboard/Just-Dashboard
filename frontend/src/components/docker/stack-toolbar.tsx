"use client"

import { ChevronDown, Cross } from "@/components/icons"
import { ChipStrip, FilterChip } from "@/components/chips"
import { FilterChoices } from "@/components/filter-choices"
import { StreamState } from "@/components/live-figure"
import { Status } from "@/components/status-dot"
import { SearchInput } from "@/components/search-input"
import { ListToolbar } from "@/components/toolbar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { SocketState } from "@/hooks/use-socket"
import { cn } from "@/lib/utils"
import { STACK_KINDS, type StackBucket, type StackKind } from "@/components/docker/stack-readings"

/** The state chips, in the order they are asked about; the toned one only while there is one. */
const STATES: { value: StackBucket; label: string; tone?: "danger" }[] = [
  { value: "running", label: "Running" },
  { value: "failing", label: "Failing", tone: "danger" },
  { value: "stopped", label: "Stopped" },
  { value: "finished", label: "Finished" },
  { value: "undeployed", label: "Not deployed" },
]

const DOT: Record<StackBucket, string> = {
  running: "bg-success",
  failing: "bg-destructive",
  stopped: "bg-faint",
  // Done, not down: the stopped grey, and the chip's word says which.
  finished: "bg-faint",
  undeployed: "bg-muted-foreground/30",
}

const KIND_WORDS: Record<StackKind, string> = {
  deployment: "Deployments",
  stack: "Compose projects",
  dashboard: "This dashboard",
}

/**
 * What narrows the list, on the page's own ground above it, in the Containers
 * toolbar's order (`ContainerToolbar`): the search, and at the line's far end
 * how many are shown while anything narrows them and whether the readings are
 * live; under it the state chips that count and narrow, who runs the stacks
 * (a menu, offered only where there is more than one kind of them), and
 * Clear.
 *
 * Where the Containers page offers List and By project, this has nothing:
 * every stack is a project already.
 */
export function StackToolbar({
  query,
  onQuery,
  counts,
  state,
  onState,
  kinds,
  kind,
  onKind,
  connection,
  stale,
  shown,
  total,
  loaded,
  onClear,
}: {
  query: string
  onQuery: (query: string) => void
  counts: Record<StackBucket, number>
  state: StackBucket | ""
  onState: (state: StackBucket | "") => void
  /** How many stacks of each kind there are. */
  kinds: Record<StackKind, number>
  kind: StackKind | ""
  onKind: (kind: StackKind | "") => void
  connection: SocketState
  /** The containers' feed stopped, so the readings are its last. */
  stale?: boolean
  shown: number
  total: number
  loaded: boolean
  onClear: () => void
}) {
  const narrowed = query.trim() !== "" || state !== "" || kind !== ""
  const said = loaded && narrowed
  const present = STACK_KINDS.filter((each) => kinds[each] > 0)
  return (
    <ListToolbar
      search={
        <SearchInput
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          aria-label="Search stacks"
          placeholder="Stack, service or image"
        />
      }
      actions={
        <div className="flex shrink-0 items-center gap-4">
          {/* Said only while narrowed, its room held from `sm` either way, so
              the line does not move when a key narrows the list. */}
          <span
            aria-hidden={said ? undefined : true}
            className="numeric text-hint text-muted-foreground max-sm:order-last sm:min-w-32 sm:text-right"
          >
            {said ? `${shown} of ${total} shown` : ""}
          </span>
          {stale ? (
            <Status
              tone="warning"
              label="Not updating"
              title="The containers' live feed has stopped: its connection dropped, or Docker stopped answering. The readings are the last it sent."
            />
          ) : (
            <StreamState connection={connection} />
          )}
        </div>
      }
      chips={
        <ChipStrip
          role="group"
          aria-label="Filters"
          bleed={false}
          className="max-sm:flex-wrap max-sm:gap-y-4 max-sm:overflow-visible"
        >
          <FilterChoices<StackBucket | "">
            all={{ value: "", label: "All stacks", count: loaded ? total : undefined }}
            value={state}
            onChange={onState}
            options={STATES.filter(
              ({ value }) => value === "running" || counts[value] > 0 || state === value,
            ).map(({ value, label, tone }) => ({
              value,
              label,
              count: loaded ? counts[value] : undefined,
              danger: tone === "danger",
              mark: (
                <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[value])} />
              ),
            }))}
          />
          {(present.length > 1 || kind !== "") && (
            <KindMenu kinds={kinds} kind={kind} total={total} onKind={onKind} present={present} />
          )}
          {narrowed && (
            <FilterChip aria-label="Clear every filter" onClick={onClear}>
              Clear
              <Cross aria-hidden className="size-3" />
            </FilterChip>
          )}
        </ChipStrip>
      }
    />
  )
}

/**
 * Who runs the stacks, as a menu with each kind's count: Deploy's own
 * projects, the compose projects found on the server, and the dashboard. A
 * menu button, not a toggle, as the Containers page's project menu is: the
 * chosen kind is in its name.
 */
function KindMenu({
  kinds,
  kind,
  total,
  onKind,
  present,
}: {
  kinds: Record<StackKind, number>
  kind: StackKind | ""
  total: number
  onKind: (kind: StackKind | "") => void
  present: StackKind[]
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip
          selected={kind !== ""}
          aria-pressed={undefined}
          aria-label={kind ? `Kind: ${KIND_WORDS[kind]}` : "Kind: every stack"}
        >
          <span className="max-w-40 truncate">{kind ? KIND_WORDS[kind] : "Every stack"}</span>
          <ChevronDown aria-hidden className="size-3" />
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuRadioGroup
          value={kind}
          onValueChange={(next) => onKind(next as StackKind | "")}
        >
          <DropdownMenuRadioItem value="">
            Every stack
            <span className="numeric ml-auto pl-4 text-hint text-muted-foreground">{total}</span>
          </DropdownMenuRadioItem>
          {present.map((each) => (
            <DropdownMenuRadioItem key={each} value={each}>
              {KIND_WORDS[each]}
              <span className="numeric ml-auto pl-4 text-hint text-muted-foreground">
                {kinds[each]}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
