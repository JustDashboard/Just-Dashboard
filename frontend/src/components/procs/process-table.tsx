"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { Cpu, Cross, ListOrdered, Pause, Play, SettingsSliders } from "@/components/icons"
import { useInitialRows, useRowActions } from "@/components/procs/use-row-actions"
import { useComparisonTable } from "@/hooks/use-comparison-table"
import { useBelow, useBreakpoint, useShortTouch } from "@/lib/breakpoints"
import { useArrivals } from "@/hooks/use-arrivals"
import { useMetrics } from "@/hooks/use-metrics"
import { usePoll } from "@/hooks/use-poll"
import { useConfirm } from "@/components/confirm-dialog"
import { IdentityHeader, platformName } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { HUE, LiveBytes, LiveFigure } from "@/components/live-figure"
import { Page, PageContext } from "@/components/page"
import { RowLink } from "@/components/row-link"
import { SidePanel } from "@/components/side-panel"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelFooter, PanelHeader, PanelToolbar } from "@/components/panel"
import {
  ProductGlyph,
  ProductLogo,
  cpuProduct,
  platformProduct,
  processProduct,
} from "@/components/product-logo"
import { ROW_BLEED } from "@/components/row-list"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Meter } from "@/components/meter"
import { Status, StatusDot } from "@/components/status-dot"
import { VerbActions } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  ROW_NAME,
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { get } from "@/lib/api"
import { surfacePress } from "@/lib/choice-press"
import { bytes, duration, percent, plural, rate, relativeTime } from "@/lib/format"
import type { HostInfo, ProcessList, ProcessRow, Snapshot } from "@/lib/types"
import { PROCESS_NAME, PROCESS_ROW, PROCESS_SUBJECT } from "@/components/procs/reading-layout"
import { cn } from "@/lib/utils"
import { useSessionState, useViewState } from "@/lib/view-state"
import { processHref } from "@/components/procs/process-facts"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import {
  useProcessControl,
  useProcessVerbs,
  type ConfirmFn,
  type PendingMap,
} from "@/components/procs/process-actions"
import {
  cpuTone,
  groupName,
  managerName,
  ownerName,
  processCaption,
  processKey,
  processStateTone,
} from "@/components/procs/shared"
import {
  ActivityPicture,
  parseActivityRange,
  type ActivityRange,
} from "@/components/procs/activity-picture"
import { MomentWorkloads } from "@/components/procs/moment-workloads"
import { usePinnedInstant } from "@/hooks/use-workloads"
import { getCrosshair, unpinCrosshair } from "@/lib/metrics/crosshair"
import {
  LIVE_SPAN_MS,
  networkFigure,
  networkOffered,
  parseResource,
  pollPoint,
  resourceOfSort,
  rangeHolding,
  resourceSpec,
  settleFocus,
  type HeldFocus,
  type LivePoint,
  type Resource,
  type ResourceChoice,
  type ResourceSpec,
} from "@/lib/metrics/workloads"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { useDebounced } from "@/hooks/use-debounced"

/** What the table is sorted by, as the inventory route names it. */
export type ProcessSort = "cpu" | "memory" | "io" | "network" | "uptime"

/** Back from a process returns to these filters and this order. */
export const PROCESS_FILTER_KEYS = {
  query: "processes.live.query",
  user: "processes.live.user",
  state: "processes.live.state",
  manager: "processes.live.manager",
  group: "processes.live.group",
  resource: "processes.live.resource",
  order: "processes.table.order",
  range: "processes.live.range",
  refresh: "processes.table.refresh",
} as const

export const SORT_LABEL: Record<ProcessSort, string> = {
  cpu: "highest CPU",
  memory: "highest memory",
  io: "highest disk I/O",
  network: "highest network",
  uptime: "longest-running",
}

/**
 * What the server last said about the network, for `useProcessRanking`: the
 * last answer's coverage, and whether any answer measured it (or was about
 * to). The ranking is read before the poll that answers it, so both are kept
 * from the answers before. `observe` records each answer as it renders.
 */
export function useNetworkOffer() {
  const [coverage, setCoverage] = useState<Pick<ProcessList, "netCoverage">>()
  const [read, setRead] = useState(false)
  const observe = (data: Pick<ProcessList, "netCoverage"> | undefined) => {
    if (!data) return
    if (!coverage || coverage.netCoverage?.status !== data.netCoverage?.status) {
      setCoverage({ netCoverage: data.netCoverage })
    }
    if (!read && data.netCoverage && data.netCoverage.status !== "unavailable") setRead(true)
  }
  return { coverage, read, observe }
}

/**
 * The one choice that decides both the picture and the table's order: a
 * resource, or Automatic's pick from what the host is short of. Ordering by
 * age is the table's own, from its settings menu, and leaves the picture on
 * the resource.
 *
 * Network is offered only where the server reads it (`list`, the last
 * inventory: its coverage); a stored Network on a server that answers it is
 * unavailable is Automatic, unless this page saw it measured before
 * (`readBefore`: one read failed), and Automatic never picks it.
 */
export function useProcessRanking(list?: Pick<ProcessList, "netCoverage">, readBefore = false) {
  const [stored, setChoice] = useViewState<ResourceChoice>(PROCESS_FILTER_KEYS.resource, "auto")
  const [order, setOrder] = useViewState<"resource" | "uptime">(
    PROCESS_FILTER_KEYS.order,
    "resource",
  )
  const { snapshot } = useMetrics()
  const parsed = parseResource(stored)
  const offered = networkOffered(list, parsed, readBefore)
  const choice = parsed === "network" && !offered ? "auto" : parsed
  const automatic = settledFocus(snapshot)
  const spec = resourceSpec(choice === "auto" ? resourceOfSort(automatic.sort) : choice)
  const sort: ProcessSort = order === "uptime" ? "uptime" : spec.sort
  return {
    choice,
    setChoice,
    networkOffered: offered,
    order,
    setOrder,
    spec,
    reason: choice === "auto" ? automatic.reason : undefined,
    sort,
  }
}

type Focus = ReturnType<typeof automaticFocus>

/** Keep Automatic's last settled choice across visits to the table in this tab. */
let held: { from?: Snapshot; focus?: HeldFocus<Focus> } = {}

/**
 * Automatic's pick, held until a new one has settled (`settleFocus`), timed
 * by the snapshots' own clock so the render reads no clock of its own. Each
 * frame is weighed once, by whichever reader renders it first; frames no
 * page read leave a gap, and after a gap the hold starts again. Before host
 * metrics arrive the pick is a placeholder, which the first real snapshot
 * replaces at once.
 */
function settledFocus(snapshot: Snapshot | undefined): Focus {
  const at = Date.parse(snapshot?.ts ?? "")
  if (!snapshot?.cpu || !snapshot.memory || !Number.isFinite(at)) return automaticFocus(snapshot)
  if (held.from !== snapshot) {
    const same = (a: Focus, b: Focus) => a.sort === b.sort
    held = { from: snapshot, focus: settleFocus(held.focus, automaticFocus(snapshot), at, same) }
  }
  return held.focus!.pick
}

export function automaticFocus(snapshot: Snapshot | undefined): {
  sort: "cpu" | "memory" | "io"
  reason: string
} {
  // Every field is optional here: a snapshot from an older backend lacks the
  // run queue and the pressure block, and the page must still open.
  if (!snapshot?.cpu || !snapshot.memory) {
    return { sort: "cpu", reason: "CPU until host metrics arrive" }
  }
  const pressure = snapshot.pressure
  if (
    (snapshot.procs?.blocked ?? 0) > 0 ||
    (snapshot.cpu.modes?.iowait ?? 0) >= 10 ||
    (pressure?.supported && pressure.ioSome >= 10)
  ) {
    return { sort: "io", reason: "disk wait is holding work up" }
  }
  const availablePercent =
    snapshot.memory.total > 0 ? (snapshot.memory.available / snapshot.memory.total) * 100 : 100
  if (availablePercent <= 10 || (pressure?.supported && pressure.memSome >= 5)) {
    return { sort: "memory", reason: "available memory is tight" }
  }
  return { sort: "cpu", reason: "the host is not memory- or I/O-bound" }
}

/**
 * Everything running on the host, who is using it, and which of it is heavy —
 * now and at any moment the recorder kept.
 *
 * The machine first, as the identity line the Overview and Metrics open on —
 * its distribution drawn as itself, and its processor, load, memory and
 * uptime as facts that glide to each frame of the metrics socket — with the
 * table's own controls at its right end.
 *
 * Then who, over time: `ActivityPicture`, the heaviest workloads stacked
 * against the machine's size, with the one control that picks the resource
 * and so the table's order too (it replaced the Processor / Memory band and
 * the table's ranking chips; `BarReading` is retired). Its key narrows the
 * table to one workload. Pinning a moment on it puts who was heavy then in
 * the table's place (`MomentWorkloads`), under the Metrics page's moment strip
 * whose one press is back to now; the table stops polling meanwhile, so the
 * present does not move under a reader looking at the past.
 *
 * Then the table, its rows in the chosen resource's order, that resource's
 * column drawn at every width. Every row is drawn as the product it is where
 * it is one (§14), and a process that started since the last poll rises into
 * place.
 */
export function LiveProcesses() {
  const [paused, setPaused] = useState(false)
  const { confirm, dialog } = useConfirm()
  const [query, setQuery] = useSessionState(PROCESS_FILTER_KEYS.query, "")
  const [user, setUser] = useSessionState(PROCESS_FILTER_KEYS.user, "")
  const [state, setState] = useSessionState(PROCESS_FILTER_KEYS.state, "")
  const [manager, setManager] = useSessionState(PROCESS_FILTER_KEYS.manager, "")
  const [group, setGroup] = useSessionState(PROCESS_FILTER_KEYS.group, "")
  const router = useRouter()
  const openPid = (pid: number) => router.push(processHref(pid))
  // `?pid=` is where a process opened before it had a page of its own: the
  // unit, PM2 and port pages linked there, and so did every shared link.
  const legacy = useSearchParams().get("pid")
  useEffect(() => {
    if (legacy && /^\d+$/.test(legacy)) router.replace(processHref(Number(legacy)))
  }, [legacy, router])
  // Whether Network is offered comes from the answers before this poll.
  const offer = useNetworkOffer()
  const ranking = useProcessRanking(offer.coverage, offer.read)
  const [range, setRange] = usePictureRange()
  const pinned = usePinnedInstant()
  const [limit, setLimit] = useViewState("processes.table.limit", 200)
  const [refreshSeconds, setRefreshSeconds] = useViewState(PROCESS_FILTER_KEYS.refresh, 4)
  const appliedQuery = useDebounced(query, 250)
  const { host, snapshot } = useMetrics()
  const effectiveSort = ranking.sort
  const processList = usePoll(
    async (signal) => ({
      ...(await get<ProcessList>(
        "/processes/inventory",
        {
          limit,
          q: appliedQuery,
          sort: effectiveSort,
          user: user || undefined,
          state: state || undefined,
          manager: manager || undefined,
          group: group || undefined,
        },
        signal,
      )),
      focus: { sort: effectiveSort, reason: ranking.reason },
      at: Date.now(),
    }),
    paused || pinned !== null ? 0 : refreshSeconds * 1000,
    [appliedQuery, user, state, manager, group],
  )
  // Ranking and row count describe the same inventory. Clearing it here
  // remounted the table and reset its scroll whenever Automatic focus changed.
  const refreshInventory = processList.refresh
  const requested = useRef({ sort: effectiveSort, limit })
  useEffect(() => {
    if (requested.current.sort === effectiveSort && requested.current.limit === limit) return
    requested.current = { sort: effectiveSort, limit }
    refreshInventory()
  }, [effectiveSort, limit, refreshInventory])
  const { pending, signal } = useProcessControl(processList.refresh)

  const data = processList.data
  offer.observe(data)
  // A filter change starts new arrival memory; a changed ranking does not.
  const listKey = [appliedQuery, user, state, manager, group].join("\u0000")
  const inspection = useInspectionOrder(
    data?.processes ?? [],
    processKey,
    `${listKey}:${effectiveSort}`,
  )
  const rows = inspection.rows
  const refresh = () => {
    inspection.release()
    processList.refresh()
  }
  const polls = useLivePolls(data, ranking.spec)
  const memTotal = snapshot?.memory?.total ?? 0
  const known = !!(host && snapshot?.cpu && snapshot.memory)
  const chosenGroup = data?.groups?.find((g) => g.key === group)
  const shortTouch = useShortTouch()
  const phone = useBelow("sm") || shortTouch
  const [filtersOpen, setFiltersOpen] = useState(false)
  const activeFilters = [state, manager, user].filter(Boolean).length
  const stateChips = data && (
    <StateChips data={data} value={state} onChange={setState} phone={phone} />
  )
  const workload = group && (
    <FilterChip
      selected
      className="max-w-full truncate"
      aria-label={`Showing ${chosenGroup ? groupName(chosenGroup) : groupLabel(group)}'s processes; press to show every workload`}
      onClick={() => setGroup("")}
    >
      {chosenGroup ? groupName(chosenGroup) : groupLabel(group)}
      <Cross aria-hidden className="size-3" />
    </FilterChip>
  )
  const ownerChips = (
    <ChipStrip
      aria-label="Owner"
      bleed={!phone}
      className={phone ? "flex-wrap overflow-visible" : undefined}
    >
      <FilterChip selected={manager === ""} onClick={() => setManager("")}>
        All <ChipCount>{data?.available ?? 0}</ChipCount>
      </FilterChip>
      {data?.managers.map((option) => (
        <FilterChip
          key={option.value}
          selected={manager === option.value}
          title={
            option.value === "unmanaged"
              ? "Started by nothing that would start it again: it does not survive a reboot"
              : undefined
          }
          onClick={() => setManager(manager === option.value ? "" : option.value)}
        >
          {option.label} <ChipCount>{option.count}</ChipCount>
        </FilterChip>
      ))}
    </ChipStrip>
  )
  const userChips = Boolean(data?.users.length) && (
    <UserChips users={data?.users ?? []} value={user} onChange={setUser} phone={phone} />
  )
  const controls = (
    <div className="flex items-center gap-3 sm:gap-1">
      <ProcessTableSettings
        limit={limit}
        setLimit={setLimit}
        refreshSeconds={refreshSeconds}
        setRefreshSeconds={setRefreshSeconds}
        order={ranking.order}
        setOrder={ranking.setOrder}
      />
      <Button
        size="xs"
        variant="ghost"
        aria-pressed={paused}
        aria-label={paused ? "Resume updates" : "Pause updates"}
        className={cn("text-muted-foreground", paused && "text-foreground")}
        onClick={() => setPaused((value) => !value)}
      >
        {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
        {paused ? "Resume" : "Pause"}
      </Button>
      <WorkspaceHelp />
    </div>
  )

  return (
    <Workspace
      name="Processes"
      refresh={refresh}
      escape={() => {
        if (getCrosshair().pinned) {
          unpinCrosshair()
          return true
        }
        if (query) {
          setQuery("")
          return true
        }
        if (group) {
          setGroup("")
          return true
        }
        if (inspection.held) {
          inspection.release()
          return true
        }
        return false
      }}
      commands={[
        {
          id: "pause",
          label: paused ? "Resume process updates" : "Pause process updates",
          run: () => setPaused((value) => !value),
        },
      ]}
    >
      <Page rise {...inspection.bindings}>
        <PageContext eyebrow="Processes" title="Live" />

        {/* Held open before the metrics socket lands, so the picture under it
            does not move when it does. */}
        <IdentityHeader
          loading={!known}
          mark={host && platformProduct(host.platform)}
          fallback={ListOrdered}
          title={host?.hostname ?? <TextShimmer>Reading this host…</TextShimmer>}
          facts={known ? hostFacts(host, snapshot, data) : undefined}
          command={controls}
          oneLine
        />

        <ActivityPicture
          choice={ranking.choice}
          onChoice={ranking.setChoice}
          spec={ranking.spec}
          reason={ranking.reason}
          networkOffered={ranking.networkOffered}
          coverage={data?.netCoverage}
          range={range}
          onRange={setRange}
          polls={polls}
          pinned={pinned}
          snapshot={snapshot}
          selected={group}
          onSelect={setGroup}
        />

        {pinned !== null ? (
          <MomentWorkloads
            at={pinned}
            spec={ranking.spec}
            onOpen={(key) => {
              setGroup(key)
              unpinCrosshair()
            }}
          />
        ) : (
          /* Framed, because it is a table: the grid owns a scroll region and
             the edge is what says so (§2). Everything above it stays plain. */
          <Panel framed>
            <PanelHeader title="Processes">
              {phone ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label="Filters"
                    aria-description={activeFilters ? `${activeFilters} active` : undefined}
                    aria-haspopup="dialog"
                    aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen(true)}
                  >
                    Filters
                    {activeFilters > 0 && <ChipCount>{activeFilters}</ChipCount>}
                  </Button>
                  <SidePanel
                    open={filtersOpen}
                    onOpenChange={setFiltersOpen}
                    title="Filters"
                    initialFocus="body"
                    size="sm"
                    footer={
                      <>
                        {activeFilters > 0 && (
                          <Button
                            variant="outline"
                            onClick={() => {
                              setState("")
                              setManager("")
                              setUser("")
                            }}
                          >
                            Clear filters
                          </Button>
                        )}
                        <Button onClick={() => setFiltersOpen(false)}>Done</Button>
                      </>
                    }
                  >
                    {(
                      [
                        ["State", stateChips],
                        ["Owner", ownerChips],
                        ["User", userChips],
                      ] as const
                    ).map(
                      ([name, chips]) =>
                        chips && (
                          <div key={name} className="grid gap-3 pb-6">
                            <h3 className="text-body font-medium">{name}</h3>
                            {chips}
                          </div>
                        ),
                    )}
                  </SidePanel>
                </>
              ) : (
                stateChips
              )}
            </PanelHeader>
            <PanelToolbar>
              <SearchInput
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Search processes"
                placeholder="Name, command, PID, user, owner"
                containerClassName="sm:w-64"
              />
              {!phone && ownerChips}
              {!phone && userChips}
              {workload}
            </PanelToolbar>
            <PanelBody flush>
              {processList.loading && !data && <LoadingPanel />}
              {processList.error && !data && <ErrorState error={processList.error} />}
              {data && (
                <ProcessRows
                  key={listKey}
                  rows={rows}
                  ratesReady={data.ratesReady}
                  memTotal={memTotal}
                  resource={ranking.spec.key}
                  network={ranking.networkOffered}
                  pending={pending}
                  confirm={confirm}
                  signal={signal}
                  onOpen={(p) => openPid(p.pid)}
                  onOpenPid={openPid}
                />
              )}
              {data && data.processes.length === 0 && (
                <EmptyState
                  icon={Cpu}
                  title="No processes match"
                  description="Clear a filter or search for a different command, PID, user or owner."
                  className="mt-4"
                />
              )}
            </PanelBody>
            {data && (
              <PanelFooter className="text-hint text-muted-foreground">
                <span className="numeric">
                  {data.truncated
                    ? `Showing the ${data.processes.length} heaviest of ${data.total} matching`
                    : `${plural(data.total, "process", "processes")} matching`}
                </span>
                {/* The resource and why Automatic chose it are said once, beside
                    the control above; only the order the control does not say
                    is said here. */}
                {data.focus.sort === "uptime" && (
                  <>
                    <span className="text-faint">·</span>
                    <span>{SORT_LABEL.uptime} first</span>
                  </>
                )}
                {(paused || inspection.held) && (
                  <span role="status">
                    {paused ? "Updates paused" : "Row order held while inspecting"}
                  </span>
                )}
                {!data.ratesReady && (
                  <>
                    <span className="text-faint">·</span>
                    <span>rates arrive with the second sample</span>
                  </>
                )}
              </PanelFooter>
            )}
          </Panel>
        )}

        {dialog}
      </Page>
    </Workspace>
  )
}

/**
 * The picture's window: the reader's stored choice, except that a moment
 * arriving in the address (`?at=`, a link from Metrics) that it does not hold
 * opens the narrowest window that does, so the pin is on the chart and
 * Previous / Next step around it. That window is not stored: the stored
 * choice is the reader's, and it changes only when they pick one.
 */
function usePictureRange(): [ActivityRange, (range: ActivityRange) => void] {
  const [stored, setStored] = useViewState<ActivityRange>(PROCESS_FILTER_KEYS.range, "live")
  const params = useSearchParams()
  // Read once, on arrival: the address's `at` changes as the reader pins on
  // the chart, and that is not a reason to change the window under them. Kept
  // as the moment's age rather than as a window, so the reader's own window
  // stands wherever it holds the moment: their pin written back to the
  // address and the page opened again (a reload, Back from a process) is not
  // a reason to change it either.
  const [arrived, setArrived] = useState<number | null>(() => {
    const at = Number(params.get("at"))
    return Number.isFinite(at) && at > 0 ? Date.now() - at * 1000 : null
  })
  const choose = (range: ActivityRange) => {
    setArrived(null)
    setStored(range)
  }
  const own = parseActivityRange(stored)
  return [arrived === null ? own : rangeHolding(arrived, own), choose]
}

/**
 * The table's polls as moments of the live picture, oldest first and within
 * its span. Each poll is kept as it came, so changing the resource redraws
 * the same moments in the other one rather than starting again.
 */
function useLivePolls(
  data: (ProcessList & { at: number }) | undefined,
  spec: ResourceSpec,
): LivePoint[] {
  const [kept, setKept] = useState<(ProcessList & { at: number })[]>([])
  if (data && kept[kept.length - 1] !== data) {
    const from = data.at - LIVE_SPAN_MS
    setKept([...kept.filter((k) => k.at >= from && k.at < data.at), data])
  }
  return useMemo(() => kept.flatMap((k) => pollPoint(k, k.at, spec) ?? []), [kept, spec])
}

/**
 * The machine's facts, as `Fact`s the identity line can see: called, not
 * rendered as a component, because the line finds its facts among its direct
 * children (`hasFacts`) and a wrapper hides them, which drew the lead fact's
 * separator before the line.
 */
function hostFacts(
  host: HostInfo | undefined,
  snapshot: Snapshot | undefined,
  data: ProcessList | undefined,
) {
  if (!host || !snapshot?.cpu || !snapshot.memory) return null
  return (
    <>
      <Fact product={platformProduct(host.platform)}>{platformName(host)}</Fact>
      <Fact product={cpuProduct(host.cpuModel, host.kernelArch)} className="numeric">
        <LiveFigure value={snapshot.cpu.totalPercent} unit="%" /> CPU
      </Fact>
      <Fact className="numeric">
        load <LiveFigure value={snapshot.cpu.loadAvg1} decimals={2} />
      </Fact>
      <Fact className="numeric">
        <LiveBytes value={snapshot.memory.available} /> available
      </Fact>
      <Fact className="numeric">up {duration(snapshot.uptimeSeconds)}</Fact>
      {data && <Fact className="numeric">{plural(data.available, "process", "processes")}</Fact>}
    </>
  )
}

/**
 * The states beside the table's title as what it counts and as filters:
 * Blocked and Zombie were two of the four tiles, and a chip says the number
 * and narrows the table to it.
 */
function StateChips({
  data,
  value,
  onChange,
  phone,
}: {
  phone: boolean
  data: ProcessList
  value: string
  onChange: (value: string) => void
}) {
  return (
    <ChipStrip
      aria-label="State"
      bleed={!phone}
      className={phone ? "flex-wrap overflow-visible" : "mr-auto"}
    >
      {STATES.map(({ value: option, label, tone }) => {
        const count = data.states.find((f) => f.value === option)?.count ?? 0
        if (count === 0 && value !== option && option !== "running") return null
        return (
          <FilterChip
            key={option}
            selected={value === option}
            onClick={() => onChange(value === option ? "" : option)}
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 rounded-full",
                tone === "danger"
                  ? "bg-destructive"
                  : tone === "warning"
                    ? "bg-warning"
                    : option === "running"
                      ? "bg-success"
                      : "bg-muted-foreground/50",
              )}
            />
            {label}
            <ChipCount
              className={cn(
                tone === "danger" && "text-destructive opacity-100",
                tone === "warning" && "text-warning opacity-100",
              )}
            >
              {count}
            </ChipCount>
          </FilterChip>
        )
      })}
    </ChipStrip>
  )
}

/**
 * The states as chips in the table's head, in the order they are asked
 * about. Blocked and Zombie carry their tone and are drawn only while there
 * is one, or while they are the filter on screen.
 */
const STATES: { value: ProcessRow["state"]; label: string; tone?: "warning" | "danger" }[] = [
  { value: "running", label: "Running" },
  { value: "sleeping", label: "Sleeping" },
  { value: "blocked", label: "Blocked", tone: "warning" },
  { value: "zombie", label: "Zombie", tone: "danger" },
  { value: "stopped", label: "Stopped", tone: "warning" },
]

/** A workload filter whose group is not among the ones the band lists. */
function groupLabel(key: string) {
  const [kind, ...rest] = key.split(":")
  const name = rest.join(":")
  return kind === "kernel" ? "Kernel threads" : name || key
}

type RowsProps = {
  rows: ProcessRow[]
  memTotal: number
  /** The resource the table is ranked by: its column is drawn at every width. */
  resource: Resource
  /**
   * Whether the server reads the network. Where it does not, the column is
   * left out rather than drawn as a dash on every row.
   */
  network: boolean
  pending: PendingMap
  confirm: ConfirmFn
  signal: Parameters<typeof useProcessVerbs>[0]["signal"]
  onOpen: (process: ProcessRow) => void
  onOpenPid: (pid: number) => void
}

// The heading and both forms of a row must reveal the same columns.
// Keep the ranked reading first, then the other readings, then the start time.
const EXTRA_COLUMN = "hidden @6xl/processes:table-cell"
const STARTED_COLUMN = "hidden @7xl/processes:table-cell"

/**
 * The rows, wide and narrow. Below `xl` the same rows are drawn down the row
 * instead of across it: a ten-column table keeps three on a phone, and what
 * is left is the remains of a table. Nothing is dropped — the PID, the
 * owner, both readings and the state are all part of "is the thing I just
 * deployed alive".
 *
 * Wide, the columns have fixed widths and the process takes what is left
 * (§12: the breakpoint is where the table stops fitting beside the sidebar,
 * not where the window stops being wide). Sized to their content, a long
 * command line pushed Memory, Disk I/O and every row's menu past the panel's
 * edge at 1280 and 1440, behind a sideways scroll nobody knew was there.
 */
function ProcessRows({ rows, ratesReady, ...rest }: RowsProps & { ratesReady: boolean }) {
  const arrived = useArrivals(rows.map(processKey))
  // The memory bars are drawn against the heaviest listed row: against the
  // host's total, a column of 2% processes is a column of empty tracks.
  const heaviest = rows.reduce((top, p) => Math.max(top, p.rss), 0)
  const initial = useInitialRows(rows)
  // Allow for the ranked Disk or Network reading even while Automatic
  // has CPU first. A change of rank must not replace the table mid-read.
  const [measure, fits] = useComparisonTable(59)
  const wide = useBreakpoint("xl") && fits
  return (
    <div ref={measure} className="min-w-0">
      {wide ? (
        <Table className="table-fixed" containerClassName="@container/processes max-h-rail">
          <TableHeader className={stickyTableHeader}>
            <TableRow>
              <TableHead className="w-22 @5xl/processes:w-24">PID</TableHead>
              <TableHead>Process</TableHead>
              {/* When Network joins the other readings, let the text columns
                share the space so the process keeps room for its mark and name. */}
              <TableHead
                className={cn("w-30 @5xl/processes:w-40", rest.network && "@6xl/processes:w-1/10")}
              >
                Owner
              </TableHead>
              <TableHead className={cn("w-1/12", EXTRA_COLUMN)}>User</TableHead>
              <TableHead className="w-28">State</TableHead>
              <TableHead className="w-32 text-right">CPU</TableHead>
              <TableHead className="w-36 text-right">Memory</TableHead>
              <TableHead
                className={cn("w-28 text-right", rest.resource !== "disk" && EXTRA_COLUMN)}
              >
                Disk I/O
              </TableHead>
              {rest.network && (
                <TableHead
                  className={cn("w-28 text-right", rest.resource !== "network" && EXTRA_COLUMN)}
                >
                  Network
                </TableHead>
              )}
              <TableHead className={cn("w-1/12", STARTED_COLUMN)}>Started</TableHead>
              <TableHead className="w-16">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {initial.map((process, index) => (
              <ProcessTableRow
                eager={rows.length <= 40 || index < 10}
                key={processKey(process)}
                process={process}
                ratesReady={ratesReady}
                heaviest={heaviest}
                arrived={arrived.has(processKey(process))}
                {...rest}
              />
            ))}
          </TableBody>
        </Table>
      ) : (
        <ul className="@container/processes divide-y divide-hairline px-4">
          {initial.map((process) => (
            <ProcessNarrowRow
              key={processKey(process)}
              process={process}
              arrived={arrived.has(processKey(process))}
              {...rest}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

function ProcessActions({
  process,
  confirm,
  signal,
  onOpen,
  onOpenPid,
  wide,
}: Pick<RowsProps, "confirm" | "signal" | "onOpen" | "onOpenPid"> & {
  process: ProcessRow
  wide?: boolean
}) {
  const verbs = useProcessVerbs({
    process,
    confirm,
    signal,
    onInspect: () => onOpen(process),
    onOpen: onOpenPid,
  })
  return <VerbActions dim={wide} verbs={verbs} className={wide ? undefined : "shrink-0"} />
}

function ProcessTableRow({
  eager,
  process,
  ratesReady,
  heaviest,
  arrived,
  memTotal,
  resource,
  network,
  pending,
  confirm,
  signal,
  onOpen,
  onOpenPid,
}: Omit<RowsProps, "rows"> & {
  process: ProcessRow
  ratesReady: boolean
  heaviest: number
  eager: boolean
  arrived: boolean
}) {
  const actions = useRowActions<HTMLTableRowElement>()
  const full = eager || actions.show
  const busy = pending[processKey(process)]
  const io = (process.ioReadRate ?? 0) + (process.ioWriteRate ?? 0)
  const net = networkFigure(process)
  return (
    <TableRow
      {...actions.bindings}
      data-workspace-item={processKey(process)}
      data-workspace-name={process.name}
      className={cn("group", arrived && "animate-rise")}
      onActivate={() => onOpen(process)}
    >
      <TableCell className="numeric py-2 font-mono text-muted-foreground">{process.pid}</TableCell>
      <TableCell className="py-2">
        <div className="flex w-full min-w-0 items-center gap-3">
          {full ? (
            <ProcessMark process={process} />
          ) : (
            <span aria-hidden className="size-8 shrink-0" />
          )}
          <div className="min-w-0">
            <RowLink {...ROW_NAME} title={process.name} onClick={() => onOpen(process)}>
              {process.name}
            </RowLink>
            <p
              className={cn(
                "truncate text-hint text-muted-foreground",
                process.cmdline ? "font-mono" : "italic",
              )}
              title={process.cmdline || undefined}
            >
              {processCaption(process)}
            </p>
          </div>
        </div>
      </TableCell>
      {full ? (
        <>
          <TableCell className="py-2">
            <Owner process={process} />
          </TableCell>
          <TableCell className={cn("truncate py-2", EXTRA_COLUMN)}>
            {process.username || "—"}
          </TableCell>
          <TableCell className="py-2">
            <ProcessState process={process} busy={busy} />
          </TableCell>
          <TableCell className="py-2">
            <CpuReading process={process} />
          </TableCell>
          <TableCell className="py-2">
            <MemoryReading process={process} heaviest={heaviest} memTotal={memTotal} />
          </TableCell>
          <TableCell
            className={cn(
              "numeric py-2 text-right font-mono",
              resource === "disk" ? "text-foreground" : cn("text-muted-foreground", EXTRA_COLUMN),
            )}
          >
            {!ratesReady ? "—" : io > 0 ? `${bytes(io)}/s` : "—"}
          </TableCell>
          {network && (
            <TableCell
              className={cn(
                "numeric py-2 text-right font-mono",
                resource === "network"
                  ? "text-foreground"
                  : cn("text-muted-foreground", EXTRA_COLUMN),
              )}
              title={net.title}
            >
              {net.text}
            </TableCell>
          )}
          <TableCell className={cn("truncate py-2 text-muted-foreground", STARTED_COLUMN)}>
            {relativeTime(process.createTime)}
          </TableCell>
          <TableCell className="py-2">
            <ProcessActions
              process={process}
              signal={signal}
              onOpenPid={onOpenPid}
              confirm={confirm}
              onOpen={onOpen}
              wide
            />
          </TableCell>
        </>
      ) : (
        <>
          <td className="truncate">{ownerName(process) || managerName(process.manager)}</td>
          <td className={cn("truncate", EXTRA_COLUMN)}>{process.username}</td>
          <td>{process.state}</td>
          <td>{process.cpuReady !== false && percent(process.cpuPercent)}</td>
          <td>{bytes(process.rss)}</td>
          <td className={resource !== "disk" ? EXTRA_COLUMN : undefined}>
            {ratesReady && rate(io)}
          </td>
          {network && (
            <td className={resource !== "network" ? EXTRA_COLUMN : undefined}>{net.text}</td>
          )}
          <td className={STARTED_COLUMN}>{relativeTime(process.createTime)}</td>
          <td />
        </>
      )}
    </TableRow>
  )
}

/**
 * A row drawn down rather than across. Still a row, not a card: no frame,
 * a hairline to the next, a wash under the pointer. The title is the real
 * button; the surrounding click is a convenience for the pointer that skips
 * any press landing on a control of its own.
 */
function ProcessNarrowRow({
  process,
  arrived,
  memTotal,
  resource,
  pending,
  confirm,
  signal,
  onOpen,
  onOpenPid,
}: Omit<RowsProps, "rows"> & { process: ProcessRow; arrived: boolean }) {
  const actions = useRowActions<HTMLLIElement>()
  const busy = pending[processKey(process)]
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: the row's name is the link or button a keyboard opens it by
    <li
      {...actions.bindings}
      data-workspace-item={processKey(process)}
      data-workspace-name={process.name}
      className={cn(
        "group flex min-w-0 items-start gap-3 py-3 transition-colors hover:bg-row-hover",
        PROCESS_ROW,
        ROW_BLEED,
        arrived && "animate-rise",
      )}
      onClick={(event) => surfacePress(event, () => onOpen(process))}
    >
      <ProcessMark process={process} />
      <div className={PROCESS_SUBJECT}>
        <div className={PROCESS_NAME}>
          <RowLink data-workspace-primary onClick={() => onOpen(process)}>
            {process.name}
          </RowLink>
          <span className="numeric font-mono text-hint text-muted-foreground">{process.pid}</span>
        </div>
        <p
          className={cn(
            "truncate text-hint text-muted-foreground",
            process.cmdline ? "font-mono" : "italic",
          )}
        >
          {processCaption(process)}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-hint">
          <ProcessState process={process} busy={busy} />
          <span
            className={cn(
              "numeric font-mono",
              cpuTone(process.cpuPercent) !== "default" && "text-warning",
            )}
          >
            {process.cpuReady === false ? "Sampling CPU" : `${percent(process.cpuPercent)} CPU`}
          </span>
          <span className="numeric font-mono text-muted-foreground">
            {bytes(process.rss)}
            {memTotal > 0 && ` · ${((process.rss / memTotal) * 100).toFixed(0)}%`}
          </span>
          {resource === "disk" && (
            <span className="numeric font-mono">
              {rate((process.ioReadRate ?? 0) + (process.ioWriteRate ?? 0))} disk
            </span>
          )}
          {resource === "network" && <NarrowNetwork process={process} />}
          <span className="min-w-0 truncate text-muted-foreground">
            {ownerName(process) || managerName(process.manager)}
            {process.username && ` · ${process.username}`}
          </span>
        </div>
      </div>
      {actions.show ? (
        <ProcessActions
          process={process}
          signal={signal}
          onOpenPid={onOpenPid}
          confirm={confirm}
          onOpen={onOpen}
        />
      ) : (
        <span aria-hidden className="w-25 shrink-0" />
      )}
    </li>
  )
}

/** A narrow row's network, its two directions in the title. */
function NarrowNetwork({ process }: { process: ProcessRow }) {
  const net = networkFigure(process)
  return (
    <span className="numeric font-mono" title={net.title}>
      <span className="whitespace-nowrap">{net.total === null ? "—" : rate(net.total)}</span>{" "}
      network
    </span>
  )
}

/** The state, or the verb in flight while a signal is out — lit, because it is happening. */
function ProcessState({ process, busy }: { process: ProcessRow; busy?: string }) {
  if (busy) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium">
        <StatusDot tone="notice" />
        <TextShimmer>{`${busy}…`}</TextShimmer>
      </span>
    )
  }
  return <Status state={processStateTone(process.state)} label={process.state} />
}

/**
 * A share of one core, as a figure and a short bar. The bar fills at a whole
 * core, so a process using three is a full bar and a figure past 100%.
 */
function CpuReading({ process }: { process: ProcessRow }) {
  const tone = cpuTone(process.cpuPercent)
  const ready = process.cpuReady !== false
  return (
    <div className="flex items-center justify-end gap-2">
      <Meter
        size="cell"
        decorative
        value={ready ? Math.min(process.cpuPercent, 100) : 0}
        color={
          tone === "danger" ? "var(--destructive)" : tone === "warning" ? "var(--warning)" : HUE.cpu
        }
      />
      <span
        className={cn(
          "numeric w-13 text-right font-mono",
          tone === "danger"
            ? "font-medium text-destructive"
            : tone === "warning"
              ? "text-warning"
              : "text-muted-foreground",
        )}
      >
        {ready ? percent(process.cpuPercent) : "—"}
      </span>
    </div>
  )
}

function MemoryReading({
  process,
  heaviest,
  memTotal,
}: {
  process: ProcessRow
  heaviest: number
  memTotal: number
}) {
  return (
    <div
      className="flex items-center justify-end gap-2"
      title={memTotal > 0 ? `${percent((process.rss / memTotal) * 100)} of the host` : undefined}
    >
      <Meter
        size="cell"
        decorative
        value={heaviest > 0 ? (process.rss / heaviest) * 100 : 0}
        color={HUE.mem}
      />
      <span className="numeric w-16 text-right font-mono">{bytes(process.rss)}</span>
    </div>
  )
}

/** The process as the product it is; a name this cannot place keeps a glyph. */
function ProcessMark({ process }: { process: ProcessRow }) {
  return <ProductLogo id={processProduct(process.name)} size="sm" fallback={Cpu} />
}

/**
 * Who supervises the process: its name as its owner knows it — a container
 * by its name rather than the id its cgroup carries — over the kind, with
 * the supervisor's own mark where it has one: PM2 and Docker are products,
 * systemd and the kernel are not.
 */
const SUPERVISOR_PRODUCT: Partial<Record<ProcessRow["manager"], string>> = {
  pm2: "pm2",
  container: "docker",
}

function Owner({ process }: { process: ProcessRow }) {
  const product = SUPERVISOR_PRODUCT[process.manager]
  // A login session's scope is systemd's bookkeeping, not a name anybody
  // gave it; the kind leads and the session's number follows.
  const name =
    process.manager === "kernel" || process.manager === "session" ? "" : ownerName(process)
  const session =
    process.manager === "session" && process.managerName
      ? process.managerName.replace(/^session-/, "session ").replace(/\.scope$/, "")
      : ""
  return (
    <div className="min-w-0">
      <p className="flex min-w-0 items-center gap-1.5" title={name || undefined}>
        {product && <ProductGlyph id={product} className="size-3" />}
        <span className="truncate">{name || managerName(process.manager)}</span>
      </p>
      {(name || session) && (
        <p className="truncate text-hint text-muted-foreground">
          {name ? managerName(process.manager) : session}
        </p>
      )}
    </div>
  )
}

/** Accounts drawn as chips of their own before the rest fold into one. */
const USER_CHIPS = 3

/**
 * Whose processes, as chips beside the owner chips. The accounts with the
 * most processes are chips of their own, each a second press away from
 * clearing; a server with a dozen service accounts keeps the rest behind one
 * more chip rather than a strip that pushes the table down. The account the
 * table is narrowed to is always drawn, so the filter in force is never
 * hidden in a menu.
 */
function UserChips({
  users,
  value,
  onChange,
  phone,
}: {
  phone: boolean
  users: ProcessList["users"]
  value: string
  onChange: (value: string) => void
}) {
  if (users.length === 0) return null
  const fold = users.length > USER_CHIPS + 1
  const shown = fold ? users.slice(0, USER_CHIPS) : users
  const rest = fold ? users.slice(USER_CHIPS) : []
  const chosen = rest.find((option) => option.value === value)
  return (
    <ChipStrip
      aria-label="User"
      bleed={!phone}
      className={phone ? "flex-wrap overflow-visible" : undefined}
    >
      {[...shown, ...(chosen ? [chosen] : [])].map((option) => (
        <FilterChip
          key={option.value}
          selected={value === option.value}
          onClick={() => onChange(value === option.value ? "" : option.value)}
        >
          <span className="font-mono">{option.label}</span> <ChipCount>{option.count}</ChipCount>
        </FilterChip>
      ))}
      {rest.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <FilterChip aria-label={`${rest.length} more users`}>+{rest.length}</FilterChip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52 [--menu-limit:--spacing(80)]">
            <DropdownMenuLabel>User</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={value}
              onValueChange={(next) => onChange(next === value ? "" : next)}
            >
              {rest.map((option) => (
                <DropdownMenuRadioItem key={option.value} value={option.value}>
                  <span className="min-w-0 flex-1 truncate font-mono">{option.label}</span>
                  <span className="numeric text-hint text-muted-foreground">{option.count}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </ChipStrip>
  )
}

function ProcessTableSettings({
  limit,
  setLimit,
  refreshSeconds,
  setRefreshSeconds,
  order,
  setOrder,
}: {
  limit: number
  setLimit: (value: number) => void
  refreshSeconds: number
  setRefreshSeconds: (value: number) => void
  order: "resource" | "uptime"
  setOrder: (value: "resource" | "uptime") => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Refresh settings · Every ${refreshSeconds}s · ${limit} rows`}
          className="text-muted-foreground"
        >
          <SettingsSliders className="size-3.5" />
          Every {refreshSeconds}s · {limit} rows
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent phoneTitle="Process list settings" align="end" className="w-52">
        {/* Age is the one order that is not a resource: the picture stays
            on its resource, and the table lists the longest-running first. */}
        <DropdownMenuLabel>Order</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={order}
          onValueChange={(value) => setOrder(value === "uptime" ? "uptime" : "resource")}
        >
          <DropdownMenuRadioItem value="resource">Heaviest first</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="uptime">Longest-running first</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Refresh every</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={String(refreshSeconds)}
          onValueChange={(value) => setRefreshSeconds(Number(value))}
        >
          {[2, 4, 10, 30].map((seconds) => (
            <DropdownMenuRadioItem key={seconds} value={String(seconds)}>
              {seconds} seconds
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Maximum rows</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={String(limit)}
          onValueChange={(value) => setLimit(Number(value))}
        >
          {[100, 200, 500].map((count) => (
            <DropdownMenuRadioItem key={count} value={String(count)}>
              {count} rows
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
