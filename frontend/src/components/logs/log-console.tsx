"use client"

import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  Backspace,
  BlendMode,
  ChevronDoubleDown,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  CodeWrap,
  Copy,
  Layers,
  Pause,
  Play,
  SettingsSliders,
} from "@/components/icons"
import { logPlaceIdentities } from "@/components/logs/log-place"
import { useMemoryState } from "@/lib/view-state"
import { cn } from "@/lib/utils"
import { grouped, plural, timestamp } from "@/lib/format"
import type { LogLine } from "@/lib/types"
import {
  LEVEL_MARK,
  LEVEL_TEXT,
  LEVEL_TONE,
  highlightRanges,
  lineValue,
  segmentLine,
  type LogLevel,
} from "@/lib/log/filter"
import { eventMeta } from "@/lib/log/lenses"
import { fieldOf, type LogFieldKind } from "@/lib/log/fields"
import {
  EVENT_WORD,
  LEVEL_WORD,
  LogText,
  laneStyle,
  structuredText,
} from "@/components/logs/log-text"
import { FieldValue } from "@/components/logs/field-value"
import { buildRows, columnWidthFor, eventColumnFor, type Row } from "@/components/logs/logs-model"
import { LOG_TIMES, TIME_WIDTH, formatLogTime, setLogView, useLogView } from "@/lib/log/view"
import type { LogTime } from "@/lib/log/view"
import { useHost } from "@/hooks/use-metrics"
import type { LogFilterState } from "@/components/logs/types"
import { JoinedBar } from "@/components/joined-bar"
import { PaneFooter } from "@/components/panel"
import { rowChosen } from "@/components/row-list"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { logSegment, ToolbarToggle } from "./toolbar-toggle"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { copyText } from "@/lib/clipboard"

function lineToText(line: LogLine, withTime: boolean) {
  const stamp = withTime && line.timestamp ? `${timestamp(line.timestamp)} ` : ""
  return `${stamp}${line.text}`
}

/** The event word a line draws in the level column, if its lens names one worth drawing. */
function markable(line: LogLine, lens: string | undefined) {
  if (!line.event || line.cont) return undefined
  const meta = eventMeta(lens, line.event, line.lens)
  return meta && meta.mark !== false ? meta : undefined
}

// The level column widens for event words only while a line on screen has
// one, as the file column appears only for a rotated set: a column of blanks
// is width taken from the text.
export { eventColumnFor }

/**
 * The lens columns whose drawing is not their text — an address with its
 * network, a duration as its latency — take a width by kind. Every other kind
 * is drawn as it is written and sized to what is on screen (`columnWidthFor`).
 */
const COLUMN_WIDTH: Partial<Record<LogFieldKind, string>> = {
  address: "w-28",
  duration: "w-14",
  status: "w-10",
  method: "w-20",
  bytes: "w-16",
}

/**
 * The lines, and the chrome that belongs to them.
 *
 * Not a surface of its own any more: it is the body of the workspace pane,
 * between the filter rows above and the footer below, so the lines sit on the
 * same ground as the controls that narrow them and nothing draws a second
 * frame inside the first. `leading` is what the workspace puts at the left of
 * the strip above the lines — the level chips — and the view toggles take the
 * right of the same strip.
 *
 * Two things are load-bearing and easy to undo.
 *
 * **Following stops the moment the reader scrolls up**, and resumes when they
 * return to the bottom. Nothing is more frustrating than losing the line you
 * were reading to an autoscroll, and a viewer that needs a button pressed
 * before it will hold still is one people stop trusting.
 *
 * **Pausing holds the incoming lines rather than dropping them.** The old pane
 * called autoscroll "Paused", which meant that on a chatty log the only way to
 * read anything was to lose everything written while you read. Held lines are
 * counted and appended on resume, so pausing costs nothing.
 *
 * A line opens under itself so a reader can scan its neighbours and inspect
 * the next one without first dismissing a drawer over the page.
 * The press only counts when nothing was selected — dragging across a line
 * to copy part of it is the other thing a reader does with a log. `j` and `k`
 * walk the lines and Enter opens one, while the lines have focus.
 *
 * Rendering leans on `content-visibility` rather than a virtualiser. The
 * browser skips layout and paint for the rows outside the viewport, which is
 * what a virtualiser is for, while the scrollbar stays honest, wrapped rows
 * keep their real heights and the browser's own find still works — three
 * things a windowed list gives up.
 */
export function LogConsole({
  stateKey,
  phone,
  short,
  lines,
  filter,
  className,
  leading,
  status,
  empty,
  footer,
  showLineNumbers,
  showSource,
  stack,
  wrapByDefault,
  showFile,
  paused,
  onPausedChange,
  held = 0,
  onClear,
  lens,
  columns,
  collapseRepeats,
  dividers,
  renderDetail,
}: {
  stateKey?: string
  /** The logs page's phone pane keeps its controls in one row. */
  phone?: boolean
  /** A short workbench keeps its readings and Jump beside the stream state. */
  short?: boolean
  lines: LogLine[]
  filter: LogFilterState
  className?: string
  /** The left of the strip above the lines: the level chips. */
  leading?: React.ReactNode
  /** The footer's first words: the stream's state, or the search's summary. */
  status?: React.ReactNode
  empty: React.ReactNode
  /** Anything else the footer carries after the status — search notes, retention. */
  footer?: React.ReactNode
  showLineNumbers?: boolean
  /**
   * Whether a line's own source is worth a column. For a file it is the file
   * you already picked in the rail, repeated on every line; for the journal it
   * is which unit spoke, which is the whole reason to read the journal.
   */
  showSource?: boolean
  /** Compose services share a column, even as their messages alternate. */
  stack?: boolean
  wrapByDefault?: boolean
  /** Which file of a rotated set a search result came from. */
  showFile?: boolean
  paused?: boolean
  onPausedChange?: (paused: boolean) => void
  held?: number
  onClear?: () => void
  /** The lens the lines were read through, which names their events. */
  lens?: string
  /**
   * Values the lens reads out of the text that the text buries — a Postgres
   * line's duration, user and database. A stable array: it is a row's prop.
   */
  columns?: string[]
  /** Whether a run of identical lines may collapse — the live tail, never History. */
  collapseRepeats?: boolean
  /**
   * Whether a lens's lifecycle events draw a rule across the pane: in one
   * service's stream they mark its runs; in a whole host's they would rule
   * off every timer that fired.
   */
  dividers?: boolean
  /** What opens under a line; `head` is the record a continuation line belongs to. */
  renderDetail?: (line: LogLine, head: LogLine | undefined) => React.ReactNode
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const hasLines = lines.length > 0
  const id = useId()
  const key = stateKey ?? id
  const [following, setFollowing] = useMemoryState(`logs.place.${key}.following`, true)
  const [opened, rememberOpen] = useMemoryState<string | null>(
    `logs.place.${key}.record.open`,
    null,
  )
  const [focused, rememberActive] = useMemoryState<string | null>(
    `logs.place.${key}.record.active`,
    null,
  )
  const [folds, setFolds] = useState<ReadonlySet<number>>(() => new Set())
  const { wrap, time, highlight, dedupe } = useLogView(wrapByDefault)
  const hostname = useHost()?.hostname
  const showTime = time !== "off"

  const toBottom = useCallback(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])

  // With no lines the pane holds a sentence, read from its start.
  useLayoutEffect(() => {
    if (following && lines.length > 0) toBottom()
  }, [lines, following, toBottom])

  // Larger text can rewrap the lines even after their pane has settled.
  // Follow both sizes only while the reader is following the stream.
  const resized = useEffectEvent((el: HTMLDivElement) => {
    el.style.setProperty("--console-w", `${el.clientWidth}px`)
    if (following && lines.length > 0) toBottom()
  })

  // The opened line's detail is as wide as the pane, not as the longest line:
  // unwrapped, the lines block is as wide as its widest line and a detail
  // inside it would be too.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver(() => resized(el))
    observer.observe(el)
    if (contentRef.current) observer.observe(contentRef.current)
    return () => observer.disconnect()
  }, [hasLines])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 40)
  }

  const copyAll = () =>
    copyText(
      lines.map((l) => lineToText(l, showTime)).join("\n"),
      `Copied ${plural(lines.length, "line")}`,
    )

  // Ranges come from the server for a search — it can re-run its own regular
  // expression and the browser cannot — and are worked out here for a live
  // tail, where computing them per line on the streaming path would be work
  // for lines nobody scrolls back to.
  const needsClientHighlight = useMemo(
    () => filter.q !== "" && !lines.some((l) => l.match?.length),
    [filter.q, lines],
  )
  const clientFilter = needsClientHighlight ? filter : undefined

  const rows = useMemo(
    () =>
      buildRows(lines, {
        dedupe: Boolean(collapseRepeats && dedupe),
        dividers,
        lens,
        folds,
        filter: clientFilter,
      }),
    [lines, collapseRepeats, dedupe, dividers, lens, folds, clientFilter],
  )
  const eventColumn = useMemo(() => eventColumnFor(lines, lens), [lines, lens])
  const serviceWidth = useMemo(
    () => (stack && showSource ? columnWidthFor(lines, "service") : 0),
    [stack, showSource, lines],
  )
  // A lens column no line on screen has a value for is not drawn either. Keyed
  // on the names, so the array a row receives changes only when the set does.
  const shownKey = useMemo(
    () => (columns ?? []).filter((key) => lines.some((l) => lineValue(l, key))).join(","),
    [columns, lines],
  )
  const shownColumns = useMemo(() => (shownKey ? shownKey.split(",") : undefined), [shownKey])
  // The widths of the columns drawn as their text, keyed on the widths
  // themselves, so a new line redraws the rows only when it widens one.
  const widthsKey = useMemo(
    () =>
      (shownColumns ?? [])
        .filter((key) => !COLUMN_WIDTH[fieldOf(key).kind])
        .map((key) => `${key}:${columnWidthFor(lines, key)}`)
        .join(","),
    [shownColumns, lines],
  )
  const columnWidths = useMemo(
    () =>
      Object.fromEntries(
        widthsKey
          .split(",")
          .filter(Boolean)
          .map((entry) => {
            const [key, n] = entry.split(":")
            return [key, Number(n)]
          }),
      ),
    [widthsKey],
  )
  const lineRows = useMemo(
    () => rows.filter((r): r is Extract<Row, { kind: "line" }> => r.kind === "line"),
    [rows],
  )

  const identities = useMemo(() => {
    const ids = logPlaceIdentities(lineRows.map((row) => row.line))
    return new Map(lineRows.map((row, index) => [row.key, ids[index]]))
  }, [lineRows])
  const placeRows = useRef(identities)
  useEffect(() => {
    placeRows.current = identities
  }, [identities])
  const open = [...identities].find(([, id]) => id === opened)?.[0] ?? null
  const active = [...identities].find(([, id]) => id === focused)?.[0] ?? null
  const setActive = useCallback(
    (next: number | null) => {
      rememberActive(next === null ? null : (placeRows.current.get(next) ?? null))
    },
    [rememberActive],
  )
  const setOpen = useCallback(
    (next: number | null | ((previous: number | null) => number | null)) => {
      rememberOpen((previous) => {
        const rows = placeRows.current
        const before = [...rows].find(([, id]) => id === previous)?.[0] ?? null
        const resolved = typeof next === "function" ? next(before) : next
        return resolved === null ? null : (rows.get(resolved) ?? null)
      })
    },
    [rememberOpen],
  )

  const press = useCallback(
    (key: number) => {
      // A drag across the text is a copy, not a press.
      if (window.getSelection()?.isCollapsed === false) return
      setFollowing(false)
      setActive(key)
      setOpen((current) => (current === key ? null : key))
    },
    [setActive, setOpen, setFollowing],
  )

  const toggleFold = useCallback((head: number) => {
    setFolds((current) => {
      const next = new Set(current)
      if (next.has(head)) next.delete(head)
      else next.add(head)
      return next
    })
  }, [])

  const focusRow = (key: number) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-row-key="${key}"]`)
    el?.focus()
    el?.scrollIntoView({ block: "nearest" })
  }
  const matches = lineRows.filter(
    (row) =>
      filter.q && (row.line.match?.length || highlightRanges(row.line.text, filter).length > 0),
  )
  const matchBy = (direction: number) => {
    if (!matches.length) return
    const at = matches.findIndex((row) => row.key === active)
    const next =
      matches[
        at < 0
          ? direction > 0
            ? 0
            : matches.length - 1
          : (at + direction + matches.length) % matches.length
      ]
    setFollowing(false)
    setActive(next.key)
    focusRow(next.key)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    // Keys typed inside an opened line's detail are that control's.
    if (target.closest("[data-line-detail]") || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === "F3" || e.key === "n" || e.key === "N") {
      if (!matches.length) return
      e.preventDefault()
      matchBy(e.shiftKey || e.key === "N" ? -1 : 1)
    } else if (e.key === "j" || e.key === "k") {
      if (lineRows.length === 0) return
      e.preventDefault()
      const at = lineRows.findIndex((r) => r.key === active)
      const next =
        at < 0
          ? e.key === "j"
            ? 0
            : lineRows.length - 1
          : Math.max(0, Math.min(lineRows.length - 1, at + (e.key === "j" ? 1 : -1)))
      const key = lineRows[next].key
      setFollowing(false)
      setActive(key)
      focusRow(key)
    } else if (e.key === "Enter" && active !== null) {
      e.preventDefault()
      setOpen((current) => (current === active ? null : active))
    } else if (e.key === "Escape" && open !== null) {
      e.preventDefault()
      setOpen(null)
    }
  }

  const jump = !following && lines.length > 0 && (
    <button
      type="button"
      className={cn(
        "flex items-center justify-center gap-1.5 text-xs text-muted-foreground focus-ring-inset transition-colors hover:bg-row-hover hover:text-foreground",
        short ? "size-11 shrink-0" : "py-1.5",
        phone && "min-h-11",
      )}
      onClick={() => {
        setFollowing(true)
        toBottom()
      }}
    >
      <ChevronDoubleDown className={short ? "size-4" : "size-3"} />
      <span className={short ? "sr-only" : undefined}>Jump to the end</span>
      {held > 0 && !short && <span className="numeric">· {grouped(held)} held</span>}
    </button>
  )
  const summary = (
    <PaneFooter
      className={cn(
        "gap-x-4 gap-y-1 px-[var(--tool-inset,0.75rem)] text-hint text-muted-foreground",
        short && "mt-0 min-h-0 shrink-0 flex-nowrap py-0 whitespace-nowrap",
      )}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {status}
        <span className="numeric whitespace-nowrap">{plural(lines.length, "line")}</span>
      </span>
      {footer}
    </PaneFooter>
  )

  return (
    <div
      className={cn(
        "@container flex min-h-0 min-w-0 flex-1 flex-col @max-3xs/logs:min-h-[min(57svh,14rem)]",
        stack && !short && "min-h-48",
        className,
      )}
    >
      {/* In a phone pane the status, reconnect and search arrows all stay
          reachable, even with a filter. Copy and Clear join the View menu. */}
      <div
        className={cn(
          "scroll-affordance flex shrink-0 items-center px-[calc(var(--tool-inset,0.75rem)-0.25rem)] @max-3xs/logs:compact-toolbar @max-3xs/logs:overflow-x-auto",
          phone ? "min-h-11" : "min-h-9 gap-1 py-1",
        )}
      >
        {filter.q && (
          <>
            <Button
              size="xs"
              variant="ghost"
              aria-label="Previous match"
              className={phone ? "size-11" : undefined}
              disabled={!matches.length}
              onClick={() => matchBy(-1)}
            >
              {phone ? <ChevronUp className="size-4" /> : "Previous match"}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              aria-label="Next match"
              className={phone ? "size-11" : undefined}
              disabled={!matches.length}
              onClick={() => matchBy(1)}
            >
              {phone ? <ChevronDown className="size-4" /> : "Next match"}
            </Button>
          </>
        )}
        <div
          className={cn(
            "scroll-affordance flex min-w-0 flex-1 [scrollbar-width:none] items-center overflow-x-auto @max-3xs/logs:flex-none @max-3xs/logs:overflow-visible [&::-webkit-scrollbar]:hidden",
            phone && "order-first",
          )}
        >
          {leading}
          {short && summary}
        </div>
        {short && jump}
        {onPausedChange && (
          <ToolbarToggle
            phone={phone}
            active={paused}
            onClick={() => onPausedChange(!paused)}
            icon={paused ? Play : Pause}
            label={paused ? "Resume" : "Pause"}
            hint={paused ? "Append what arrived while paused" : "Hold new lines while you read"}
            // The held count stays beside the glyph at every width: it is the
            // one thing a paused pane has to say.
            extra={
              paused && held > 0 ? <span className="numeric">{grouped(held)} held</span> : undefined
            }
          />
        )}
        <ViewControls
          wrap={wrap}
          time={time}
          highlight={highlight}
          dedupe={collapseRepeats ? dedupe : undefined}
          phone={phone}
          onCopy={copyAll}
          onClear={onClear}
        />
      </div>

      <div
        role="group"
        ref={scrollRef}
        data-workspace-scroll
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        tabIndex={0}
        aria-label="Log lines"
        style={
          serviceWidth
            ? ({ "--log-service-width": `${serviceWidth}ch` } as React.CSSProperties)
            : undefined
        }
        className={cn(
          "@container min-h-0 flex-1 overflow-auto bg-surface-sunken font-mono text-xs leading-relaxed focus-ring-inset",
          following && "[overflow-anchor:none]",
        )}
      >
        {lines.length === 0 ? (
          // At least the pane's height, so the sentence sits in the middle,
          // and taller when a phone's chrome leaves the pane less than the
          // sentence needs: it scrolls rather than losing its first lines.
          <div className="flex min-h-full items-center justify-center p-6 font-sans">{empty}</div>
        ) : (
          // Keyed on arrival so the block rises once when the first lines
          // land and then holds still while the tail appends to it.
          <div
            key="lines"
            ref={contentRef}
            className={cn("animate-rise", !phone && "py-1.5", !wrap && "w-max min-w-full")}
          >
            {rows.map((row) => {
              if (row.kind === "divider") {
                return <Divider key={row.key} line={row.line} label={row.label} time={time} />
              }
              if (row.kind === "fold") {
                return (
                  <button
                    key={row.key}
                    type="button"
                    onClick={() => toggleFold(row.head)}
                    // Match the positioned log lines so the preceding line
                    // cannot take the top pixel of a tap at a fractional edge.
                    className="relative flex min-h-6 w-full items-center gap-1.5 py-px pr-4 pl-6 text-left text-muted-foreground focus-ring-inset transition-colors hover:bg-row-hover hover:text-foreground pointer-coarse:min-h-11"
                  >
                    <ChevronRight
                      aria-hidden
                      className={cn("size-3 transition-transform", row.expanded && "-rotate-90")}
                    />
                    <span className="numeric">
                      {row.expanded
                        ? `Fold the last ${grouped(row.hidden)}`
                        : `${grouped(row.hidden)} more ${row.hidden === 1 ? "line" : "lines"}`}
                    </span>
                  </button>
                )
              }
              return (
                <LineWithDetail
                  key={row.key}
                  row={row}
                  placeKey={identities.get(row.key)}
                  open={open === row.key}
                  onPress={press}
                  time={time}
                  showLineNumbers={showLineNumbers}
                  showFile={showFile}
                  showSource={showSource}
                  phone={phone}
                  wrap={wrap}
                  highlight={highlight}
                  hostname={hostname}
                  filter={clientFilter}
                  lens={lens}
                  eventColumn={eventColumn}
                  columns={shownColumns}
                  columnWidths={columnWidths}
                  renderDetail={renderDetail}
                />
              )
            })}
          </div>
        )}
      </div>

      {!short && jump}
      {!short && summary}
    </div>
  )
}

function LineWithDetail({
  row,
  open,
  renderDetail,
  ...props
}: Omit<LineProps, "line" | "rowKey" | "prev" | "repeat" | "since" | "cont"> & {
  row: Extract<Row, { kind: "line" }>
  renderDetail?: (line: LogLine, head: LogLine | undefined) => React.ReactNode
}) {
  return (
    <>
      <LogRow
        {...props}
        line={row.line}
        rowKey={row.key}
        prev={row.prev}
        repeat={row.repeat}
        since={row.since}
        cont={Boolean(row.head)}
        open={open}
      />
      {open && renderDetail && (
        // Sticky at the pane's left edge and as wide as the pane, so an
        // unwrapped page of long lines does not carry the detail off-screen.
        <div data-line-detail className="sticky left-0 w-(--console-w) font-sans">
          {renderDetail(row.line, row.head)}
        </div>
      )}
    </>
  )
}

/**
 * A lifecycle event as a rule across the pane — a unit started, an app came
 * up — so the runs of a service read as runs rather than as one long log.
 */
function Divider({ line, label, time }: { line: LogLine; label: string; time: LogTime }) {
  const name = line.attrs?.unit ?? line.attrs?.service ?? line.attrs?.program
  return (
    <div
      role="separator"
      aria-label={[label, name].filter(Boolean).join(" ")}
      className="flex items-center gap-2 pt-2 pr-4 pb-0.5 pl-[var(--tool-inset,0.75rem)] font-sans text-hint text-muted-foreground select-none"
    >
      <span aria-hidden className="h-px w-3 shrink-0 bg-hairline" />
      <span className="shrink-0 font-medium">{label}</span>
      {name && (
        <span className="max-w-60 shrink-0 truncate @max-md:shrink" style={laneStyle(name)}>
          {name}
        </span>
      )}
      {line.timestamp && time !== "off" && (
        <span className="numeric shrink-0">
          {formatLogTime(line.timestamp, time === "delta" ? "clock" : time)}
        </span>
      )}
      <span aria-hidden className="h-px min-w-6 flex-1 bg-hairline" />
    </div>
  )
}

/** The ink of a line around a match (`LogLine.context`). */
const ASIDE = "text-muted-foreground"

type LineProps = {
  line: LogLine
  phone?: boolean
  rowKey?: number
  placeKey?: string
  open?: boolean
  onPress?: (key: number) => void
  time: LogTime
  prev?: string
  showLineNumbers?: boolean
  showFile?: boolean
  showSource?: boolean
  wrap: boolean
  highlight: boolean
  hostname?: string
  /** Set when the hits have to be found here rather than sent by the server. */
  filter?: LogFilterState
  lens?: string
  /** The event column's width in characters (`eventColumnFor`); none, the level's own. */
  eventColumn?: number | false
  columns?: string[]
  /** The characters each column drawn as its text takes (`columnWidthFor`). */
  columnWidths?: Record<string, number>
  repeat?: number
  since?: string
  /** A continuation line: its head already carries the level and the event. */
  cont?: boolean
}

/**
 * One line of the pane.
 *
 * Memoised on its own props because the live tail appends: without it every
 * arriving line redrew the four thousand above it, and a coloured line is a
 * dozen spans rather than one text node. Every prop is a primitive, a line
 * object the buffer keeps, or something drawn from the lens registry, so an
 * append redraws only the rows it adds.
 *
 * Coloured (`highlight`), a line is its shapes: the event the lens named — or
 * the level, where it named none — in its own colour in a column of its own,
 * an error or a warning washed across the row the way the build console
 * washes a failing step — found by scrolling, not by reading — and a
 * structured line drawn as its message and fields rather than as JSON.
 * Uncoloured it is exactly the text that was written, with the level's tint on
 * it as before.
 */
export const LogRow = memo(function LogRow({
  line,
  phone,
  rowKey,
  placeKey,
  open,
  onPress,
  time,
  prev,
  showLineNumbers,
  showFile,
  showSource,
  wrap,
  highlight,
  hostname,
  filter,
  lens,
  eventColumn,
  columns,
  columnWidths,
  repeat,
  since,
  cont,
}: LineProps) {
  const level = (line.level ?? "") as LogLevel
  const structured = highlight ? structuredText(line) : null
  const shown = structured ?? line.text
  const ranges =
    line.match?.length && !structured
      ? line.match
      : filter
        ? highlightRanges(shown, filter)
        : undefined
  const loud = highlight && (level === "critical" || level === "error")
  const warned = highlight && level === "warn"
  const event = markable(line, lens)
  const showTime = time !== "off"
  const flow = wrap ? "wrap-anywhere whitespace-pre-wrap" : "whitespace-pre"
  // In a narrow pane — a phone, a sheet — a row whose event word and lane
  // come before the message puts the message on a line of its own under
  // them, where it starts at the edge rather than past it; the lines of a
  // record under its head keep only their text.
  const stack = Boolean(
    eventColumn || showSource || (phone && wrap && ((showTime && line.timestamp) || level)),
  )
  const beside = stack && cont ? "@max-md:hidden" : undefined
  // A line that is there for the match beside it keeps its words, in the
  // second ink and without the colours its event, level and shapes have.
  const aside = Boolean(line.context)
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a line is pressed by the pointer and walked by the keyboard: the console above takes the arrows and Enter
    <div
      data-row-key={rowKey}
      data-workspace-item={placeKey ? `line:${placeKey}` : undefined}
      tabIndex={rowKey === undefined ? undefined : -1}
      aria-current={open ? "true" : undefined}
      onClick={rowKey === undefined || !onPress ? undefined : () => onPress(rowKey)}
      className={cn(
        "relative flex items-start gap-x-3 py-px pr-4 pl-[var(--tool-inset,0.875rem)] transition-colors [contain-intrinsic-size:auto_20px] [content-visibility:auto]",
        stack && "@max-md:flex-wrap @max-md:gap-x-2 @max-md:pl-[var(--tool-inset,0.75rem)]",
        // A phone's lines stand on the edges the head's controls have.
        phone && "px-[var(--tool-inset,0.75rem)]",
        phone && !cont && "min-h-11 border-t border-hairline py-1 first:border-t-0",
        onPress ? "cursor-pointer focus-ring-inset" : "cursor-default",
        loud && "bg-wash-danger",
        warned && "bg-wash-warning",
        // The opened line is a selection, and takes the fill every selection
        // in the product takes; hover stays the row's own.
        open ? rowChosen : "hover:bg-row-hover",
      )}
    >
      {showLineNumbers && (
        <span className="numeric w-12 shrink-0 text-right text-faint select-none @max-lg:hidden">
          {line.no ?? ""}
        </span>
      )}
      {showTime && (
        <span
          title={line.timestamp ? timestamp(line.timestamp) : undefined}
          className={cn(
            "numeric shrink-0 text-faint select-none",
            TIME_WIDTH[time],
            beside,
            phone && !line.timestamp && "hidden",
          )}
        >
          {/* A record's lines share its head's moment; the time down each of
              them made a Postgres error with its DETAIL read as three. */}
          {cont ? null : formatLogTime(line.timestamp, time, prev)}
        </span>
      )}
      {/* The level has a column of its own so a page of lines can be read
          down for the red ones, rather than each line being read across to
          find out. Where the lens named what the line records, its word takes
          the column — "deadlock" says more than "err" — and the level stays
          as the edge and the wash. Coloured, it is a word at the line's own
          size; a 10px tag beside 12px text was the quietest thing on the row. */}
      <span
        className={cn(
          "flex shrink-0 select-none",
          !eventColumn && "w-10",
          beside,
          phone && !event && !LEVEL_MARK[level] && "hidden",
        )}
        style={eventColumn ? { width: `${eventColumn}ch` } : undefined}
      >
        {cont ? null : event ? (
          highlight ? (
            <span
              title={line.event}
              className={cn("truncate", aside ? ASIDE : EVENT_WORD[event.tone ?? "default"])}
            >
              {event.label}
            </span>
          ) : (
            <Tag tone={aside ? undefined : event.tone} className="truncate leading-[inherit]">
              {event.label}
            </Tag>
          )
        ) : (
          LEVEL_MARK[level] &&
          (highlight ? (
            <span className={cn("capitalize", aside ? ASIDE : LEVEL_WORD[level])}>
              {LEVEL_MARK[level]}
            </span>
          ) : (
            <Tag tone={aside ? undefined : LEVEL_TONE[level]} className="leading-[inherit]">
              {LEVEL_MARK[level]}
            </Tag>
          ))
        )}
      </span>
      {highlight &&
        columns?.map((key) => {
          const value = cont ? undefined : lineValue(line, key)
          const width = COLUMN_WIDTH[fieldOf(key).kind]
          return (
            <span
              key={key}
              className={cn("hidden shrink-0 overflow-hidden @4xl:flex", width)}
              style={width ? undefined : { width: `${columnWidths?.[key] || 6}ch` }}
            >
              {value && (
                <FieldValue
                  name={key}
                  value={value}
                  compact
                  plain={aside}
                  lens={lens}
                  className={aside ? ASIDE : undefined}
                />
              )}
            </span>
          )
        })}
      {showFile && line.file && (
        <span className="w-28 shrink-0 truncate text-faint @max-xl:hidden" title={line.file}>
          {line.file}
        </span>
      )}
      {showSource && line.source && (
        <span
          className={cn(
            "max-w-40 shrink-0 truncate font-medium text-muted-foreground @md:w-(--log-service-width)",
            beside,
          )}
          style={highlight && !aside ? laneStyle(line.source) : undefined}
          title={line.source}
        >
          {line.source}
        </span>
      )}
      {line.stream === "stderr" && !line.body && !cont && (
        // A mark, not a verdict: plenty of programs — Postgres among them —
        // write everything to stderr, and a red tag on each line said a
        // failure that was not there. A line the lens read has its own
        // severity, and a record's later lines its head's, so the stream
        // says nothing about either.
        <span className="shrink-0 text-faint select-none">stderr</span>
      )}
      {repeat && repeat > 1 && (
        <span
          className="numeric shrink-0 font-medium text-muted-foreground select-none"
          title={`${grouped(repeat)} identical lines${since ? ` since ${timestamp(since)}` : ""}`}
        >
          ×{grouped(repeat)}
        </span>
      )}
      {highlight ? (
        <LogText
          text={shown}
          hits={ranges}
          // A file's own timestamp repeats the column beside it on every
          // line, which on syslog was a third of the width.
          skipTime={showTime && Boolean(line.timestamp) && !structured}
          // Past the prefix the lens read: its pid, user@db and severity are
          // the columns and the event word beside it. Without the time
          // column, the line's own time is the only one on screen.
          body={showTime && !structured ? line.body : undefined}
          hostname={hostname}
          className={cn(
            "min-w-0",
            aside ? `${ASIDE} [&_*]:text-muted-foreground!` : "text-foreground",
            flow,
            stack && !cont && "@max-md:basis-full",
          )}
        />
      ) : (
        <span
          className={cn(
            "min-w-0",
            flow,
            aside ? ASIDE : line.level && LEVEL_TEXT[line.level],
            stack && !cont && "@max-md:basis-full",
          )}
        >
          {segmentLine(line.text, ranges).map((part, k) =>
            part.hit ? (
              <mark key={k} className="rounded-xs bg-mark px-px text-foreground">
                {part.text}
              </mark>
            ) : (
              <span key={k}>{part.text}</span>
            ),
          )}
        </span>
      )}
    </div>
  )
})

const COLOUR_HINT =
  "Colour each line by what is in it, and show structured lines as their message and fields. Off shows every line exactly as written."
const REPEATS_HINT = "Collapse a run of identical lines into one with its count"

type ViewControlsProps = {
  wrap: boolean
  time: LogTime
  highlight: boolean
  /** Absent where repeats never collapse: History. */
  dedupe?: boolean
  phone?: boolean
  onClear?: () => void
  onCopy: () => void
}

function ViewControls(props: ViewControlsProps) {
  const { wrap, time, highlight, dedupe, onClear, onCopy } = props
  if (props.phone) return <ViewMenu {...props} />
  return (
    <>
      <ViewMenu {...props} />
      {/* Group view settings separately from the commands that follow. */}
      <JoinedBar label="How the lines are drawn" className="h-7 @max-md:hidden">
        <ToolbarToggle
          grouped
          active={wrap}
          onClick={() => setLogView({ wrap: !wrap })}
          icon={CodeWrap}
          label="Wrap"
          hint="Wrap long lines instead of scrolling sideways"
        />
        <TimeMenu time={time} />
        <ToolbarToggle
          grouped
          active={highlight}
          onClick={() => setLogView({ highlight: !highlight })}
          icon={BlendMode}
          label="Colour"
          hint={COLOUR_HINT}
        />
        {dedupe !== undefined && (
          <ToolbarToggle
            grouped
            active={dedupe}
            onClick={() => setLogView({ dedupe: !dedupe })}
            icon={Layers}
            label="Repeats"
            hint={REPEATS_HINT}
          />
        )}
      </JoinedBar>
      <ToolbarToggle
        onClick={onCopy}
        icon={Copy}
        label="Copy"
        hint="Copy every line in this pane. Open a line to copy just that one."
      />
      {onClear && (
        <ToolbarToggle onClick={onClear} icon={Backspace} label="Clear" hint="Empty the pane" />
      )}
    </>
  )
}

/**
 * How the lines are drawn — wrapped, coloured, repeats collapsed, the time's
 * reading — as one menu, for a pane too narrow for a switch each. Each item
 * keeps the switch's name.
 */
function ViewMenu({ wrap, time, highlight, dedupe, phone, onCopy, onClear }: ViewControlsProps) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              className={cn(
                "shrink-0 gap-1.5 px-2 text-xs",
                phone ? "size-11" : "h-7 @md:hidden pointer-coarse:size-11",
              )}
              aria-label="View"
            >
              <SettingsSliders className={phone ? "size-4" : "size-3"} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>How the lines are drawn</TooltipContent>
      </Tooltip>
      <DropdownMenuContent phoneTitle="Log view" align="end" className="[--menu-min:--spacing(48)]">
        {phone && (
          <>
            <DropdownMenuItem onSelect={onCopy}>Copy all lines</DropdownMenuItem>
            {onClear && <DropdownMenuItem onSelect={onClear}>Clear lines</DropdownMenuItem>}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuCheckboxItem
          checked={wrap}
          onCheckedChange={(checked) => setLogView({ wrap: checked })}
        >
          Wrap
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={highlight}
          title={COLOUR_HINT}
          onCheckedChange={(checked) => setLogView({ highlight: checked })}
        >
          Colour
        </DropdownMenuCheckboxItem>
        {dedupe !== undefined && (
          <DropdownMenuCheckboxItem
            checked={dedupe}
            title={REPEATS_HINT}
            onCheckedChange={(checked) => setLogView({ dedupe: checked })}
          >
            Repeats
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuSeparator />
        <TimeChoices time={time} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The time column's reading, as the Time toggle's menu. The accessible name
 * stays "Time", the name the switch it replaced had.
 */
function TimeMenu({ time }: { time: LogTime }) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Time"
              className={cn(logSegment, time !== "off" && "bg-chosen text-foreground")}
            >
              <Clock className="size-3" />
              <span className="hidden @3xl:inline">Time</span>
              <ChevronDown aria-hidden className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>How the time each line was written is shown</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="[--menu-min:--spacing(44)]">
        <TimeChoices time={time} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TimeChoices({ time }: { time: LogTime }) {
  return (
    <>
      <DropdownMenuLabel>Time</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={time}
        onValueChange={(value) => setLogView({ time: value as LogTime })}
      >
        {LOG_TIMES.map((mode) => (
          <DropdownMenuRadioItem key={mode.id} value={mode.id}>
            {mode.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  )
}
