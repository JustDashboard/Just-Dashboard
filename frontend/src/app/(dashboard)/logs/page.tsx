"use client"

import { useEffect, useMemo, useState } from "react"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useQuestionHistory, useHistoryVisit } from "@/components/workspace/history"
import { useRouter, useSearchParams } from "next/navigation"
import { ListUnordered, Logs, SidebarLeftClose, SidebarLeftOpen } from "@/components/icons"
import { cn } from "@/lib/utils"
import { useShortTouch } from "@/lib/breakpoints"
import { useLogSize } from "@/components/logs/use-log-size"
import { get } from "@/lib/api"
import type { DbFleetEntry, LogSource, LogSourceIndex } from "@/lib/types"
import {
  EMPTY_FILTER,
  fieldsFromParams,
  filterQuery,
  levelsFromParam,
  readLogWindow,
  resolveRange,
} from "@/lib/log/filter"
import { STACK_LENS, lensFor, withLensDefaults } from "@/lib/log/lenses"
import { journalSource } from "@/lib/log/sources"
import type { LogFilterState, LogMode, LogTimeRange } from "@/components/logs/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useHost } from "@/hooks/use-metrics"
import { usePanelSize } from "@/lib/panel-size"
import { useSessionState, useViewState } from "@/lib/view-state"
import { Page, PageContext } from "@/components/page"
import { PaneBar, paneShown, type PaneStop } from "@/components/phone-panes"
import { unitProduct } from "@/components/product-logo"
import { EmptyState } from "@/components/state"
import { IconAction } from "@/components/icon-action"
import { ResizeHandle } from "@/components/resize-handle"
import { Button } from "@/components/ui/button"
import { SourceRail, railSources, sourceProduct } from "@/components/logs/source-rail"
import { SourceIdentity } from "@/components/logs/source-facts"
import { ExportDialog } from "@/components/logs/export-dialog"
import { askOf, withAsk } from "@/components/logs/logs-model"
import { LogWorkspace } from "@/components/logs/log-workspace"
import { useLensReadings } from "@/components/logs/lens-readings"
import type {
  LogWindow,
  ServiceLogSource,
  ServiceLogsContext,
} from "@/components/logs/service-logs"
import { serviceViews, useServiceFinds } from "@/components/logs/service-views"
import {
  RecordColumn,
  RecordIdentity,
  recordQueryKey,
  useRequestRecords,
} from "@/components/logs/request-records"
import { railSourceFor } from "@/components/logs/service-views-model"
import { sectionHref } from "@/components/database/engine"
import type { RequestsView } from "@/components/deploy/requests-workspace"
import {
  EMPTY_REQUEST_QUERY,
  QUERY_PARAMS,
  completeQuery,
  queryFromParams,
  queryParams,
  type RequestQuery,
} from "@/components/deploy/logs-model"
import { localInputValue } from "@/lib/format"

const RAIL = { min: 208, max: 420, base: 272 }

/** The rail's toggle: its glyph stands on the edge of the lines under it, so its box starts that much sooner. */
const RAIL_TOGGLE = "mr-1 -ml-1.5 size-7 shrink-0 pointer-coarse:-ml-3 pointer-coarse:size-11"

/** The readings every source offers; a page view's id — events, runs, queries — joins them where the source has it. */
const MODES = ["live", "search", "insights"]

/**
 * The lines' column where it stacks under the rail, from `md` up to `lg`: a
 * window's height, not what is left of one. Below `md` nothing stacks and it
 * is the pane's whole height.
 */
const COLUMN = "md:max-lg:h-[max(32rem,calc(100dvh-5rem))] md:max-lg:flex-none"

/** A phone's two panes: the log that is open, and the sources to open another. */
type PhonePane = "log" | "sources"
const PHONE_STOPS: PaneStop<PhonePane>[] = [
  { key: "log", label: "Log", icon: <Logs /> },
  { key: "sources", label: "Sources", icon: <ListUnordered /> },
]

// Enlarged text and a keyboard can leave as little room as a rotated phone.
// Keep both panes mounted so switching between them retains the reading.
function useLogLayout(pane: PhonePane) {
  const { measure, width, screenHeight } = useLogSize()
  const short = useShortTouch() || (screenHeight > 0 && screenHeight < (width < 28 ? 37 : 32))
  const shown = (name: PhonePane) =>
    short && pane !== name ? "hidden" : paneShown(pane === name, "md")
  // A phone on its side has 320px for everything. The switch beside the name
  // gives its row to the lines, which otherwise kept less than two of theirs.
  const seated = short && width >= 32
  const log = shown("log")
  return {
    short,
    seated,
    measure,
    until: short ? "measured" : "md",
    log,
    column: cn(!short && COLUMN, log),
    page: short
      ? undefined
      : "max-md:gap-1.5 max-md:pt-1 md:max-lg:h-auto md:max-lg:overflow-visible",
    frame: cn(
      "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
      !short &&
        "max-md:-mx-(--page-inset) max-md:-mb-6 md:rounded-group md:border md:border-transparent md:max-lg:flex-none lg:flex-row",
    ),
    rail: cn(
      "relative flex shrink-0 border-hairline",
      short
        ? "min-h-0 flex-1"
        : "max-md:min-h-0 max-md:flex-1 md:max-h-64 md:border-b lg:max-h-none lg:w-(--jd-rail) lg:border-r lg:border-b-0",
      shown("sources"),
    ),
  } as const
}

/** A page view's id as a link may name it, before the views it could name are known. */
const VIEW_ID = /^[a-z][a-z-]{0,31}$/

/** History on a stretch of time, narrowed, on this source or the one a view names. */
type OpenAt = LogWindow & { source?: string }

/** The words a link into a source says; a record's link says its own in their place. */
const SOURCE_PARAMS = ["source", "mode", "q", "unit", "since", "until", "f", "levels", "lens"]

function validLens(id: string | null) {
  return id === "none" || lensFor(id ?? undefined) ? (id as string) : ""
}

/** What the server reads a source as: the unit's lens for one unit of the journal. */
function detectedLensOf(
  source: LogSource | null,
  unit: string,
  units: LogSourceIndex["units"],
): string | undefined {
  if (!source) return undefined
  if (source.kind === "journal" && unit) return units.find((u) => u.name === unit)?.lens
  return source.lens
}

/**
 * The logs page is a workbench, like the terminal: one frame around the whole
 * screen, the sources down the left and the lines on the right, a hairline
 * between them. The rail hides and resizes the way the terminal's session
 * rail does, and remembers both.
 *
 * Over the frame, the page reads the way a deployment's Logs page does: the
 * chosen source as its identity line, with Export and the shortcuts at its
 * end, then the frame, whose lens row counts what the log adds up to.
 *
 * It is every service page's reading in one place. A source is offered the
 * views its own page has beside Stream, History and Insights — a container's
 * Events, a unit's Runs, a saved database's Queries, a site's Requests — and
 * the rail lists the request records beside the logs they are read from,
 * each read in the same column under the same strip.
 */
export default function LogsPage() {
  const visit = useHistoryVisit()
  return <LogsScreen key={visit} />
}

function useLogSource(
  listed: LogSource[],
  ready: boolean,
  picked: string,
  unit: string,
  record: string,
) {
  // The source the address names, among those the rail lists.
  const listedPick = useMemo(
    () =>
      picked
        ? listed.find(
            (s) => s.id === picked || (picked.startsWith("journal:") && s.kind === "journal"),
          )
        : undefined,
    [listed, picked],
  )
  // A link can name a source the rail does not list under that id: a page's
  // log card names a container by its name where the inventory lists it by
  // id, and Interfaces offers the kernel ring that the rail leaves out where
  // kern.log holds the same lines. Such a source is asked about on its own,
  // through the same parsing and administrator gate as reading it, and only
  // said to be gone when that answer is that it is.
  const unlisted = Boolean(picked) && ready && !listedPick && !record
  const linkedSource = usePoll(
    (signal) => get<LogSource>("/logs/source", { source: picked }, signal),
    0,
    [picked],
    { enabled: unlisted },
  )
  const resolved = unlisted && linkedSource.data?.id === picked ? linkedSource.data : undefined

  // The first source is streaming before you choose one. Landing on an empty
  // pane and a "pick something" sign wastes the visit: nine times out of ten
  // the answer is in syslog, and the operator can switch in one click if it is
  // not. Derived rather than stored, so no effect has to sync it.
  const selected: LogSource | null = useMemo(() => {
    const list = listed
    if (!picked) {
      return (
        list.find((s) => s.id === "file:/var/log/syslog") ??
        list.find((s) => s.kind === "system" && (s.label === "syslog" || s.label === "messages")) ??
        list.find((s) => s.kind === "journal") ??
        list[0] ??
        null
      )
    }
    return listedPick ?? resolved ?? null
  }, [listed, picked, listedPick, resolved])

  // The journal is one source with a thousand faces, so the unit rides on the
  // id rather than filling the rail with systemd's inventory.
  const sourceId = useMemo(() => {
    if (!selected) return ""
    if (selected.kind === "journal" && unit) return journalSource(unit)
    return selected.id
  }, [selected, unit])
  return { sourceId, selected, linkedSource }
}

function LogsScreen() {
  const [question, setQuestion] = useState(0)
  const {
    editing,
    commit: commitQuestion,
    begin: beginQuestion,
  } = useQuestionHistory(() => setQuestion((value) => value + 1))
  const params = useSearchParams()
  const host = useHost()
  const { can } = useAuth()
  const admin = can("system.admin")
  const sources = usePoll(
    (signal) => get<LogSourceIndex>("/logs/sources", undefined, signal),
    60000,
  )
  const listed = useMemo(() => railSources(sources.data, admin), [sources.data, admin])

  // A link to a request record names the record and its question, in the
  // request log's own words — whose `since` is a request window, not a log's.
  const recordLink = params.get("requests") ?? ""
  // Keep exact instants from shared links; converting them to local input values
  // before searching would lose the offset during a repeated daylight-saving hour.
  const [initialWindow] = useState(() =>
    recordLink ? { since: "", until: "", error: undefined } : readLogWindow(params),
  )
  const [windowError, setWindowError] = useState(initialWindow.error)
  // A link into the page is a complete question and sets the whole window;
  // arriving bare — the rail's own link — reopens the window this tab had,
  // which the effect below then writes back into the address bar.
  const linked = !recordLink && SOURCE_PARAMS.some((key) => params.has(key))
  const arrival = <T,>(value: T) => (linked ? value : undefined)
  const [picked, setPicked] = useSessionState(
    "logs.source",
    "",
    arrival(params.get("source") ?? ""),
  )
  const [mode, setMode] = useSessionState<LogMode>(
    "logs.mode",
    "live",
    arrival(
      initialWindow.since || initialWindow.until
        ? "search"
        : VIEW_ID.test(params.get("mode") ?? "")
          ? (params.get("mode") as LogMode)
          : "live",
    ),
  )
  // A link carries the whole question — its fields and levels too — with
  // anything the server would refuse dropped rather than sent.
  const [filter, setFilter] = useSessionState<LogFilterState>(
    "logs.filter",
    EMPTY_FILTER,
    arrival({
      ...EMPTY_FILTER,
      q: params.get("q") ?? "",
      levels: levelsFromParam(params.get("levels")),
      fields: fieldsFromParams(params.getAll("f")),
    }),
  )
  // The lens is in the address only when the reader forced one: a detected
  // lens is the source's own and would only go stale in a link.
  const [lens, setLens] = useSessionState("logs.lens", "", arrival(validLens(params.get("lens"))))
  const [unit, setUnit] = useSessionState(
    "logs.unit",
    "",
    arrival(
      params.get("unit") ??
        (params.get("source")?.startsWith("journal:")
          ? params.get("source")!.slice("journal:".length)
          : ""),
    ),
  )
  const [range, setRange] = useSessionState<LogTimeRange>(
    "logs.range",
    "24h",
    arrival(initialWindow.since || initialWindow.until ? "custom" : "24h"),
  )
  const [since, setSince] = useSessionState("logs.since", "", arrival(initialWindow.since))
  const [until, setUntil] = useSessionState("logs.until", "", arrival(initialWindow.until))
  // The request record on screen in place of a source, when one is.
  const [record, setRecord] = useSessionState(
    "logs.requests",
    "",
    recordLink || (linked ? "" : undefined),
  )
  const [recordView, setRecordView] = useSessionState<RequestsView>(
    "logs.requests.view",
    "requests",
    recordLink ? (params.get("mode") === "insights" ? "insights" : "requests") : undefined,
  )
  // Kept under the record's owner's key, so the question on a deployment's
  // requests is the same here and on its own Logs page.
  const [storedQuery, setRecordQuery] = useSessionState<RequestQuery>(
    recordQueryKey(record),
    EMPTY_REQUEST_QUERY,
    recordLink ? queryFromParams(params) : undefined,
  )
  const recordQuery = useMemo(() => completeQuery(storedQuery), [storedQuery])
  const [context, setContext] = useSessionState("logs.context", 0)
  const [archives, setArchives] = useSessionState("logs.archives", false)
  const [boot, setBoot] = useSessionState("logs.boot", false)
  const [showRail, setShowRail] = useViewState("logs.rail", true)
  // On a phone the sources are a pane of their own, picked on the bar at the
  // foot, and the page opens on the log: the reason it was opened.
  const [phonePane, setPhonePane] = useState<PhonePane>("log")
  const layout = useLogLayout(phonePane)
  const { column, short } = layout
  const [railWidth, setRailWidth, resetRailWidth] = usePanelSize("logs.rail", RAIL.base)
  const railPx = Math.max(RAIL.min, Math.min(RAIL.max, railWidth))
  // A jump to a moment — a view's "open the log around this" — is a History
  // run of its own, which a pane already on History would not make.
  const [jump, setJump] = useState(0)
  const [origin, setOrigin] = useState<{ label: string; question: number }>()
  const router = useRouter()
  const requests = useRequestRecords()

  const { selected, sourceId, linkedSource } = useLogSource(
    listed,
    sources.data !== undefined,
    picked,
    unit,
    record,
  )
  const units = sources.data?.units
  const detectedLens = useMemo(
    () => detectedLensOf(selected, unit, units ?? []),
    [selected, unit, units],
  )

  // A source read through another lens is a different vocabulary: its fields
  // would silently empty the new one (`event:slow` on auth.log), so they go,
  // and the new lens's own defaults take their place as chips. A lens the
  // reader forced was forced on the source they left.
  const switchSource = (source: LogSource, nextUnit: string) => {
    const next = detectedLensOf(source, nextUnit, units ?? [])
    const current = lens === "none" ? undefined : lens || detectedLens
    if (lens) setLens("")
    if (next !== current) {
      setFilter((f) => withLensDefaults({ ...f, fields: {} }, lensFor(next), lensFor(current)))
    }
  }

  // The source as its own page hands it to a view: the unit rather than the
  // whole journal, and the product and state the rail draws it with.
  const readLens = lens === "none" ? undefined : lens || detectedLens
  const viewSource = useMemo<ServiceLogSource | undefined>(() => {
    if (!selected) return undefined
    const oneUnit = selected.kind === "journal" && unit !== ""
    return {
      ...selected,
      id: sourceId,
      label: oneUnit ? unit : selected.label,
      status: oneUnit ? units?.find((u) => u.name === unit)?.active : selected.status,
      // What the whole journal holds is not what one unit's does.
      detail: oneUnit ? undefined : selected.detail,
      lens: detectedLens,
      // A unit's journal is the product the unit runs, where it names one.
      product: (oneUnit ? unitProduct(unit) : undefined) ?? sourceProduct(selected, host?.platform),
    }
  }, [selected, sourceId, unit, units, detectedLens, host?.platform])
  // The whole journal says what it is: asked once it is the source on
  // screen, and again only every few minutes, since it grows slowly.
  const wholeJournal = selected?.kind === "journal" && unit === "" && !record
  const journal = usePoll(
    (signal) => get<LogSource>("/logs/source", { source: "journal:" }, signal),
    5 * 60_000,
    [],
    { enabled: wholeJournal },
  )
  const finds = useServiceFinds(record ? undefined : viewSource, readLens, requests.sites)

  // The lens's readings are the counts on the lens row's chips, as a
  // deployment's output carries them: tiles over the frame took a laptop's
  // live tail down to nine lines and said again what the chips count.
  const readings = useLensReadings(
    sourceId,
    lensFor(
      lens === "none"
        ? undefined
        : (readLens ?? (selected?.kind === "stack" ? STACK_LENS : undefined)),
    ),
    { forcedLens: lens, enabled: !record && !windowError },
  )

  // Another log opened on a stretch of time, from a view or a request —
  // History on it, narrowed where the asker knows how. A source the rail
  // does not list is asked about on its own, as a link to one is, and said to
  // be gone rather than swapped for another when it is.
  const openLog = (id: string | undefined, at: OpenAt) => {
    // A submitted question has its own browser history entry. The explicit
    // return belongs to this jump only, never to a later search.
    const label = record ? "Requests" : views.find((v) => v.id === mode)?.label
    if (label) setOrigin({ label, question: question + 1 })
    commitQuestion()
    setRecord("")
    if (id !== undefined && id !== sourceId) {
      const target = railSourceFor(listed, id)
      if (target) switchSource(target.source, target.unit)
      setPicked(target?.source.id ?? id)
      setUnit(target?.unit ?? "")
    }
    setRange("custom")
    setSince(at.since)
    setUntil(at.until)
    const ask = askOf(at)
    if (ask) setFilter((f) => withAsk(f, ask))
    setMode("search")
    setJump((n) => n + 1)
  }
  // Not while the link's window is refused: its bounds are not dates, and the
  // page draws the refusal instead of any view.
  const ctx: ServiceLogsContext | undefined =
    viewSource && !windowError
      ? {
          source: viewSource,
          sourceId,
          lens: lensFor(readLens),
          filter,
          window: resolveRange(range, since, until),
          setFilter,
          // A view that names another source is heard: a database's statement
          // opens its server's own log.
          openHistory: (at: OpenAt) => openLog(at.source, at),
          openLive: () => setMode("live"),
        }
      : undefined
  const views = viewSource
    ? serviceViews(viewSource, finds, {
        openLog,
        onQuery: (conn: DbFleetEntry) => router.push(sectionHref(conn.id, "query")),
      })
    : []
  // A view the source does not have — Events kept from a container, now on
  // syslog — reads as Live until a source that has it is chosen again.
  const shownMode = MODES.includes(mode) || views.some((v) => v.id === mode) ? mode : "live"
  const shownView = views.find((v) => v.id === shownMode)
  const found = requests.records.find((r) => r.id === record)

  const predicates = filterQuery(filter).f
  const predicatesKey = JSON.stringify(predicates ?? [])
  const recordWords = JSON.stringify(record ? queryParams(recordQuery) : [])
  useEffect(() => {
    if (windowError || editing.current) return
    const url = new URL(window.location.href)
    if (record) {
      // A record's address is the record and its question, in the request
      // log's own words, so a link opens on the same rows.
      for (const key of [...SOURCE_PARAMS, ...QUERY_PARAMS]) url.searchParams.delete(key)
      url.searchParams.set("requests", record)
      if (recordView === "insights") url.searchParams.set("mode", "insights")
      for (const [key, value] of JSON.parse(recordWords) as [string, string][]) {
        url.searchParams.set(key, value)
      }
      window.history.replaceState(null, "", url)
      return
    }
    if (!sourceId) return
    url.searchParams.delete("requests")
    for (const key of QUERY_PARAMS) {
      if (!SOURCE_PARAMS.includes(key)) url.searchParams.delete(key)
    }
    url.searchParams.set("source", sourceId)
    if (shownMode !== "live") url.searchParams.set("mode", shownMode)
    else url.searchParams.delete("mode")
    if (filter.q) url.searchParams.set("q", filter.q)
    else url.searchParams.delete("q")
    url.searchParams.delete("f")
    for (const predicate of JSON.parse(predicatesKey) as string[]) {
      url.searchParams.append("f", predicate)
    }
    if (filter.levels.length) url.searchParams.set("levels", filter.levels.join(","))
    else url.searchParams.delete("levels")
    if (lens) url.searchParams.set("lens", lens)
    else url.searchParams.delete("lens")
    for (const [key, value] of Object.entries(
      range === "custom" ? { since, until } : { since: "", until: "" },
    )) {
      if (value && Number.isFinite(Date.parse(value)))
        url.searchParams.set(key, new Date(value).toISOString())
      else url.searchParams.delete(key)
    }
    window.history.replaceState(null, "", url)
  }, [
    question,
    editing,
    record,
    recordView,
    recordWords,
    sourceId,
    shownMode,
    filter.q,
    filter.levels,
    predicatesKey,
    lens,
    range,
    since,
    until,
    windowError,
  ])

  const onFilterChange = (next: LogFilterState) => {
    beginQuestion()
    setFilter(next)
  }
  const identity = record
    ? found && (
        <RecordIdentity key={record} record={found} short={short} aside={<WorkspaceHelp />} />
      )
    : viewSource &&
      selected &&
      !windowError && (
        <SourceIdentity
          key={sourceId}
          short={short}
          source={viewSource}
          journal={
            wholeJournal
              ? {
                  units: units?.length,
                  size: journal.data?.size,
                  oldest: journal.data?.oldest,
                  loading: journal.loading && !journal.data,
                }
              : undefined
          }
          aside={
            <div className="flex items-center gap-2">
              {/* A page view with its own export — a site's requests — is not
                the log's lines, and two Export buttons would be two answers. */}
              {(!shownView || shownView.filtered) && (
                <ExportDialog
                  sourceId={sourceId}
                  source={selected}
                  filter={filter}
                  boot={boot}
                  lens={lens}
                />
              )}
              <WorkspaceHelp />
            </div>
          }
        />
      )

  const railToggle = (
    <IconAction
      label={showRail ? "Hide the sources" : "Show the sources"}
      aria-pressed={showRail}
      // A phone has the switcher over the panes for this.
      className={cn(RAIL_TOGGLE, short ? "hidden" : "max-md:hidden")}
      onClick={() => setShowRail((value) => !value)}
    >
      {showRail ? <SidebarLeftClose /> : <SidebarLeftOpen />}
    </IconAction>
  )
  const paneSwitch = <PaneSwitch layout={layout} active={phonePane} onPick={setPhonePane} />
  // Equivalent URLs can reorder fields when a restored question is written back.
  const questionParams = new URLSearchParams(params.toString())
  questionParams.sort()

  return (
    // A tablet stacks the rail above a full-height column. A phone gives
    // each pane the whole screen and keeps the switch above it.
    <Workspace
      name="Logs"
      rows={false}
      memory
      stateKey={`logs.${sourceId}.${shownMode}.${questionParams.toString()}`}
      refresh={() => {
        sources.refresh()
        setJump((value) => value + 1)
      }}
    >
      <Page fill={short ? "workspace" : true} className={layout.page}>
        {/* The shortcuts' `?` closes the identity line (its `aside`), never
            a row of its own (16 Nov): with no line drawn — no source read
            yet, or a window that failed — the `?` key still opens them. */}
        <PageContext title="Logs" />
        <LogHead layout={layout} paneSwitch={paneSwitch}>
          {identity}
        </LogHead>

        {/* The whole workbench is one group. The rail and the lines are
          parted by a hairline: with a gap between them they read as two
          boxes floating on the page, and the screen is one working surface.
          On a phone the one pane runs to the window's edges. */}
        <div style={{ "--jd-rail": `${railPx}px` } as React.CSSProperties} className={layout.frame}>
          {layout.measure}
          {(showRail || phonePane === "sources") && (
            <div className={cn(layout.rail, !short && !showRail && "md:hidden")}>
              <SourceRail
                index={sources.data}
                sources={listed}
                loading={sources.loading}
                error={sources.error}
                selectedId={record ? null : (selected?.id ?? null)}
                onSelect={(source) => {
                  // Picking a source on a phone is asking to read it.
                  setPhonePane("log")
                  if (record || source.id !== selected?.id) commitQuestion()
                  setRecord("")
                  switchSource(source, source.kind === "journal" ? unit : "")
                  setPicked(source.id)
                  if (source.kind !== "journal") setUnit("")
                }}
                records={requests.records}
                selectedRecord={record || null}
                onSelectRecord={(next) => {
                  setPhonePane("log")
                  if (next.id !== record) commitQuestion()
                  setRecord(next.id)
                }}
                onRescan={() => sources.refresh()}
                platform={host?.platform}
              />
              <ResizeHandle
                side="left"
                label="Sources panel width"
                value={railPx}
                min={RAIL.min}
                max={RAIL.max}
                onChange={(px, commit) => setRailWidth(px, commit)}
                onReset={resetRailWidth}
                className={cn("absolute inset-y-0 -right-1 z-sticky", short && "hidden")}
              />
            </div>
          )}

          {windowError ? (
            <Blank leading={railToggle} className={column}>
              <EmptyState
                icon={Logs}
                title="Invalid log window"
                description={windowError}
                action={
                  <Button
                    variant="outline"
                    onClick={() => {
                      setWindowError(undefined)
                      setRange("24h")
                      setSince("")
                      setUntil("")
                    }}
                  >
                    Use last 24 hours
                  </Button>
                }
              />
            </Blank>
          ) : record ? (
            found ? (
              <RecordColumn
                className={column}
                key={record}
                record={found}
                leading={railToggle}
                view={recordView}
                onViewChange={setRecordView}
                query={recordQuery}
                onQueryChange={setRecordQuery}
                openLog={openLog}
              />
            ) : (
              <Blank leading={railToggle} className={column}>
                <EmptyState
                  icon={Logs}
                  title={
                    requests.settled ? "Request record unavailable" : "Looking for request records…"
                  }
                  description={
                    requests.settled
                      ? `The requested record (${record}) is not among this host's deployments and sites with one. The deployment may have been removed, or the site may no longer write an access log of its own.`
                      : undefined
                  }
                />
              </Blank>
            )
          ) : selected ? (
            <LogWorkspace
              key={sourceId}
              workbench
              short={short}
              refreshToken={jump}
              className={column}
              flush
              leading={railToggle}
              // The identity line over the frame names it — a unit's journal
              // as the unit — so the strip is the views alone.
              name={null}
              source={selected}
              sourceId={sourceId}
              units={sources.data?.units ?? []}
              views={ctx && views.map((view) => ({ ...view, render: () => view.render(ctx) }))}
              mode={shownMode}
              historyBack={
                shownMode === "search" && origin?.question === question
                  ? { label: origin.label, onClick: () => window.history.back() }
                  : undefined
              }
              onModeChange={(next) => {
                if (next !== mode) commitQuestion()
                setMode(next)
              }}
              filter={filter}
              onFilterChange={onFilterChange}
              onSubmitQuestion={() => {
                if (editing.current) commitQuestion()
              }}
              unit={unit}
              onUnitChange={(next) => {
                if (next !== unit) commitQuestion()
                switchSource(selected, next)
                setUnit(next)
              }}
              lens={lens}
              onLensChange={(next) => {
                setLens(next)
                setFilter((f) => ({ ...f, fields: {} }))
              }}
              detectedLens={detectedLens}
              readings={readings}
              range={range}
              onRangeChange={setRange}
              since={since}
              until={until}
              onCustomRange={(from, to) => {
                setRange("custom")
                setSince(localInputValue(from))
                setUntil(localInputValue(to))
              }}
              context={context}
              onContextChange={setContext}
              archives={archives}
              onArchivesChange={setArchives}
              boot={boot}
              onBootChange={setBoot}
            />
          ) : (
            <Blank leading={railToggle} className={column}>
              <EmptyState
                icon={Logs}
                title={
                  sources.loading || linkedSource.loading
                    ? "Looking for logs…"
                    : picked
                      ? "Requested log source unavailable"
                      : "No log sources on this host"
                }
                description={
                  sources.loading || linkedSource.loading
                    ? undefined
                    : picked
                      ? `The requested source (${picked}) is not in the current inventory. It may have been removed or its owner may be unavailable. Rescan or choose another source.`
                      : `Nothing readable was found under ${(sources.data?.roots ?? []).join(", ") || "the configured log roots"}. Containers, PM2 processes and the journal appear here too when they are present.`
                }
              />
            </Blank>
          )}
          {!layout.seated && paneSwitch}
        </div>
      </Page>
    </Workspace>
  )
}

type LogLayout = ReturnType<typeof useLogLayout>

function PaneSwitch({
  layout,
  active,
  onPick,
}: {
  layout: LogLayout
  active: PhonePane
  onPick: (pane: PhonePane) => void
}) {
  return (
    <PaneBar
      label="Logs"
      until={layout.until}
      stops={PHONE_STOPS}
      active={active}
      onPick={onPick}
      className={layout.seated ? "px-0" : undefined}
    />
  )
}

/** The source's name over the workbench, with the pane switch beside it where the screen is short. */
function LogHead({
  layout,
  paneSwitch,
  children,
}: {
  layout: LogLayout
  paneSwitch: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className={layout.seated ? "flex shrink-0 items-center gap-2 pr-3" : "contents"}>
      <div className={layout.seated ? "min-w-0 flex-1" : cn("contents", layout.log)}>
        {children}
      </div>
      {layout.seated && <div className="w-48 shrink-0">{paneSwitch}</div>}
    </div>
  )
}

/** The lines column with nothing to show: the rail toggle stays reachable. */
function Blank({
  leading,
  className,
  children,
}: {
  leading: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-card", className)}>
      {/* The strip holds the rail's toggle and nothing else, and a phone has
          no toggle to hold. */}
      <div className="flex min-h-10 shrink-0 items-center px-3 max-md:hidden">{leading}</div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        {children}
      </div>
    </div>
  )
}
