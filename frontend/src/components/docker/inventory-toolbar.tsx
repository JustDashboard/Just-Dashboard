"use client"

import { ChipStrip, FilterChip } from "@/components/chips"
import { ArrowDown, ArrowUp, ArrowUpDown, Cross } from "@/components/icons"
import { StreamState } from "@/components/live-figure"
import { SearchInput } from "@/components/search-input"
import { Status } from "@/components/status-dot"
import { ListToolbar } from "@/components/toolbar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { SocketState } from "@/hooks/use-socket"
import { useBreakpoint } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"

type Inventory = "containers" | "images" | "stacks" | "volumes"

const SEARCH = {
  containers: ["Search containers", "Name, image or project"],
  stacks: ["Search stacks", "Stack, service or image"],
  images: ["Find images", "Name, version or id"],
  volumes: ["Find volumes", "Volume, container or path"],
}

/** Search keeps its place through the first read. Only a narrow list needs
 * the menu equivalent of its sortable headings. Each inventory supplies its
 * own filter choices and actions; Clear does not change the order or view. */
export function InventoryToolbar({
  inventory,
  query,
  onQuery,
  sort,
  actions,
  stream,
  children,
  onClear,
}: {
  inventory: Inventory
  query: string
  onQuery: (value: string) => void
  sort: React.ReactNode
  actions: React.ReactNode
  /** Whether the readings are live: beside the actions, or after a phone's chips, where it had a line to itself. */
  stream?: React.ReactNode
  children: React.ReactNode
  onClear?: () => void
}) {
  const [label, placeholder] = SEARCH[inventory]
  const roomy = useBreakpoint("sm")
  return (
    <ListToolbar
      className="@container/inventory"
      search={
        // Each inventory's Workspace keeps both the search and the choice
        // on Escape during a bulk run. An explicit clear still changes the list.
        <SearchInput
          clearable="button"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          aria-label={label}
          placeholder={placeholder}
        />
      }
      actions={
        stream ? (
          <div className="flex min-w-0 flex-wrap items-center gap-4">
            {actions}
            {roomy && stream}
          </div>
        ) : (
          actions
        )
      }
      chips={
        <ChipStrip
          role="group"
          aria-label="Filters"
          bleed={false}
          // A chip at a line break still reaches into the gap on its right.
          className="max-sm:flex-wrap max-sm:overflow-visible pointer-coarse:pr-(--strip-reach) [&_button]:max-w-full"
        >
          {children}
          {sort}
          {onClear && (
            <FilterChip aria-label="Clear every filter" onClick={onClear}>
              Clear
              <Cross aria-hidden className="size-3" />
            </FilterChip>
          )}
          {stream && !roomy && <span className="ml-auto pr-1">{stream}</span>}
        </ChipStrip>
      }
    />
  )
}

/** Reserve the count beside the actions from the first paint on a desk.
 * Images share the line with the time the registry last answered. */
export function InventoryCount({
  inventory,
  shown,
  total,
  visible,
}: {
  inventory: Inventory
  shown: number
  total: number
  visible: boolean
}) {
  return (
    <span
      role="status"
      aria-label={inventory + " shown"}
      aria-hidden={!visible || undefined}
      className={cn(
        "numeric text-hint text-muted-foreground @max-2xl/inventory:order-last @max-2xl/inventory:empty:hidden @2xl/inventory:text-right",
        inventory === "images" ? "@2xl/inventory:min-w-28" : "@2xl/inventory:min-w-32",
      )}
    >
      {visible ? `${shown} of ${total} shown` : ""}
    </span>
  )
}

export function InventoryStream({
  stale,
  connection,
}: {
  stale?: boolean
  connection: SocketState
}) {
  return stale ? (
    <Status
      tone="warning"
      label="Not updating"
      title="The containers' live feed has stopped: its connection dropped, or Docker stopped answering. The readings are the last it sent."
    />
  ) : (
    <StreamState connection={connection} />
  )
}

/** The same key, direction and second-press reversal as the table. */
export function InventorySort<K extends string>({
  order,
  labels,
  onSort,
}: {
  order: { key: K } & ({ dir: "asc" | "desc" } | { desc: boolean })
  labels: Record<K, string>
  onSort: (key: K) => void
}) {
  const desc = "desc" in order ? order.desc : order.dir === "desc"
  const direction = desc ? "descending" : "ascending"
  const Arrow = desc ? ArrowDown : ArrowUp
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip aria-label={`Sort by ${labels[order.key]}, ${direction}`}>
          <ArrowUpDown aria-hidden className="size-3" />
          Sort
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={order.key}>
          {(Object.keys(labels) as K[]).map((key) => (
            <DropdownMenuRadioItem key={key} value={key} onSelect={() => onSort(key)}>
              {labels[key]}
              {key === order.key && (
                <>
                  <Arrow aria-hidden className="size-3.5" />
                  <span className="sr-only">{direction}, select again to reverse</span>
                </>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
