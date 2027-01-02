"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Fact, FactLine } from "@/components/fact-line"
import { BlendMode, ChevronDoubleUp, Copy, Pause, Play } from "@/components/icons"
import type { InspectionList } from "@/components/logs/inspection"
import { cn } from "@/lib/utils"
import { bytes, clock, timestamp } from "@/lib/format"
import { copyText } from "@/lib/clipboard"
import { setLogView, useLogView } from "@/lib/log/view"
import type { RequestEntry, RequestSummary } from "@/lib/types"
import {
  latency,
  latencyShare,
  latencyTone,
  requestKey,
  requestURI,
  statusClass,
} from "@/lib/requests"
import { useArrivals } from "@/hooks/use-arrivals"
import { PaneFooter } from "@/components/panel"
import { Button } from "@/components/ui/button"
import { ToolbarToggle } from "@/components/logs/toolbar-toggle"
import { ClientCell, MethodWord, RequestPath, StatusCode } from "@/components/deploy/request-marks"

/**
 * The requests, and the chrome that belongs to them.
 *
 * Drawn as log lines rather than as a data table, and that is the deliberate
 * choice: a request record is read the way a log is read — down the left edge
 * for the time, across for the one row that matters — and a nine-column
 * `<table>` at this density spends its width on cell padding and its
 * maintenance on breakpoint rules. The registry blocks that draw this as a
 * table also draw a filled colour chip per HTTP verb, which turns a column of
 * GETs into a column of rectangles competing with the status for attention.
 *
 * Each part of a row is coloured by the rules the host's log console colours
 * the same request by (`request-marks.tsx`): the code in its family's hue, so
 * a column of 200s scans as all green and the 500 and the 404 in it are found
 * by colour; a write in the method hue; the path in the path hue; the address
 * in the address hue, after the browser or program that sent it drawn as
 * itself. A failed request's row is washed the way the log console washes an
 * error line, and a response past a second takes amber on its figure. The
 * Colour switch beside Copy is the log console's own setting, so one switch
 * governs both consoles, and off shows every row as it was written.
 *
 * On a phone a row is two lines rather than eight squeezed columns: the code,
 * the path and the time it took, then when, how, how big and from whom under
 * the path. The pane chooses the shape once, never drawn twice and
 * hidden (§12).
 *
 * Two things carry over from the log console next door, because they were
 * learned there and the two panes must behave the same way:
 *
 * **Following stops the moment the reader scrolls**, and resumes at the top.
 * **Pausing holds what arrives rather than dropping it**, so reading a busy
 * deployment does not cost you the requests you read past.
 *
 * While following a live tail, each row the socket brings rises once as it
 * lands (§11 *arrived*); scrolled away or paused, rows are simply drawn.
 *
 * `content-visibility` rather than a virtualiser: the browser skips layout for
 * rows outside the viewport, and the scrollbar stays honest and the browser's
 * own find still works.
 */
export function RequestConsole({
  entries,
  summary,
  latencyKnown,
  empty,
  status,
  footer,
  leading,
  paused,
  onPausedChange,
  held = 0,
  originOf,
  list,
  paging,
}: {
  entries: RequestEntry[]
  summary: RequestSummary
  latencyKnown: boolean
  empty: React.ReactNode
  /** The footer's first words: the stream's state, or the window's summary. */
  status?: React.ReactNode
  footer?: React.ReactNode
  /** The left of the strip above the rows: the status-family chips. */
  leading?: React.ReactNode
  paused?: boolean
  onPausedChange?: (paused: boolean) => void
  held?: number
  list: InspectionList
  /**
   * Which site answered, in a record read across several: a column after the
   * time at a desk, and the first of a phone row's facts. A record of one
   * route gives none, and the rows have no such column.
   */
  originOf?: (entry: RequestEntry) => string | undefined
  /** Reading on past the window's newest rows, where the record can. */
  paging?: RequestPaging
}) {
  const { scrollRef, wide, short, selected, select } = list
  const [following, setFollowing] = useState(true)
  const { highlight } = useLogView()
  const plain = !highlight
  const keys = entries.map((entry, i) => requestKey(entry, i))
  const arrived = useArrivals(keys)
  const rising = paused === false && following

  const toTop = useCallback(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = 0
  }, [scrollRef])

  // Newest first, so following means holding the *top* rather than the bottom.
  // A request log read from the bottom is a request log nobody reads.
  useLayoutEffect(() => {
    if (following && selected === -1) toTop()
  }, [entries, following, selected, toTop])

  const onScroll = () => {
    const el = scrollRef.current
    if (el) setFollowing(el.scrollTop < 24)
  }

  const away = (!following || Boolean(paging?.held)) && entries.length > 0
  const newest = () => {
    paging?.onNewest()
    setFollowing(true)
    toTop()
  }

  const copyAll = () =>
    copyText(
      entries
        .map(
          (e) =>
            `${e.time} ${e.method} ${e.status} ${latency(e.durationMs)} ${requestURI(e)} ${e.remoteIp ?? ""}`,
        )
        .join("\n"),
      `Copied ${entries.length.toLocaleString()} requests`,
    )

  // In a short pane the totals follow the last request. Pinning them at the
  // foot of the list can leave less than one row between the two strips.
  const totals = (
    <PaneFooter className="gap-x-4 gap-y-1 px-3 font-sans text-hint text-muted-foreground">
      <FactLine>
        {status && <Fact>{status}</Fact>}
        <Fact className="numeric whitespace-nowrap">
          {paging && paging.total > entries.length
            ? `${entries.length.toLocaleString()} of ${paging.total.toLocaleString()} shown`
            : `${entries.length.toLocaleString()} shown`}
        </Fact>
      </FactLine>
      {footer}
    </PaneFooter>
  )

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Two regions: the chips scroll sideways inside their own, and the
          controls keep a column of their own past a rule, so on a phone the
          last chip can run off the edge but Copy cannot. */}
      <div className="flex min-h-9 min-w-0 shrink-0 items-stretch border-b border-hairline @max-3xs:compact-toolbar pointer-coarse:min-h-11">
        <div className="scroll-affordance flex min-w-0 flex-1 [scrollbar-width:none] items-center gap-1 overflow-x-auto px-2 py-1 [&::-webkit-scrollbar]:hidden">
          {leading}
        </div>
        <div className="scroll-affordance flex max-w-[62%] shrink-0 items-center gap-0.5 overflow-x-auto border-l border-hairline px-1">
          {away && (
            <ToolbarToggle
              icon={ChevronDoubleUp}
              label="Jump to the newest"
              hint={held > 0 ? `${held.toLocaleString()} held` : "Jump to the newest"}
              onClick={newest}
            />
          )}
          {onPausedChange && (
            <ToolbarToggle
              active={paused}
              onClick={() => onPausedChange(!paused)}
              icon={paused ? Play : Pause}
              label={paused ? "Resume" : "Pause"}
              hint={
                paused ? "Append what arrived while paused" : "Hold new requests while you read"
              }
              // The held count stays beside the glyph at every width: it is
              // the one thing a paused pane has to say.
              extra={
                paused && held > 0 ? (
                  <span className="numeric">{held.toLocaleString()} held</span>
                ) : undefined
              }
            />
          )}
          <ToolbarToggle
            active={highlight}
            onClick={() => setLogView({ highlight: !highlight })}
            icon={BlendMode}
            label="Colour"
            hint="Colour each request by what is in it — the code by its family, the path, the method and the address as the log console does. Off shows every row as it was written."
          />
          <ToolbarToggle
            onClick={copyAll}
            icon={Copy}
            label="Copy"
            hint="Copy every request in this pane"
          />
        </div>
      </div>

      <div
        ref={scrollRef}
        tabIndex={-1}
        onScroll={onScroll}
        data-slot="request-rows"
        className="min-h-0 flex-1 overflow-auto bg-surface-sunken font-mono text-xs leading-relaxed"
      >
        {entries.length === 0 ? (
          <div className="flex min-h-full items-center justify-center p-6 font-sans">{empty}</div>
        ) : (
          <div key="rows" className={cn("animate-rise py-1", wide && "pt-0")}>
            {/*
              A header, because unlike a log line these columns are not
              self-describing: "512" is a size and "34ms" is a duration only
              once something says so. It is `text-hint` medium and opaque, so
              rows scroll under it rather than through it. A phone's two-line
              rows name their parts by where they sit, and have none.
            */}
            {wide && (
              // Padded above as well as below, so once it sticks to the top
              // of the pane its labels stay centred in the band rather than
              // pressed against the band's top edge. Leave a pixel after
              // the sticky band so rounding a fractional top cannot steal
              // the first pixel of the first request.
              <div className="sticky top-0 z-raised mb-px flex items-center gap-3 border-b border-hairline bg-surface-sunken py-1 pr-4 pl-3 font-sans text-hint font-medium text-muted-foreground">
                <span className="w-16 shrink-0">Time</span>
                {/* The origin's column, as wide as its cells: without it every
                    heading after Time stood one column to the left of its figures. */}
                {originOf && <span className="w-20 shrink-0 @lg:w-32 @3xl:w-44">Site</span>}
                <span className="w-12 shrink-0">Method</span>
                <span className="w-9 shrink-0 text-right">Code</span>
                {latencyKnown && <span className="w-20 shrink-0 text-right">Took</span>}
                <span className="min-w-0 flex-1">Path</span>
                <span className="hidden w-16 shrink-0 text-right @2xl:block">Size</span>
                <span className="hidden w-44 shrink-0 truncate @4xl:block">Client</span>
              </div>
            )}

            {entries.map((entry, i) => {
              const key = keys[i]
              const klass = statusClass(entry.status)
              const face = cn(
                "flex min-h-6 cursor-default transition-colors hover:bg-row-hover pointer-coarse:min-h-11",
                // In a short pane even a centred row can sit partly under
                // the column labels. Protect the entire press before and
                // after selection, including when walking with ↑ and ↓.
                wide && "scroll-mt-7",
                // A failed request is washed the way the log console washes an
                // error line. A 4xx keeps its coloured code only: it is usually the
                // caller's, and a scanner's forty refusals washed amber would
                // bury the one 500 among them.
                klass === "5xx" && !plain && "bg-wash-danger",
                selected === i && "bg-accent hover:bg-accent",
                rising && arrived.has(key) && "animate-rise",
              )
              const opener = {
                type: "button" as const,
                onClick: () => select(i),
                "data-inspect-row": i,
                "aria-pressed": selected === i,
              }
              return (
                <div
                  key={key}
                  className={
                    wide
                      ? "[contain-intrinsic-size:auto_24px] [content-visibility:auto]"
                      : "[contain-intrinsic-size:auto_38px] [content-visibility:auto]"
                  }
                >
                  {wide ? (
                    <button
                      {...opener}
                      className={cn(
                        face,
                        "w-full items-center gap-3 py-px pr-4 pl-3 text-left focus-ring-inset",
                      )}
                    >
                      <span
                        title={timestamp(entry.time)}
                        className="numeric w-16 shrink-0 text-faint select-none"
                      >
                        {clock(entry.time)}
                      </span>
                      {originOf && (
                        <span
                          data-slot="request-origin"
                          title={originOf(entry)}
                          className="w-20 shrink-0 truncate text-muted-foreground @lg:w-32 @3xl:w-44"
                        >
                          {originOf(entry) ?? "—"}
                        </span>
                      )}
                      <MethodWord
                        method={entry.method}
                        plain={plain}
                        className="w-12 shrink-0 truncate"
                      />
                      <StatusCode
                        status={entry.status}
                        plain={plain}
                        className="w-9 shrink-0 justify-end"
                      />
                      {latencyKnown && <Took entry={entry} summary={summary} className="w-20" />}
                      <span className="flex min-w-0 flex-1" title={requestURI(entry)}>
                        <RequestPath path={entry.path} query={entry.query} plain={plain} />
                      </span>
                      <span className="numeric hidden w-16 shrink-0 text-right text-faint @2xl:block">
                        {entry.size ? bytes(entry.size, 0) : "—"}
                      </span>
                      <ClientCell
                        ip={entry.remoteIp}
                        userAgent={entry.userAgent}
                        user={entry.user}
                        plain={plain}
                        className="hidden w-44 shrink-0 @4xl:flex"
                      />
                    </button>
                  ) : (
                    <button
                      {...opener}
                      className={cn(face, "w-full gap-3 pr-3 pl-3 text-left focus-ring-inset")}
                    >
                      <span className="block min-w-0 flex-1 py-1">
                        <span className="flex min-w-0 items-center gap-3 @max-3xs:flex-wrap @max-3xs:gap-y-0">
                          <StatusCode
                            status={entry.status}
                            plain={plain}
                            className="w-9 shrink-0"
                          />
                          <span
                            className="flex min-w-0 flex-1 @max-3xs:order-last @max-3xs:w-full @max-3xs:flex-none"
                            title={requestURI(entry)}
                          >
                            <RequestPath
                              path={entry.path}
                              query={entry.query}
                              plain={plain}
                              className="@max-3xs:wrap-anywhere @max-3xs:whitespace-normal"
                            />
                          </span>
                          {latencyKnown && (
                            <Took
                              entry={entry}
                              summary={summary}
                              className="w-16 @max-3xs:ml-auto"
                            />
                          )}
                        </span>
                        <FactLine
                          nowrap
                          className="pl-12 font-sans text-hint text-muted-foreground @max-3xs:pl-0 @max-3xs:[&>span]:flex-wrap"
                        >
                          <Fact className="numeric shrink-0">{clock(entry.time)}</Fact>
                          {originOf?.(entry) && (
                            <Fact className="min-w-0 truncate">{originOf(entry)}</Fact>
                          )}
                          <Fact>
                            <MethodWord method={entry.method} plain={plain} className="shrink-0" />
                          </Fact>
                          <Fact className="numeric shrink-0">
                            {entry.size ? bytes(entry.size, 0) : "—"}
                          </Fact>
                          <Fact>
                            <ClientCell
                              ip={entry.remoteIp}
                              userAgent={entry.userAgent}
                              user={entry.user}
                              plain={plain}
                              className="min-w-0"
                            />
                          </Fact>
                        </FactLine>
                      </span>
                    </button>
                  )}
                </div>
              )
            })}
            {paging && <ListEnd paging={paging} root={scrollRef} />}
          </div>
        )}
        {short && totals}
      </div>

      {!short && totals}
    </div>
  )
}

export type RequestPaging = {
  /** How many requests the window holds. */
  total: number
  more: boolean
  loading: boolean
  error?: Error
  /** The rows are held where they were while older ones are read. */
  held: boolean
  onLoad: () => void
  onNewest: () => void
  /** What the list says once there is nothing older to read. */
  end: React.ReactNode
}

/**
 * The foot of the list: the next page, asked for as it comes into sight and
 * by a press, or — under the oldest request — where the record ends.
 */
function ListEnd({
  paging,
  root,
}: {
  paging: RequestPaging
  root: React.RefObject<HTMLDivElement | null>
}) {
  const ref = useRef<HTMLDivElement>(null)
  const { more, loading, error, onLoad } = paging
  const load = useRef(onLoad)
  useEffect(() => {
    load.current = onLoad
  })
  // Watched again after each page, so a reader still at the foot is given the
  // next one; not after a failure, which a press retries.
  useEffect(() => {
    const el = ref.current
    if (!el || !more || loading || error) return
    const observer = new IntersectionObserver(
      (seen) => {
        if (seen.some((one) => one.isIntersecting)) load.current()
      },
      { root: root.current, rootMargin: "0px 0px 200px 0px" },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [more, loading, error, root])

  return (
    <div
      ref={ref}
      data-slot="request-list-end"
      className="flex min-h-10 flex-col items-center justify-center gap-1 px-3 py-2 font-sans text-hint text-muted-foreground"
    >
      {more ? (
        <>
          {error && <span>The older requests could not be read.</span>}
          <Button size="xs" variant="outline" disabled={loading} onClick={onLoad}>
            {loading ? "Reading older requests…" : error ? "Try again" : "Load older requests"}
          </Button>
        </>
      ) : (
        <span className="text-center">{paging.end}</span>
      )}
    </div>
  )
}

/**
 * How long a request took, with a bar behind the figure for where it sits in
 * the window. The bar is behind rather than beside: a separate bar column
 * costs 60px of path, and what the reader wants from it is "is this one of
 * the slow ones", which a wash answers at a glance. Past a second both the
 * figure and its bar take amber — the same line the Response time tile draws.
 */
function Took({
  entry,
  summary,
  className,
}: {
  entry: RequestEntry
  summary: RequestSummary
  className?: string
}) {
  const share = latencyShare(entry.durationMs, summary)
  const slow = latencyTone(entry.durationMs) === "warning"
  return (
    <span className={cn("relative shrink-0 overflow-hidden text-right", className)}>
      {/* Only a share worth a bar: a tenth of the slowest hundredth and up. A
          sliver under a 24ms figure read as a text cursor, not a proportion. */}
      {share >= 0.1 && (
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-px right-0 rounded-sm",
            slow ? "bg-wash-warning" : "bg-meter-track",
          )}
          style={{ width: `${share * 100}%` }}
        />
      )}
      <span
        className={cn(
          "numeric relative",
          slow ? "font-medium text-warning" : "text-muted-foreground",
        )}
      >
        {latency(entry.durationMs)}
      </span>
    </span>
  )
}

/**
 * The request again, as a line a shell can run — or nothing, for a request
 * the ingress recorded no host for: a curl at localhost would ask whatever
 * answers on the reader's own machine, not the deployment that answered this.
 * A HEAD is `-I`: `-X HEAD` makes curl wait for a body that never comes.
 */
export function curlOf(entry: RequestEntry) {
  if (!entry.host) return undefined
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`
  const url = `${entry.tls ? "https" : "http"}://${entry.host}${requestURI(entry)}`
  return [
    "curl",
    entry.method === "HEAD" ? "-I" : entry.method === "GET" ? null : `-X ${entry.method}`,
    quote(url),
    entry.userAgent ? `-H ${quote(`User-Agent: ${entry.userAgent}`)}` : null,
    entry.referer ? `-H ${quote(`Referer: ${entry.referer}`)}` : null,
  ]
    .filter(Boolean)
    .join(" ")
}
