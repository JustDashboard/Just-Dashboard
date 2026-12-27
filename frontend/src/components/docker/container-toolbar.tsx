"use client"

import { ChevronDown, Cross } from "@/components/icons"
import { ChipStrip, FilterChip } from "@/components/chips"
import { FilterChoices } from "@/components/filter-choices"
import { StreamState } from "@/components/live-figure"
import { Status } from "@/components/status-dot"
import { SearchInput } from "@/components/search-input"
import { Segments } from "@/components/segments"
import { ListToolbar } from "@/components/toolbar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { SocketState } from "@/hooks/use-socket"
import { hueFor, LANES } from "@/lib/hue"
import { cn } from "@/lib/utils"
import type { ContainerBucket, ContainerOwner, OwnerKind } from "@/components/docker/containers"

/** The state chips, in the order they are asked about; the toned ones only while there is one. */
const STATES: { value: ContainerBucket; label: string; tone?: "danger" | "warning" }[] = [
  { value: "running", label: "Running" },
  { value: "failing", label: "Failing", tone: "danger" },
  { value: "starting", label: "Starting", tone: "warning" },
  { value: "paused", label: "Paused" },
  { value: "stopped", label: "Stopped" },
]

const DOT: Record<ContainerBucket, string> = {
  running: "bg-success",
  failing: "bg-destructive",
  starting: "bg-warning",
  paused: "bg-muted-foreground",
  stopped: "bg-faint",
}

export type ListView = "list" | "projects"

const KIND_HEADS: { kind: OwnerKind; label: string }[] = [
  { kind: "deployment", label: "Deployments" },
  { kind: "stack", label: "Compose projects" },
  { kind: "dashboard", label: "This dashboard" },
  { kind: "standalone", label: "No project" },
]

/**
 * What narrows the list, on the page's own ground above it, in
 * `ListToolbar`'s order. The search opens the first line, and at its far end
 * how many are shown while anything narrows them, whether the list is cut
 * into its projects (only where there are projects to cut it into) and
 * whether the readings are live. The chips take the line under it: the state
 * chips that count and narrow, the project a container belongs to (a menu,
 * because a server with twenty deployments had twenty chips), and Clear.
 */
export function ContainerToolbar({
  query,
  onQuery,
  counts,
  state,
  onState,
  owners,
  owner,
  onOwner,
  view,
  onView,
  connection,
  stale,
  shown,
  total,
  loaded,
  failed,
  manyOwners = true,
  onClear,
}: {
  query: string
  onQuery: (query: string) => void
  counts: Record<ContainerBucket, number>
  state: ContainerBucket | ""
  onState: (state: ContainerBucket | "") => void
  owners: { owner: ContainerOwner; count: number }[]
  /** The chosen owner's key, or "" for every one. */
  owner: string
  onOwner: (key: string) => void
  view: ListView
  onView: (view: ListView) => void
  connection: SocketState
  /**
   * The feed stopped (`useFeedDropped`): closed past its grace, or open and
   * silent past its own pace, as a hung daemon leaves it.
   */
  stale?: boolean
  shown: number
  total: number
  /** A list has arrived: until then no count is said, since none is known. */
  loaded: boolean
  /** No list will come (the socket and the read both failed): nothing waits for one. */
  failed?: boolean
  /** More than one owner when the list last landed: the toggle's room is held only then. */
  manyOwners?: boolean
  onClear: () => void
}) {
  const narrowed = query.trim() !== "" || state !== "" || owner !== ""
  const said = loaded && narrowed
  const chosen = owners.find((each) => each.owner.key === owner)?.owner
  return (
    <ListToolbar
      search={
        <SearchInput
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          aria-label="Search containers"
          placeholder="Name, image or project"
        />
      }
      actions={
        <div className="flex shrink-0 items-center gap-4">
          {/* Said only while narrowed: the identity line already says how
              many there are, and a bare figure beside it was the same count
              again, with no noun for a screen reader. Its room is held from
              `sm` whether it is said or not, and the toggle's from the first
              paint where the list last had owners to cut it into, so the
              first line does not wrap under the list when the list lands or
              a key narrows it (a tablet's width, the sidebar open). On a
              phone it comes after Live, so Live stays where it was. */}
          <span
            aria-hidden={said ? undefined : true}
            className="numeric text-hint text-muted-foreground max-sm:order-last sm:min-w-32 sm:text-right"
          >
            {said ? `${shown} of ${total} shown` : ""}
          </span>
          {/* Cut into projects only where there is more than one: one group
              round everything is the list with a heading over it. Before the
              list it stands unpressable where the list had owners last time,
              so its room is there already; not beside a list that could not
              be read. */}
          {((!loaded && !failed && manyOwners) || owners.length > 1) && (
            <Segments
              label="Show"
              value={view}
              onChange={onView}
              disabled={!loaded}
              options={[
                { value: "list", label: "List" },
                { value: "projects", label: "By project" },
              ]}
              className="max-md:hidden"
            />
          )}
          {stale ? (
            <Status
              tone="warning"
              label="Not updating"
              title="The containers' live feed has stopped: its connection dropped, or Docker stopped answering. The list is the last it sent."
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
          <FilterChoices<ContainerBucket | "">
            all={{ value: "", label: "All containers", count: loaded ? total : undefined }}
            value={state}
            onChange={onState}
            options={STATES.filter(
              ({ value }) => value === "running" || counts[value] > 0 || state === value,
            ).map(({ value, label, tone }) => ({
              value,
              label,
              count: loaded ? counts[value] : undefined,
              danger: tone === "danger",
              warning: tone === "warning",
              mark: (
                <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[value])} />
              ),
            }))}
          />
          {owners.length > 1 && (
            <ProjectMenu
              owners={owners}
              owner={owner}
              chosen={chosen}
              total={total}
              onOwner={onOwner}
            />
          )}
          {narrowed && (
            // An action, not a filter that is on: the outline every chip has
            // at rest, and no pressed state for a reader to hear.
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
 * The project a container belongs to, as a menu of every owner by kind, each
 * with its count. Its trigger keeps the chosen chip's face while one is
 * chosen, but it is a menu button, not a toggle: no `aria-pressed` beside
 * the menu's own `aria-expanded`, and the chosen project is in its name.
 */
function ProjectMenu({
  owners,
  owner,
  chosen,
  total,
  onOwner,
}: {
  owners: { owner: ContainerOwner; count: number }[]
  owner: string
  chosen?: ContainerOwner
  total: number
  onOwner: (key: string) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip
          selected={owner !== ""}
          aria-pressed={undefined}
          aria-label={chosen ? `Project: ${chosen.name}` : "Project: every project"}
        >
          {chosen?.kind === "stack" && <Hue name={chosen.name} />}
          <span className="max-w-40 truncate">{chosen ? chosen.name : "Every project"}</span>
          <ChevronDown aria-hidden className="size-3" />
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56 overflow-y-auto">
        <DropdownMenuRadioGroup value={owner} onValueChange={onOwner}>
          <DropdownMenuRadioItem value="">
            Every project
            <span className="numeric ml-auto pl-4 text-hint text-muted-foreground">{total}</span>
          </DropdownMenuRadioItem>
          {KIND_HEADS.map(({ kind, label }) => {
            const ofKind = owners.filter((each) => each.owner.kind === kind)
            if (ofKind.length === 0) return null
            return (
              <div key={kind} role="group" aria-label={label}>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-hint font-normal text-faint">
                  {label}
                </DropdownMenuLabel>
                {ofKind.map((each) => (
                  <DropdownMenuRadioItem key={each.owner.key} value={each.owner.key}>
                    {each.owner.kind === "stack" && <Hue name={each.owner.name} />}
                    <span className="truncate">{each.owner.name}</span>
                    <span className="numeric ml-auto pl-4 text-hint text-muted-foreground">
                      {each.count}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </div>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A compose project's lane hue, the swatch its rows and chips carry. */
function Hue({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: hueFor(name, LANES) }}
    />
  )
}
