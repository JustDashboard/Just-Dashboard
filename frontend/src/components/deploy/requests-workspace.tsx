"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { Fact, FactLine } from "@/components/fact-line"
import {
  Bug,
  ChevronDown,
  Cross,
  DesktopDevice,
  Download,
  FileText,
  Globe,
  MagnifyingGlass,
  Stopwatch,
  Terminal,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { API_BASE, get } from "@/lib/api"
import { plural, relativeTime, timestamp } from "@/lib/format"
import { LATENCY_SHARE, latencyTerm } from "@/lib/latency-words"
import { agentProduct, networkOf, refererProduct } from "@/lib/clients"
import type { DeploymentRequests, RequestEntry, TrafficAlert } from "@/lib/types"
import {
  CLASS_DOT,
  CLASS_HINT,
  CLASS_TEXT,
  REQUEST_RANGES,
  STATUS_CLASSES,
  latency,
  latencyTone,
  requestIdentity,
  statusClass,
  type RequestRange,
  type StatusClass,
} from "@/lib/requests"
import { useSocket, type Envelope, type SocketState } from "@/hooks/use-socket"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { NETWORK_GLYPH } from "@/components/client-mark"
import { ProductGlyph } from "@/components/product-logo"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status, StatusDot } from "@/components/status-dot"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
  InputGroupToggle,
} from "@/components/ui/input-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Field } from "@/components/form"
import { TimeWindow } from "@/components/logs/time-window"
import { Segments } from "@/components/segments"
import { useBelow, useShortTouch } from "@/lib/breakpoints"
import { useRequestBlocks } from "@/components/deploy/use-request-blocks"
import { RequestChart, type ChartMarker } from "@/components/deploy/request-chart"
import { RequestConsole } from "@/components/deploy/request-console"
import { RequestInspector } from "@/components/deploy/request-inspector"
import { WindowHeadline } from "@/components/deploy/window-headline"
import {
  coverageNote,
  floorWords,
  historyOf,
  keptWords,
} from "@/components/deploy/window-headline-model"
import { ROWS_HELD, useOlderRequests } from "@/components/deploy/use-older-requests"
import { Address, LiveDot, socketReading } from "@/components/deploy/request-marks"
import { TrafficFacets } from "@/components/deploy/traffic-facets"
import { unreadSites } from "@/components/deploy/request-record-model"
import {
  isNarrowed,
  requestNarrowing,
  requestParams,
  type RequestQuery,
  type RequestWho,
} from "@/components/deploy/logs-model"

// Where a site's page reads them: the query is the workspace's question, and
// the deployment's page keeps its own words for it in the model beside it.
export { EMPTY_REQUEST_QUERY, type RequestQuery } from "@/components/deploy/logs-model"

/** How many live rows the pane holds before the oldest fall off the bottom. */
const LIVE_BUFFER = 2000

export type RequestsView = "requests" | "insights"

/** A window's answer, with the question it answered — what an export of it asks again. */
type Answer = { window: DeploymentRequests; asked: ReturnType<typeof requestParams> }

/**
 * The traffic a deployment served, as one pane with two readings of it.
 *
 * Requests is the rows; Insights is what they add up to — the same window
 * and filter, the window in a sentence, the charts, and under them the
 * response times, pages, clients, agents, sources and slowest routes. On the
 * deployment's page (`inspect`) Requests is the rows alone, the whole height
 * of the pane, and reads on past the window's newest 500 as it is scrolled;
 * a host's and a site's panes keep their chart over the rows. A window and a live tail rather
 * than two tabs: the window is what every reading is computed over; "Live" is
 * a toggle that prepends what arrives on top of it, because a request log is
 * read newest first and switching views to watch a deploy take its first
 * traffic is a worse answer than a switch that keeps the rows you were
 * already reading.
 *
 * Every narrowing is one query — the path, the address, the domain, the
 * exact code, the latency floor, the families, the methods, page views — so
 * the poll, the live socket and the CSV export can never disagree about what
 * is being shown. What is narrowed is drawn as chips beside the path field,
 * each with its own mark and its own way back.
 */
export function RequestsWorkspace({
  base,
  subject,
  emptyTitle = "No request record for this deployment",
  emptyAction,
  view,
  query,
  onQueryChange,
  markers,
  alerts,
  routed,
  onEventsAround,
  outputFor,
  traceLink,
  renderInline,
  scope,
  inspect,
  headlineAside,
  merged,
  siteLabel,
}: {
  /**
   * Where this record lives on the API — `/deploy/12` or `/proxy/sites/shop` —
   * so a deployment's requests and a site's are one workspace over two routes.
   */
  base: string
  /**
   * The record is several routes' read as one — every site behind the proxy
   * (`/proxy/requests`). It has no live tail and no export: both continue
   * from one route's cursor, and a merged window has none. Live and Export
   * are not drawn rather than drawn disabled, and the window's own poll is
   * what keeps the rows fresh.
   */
  merged?: boolean
  /**
   * A merged record's site as the page names it, for the row's Site column
   * and the sites the window's foot says are not in it. Absent, the rows have
   * no such column: one route's requests are all its own.
   */
  siteLabel?: (site: string) => string
  /**
   * Parameters every read of the record carries — a deployment's
   * `{ environment }` while its staging environment is the one shown.
   */
  scope?: Record<string, number>
  /** What the record belongs to, in the audit comment of a block. */
  subject: string
  /** The empty state's title, which names what has no record. */
  emptyTitle?: string
  /**
   * What to press when nothing routes here — a deployment's "Add a domain".
   * The owner's to say, because where a route is added is the owner's page.
   */
  emptyAction?: React.ReactNode
  view: RequestsView
  query: RequestQuery
  onQueryChange: (next: RequestQuery) => void
  /** Releases going live and the container's exits, for the chart. */
  markers: ChartMarker[]
  /** The deployment's traffic alerts: a latency rule is a line on the p95 chart. */
  alerts?: TrafficAlert[]
  /** Whether any domain routes here; undefined while that is not yet known. */
  routed?: boolean
  onEventsAround?: (entry: RequestEntry) => void
  /**
   * The page's Output view opened on the container's lines around this
   * request — for a request whose container is still there to read.
   */
  outputFor?: (entry: RequestEntry) => (() => void) | undefined
  /** Where a request's trace opens, from the log drain that exports it. */
  traceLink?: (traceId: string | undefined) => { href: string; label: string } | undefined
  /**
   * What the record's owner knows about one request that the record does
   * not, drawn in the opened row under its verbs: the lines a deployment's
   * container and its proxy wrote while it was in flight, what a site's
   * error log said about a failure. Called only for the row that is open,
   * with the window it was read in — which names the proxy that answered.
   */
  renderInline?: (entry: RequestEntry, window: DeploymentRequests) => React.ReactNode
  /**
   * A pressed request opens in an inspector beside the rows (a pane of its
   * own on a phone) rather than under its row. The deployment's Logs page,
   * where the rows are the page's whole width and a row that grew pushed the
   * next one away from the pointer reaching for it.
   */
  inspect?: boolean
  /** The end of the window's second line: what watches this record. */
  headlineAside?: React.ReactNode
}) {
  const { can } = useAuth()
  const [selected, setSelected] = useState<RequestEntry | null>(null)
  // The window's sentence opens Insights, where it took the place of five
  // audience tiles. The deployment's Requests is its rows and nothing over
  // them; a host's and a site's pane keep their chart, with its own count.
  const sentence = view === "insights"
  const charted = view === "insights" || !inspect
  // Below `lg` the inspector is the pane: the rows step aside for it.
  const narrow = useBelow("lg")
  const [live, setLive] = useState(false)
  const narrowing = useMemo(() => requestNarrowing(query), [query])

  // The window reloads on its own while nothing is streaming, so the readings
  // stay true without the reader pressing anything. With the live tail open it
  // stops: the socket is already the fresher answer, and a poll landing under
  // it would swap the rows out from beneath the one being read. Ten seconds
  // is cheap — the server answers from what it holds and reads only what the
  // proxy appended since it last looked. A preset is resolved here, when each
  // poll asks, so "the last hour" moves with the clock.
  const poll = usePoll<Answer>(
    async (signal) => {
      const asked = { ...requestParams(query, Date.now()), ...scope }
      return { window: await get<DeploymentRequests>(`${base}/requests`, asked, signal), asked }
    },
    live ? 0 : pollEvery(query.range),
    [base, JSON.stringify(query), JSON.stringify(scope)],
  )
  // A filter is a new question of the same record, and `usePoll` rightly forgets
  // the last answer the moment the question changes. Dropping it here swapped the
  // whole pane for its skeleton on every press, so the last answer stays on screen
  // until the new one lands and only the figures move. A different record never
  // borrows it: that is the rule `usePoll` keeps, and `record` keeps it here.
  const record = JSON.stringify([base, scope])
  const [held, setHeld] = useState<{ record: string; answer: Answer }>()
  if (poll.data && held?.answer !== poll.data) setHeld({ record, answer: poll.data })
  const answer = poll.data ?? (held?.record === record ? held.answer : undefined)
  const settling = !poll.data && Boolean(answer)
  const data = answer?.window
  const blocks = useRequestBlocks(can("system.admin"), subject, data?.driver === "docker-caddy")

  // The tail picks up exactly where the window's rows end. A cursor rather
  // than a timestamp, because two requests can share a second and the window
  // may hold one of them; a socket that started "after the newest time" would
  // send the other again, or never.
  // Only the deployment's rows read on past the window's newest: its record
  // has the route that answers for them.
  const backlog = useOlderRequests({
    base,
    scope,
    // Turning Live off or on starts again too: the rows that arrived live are
    // not in the window an older page was joined to.
    question: JSON.stringify([base, scope, query, live]),
    asked: inspect ? poll.data?.asked : undefined,
    windowRows: inspect ? poll.data?.window.entries : undefined,
    total: poll.data?.window.summary.total ?? 0,
  })

  const tail = useLiveRequests(
    base,
    live ? { ...narrowing, ...scope } : null,
    // The answer to this question, never the one held over from the last: the
    // tail continues from where its own window ends.
    poll.data?.window.coverage.cursor,
  )

  const onReset = useCallback(
    () => onQueryChange({ ...query, range: "1h", since: undefined, until: undefined }),
    [query, onQueryChange],
  )

  const onBlock = can("system.admin") ? (ip: string) => void blocks.block(ip) : undefined
  const blockState = blocks.state

  // The export asks again what the rows on screen answered, so the file is
  // the window the reader is looking at rather than a newer one.
  const exportHref = answer
    ? `${API_BASE}${base}/requests/export?${new URLSearchParams(
        Object.entries(answer.asked)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, String(v)]),
      ).toString()}`
    : undefined

  // One array while nothing in it changed: the list follows its newest row by
  // watching it, and a fresh one each render would pull it back to the top.
  const rows = useMemo(() => {
    const latest = backlog.windowRows ?? data?.entries ?? []
    const merged = live && data ? mergeLive(tail.entries, latest, data.coverage.cursor) : latest
    return backlog.rows?.length ? [...merged, ...backlog.rows] : merged
  }, [backlog.windowRows, backlog.rows, data, live, tail.entries])

  if (poll.error && !poll.data) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <ErrorState error={poll.error} onRetry={poll.refresh} what="the request record" />
      </div>
    )
  }
  if (data && data.status !== "available") {
    // The next move depends on which nothing this is. With no domain there
    // is no route to record, and adding one is the answer. With a route and
    // no reading of the ingress at all — no driver came back — the proxy is
    // what to look at. With both, the record exists and simply has no request
    // in it yet, and there is nothing to press.
    const next =
      routed === false ? (
        emptyAction
      ) : merged ? (
        // Each site's form is where its access log is turned on.
        <Button size="sm" variant="outline" asChild>
          <Link href="/proxy/sites">Open Sites</Link>
        </Button>
      ) : !data.driver ? (
        <Button size="sm" variant="outline" asChild>
          <Link href="/proxy">Open Proxy &amp; TLS</Link>
        </Button>
      ) : undefined
    const reason =
      data.reason ??
      "Nothing records the requests this deployment serves. A deployment gets one once it has a public route."
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState icon={Globe} title={emptyTitle} description={reason} action={next} />
      </div>
    )
  }

  const bar = (
    <div className="@container/requests shrink-0">
      <RequestFilterBar
        query={query}
        groupOnPhone={inspect}
        onQueryChange={onQueryChange}
        methods={data?.summary.methods.map((facet) => facet.value) ?? []}
        latencyKnown={data?.latency ?? false}
        live={live}
        liveState={tail.state}
        onLiveChange={merged ? undefined : setLive}
        exportHref={exportHref}
        exportable={!merged}
      />
    </div>
  )

  // The shape that is coming — the chart's band and the rows under it — so
  // the pane does not jump when the first read lands.
  if (!data) {
    return (
      <>
        {bar}
        {/* Drawn as it will be read — the alerts at the second line's end —
            so what follows does not move when the window lands. */}
        {sentence && (
          <WindowHeadline
            range={query.range}
            since={query.since}
            until={query.until}
            aside={headlineAside}
          />
        )}
        {charted && (
          <div className="shrink-0 border-b border-hairline px-3 py-3">
            <Skeleton className="h-36 w-full" />
          </div>
        )}
        <LoadingRows rows={8} className="min-h-0 flex-1 overflow-hidden px-3 py-3" />
      </>
    )
  }

  const counts = data.summary.classes
  const threshold = alertLine(alerts)
  const narrowed = isNarrowed(query)
  const askedFrom = answer?.asked.since ? Date.parse(answer.asked.since) : undefined
  const headline = sentence && (
    <WindowHeadline
      data={data}
      range={query.range}
      since={query.since}
      until={query.until}
      asked={askedFrom}
      aside={headlineAside}
    />
  )

  // On Insights the readings and the charts scroll with the lists under them:
  // pinned above the lists they left a fixed-height pane a strip of the lists
  // to scroll. Where a pane has a chart over its rows, the rows own their scroll.
  const chart = charted && data.summary.buckets.length > 0 && (
    <RequestChart
      buckets={data.summary.buckets}
      bucketSeconds={data.summary.bucketSeconds}
      latencyKnown={data.latency}
      showLatency={view === "insights"}
      markers={markers}
      alerts={alerts}
      total={data.summary.total}
      failed={counts["5xx"] ?? 0}
      custom={query.range === "custom"}
      counted={!sentence}
      onReset={onReset}
      onZoom={(from, to) =>
        onQueryChange({
          ...query,
          range: "custom" as RequestRange,
          since: from.toISOString(),
          until: to.toISOString(),
        })
      }
    />
  )

  const filterPath = (path: string) => onQueryChange({ ...query, path })
  const filterClient = (client: string) => onQueryChange({ ...query, client })
  const inline = renderInline && ((entry: RequestEntry) => renderInline(entry, data))

  if (view === "insights") {
    return (
      <>
        {bar}
        <div
          aria-busy={settling}
          className={cn(
            "min-h-0 flex-1 animate-rise overflow-auto transition-opacity duration-150",
            settling && "opacity-70",
          )}
        >
          {headline}
          {chart}
          <TrafficFacets
            summary={data.summary}
            slowest={data.slowest}
            latencyKnown={data.latency}
            threshold={threshold}
            onFilterPath={filterPath}
            onFilterClient={filterClient}
            onFilterHost={(host) => onQueryChange({ ...query, host })}
            onFilterAgent={(agent) => onQueryChange({ ...query, agent })}
            onFilterReferer={(referer) => onQueryChange({ ...query, referer })}
            onFilterStatus={(code) => onQueryChange({ ...query, statuses: [code] })}
            onFilterSlow={(ms) => onQueryChange({ ...query, minMs: Math.floor(ms) })}
            onBlock={onBlock}
            blockState={blockState}
            blockUnavailable={blocks.unavailable}
            dockerIngress={data.driver === "docker-caddy"}
          />
          <WindowNotes
            data={data}
            labelOf={siteLabel}
            className="border-t border-hairline px-3 py-2"
          />
        </div>
      </>
    )
  }

  // The request the inspector reads, and its neighbours in the list it was
  // picked from. A request that the next read no longer lists — a newer
  // window, a narrowing — stays open as it was, without neighbours.
  const shown = inspect && selected ? selected : null
  const at = shown
    ? rows.findIndex((entry) => requestIdentity(entry) === requestIdentity(shown))
    : -1
  const newer = at > 0 ? rows[at - 1] : undefined
  const older = at >= 0 && at < rows.length - 1 ? rows[at + 1] : undefined
  const inspector = shown && (
    <InspectorKeys
      onClose={() => setSelected(null)}
      onNewer={newer ? () => setSelected(newer) : undefined}
      onOlder={older ? () => setSelected(older) : undefined}
    >
      <RequestInspector
        entry={shown}
        summary={data.summary}
        latencyKnown={data.latency}
        base={base}
        scope={scope}
        driver={data.driver}
        phone={narrow}
        onClose={() => setSelected(null)}
        onNewer={newer ? () => setSelected(newer) : undefined}
        onOlder={older ? () => setSelected(older) : undefined}
        onFilterPath={filterPath}
        onFilterClient={filterClient}
        onBlock={onBlock}
        blockState={blockState}
        blockUnavailable={blocks.unavailable}
        onEventsAround={onEventsAround}
        onOutput={outputFor?.(shown)}
        trace={traceLink?.(shown.traceId)}
        inline={inline?.(shown)}
      />
    </InspectorKeys>
  )

  return (
    <>
      {bar}
      {chart}
      <div className="flex min-h-0 flex-1">
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", narrow && shown && "hidden")}>
          <RequestConsole
            entries={rows}
            summary={data.summary}
            latencyKnown={data.latency}
            paused={live ? tail.paused : undefined}
            onPausedChange={live ? tail.setPaused : undefined}
            held={tail.held}
            onFilterPath={filterPath}
            onFilterClient={filterClient}
            onBlock={onBlock}
            blockState={blockState}
            blockUnavailable={blocks.unavailable}
            onEventsAround={onEventsAround}
            outputFor={outputFor}
            traceLink={traceLink}
            renderInline={inline}
            originOf={
              siteLabel &&
              ((entry: RequestEntry) => (entry.site ? siteLabel(entry.site) : undefined))
            }
            selected={inspect ? shown : undefined}
            onSelect={
              inspect
                ? (entry) =>
                    setSelected((current) =>
                      current && requestIdentity(current) === requestIdentity(entry) ? null : entry,
                    )
                : undefined
            }
            leading={
              <ClassChips
                selected={query.classes}
                counts={counts}
                onChange={(classes) => onQueryChange({ ...query, classes })}
              />
            }
            // The window's total is the headline's and the chips' sum, so
            // the footer starts at what neither says: the stream's state, or
            // how many of the window were page views.
            status={
              live ? (
                <Status {...socketReading(tail.state)} className="text-hint" />
              ) : !query.pages ? (
                <span className="numeric whitespace-nowrap">
                  {plural(data.summary.pages, "page view")}
                </span>
              ) : undefined
            }
            footer={<WindowNotes data={data} labelOf={siteLabel} percentiles />}
            paging={
              inspect
                ? {
                    total: data.summary.total,
                    more: backlog.more,
                    loading: backlog.loading,
                    error: backlog.error,
                    // Only once there is something older on screen to come back from.
                    held: !live && Boolean(backlog.rows?.length),
                    onLoad: backlog.load,
                    onNewest: backlog.reset,
                    end: backlog.capped ? (
                      `${ROWS_HELD.toLocaleString()} requests are on screen. Export takes the whole window.`
                    ) : (
                      <WindowEnd data={data} since={askedFrom} />
                    ),
                  }
                : undefined
            }
            empty={
              <EmptyState
                title="No requests in this window"
                description={
                  narrowed
                    ? "Nothing matched. Widen the window or clear the filters."
                    : merged
                      ? "No request arrived in the window you chose. Widen it to read further back."
                      : "No request arrived in the window you chose. Widen it, or turn Live on and watch for the first one."
                }
              />
            }
          />
        </div>
        {inspector && (
          <div
            className={cn(
              "flex min-h-0 flex-col",
              narrow ? "min-w-0 flex-1" : "w-[min(26rem,42%)] shrink-0 border-l border-hairline",
            )}
          >
            {inspector}
          </div>
        )}
      </div>
    </>
  )
}

/**
 * The inspector's keys while it is open: ↑ and ↓ walk the list, Escape
 * closes it. Not while a field has the caret, where the arrows are the
 * field's and Escape clears it.
 */
function InspectorKeys({
  onClose,
  onNewer,
  onOlder,
  children,
}: {
  onClose: () => void
  onNewer?: () => void
  onOlder?: () => void
  children: React.ReactNode
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest("input, textarea, select, [contenteditable], [role=menu], [role=dialog]"))
        return
      if (event.key === "Escape") onClose()
      else if (event.key === "ArrowUp" && onNewer) onNewer()
      else if (event.key === "ArrowDown" && onOlder) onOlder()
      else return
      event.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose, onNewer, onOlder])
  return <>{children}</>
}

/**
 * How often a window is read again. A short window is about now and moves
 * by the second; a week moves by the hour, and is a read of the kept history
 * rather than of what the proxy just wrote, so it is asked a minute apart.
 */
function pollEvery(range: RequestRange) {
  if (range === "custom") return 30_000
  if (range === "24h" || range === "7d" || range === "30d") return 60_000
  return 10_000
}

const WHO_OPTIONS: { value: "all" | Exclude<RequestWho, "">; label: string }[] = [
  { value: "all", label: "Everyone" },
  { value: "people", label: "People" },
  { value: "bots", label: "Bots" },
]

/** The line the tightest enabled latency alert watches, if any rule does. */
function alertLine(alerts: TrafficAlert[] | undefined) {
  const lines = (alerts ?? [])
    .filter((rule) => rule.enabled && rule.kind === "latency")
    .map((rule) => rule.threshold)
  return lines.length > 0 ? Math.min(...lines) : undefined
}

/**
 * The live tail.
 *
 * Pausing holds what arrives rather than dropping it, which is the difference
 * between reading a busy deployment and choosing between reading and keeping.
 */
function useLiveRequests(
  base: string,
  params: Record<string, unknown> | null,
  after: number | undefined,
) {
  const [entries, setEntries] = useState<RequestEntry[]>([])
  const [heldEntries, setHeld] = useState<RequestEntry[]>([])
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  const query = useMemo(
    () =>
      params
        ? {
            ...params,
            after: after === undefined ? undefined : String(after),
          }
        : {},
    [params, after],
  )
  const queryKey = JSON.stringify(query)
  const [lastQuery, setLastQuery] = useState(queryKey)
  if (lastQuery !== queryKey) {
    setLastQuery(queryKey)
    setEntries([])
    setHeld([])
  }

  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type !== "requests") return
    const batch = envelope.data as RequestEntry[]
    const incoming = [...batch].reverse()
    if (pausedRef.current) {
      setHeld((prev) => cap([...incoming, ...prev]))
      return
    }
    setEntries((prev) => cap([...incoming, ...prev]))
  }, [])

  const { state } = useSocket(`${base}/requests/stream`, {
    onMessage,
    query,
    enabled: Boolean(params),
  })

  const setPausedAndFlush = useCallback(
    (next: boolean) => {
      setPaused(next)
      if (next) return
      if (heldEntries.length) setEntries((prev) => cap([...heldEntries, ...prev]))
      setHeld([])
    },
    [heldEntries],
  )

  return { entries, state, paused, setPaused: setPausedAndFlush, held: heldEntries.length }
}

function cap(entries: RequestEntry[]) {
  return entries.length > LIVE_BUFFER ? entries.slice(0, LIVE_BUFFER) : entries
}

/**
 * What arrived live, over what the window already had. The socket continues
 * from the window's cursor, so nothing should overlap; the guard is for a
 * socket that reconnected with an older cursor than the window it now sits over.
 */
function mergeLive(live: RequestEntry[], windowRows: RequestEntry[], cursor: number) {
  if (live.length === 0) return windowRows
  const fresh = live.filter((entry) => !entry.seq || entry.seq > cursor)
  return [...fresh, ...windowRows]
}

/**
 * The status families as chips. Each dot is its family's colour in the rows
 * below — the chip is the legend for the codes it filters — and a chosen
 * chip's count takes that colour too, so "5xx 13" says which 13.
 */
function ClassChips({
  selected,
  counts,
  onChange,
}: {
  selected: StatusClass[]
  counts: Record<string, number>
  onChange: (classes: StatusClass[]) => void
}) {
  const present = STATUS_CLASSES.filter(
    (klass) => (counts[klass] ?? 0) > 0 || selected.includes(klass),
  )
  if (present.length === 0) return null
  return (
    <>
      {present.map((klass) => {
        const on = selected.includes(klass)
        return (
          <FilterChip
            key={klass}
            selected={on}
            title={CLASS_HINT[klass]}
            onClick={() =>
              onChange(on ? selected.filter((k) => k !== klass) : [...selected, klass])
            }
          >
            <span className={cn("size-1.5 rounded-full", CLASS_DOT[klass])} />
            {klass}
            {counts[klass] ? (
              <ChipCount className={cn(on && CLASS_TEXT[klass], on && "opacity-100")}>
                {counts[klass].toLocaleString()}
              </ChipCount>
            ) : null}
          </FilterChip>
        )
      })}
    </>
  )
}

/**
 * The window's controls: the path field with its page-views switch inside
 * its edge (§7: a binary that belongs to a field is a toggle in the field's
 * group), the narrowings in force as chips with their marks, the methods, and
 * the window, Live and Export.
 *
 * A deployment's phone view groups the audience and HTTP methods beside
 * the path. The response codes and the first request stay in view.
 */
function RequestFilterBar({
  query,
  groupOnPhone,
  onQueryChange,
  methods,
  latencyKnown,
  live,
  liveState,
  onLiveChange,
  exportHref,
  exportable = true,
}: {
  query: RequestQuery
  groupOnPhone?: boolean
  onQueryChange: (next: RequestQuery) => void
  methods: string[]
  /** The record carries durations, so a band of them can be asked for. */
  latencyKnown: boolean
  live: boolean
  liveState: SocketState
  /** Absent for a record with no tail to follow: Live is then not drawn. */
  onLiveChange?: (live: boolean) => void
  /** Absent until the window has answered: an export repeats that answer's question. */
  exportHref?: string
  /** False for a record that cannot be exported: Export is then not drawn. */
  exportable?: boolean
}) {
  const shortTouch = useShortTouch()
  const grouped = (useBelow("sm") && groupOnPhone) || shortTouch
  const network = query.client ? networkOf(query.client) : undefined
  const Place = network ? NETWORK_GLYPH[network.kind] : undefined
  const agent = query.agent ? agentProduct(query.agent) : undefined
  const AgentGlyph =
    agent?.kind === "bot" ? Bug : agent?.kind === "program" ? Terminal : DesktopDevice
  const site = query.referer ? refererProduct(query.referer) : undefined
  const chips = [
    query.client && (
      <FilterChip
        key="client"
        selected
        aria-label="Clear the client filter"
        title={`Only requests from ${query.client} — press to clear`}
        onClick={() => onQueryChange({ ...query, client: "" })}
      >
        {network?.product ? (
          <ProductGlyph id={network.product} className="size-3" />
        ) : (
          Place && <Place aria-hidden className="size-3 text-muted-foreground" />
        )}
        <Address ip={query.client} />
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    query.host && (
      <FilterChip
        key="host"
        selected
        aria-label="Clear the domain filter"
        title={`Only requests to ${query.host} — press to clear`}
        onClick={() => onQueryChange({ ...query, host: "" })}
      >
        <Globe aria-hidden className="size-3 text-muted-foreground" />
        <span className="font-mono">{query.host}</span>
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    ...query.statuses.map((code) => (
      <FilterChip
        key={`status:${code}`}
        selected
        aria-label={`Clear the ${code} filter`}
        title={`Only requests answered ${code} — press to clear`}
        onClick={() =>
          onQueryChange({ ...query, statuses: query.statuses.filter((c) => c !== code) })
        }
      >
        <span className={cn("numeric font-mono", CLASS_TEXT[statusClass(code)])}>{code}</span>
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    )),
    query.agent && (
      <FilterChip
        key="agent"
        selected
        aria-label="Clear the agent filter"
        title={`Only requests from ${query.agent} — press to clear`}
        onClick={() => onQueryChange({ ...query, agent: "" })}
      >
        {agent?.product ? (
          <ProductGlyph id={agent.product} className="size-3" />
        ) : (
          <AgentGlyph aria-hidden className="size-3 text-muted-foreground" />
        )}
        <span>{query.agent}</span>
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    query.referer && (
      <FilterChip
        key="referer"
        selected
        aria-label="Clear the referer filter"
        title={`Only visitors who came from ${query.referer} — press to clear`}
        onClick={() => onQueryChange({ ...query, referer: "" })}
      >
        {site ? (
          <ProductGlyph id={site} className="size-3" />
        ) : (
          <Globe aria-hidden className="size-3 text-muted-foreground" />
        )}
        <span>from {query.referer}</span>
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    query.minMs !== undefined && (
      <FilterChip
        key="slow"
        selected
        aria-label="Clear the slow filter"
        title="Only requests at least this slow — press to clear"
        onClick={() => onQueryChange({ ...query, minMs: undefined })}
      >
        <Stopwatch aria-hidden className="size-3 text-muted-foreground" />
        <span className={cn("numeric", latencyTone(query.minMs) === "warning" && "text-warning")}>
          slower than {latency(query.minMs)}
        </span>
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    query.maxMs !== undefined && (
      <FilterChip
        key="fast"
        selected
        aria-label="Clear the fast filter"
        title="Only requests at most this slow — press to clear"
        onClick={() => onQueryChange({ ...query, maxMs: undefined })}
      >
        <Stopwatch aria-hidden className="size-3 text-muted-foreground" />
        <span className="numeric">faster than {latency(query.maxMs)}</span>
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
  ].filter(Boolean)

  // The window's methods are counted after the filter, so choosing POST
  // leaves only POST — and the chosen chip is the one way back. The chosen
  // ones stay drawn whatever the window now holds, as the class chips do.
  // The label is plain: in a row of chips a blue POST read as the chosen one
  // (§3 — selection is the chip's fill, never a hue), and the method's hue
  // belongs to the rows it describes.
  const methodList = [...new Set([...query.methods, ...methods])]
  const methodChips =
    methodList.length > 1 || query.methods.length > 0
      ? (grouped ? methodList : methodList.slice(0, 5)).map((method) => {
          const on = query.methods.includes(method)
          return (
            <FilterChip
              key={method}
              selected={on}
              className={grouped ? "h-11 max-w-full" : undefined}
              onClick={() =>
                onQueryChange({
                  ...query,
                  methods: on
                    ? query.methods.filter((m) => m !== method)
                    : [...query.methods, method],
                })
              }
            >
              <span className="truncate font-mono text-hint">{method}</span>
            </FilterChip>
          )
        })
      : []

  const audience = (
    <Segments
      label="Who sent them"
      value={query.who || "all"}
      options={WHO_OPTIONS}
      onChange={(who) => onQueryChange({ ...query, who: who === "all" ? "" : who })}
      className="shrink-0"
      fill={grouped}
      size={grouped ? "field" : "sm"}
    />
  )
  const inlineMethods = grouped ? [] : methodChips

  return (
    <div
      className={cn(
        "scroll-affordance flex shrink-0 items-center gap-2 border-b border-hairline px-3 @max-2xs/requests:compact-toolbar @max-2xs/requests:flex-nowrap @max-2xs/requests:overflow-x-auto",
        shortTouch ? "min-w-0 [scrollbar-width:none] overflow-x-auto py-1" : "flex-wrap py-2",
      )}
    >
      <InputGroup
        className={
          shortTouch
            ? "min-w-52 flex-1"
            : grouped
              ? "flex-1 @max-2xs/requests:min-w-full"
              : "h-10 basis-full sm:h-8 lg:max-w-md lg:min-w-64 lg:flex-1 lg:basis-0 @max-2xs/requests:min-w-full"
        }
      >
        <InputGroupAddon className="border-r-0 pr-0 @max-2xs/requests:hidden">
          <MagnifyingGlass />
        </InputGroupAddon>
        <InputGroupInput
          value={query.path}
          onChange={(event) => onQueryChange({ ...query, path: event.target.value })}
          placeholder="Filter by path"
          aria-label="Filter requests by path"
          className="font-mono placeholder:font-sans sm:text-body @max-2xs/requests:px-1.5"
        />
        {/* Page views: the number a person means by "visits". Off by default,
            because the honest record is everything the proxy answered. */}
        <InputGroupAddon align="inline-end" className="gap-0 p-0">
          <InputGroupToggle
            icon={FileText}
            label="Pages only"
            aria-label="Pages only"
            pressed={query.pages}
            onPressedChange={(pages) => onQueryChange({ ...query, pages })}
          />
        </InputGroupAddon>
      </InputGroup>

      {grouped && (
        <PhoneRequestFilters
          query={query}
          audience={audience}
          methods={methodChips}
          chips={shortTouch ? chips : []}
        />
      )}
      {(!grouped || (!shortTouch && chips.length > 0)) && (
        <div className="flex min-w-0 items-center gap-2 max-sm:basis-full sm:contents @max-2xs/requests:flex-none">
          {!grouped && audience}

          {/* One line from `sm` up, scrolling sideways under its own edge: three
            narrowings wrapped the strip into a ragged block in the middle of
            the bar, with the field and the window centred against it. Beside
            the field it takes two shares to the field's one — the field is
            usable at its floor, and the chips are what the reader is reading. */}
          {chips.length + inlineMethods.length > 0 && (
            <ChipStrip
              bleed={false}
              oneLine
              className="scroll-affordance flex-2 max-sm:flex-1 @max-2xs/requests:flex-none"
            >
              {chips}
              {inlineMethods}
            </ChipStrip>
          )}
        </div>
      )}

      <div
        className={cn(
          "ml-auto flex items-center gap-1.5 @max-2xs/requests:flex-none",
          shortTouch ? "shrink-0" : "max-sm:basis-full",
        )}
      >
        <TimeWindow
          presets={[...REQUEST_RANGES]}
          value={query.range}
          since={query.since}
          until={query.until}
          onPreset={(id) =>
            onQueryChange({
              ...query,
              range: id as RequestRange,
              since: undefined,
              until: undefined,
            })
          }
          onCustom={(from, to) =>
            onQueryChange({
              ...query,
              range: "custom",
              since: from.toISOString(),
              until: to.toISOString(),
            })
          }
          className="max-sm:flex-1 @max-2xs/requests:flex-none"
        />

        {/* The dot is a claim about the socket (§11): it breathes only once the
            tail is open, sits still in amber while it connects, goes grey when
            the socket drops — the footer's words, in the same tones — and is
            not drawn at all while Live is off. */}
        {latencyKnown && <TookFilter query={query} onQueryChange={onQueryChange} />}

        {onLiveChange && (
          <Button
            size="sm"
            variant="outline"
            aria-pressed={live}
            onClick={() => onLiveChange(!live)}
            title="Follow new requests as they arrive, on top of this window"
            className={cn(
              "shrink-0 gap-2 px-2.5 font-normal",
              live && "border-border-strong bg-accent",
            )}
          >
            {live ? <LiveDot state={liveState} /> : <StatusDot tone="stopped" />}
            <span className="text-body">Live</span>
          </Button>
        )}

        {!exportable ? null : exportHref ? (
          <Button
            size="sm"
            variant="outline"
            className="shrink-0 px-2.5 font-normal max-sm:px-3"
            asChild
          >
            <a
              href={exportHref}
              download
              aria-label="Export"
              title="Download this window as CSV — every matching request, not only the rows shown"
            >
              <Download className="size-3.5 text-muted-foreground" />
              <span className="text-body max-sm:hidden">Export</span>
            </a>
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled
            aria-label="Export"
            className="shrink-0 px-2.5 font-normal max-sm:px-3"
          >
            <Download className="size-3.5 text-muted-foreground" />
            <span className="text-body max-sm:hidden">Export</span>
          </Button>
        )}
      </div>
    </div>
  )
}

function PhoneRequestFilters({
  query,
  audience,
  methods,
  chips,
}: {
  query: RequestQuery
  audience: React.ReactNode
  methods: React.ReactNode[]
  chips: React.ReactNode[]
}) {
  const [open, setOpen] = useState(false)
  const who = WHO_OPTIONS.find((option) => option.value === query.who)?.label
  const active = [...query.methods, who, chips.length > 0 && `+${chips.length}`]
    .filter(Boolean)
    .join(" · ")
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          className={cn(
            "h-11 max-w-1/2 shrink-0 gap-1.5 px-2.5 font-normal",
            active && "border-border-strong bg-accent",
          )}
        >
          Filters
          {active && <span className="truncate font-medium">{active}</span>}
          <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Request filters"
        collisionPadding={12}
        className="w-80 space-y-3"
      >
        <Field label="Audience" group>
          {audience}
        </Field>
        {chips.length > 0 && (
          <Field label="Active filters" group>
            <div className="flex flex-wrap gap-x-2 gap-y-4 py-2">{chips}</div>
          </Field>
        )}
        {methods.length > 0 && (
          <Field label="HTTP method" group>
            <div className="flex flex-wrap gap-2">{methods}</div>
          </Field>
        )}
        <div className="flex justify-end">
          <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * A band of response times: at least this slow, at most that. The figures on
 * Insights sets the floor with a press on a mark; this is where a ceiling is
 * typed — "the requests between 200ms and a second", the middle a p95 hides —
 * and both ends are the chips beside the path that clear them.
 */
function TookFilter({
  query,
  onQueryChange,
}: {
  query: RequestQuery
  onQueryChange: (next: RequestQuery) => void
}) {
  const [open, setOpen] = useState(false)
  const [min, setMin] = useState("")
  const [max, setMax] = useState("")
  const banded = query.minMs !== undefined || query.maxMs !== undefined
  const read = (raw: string) => {
    const value = Number(raw)
    return raw.trim() !== "" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setMin(query.minMs === undefined ? "" : String(query.minMs))
          setMax(query.maxMs === undefined ? "" : String(query.maxMs))
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={banded}
          title="Only requests that took between two durations"
          className={cn(
            "shrink-0 gap-1.5 px-2.5 font-normal",
            banded && "border-border-strong bg-accent",
          )}
        >
          <Stopwatch aria-hidden className="size-3.5 text-muted-foreground" />
          {/* Out of sight on a phone rather than gone: the word is the
              control's name at every width, so a screen reader hears what the
              wider layouts show. */}
          <span className="text-body max-sm:sr-only">Took</span>
          <ChevronDown
            aria-hidden
            className="size-3.5 text-muted-foreground transition-transform in-data-[state=open]:rotate-180"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            onQueryChange({ ...query, minMs: read(min), maxMs: read(max) })
            setOpen(false)
          }}
        >
          <Field label="At least" htmlFor="took-min">
            <InputGroup>
              <InputGroupInput
                id="took-min"
                inputMode="numeric"
                value={min}
                onChange={(event) => setMin(event.target.value)}
                placeholder="any"
                className="numeric"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>ms</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </Field>
          <Field label="At most" htmlFor="took-max">
            <InputGroup>
              <InputGroupInput
                id="took-max"
                inputMode="numeric"
                value={max}
                onChange={(event) => setMax(event.target.value)}
                placeholder="any"
                className="numeric"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>ms</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </Field>
          <div className="flex justify-end gap-2">
            {banded && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  onQueryChange({ ...query, minMs: undefined, maxMs: undefined })
                  setOpen(false)
                }}
              >
                Clear
              </Button>
            )}
            <Button type="submit" size="sm">
              Apply
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The last line under the oldest row: whether that was the whole window, and
 * where the record behind it starts when the window reaches further back — so
 * "7 days" and "30 days" that hold the same rows say why.
 */
function WindowEnd({ data, since }: { data: DeploymentRequests; since?: number }) {
  const note = coverageNote(data, since, timestamp)
  const kept = note ? keptWords(historyOf(data)) : undefined
  return (
    <FactLine className="justify-center">
      <Fact>{note ?? "That is every request in this window"}</Fact>
      {kept && <Fact>{kept}</Fact>}
    </FactLine>
  )
}

/**
 * What the window is: where it came from and how far it goes. On Requests it
 * ends on the distribution in three figures, each amber past a second; on
 * Insights the response times give the same numbers, so they are not said twice.
 */
function WindowNotes({
  data,
  labelOf,
  percentiles,
  className,
}: {
  data: DeploymentRequests
  /** A merged record's site as the page names it. */
  labelOf?: (site: string) => string
  percentiles?: boolean
  className?: string
}) {
  const notes: React.ReactNode[] = []
  if (!data.latency) {
    notes.push(
      <span key="latency">
        {data.sites ? "These sites" : data.driver === "nginx" ? "nginx" : "This ingress"}{" "}
        {data.sites ? "record" : "records"} no request duration, so there is no timing column.
      </span>,
    )
  }
  // A record merged across sites vouches only for the sites it read: the
  // ones that keep none are said, each with its reason on a pointer, so a
  // quiet window is not read as a quiet site that was never recorded.
  const unread = unreadSites(data.sites, labelOf)
  if (unread) {
    notes.push(
      <span key="unread" title={unread.title}>
        {unread.text}
      </span>,
    )
  }
  const floor = floorWords(data, timestamp)
  if (floor) notes.push(<span key="from">{floor}</span>)
  if (data.coverage.stale) {
    notes.push(
      <span key="stale">
        The ingress did not answer just now — showing the read from{" "}
        {relativeTime(data.coverage.refreshedAt)}.
      </span>,
    )
  }
  const spread = data.summary.latency
  if (percentiles && spread) {
    notes.push(
      <FactLine
        key="p"
        nowrap
        className="numeric whitespace-nowrap max-sm:basis-full @max-3xs:[&>span]:flex-wrap"
      >
        {(["p50", "p95", "p99"] as const).map((name, i) => (
          <Fact key={name} title={latencyTerm(name)}>
            {i === 0 ? "Half inside" : LATENCY_SHARE[name]}{" "}
            <span
              className={cn(latencyTone(spread[name]) === "warning" && "font-medium text-warning")}
            >
              {latency(spread[name])}
            </span>
          </Fact>
        ))}
      </FactLine>,
    )
  }
  if (notes.length === 0) return null
  return (
    <span
      className={cn(
        "ml-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-hint text-muted-foreground",
        className,
      )}
    >
      {notes}
    </span>
  )
}
