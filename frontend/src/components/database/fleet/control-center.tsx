"use client"

import { FoundList, ScanNotes } from "@/components/database/connect/found-list"
import {
  connectsItself,
  foundShelves,
  waitingServers,
  scanNotes,
} from "@/components/database/connect/inventory"
import { useFound } from "@/components/database/connect/use-found"
import { sectionHref, type Engine } from "@/components/database/engine"
import { fleetVerdict, readers } from "@/components/database/fleet/band"
import { ConnectDialog } from "@/components/database/fleet/connect-dialog"
import {
  fleetReadings,
  groupFleet,
  matchesQuery,
  orderFleet,
  type FleetGrouping,
  type FleetSort,
} from "@/components/database/fleet/fleet"
import { FleetCard } from "@/components/database/fleet/fleet-card"
import {
  FleetProtection,
  FleetProtectionLoading,
} from "@/components/database/fleet/fleet-protection"
import { McpServer } from "@/components/database/fleet/mcp-server-dialog"
import { MetricsExport } from "@/components/database/fleet/metrics-export-dialog"
import { runsByItself } from "@/components/database/fleet/protection"
import { Shelves } from "@/components/database/fleet/shelves"
import { useAddress, useTypedParam } from "@/components/database/fleet/use-address"
import { useFleet, useInventory } from "@/components/database/fleet/use-fleet"
import { useFleetConfirm } from "@/components/database/fleet/use-fleet-confirm"
import { useFleetControl } from "@/components/database/fleet/use-fleet-control"
import { EngineGlyph, EngineMark } from "@/components/database/kit"
import { useDatabases } from "@/components/database/shell/databases-context"
import { DATABASES_MAP_HREF } from "@/components/database/shell/routes"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Fact } from "@/components/fact-line"
import { IconAction } from "@/components/icon-action"
import {
  Database,
  LineChart,
  MoreHorizontal,
  Plus,
  RefreshClockwise,
  Sparkles,
} from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { INLINE_LINK } from "@/components/inline-link"
import { Page, PageContext } from "@/components/page"
import { GROUP } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { SearchInput } from "@/components/search-input"
import { Section } from "@/components/section"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { ListToolbar } from "@/components/toolbar"
import { Button } from "@/components/ui/button"
import { Select, SelectItem } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu, type Verb } from "@/components/verbs"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { BackupJob, DbConnection, DbFleetEntry } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useViewState } from "@/lib/view-state"
import Link from "@/components/link"
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"

const GROUPINGS: { value: FleetGrouping; label: string }[] = [
  { value: "place", label: "Where it runs" },
  { value: "engine", label: "Engine" },
  { value: "environment", label: "Environment" },
  { value: "none", label: "None" },
]

const SORTS: { value: FleetSort; label: string }[] = [
  { value: "attention", label: "Problems first" },
  { value: "name", label: "Name" },
  { value: "size", label: "Largest" },
  { value: "sessions", label: "Most active" },
  { value: "backup", label: "Oldest backup" },
]

/** The engines an empty server is told it could have, as the empty state's mark. */
const OFFERED = ["postgres", "redis", "mongodb"]

/**
 * The control center: every database on this server, drawn as what it is.
 *
 * A reading page (§15) that opens on the databases as one line, laid out as
 * a project's header is: a database's glyph, "Databases" with the verdict
 * after it ("All 5 online", "1 of 5 offline"), then what they store, how many
 * sessions are open and what uses them. At its end stands the one command,
 * Add a database, and a menu of words with Metrics export and MCP server.
 *
 * Under it one framed block (`fleet-protection.tsx`) says whether every
 * database is backed up on a schedule and whether anything would tell you
 * when one goes down, each line ending on the right-aligned press that makes
 * it so when it is not. The cards below share the same backup-job poll so a
 * database with a manual dump and no schedule says so rather than
 * contradicting the banner above.
 *
 * While loading, the page keeps the protection block's footprint, the toolbar
 * (disabled) and full-height connection cards so nothing jumps when the first
 * fleet read lands (D11). When no database is connected yet but discovery
 * already found servers on this machine, the empty state leads with connecting
 * them instead of hiding them below a generic prompt.
 */
export function ControlCenter() {
  const { admin, connections, engineFor, newHref } = useDatabases()
  const inventory = useInventory(admin)
  // What a file weighs, where the engine reports no size and discovery
  // measured the file: by the connection it was found to belong to.
  const measured = useMemo(() => {
    const sizes = new Map<number, number>()
    for (const instance of inventory.data?.instances ?? []) {
      if (!instance.file) continue
      for (const id of instance.connections) sizes.set(id, instance.file.size)
    }
    return sizes
  }, [inventory.data])
  const data = useFleet(measured)
  const jobs = usePoll((signal) => get<BackupJob[]>("/backups/", undefined, signal), 60_000)
  const scheduledIds = useMemo(() => {
    if (!jobs.data) return undefined
    return new Set(jobs.data.filter(runsByItself).flatMap((job) => job.databaseDumps ?? []))
  }, [jobs.data])

  const { confirm, dialog } = useFleetConfirm(data.entries)
  const [connecting, setConnecting] = useState<DbFleetEntry | null>(null)
  const control = useFleetControl({
    data,
    confirm,
    onForgotten: inventory.refresh,
    onConnect: setConnecting,
  })
  const refreshFleet = data.fleet.refresh
  const found = useFound({ inventory, onConnected: refreshFleet, onSynced: refreshFleet })
  const address = useAddress()
  const [grouping, setGrouping] = useViewState<FleetGrouping>("databases.fleet.group", "place")
  const [sort, setSort] = useViewState<FleetSort>("databases.fleet.sort", "attention")

  const engineFilter = address.read("engine")
  const [query, setQuery] = useTypedParam("q")
  const { fleet, entries, backups, feeds, concernsOf, storedOf, topology, dumps } = data
  // The first fleet response replaces the saved links with grouped cards.
  // Follow a focused connection by ID even when its position changes.
  const page = useRef<HTMLDivElement>(null)
  const focused = useRef<number | null>(null)
  const fleetReady = Boolean(fleet.data)
  useLayoutEffect(() => {
    if (!fleetReady) return
    const id = focused.current
    focused.current = null
    if (id !== null && document.activeElement === document.body) {
      page.current
        ?.querySelector<HTMLAnchorElement>(`[data-card=database] a[href="${sectionHref(id)}"]`)
        ?.focus()
    }
  }, [fleetReady])
  // A first scheduled run has started: the dumps the cards read are behind it.
  const refreshSummary = data.summary.refresh
  const refreshDumps = useCallback(() => {
    refreshSummary()
    refreshFleet()
  }, [refreshSummary, refreshFleet])

  const engines = useMemo(() => {
    const seen = new Map<string, { engine: Engine; count: number }>()
    for (const entry of entries) {
      const engine = engineFor(entry)
      const held = seen.get(engine.id) ?? { engine, count: 0 }
      held.count += 1
      seen.set(engine.id, held)
    }
    return [...seen.values()].sort((a, b) => a.engine.label.localeCompare(b.engine.label))
  }, [entries, engineFor])

  const hasEnvironments = useMemo(
    () => entries.some((entry) => Boolean(entry.environment?.trim())),
    [entries],
  )

  const shown = useMemo(() => {
    const filtered = entries.filter(
      (entry) =>
        (!engineFilter || engineFor(entry).id === engineFilter) &&
        matchesQuery(entry, query, engineFor(entry).label),
    )
    return orderFleet(filtered, sort, { concernsOf, storedOf, backups, dumps })
  }, [entries, engineFilter, query, engineFor, sort, concernsOf, storedOf, backups, dumps])

  const shelves = useMemo(() => foundShelves(inventory.data), [inventory.data])
  const ready = shelves.servers.filter(connectsItself).length
  const foundCount = shelves.servers.length + shelves.files.length
  const waiting = useMemo(
    () => (admin ? waitingServers(fleet.data, inventory.data) : []),
    [admin, fleet.data, inventory.data],
  )
  const refusals = useMemo(
    () => new Map((fleet.data?.unreachable ?? []).map((one) => [one.container, one.reason])),
    [fleet.data],
  )

  const add = admin && (
    <Button size="sm" asChild>
      <Link href={newHref()}>
        <Plus className="size-4" />
        Add a database
      </Link>
    </Button>
  )
  const addSecondary = admin && (
    <Button size="sm" variant="outline" asChild>
      <Link href={newHref()}>
        <Plus className="size-4" />
        Add a database
      </Link>
    </Button>
  )
  const [opened, setOpened] = useState<"metrics" | "mcp" | null>(null)
  const more = useRef<HTMLButtonElement>(null)
  const verbs: Verb[] = [
    { key: "metrics", label: "Metrics export", icon: LineChart, run: () => setOpened("metrics") },
    { key: "mcp", label: "MCP server", icon: Sparkles, run: () => setOpened("mcp") },
  ]
  const menu = (
    <VerbMenu
      verbs={verbs}
      label="More about the databases"
      trigger={
        <Button
          ref={more}
          size="icon-sm"
          variant="ghost"
          aria-label="More about the databases"
          className="[&_svg:not([class*='size-'])]:size-3.5"
        >
          <MoreHorizontal />
        </Button>
      }
    />
  )
  const dialogs = (
    <>
      {opened === "metrics" && (
        <MetricsExport admin={admin} opener={more} onClose={() => setOpened(null)} />
      )}
      {opened === "mcp" && <McpServer opener={more} onClose={() => setOpened(null)} />}
      {connecting && (
        <ConnectDialog
          entry={connecting}
          engine={engineFor(connecting)}
          admin={admin}
          onClose={() => setConnecting(null)}
        />
      )}
    </>
  )
  const opening = (facts: React.ReactNode, command: React.ReactNode = add) => (
    <IdentityHeader
      label="About the databases on this server"
      fallback={Database}
      title="Databases"
      state={null}
      facts={facts}
      command={command || undefined}
      menu={menu}
      foot
    />
  )

  const effectiveGrouping = grouping === "environment" && !hasEnvironments ? "place" : grouping
  const groupingOptions = GROUPINGS.filter(
    (option) => option.value !== "environment" || hasEnvironments || grouping === "environment",
  )
  // Keep the controls in place during the fleet check. At large text sizes
  // each selector needs the full line for its selected value.
  const filters = (
    <ListToolbar
      className="@container max-sm:flex-col max-sm:items-stretch"
      search={
        <SearchInput
          disabled={!fleetReady}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter databases"
          aria-label="Filter databases"
          className="min-w-0 flex-1 sm:max-w-sm"
        />
      }
      sort={
        // Even halves on a phone, until one choice needs a little of the other's.
        <div className="grid min-w-0 grid-cols-[repeat(2,minmax(max-content,1fr))] gap-2 max-sm:w-full sm:flex sm:flex-wrap @max-3xs:grid-cols-1">
          <Select
            value={sort}
            onValueChange={(value) => setSort(value as FleetSort)}
            size="sm"
            aria-label="Sort databases"
            disabled={!fleetReady}
            className="max-sm:w-full max-sm:gap-1 max-sm:text-body max-sm:has-[>svg]:px-2 sm:min-w-36 pointer-coarse:text-body"
            leading={<span className="text-muted-foreground max-sm:hidden">Sort:</span>}
            align="end"
          >
            {SORTS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </Select>
          <Select
            value={effectiveGrouping}
            onValueChange={(value) => setGrouping(value as FleetGrouping)}
            size="sm"
            aria-label="Group databases"
            disabled={!fleetReady}
            className="max-sm:w-full max-sm:gap-1 max-sm:text-body max-sm:has-[>svg]:px-2 sm:min-w-36 pointer-coarse:text-body"
            leading={<span className="text-muted-foreground max-sm:hidden">Group:</span>}
            align="end"
          >
            {groupingOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </Select>
        </div>
      }
    />
  )

  if (!fleet.data) {
    const saved = engineFilter || query ? [] : connections
    return (
      <Page rise>
        <PageContext title="Databases" />
        {opening(fleet.error ? "Database health unavailable" : "Reading the databases…")}
        <LoadingFleet
          saved={saved}
          filters={filters}
          error={fleet.error}
          onRetry={fleet.refresh}
          engineFor={engineFor}
          onFocus={(id) => {
            focused.current = id
          }}
        />
        {dialogs}
      </Page>
    )
  }

  const noted = Boolean(inventory.data && scanNotes(inventory.data.scans).length > 0)
  const foundSection = admin && (
    <Section
      title="Found on this server"
      className="animate-rise"
      strip={
        noted && (
          // Beside the name it is about: among the actions it led a phone's row of them.
          <span className="mr-auto -ml-2 inline-flex">
            <ScanNotes inventory={inventory} scanning={false} />
          </span>
        )
      }
      actions={
        <span className="flex flex-wrap items-center gap-2">
          {inventory.scanError && (
            <span className="text-hint text-destructive">{inventory.scanError.message}</span>
          )}
          <Button
            size="sm"
            variant="outline"
            pending={inventory.scanning}
            onClick={() => void inventory.scan()}
          >
            Scan again
          </Button>
          {ready > 1 && (
            <Button
              size="sm"
              variant="outline"
              pending={found.syncing}
              onClick={() => void found.connectAll()}
            >
              Connect {ready} ready
            </Button>
          )}
        </span>
      }
    >
      <FoundList
        inventory={inventory}
        found={found}
        compact={entries.length > 0}
        waiting={waiting}
        refusals={refusals}
      />
    </Section>
  )

  if (entries.length === 0) {
    return (
      <Page rise>
        <PageContext title="Databases" />
        {opening("No database is connected yet", null)}
        <EmptyFleet
          admin={admin}
          foundCount={foundCount}
          ready={ready}
          syncing={found.syncing}
          onConnectAll={() => void found.connectAll()}
          add={add}
          addSecondary={addSecondary}
        />
        {foundSection}
        {found.dialog}
        {dialogs}
      </Page>
    )
  }

  const narrowed = engineFilter !== "" || query !== ""
  const clear = () => address.set({ show: null, engine: null, q: null })
  const groups = groupFleet(shown, effectiveGrouping, (entry) => engineFor(entry).label)
  const position = new Map(shown.map((entry, index) => [entry.id, index]))

  const readings = fleetReadings(fleet.data, { backups, dumps, storedOf })
  const verdict = fleetVerdict(readings)
  const reading = readers(topology.data)
  const facts = (
    <>
      {readings.sized > 0 && (
        <Fact
          className="numeric"
          title={
            readings.sized < readings.total
              ? `${readings.sized} of ${readings.total} report their size`
              : undefined
          }
        >
          {bytes(readings.bytes)} stored
        </Fact>
      )}
      {readings.answering > 0 && (
        <Fact className="numeric">{plural(readings.sessions, "session")} open</Fact>
      )}
      {reading.count > 0 && (
        <Fact className="numeric">
          <Link
            href={DATABASES_MAP_HREF}
            title="View what uses these databases on the map"
            className={INLINE_LINK}
          >
            used by {plural(reading.count, reading.nouns.one, reading.nouns.many)}
          </Link>
        </Fact>
      )}
    </>
  )

  const showEngineChips =
    engines.length > 1 &&
    (entries.length >= 6 || engineFilter !== "" || engines.some((e) => e.count > 1))

  return (
    <Page rise ref={page}>
      <PageContext title="Databases" />

      <IdentityHeader
        label="About the databases on this server"
        fallback={Database}
        title="Databases"
        state={verdict ? <Status tone={verdict.tone} label={verdict.label} /> : null}
        facts={facts}
        command={add || undefined}
        menu={menu}
        foot
      />

      <FleetProtection
        entries={entries}
        dumps={dumps}
        admin={admin}
        jobs={jobs}
        onScheduled={refreshDumps}
      />

      <Section
        title="All databases"
        actions={
          <span className="flex items-center gap-1.5 text-hint text-muted-foreground">
            {fleet.error ? (
              <span className="text-warning">the last check did not finish</span>
            ) : (
              <span>checked {relativeTime(fleet.data.checkedAt)}</span>
            )}
            <IconAction label="Check again" onClick={fleet.refresh}>
              <RefreshClockwise />
            </IconAction>
          </span>
        }
      >
        <div className="flex min-w-0 flex-col gap-2.5">
          {filters}
          {showEngineChips && (
            <ChipStrip role="group" aria-label="Narrow the databases">
              <FilterChip
                selected={engineFilter === ""}
                onClick={() => address.set({ engine: null })}
              >
                All engines <ChipCount>{entries.length}</ChipCount>
              </FilterChip>
              {engines.map(({ engine, count }) => (
                <FilterChip
                  key={engine.id}
                  selected={engineFilter === engine.id}
                  onClick={() =>
                    address.set({ engine: engineFilter === engine.id ? null : engine.id })
                  }
                >
                  <EngineGlyph engine={engine} />
                  {engine.label} <ChipCount>{count}</ChipCount>
                </FilterChip>
              ))}
            </ChipStrip>
          )}
        </div>

        {shown.length === 0 ? (
          <EmptyState
            title="No database matches"
            description={
              narrowed ? "Nothing in the fleet matches what the list is narrowed to." : undefined
            }
            action={
              <Button size="sm" variant="outline" onClick={clear}>
                Show every database
              </Button>
            }
          />
        ) : (
          <Shelves
            groups={groups}
            leading={
              effectiveGrouping === "engine"
                ? (group) => <EngineGlyph engine={engineFor(group.entries[0])} />
                : undefined
            }
            card={(entry: DbFleetEntry) => (
              <FleetCard
                key={entry.id}
                entry={entry}
                engine={engineFor(entry)}
                concerns={concernsOf(entry)}
                backup={backups.get(entry.id)}
                scheduled={scheduledIds ? scheduledIds.has(entry.id) : undefined}
                feeds={feeds.get(entry.id)}
                stored={storedOf(entry)}
                control={control}
                index={position.get(entry.id) ?? 0}
              />
            )}
          />
        )}
      </Section>

      {foundSection}

      {dialog}
      {found.dialog}
      {dialogs}
    </Page>
  )
}

/** A saved database before its health is known: the ground and the press of the card it becomes. */
const SAVED_CARD = cn(GROUP, "flex min-w-0 gap-3 p-4 focus-ring transition-colors hover:bg-muted")

/**
 * The fleet's loading and initial-failure body: holds the protection block's
 * footprint, the disabled toolbar and full-height cards so the page stays
 * still when the first fleet answer lands (D11).
 */
function LoadingFleet({
  saved,
  filters,
  error,
  onRetry,
  engineFor,
  onFocus,
}: {
  saved: DbConnection[]
  filters: React.ReactNode
  error?: Error
  onRetry: () => void
  engineFor: (conn: DbConnection) => Engine
  onFocus: (id: number | null) => void
}) {
  return (
    <>
      {error ? (
        <ErrorState error={error} onRetry={onRetry} retryable every="30 seconds" />
      ) : (
        <FleetProtectionLoading />
      )}
      {(!error || saved.length > 0) && (
        <Section
          title="All databases"
          actions={!error && <Skeleton aria-hidden className="h-8 w-32 pointer-coarse:h-10" />}
        >
          {!error && filters}
          <div
            role={error ? "group" : "status"}
            aria-label={error ? "Saved databases" : "Loading databases"}
            className="grid grid-cols-[repeat(auto-fill,minmax(min(19rem,100%),1fr))] gap-3"
          >
            {saved.length > 0
              ? saved.map((conn) => {
                  const engine = engineFor(conn)
                  if (error) {
                    return (
                      <Link
                        key={conn.id}
                        href={sectionHref(conn.id)}
                        onFocus={() => onFocus(conn.id)}
                        onBlur={() => onFocus(null)}
                        aria-label={`Open ${conn.name}`}
                        className={cn(SAVED_CARD, "items-center")}
                      >
                        <EngineMark engine={engine} />
                        <span className="min-w-0">
                          <span className="block truncate text-title font-semibold">
                            {conn.name}
                          </span>
                          <span className="block truncate text-hint text-muted-foreground">
                            {engine.label} · Health unavailable
                          </span>
                        </span>
                      </Link>
                    )
                  }
                  return (
                    <Link
                      key={conn.id}
                      href={sectionHref(conn.id)}
                      onFocus={() => onFocus(conn.id)}
                      onBlur={() => onFocus(null)}
                      aria-label={`Open ${conn.name}`}
                      className={cn(SAVED_CARD, "flex-col")}
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <EngineMark engine={engine} />
                        <span className="min-w-0">
                          <span className="block truncate text-title font-semibold">
                            {conn.name}
                          </span>
                          <span className="block truncate text-hint text-muted-foreground">
                            {engine.label} · Checking…
                          </span>
                        </span>
                      </span>
                      <span className="flex min-h-8 items-center gap-3">
                        <Skeleton className="h-5 w-16 rounded-md" />
                        <Skeleton className="h-5 w-20 rounded-md" />
                      </span>
                      <span className="mt-auto flex h-5 items-center justify-between">
                        <Skeleton className="h-3.5 w-24 rounded-md" />
                        <Skeleton className="h-3.5 w-16 rounded-md" />
                      </span>
                    </Link>
                  )
                })
              : [0, 1, 2, 3, 4, 5].map((card) => (
                  <Skeleton key={card} className="h-40 rounded-group" />
                ))}
          </div>
        </Section>
      )}
    </>
  )
}

/**
 * Empty state when no database is connected yet. When discovery already found
 * servers or files on this machine, lead with connecting them instead of
 * saying "No databases yet" above a list of running servers.
 */
function EmptyFleet({
  admin,
  foundCount,
  ready,
  syncing,
  onConnectAll,
  add,
  addSecondary,
}: {
  admin: boolean
  foundCount: number
  ready: number
  syncing: boolean
  onConnectAll: () => void
  add: React.ReactNode
  addSecondary: React.ReactNode
}) {
  const mark = (
    <span aria-hidden="true" className="flex items-center gap-2">
      {OFFERED.map((id) => (
        <ProductLogo key={id} id={id} size="md" />
      ))}
    </span>
  )
  if (admin && foundCount > 0) {
    return (
      <EmptyState
        mark={mark}
        title={`${plural(foundCount, "database")} found on this server`}
        description={
          ready > 0
            ? `${plural(ready, "server")} can connect right away, or start a new database from scratch.`
            : "Review what was found below to connect one, or start a new database from scratch."
        }
        action={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {ready > 0 ? (
              <>
                <Button size="sm" pending={syncing} onClick={onConnectAll}>
                  Connect {ready} ready
                </Button>
                {addSecondary}
              </>
            ) : (
              add
            )}
          </div>
        }
      />
    )
  }
  return (
    <EmptyState
      mark={mark}
      title="No databases yet"
      description={
        admin
          ? "Start one in a container on this server, connect one that already runs here, or point the dashboard at one somewhere else."
          : "Nothing is connected to this dashboard. An administrator can add a database."
      }
      action={add}
    />
  )
}
