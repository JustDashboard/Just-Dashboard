"use client"

import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react"
import {
  ArrowLeft,
  ChartActivity,
  ClockRewind,
  Cross,
  EyeOff,
  MagnifyingGlass,
  MagnifyingGlassMinus,
  Pause,
  Play,
  RefreshClockwise,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { useBelow } from "@/lib/breakpoints"
import { errorMessage, get } from "@/lib/api"
import { grouped, localInputValue, plural } from "@/lib/format"
import type {
  LogLine,
  LogRetention,
  LogSearchResult,
  LogSource,
  LogSourceIndex,
  LogStreamMeta,
} from "@/lib/types"
import {
  EMPTY_FILTER,
  fieldPredicates,
  fieldsEqual,
  fieldsOf,
  filterQuery,
  isFilterActive,
  resolveRange,
  TIME_RANGES,
} from "@/lib/log/filter"
import { LOG_FIELDS } from "@/lib/log/fields"
import { STACK_LENS, lensFor, type LogLens } from "@/lib/log/lenses"
import type { LogFilterState, LogMode, LogTimeRange } from "@/components/logs/types"
import type { Tone } from "@/components/tone"
import type { Verb } from "@/components/verbs"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { usePoll } from "@/hooks/use-poll"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { IconAction } from "@/components/icon-action"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectItem } from "@/components/ui/select"
import { Disclosure } from "@/components/form"
import { FilterBar, claimPane } from "@/components/logs/filter-bar"
import { Histogram } from "@/components/logs/histogram"
import { Insights } from "@/components/logs/insights"
import { LensBar } from "@/components/logs/lens-bar"
import { LivePulse } from "@/components/logs/live-pulse"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import { LineDetail } from "@/components/logs/line-detail"
import { LogConsole } from "@/components/logs/log-console"
import {
  levelTotals,
  namesSource,
  oneService,
  tailBuffer,
  unitJournalLens,
} from "@/components/logs/logs-model"
import { paneHeadInset, stripInset } from "@/components/logs/pane-head"
import { RetentionNote } from "@/components/logs/retention-note"
import { resumeFrom, unseen, type Resume } from "@/components/logs/resume"
import { TimeWindow } from "@/components/logs/time-window"
import { useLogSize } from "@/components/logs/use-log-size"
import { ViewTabs } from "@/components/tabs"
import { ChipCount, FilterChip } from "@/components/chips"
import { Tag } from "@/components/tag"
import { Pane } from "@/components/panel"
import { useDebounced } from "@/hooks/use-debounced"

/** The opening window a live tail asks for. */
const TAIL_LINES = 500

/** The most keys one search may rank (`facets=`), the server's limit. */
const FACET_LIMIT = 12

/** The presets the time window offers; a custom span is the popover's own fields. */
const WINDOW_PRESETS = TIME_RANGES.filter((r) => r.id !== "custom")

const MODE_LABEL: Record<"live" | "search" | "insights", string> = {
  live: "Live",
  search: "History",
  insights: "Insights",
}

/** A page's own reading of the source, beside Live, History and Insights. */
export type WorkspaceView = {
  id: string
  label: string
  count?: number
  countTone?: Tone
  /** Keep the filter and the lens row above it: the view reads the same filter. */
  filtered?: boolean
  render: () => React.ReactNode
}

type WorkspaceProps = {
  /** The full logs workbench has a separate identity and a phone pane bar. */
  workbench?: boolean
  /** The full workbench on a rotated phone. Service panes keep their own layout. */
  short?: boolean
  onSubmitQuestion?: () => void
  refreshToken?: number
  source: LogSource
  sourceId: string
  units: LogSourceIndex["units"]
  mode: LogMode
  onModeChange: (mode: LogMode) => void
  historyBack?: { label: string; onClick: () => void }
  filter: LogFilterState
  onFilterChange: (filter: LogFilterState) => void
  unit: string
  onUnitChange: (unit: string) => void
  range: LogTimeRange
  onRangeChange: (range: LogTimeRange) => void
  since: string
  until: string
  onCustomRange: (since: Date, until: Date) => void
  context: number
  onContextChange: (value: number) => void
  archives: boolean
  onArchivesChange: (value: boolean) => void
  boot: boolean
  onBootChange: (value: boolean) => void
  /**
   * The lens the reader asked for, sent as `lens=` on every request: "" reads
   * the source as detected, "none" as plain text.
   */
  lens?: string
  /** Offers "Read as" under the filter's Options. */
  onLensChange?: (lens: string) => void
  /** The lens the page named for its source: where the pane starts, not a setting the reader changed. */
  pageLens?: string
  /** What the source was detected as, where the page knows better than `source.lens` (a unit). */
  detectedLens?: string
  /** Which of the three readings are offered; all of them unless a page says otherwise. */
  modes?: ("live" | "search" | "insights")[]
  /** A page's own views of the source, after the three. */
  views?: WorkspaceView[]
  /** Lens readings to show as counts on the filter chips. */
  readings?: LensReadingsState
  /**
   * Readings already shown by the page. A matching quick view omits its
   * count to avoid mixing the reading's window with the visible lines.
   */
  answered?: LensReadingsState
  /** Hide the readings above the Insights chart. */
  insightTiles?: false
  /** A page's verbs for one line — "Block this address" on an auth line. */
  lineVerbs?: (line: LogLine) => Verb[]
  /** One column of a workbench that draws the frame: no frame of its own. */
  flush?: boolean
  /** A sheet's narrow column: the lens's value columns stay in the detail. */
  compact?: boolean
  /** What sits before the source's name in the top strip — the rail toggle. */
  leading?: React.ReactNode
  /**
   * The source's name in the strip, where it is a control: the picker of a
   * page's sources. `null` where the page names the source above the pane —
   * the strip is then its views alone, from its leading edge.
   */
  name?: React.ReactNode
  /** The source's facts, beside its name: its kind, path, size, state. */
  facts?: React.ReactNode
  windowLabel?: string
  /**
   * Commands for the source, after the views' tabs at the strip's end, as
   * glyphs: a boxed button between the name and the tabs split the strip in
   * two and read as one more tab.
   */
  actions?: React.ReactNode
  className?: string
}

/**
 * What decides whether History's answer is stale: everything a chip or a
 * popover changes. The words in the search box are not here — they wait for
 * Enter, because this scans the file and a keystroke-driven re-run would
 * queue a pass over gigabytes per character.
 */
function rerunKeyOf(filter: LogFilterState, lens: string | undefined) {
  return JSON.stringify({
    levels: [...filter.levels].sort(),
    fields: fieldPredicates(fieldsOf(filter)),
    regex: filter.regex,
    ignoreCase: filter.ignoreCase,
    lens: lens || "",
  })
}

/**
 * One source, read several ways.
 *
 * A single pane: a strip naming the source and switching between the stream,
 * its history, what it adds up to and the page's own views, the filter under
 * it, the lens's row when the source has a lens, the histogram when there is
 * one, and the lines. It used to be three framed surfaces stacked with
 * gutters between them — a filter panel, a histogram box, a console pane —
 * which was three boxes for one question. The hairlines between the rows are
 * the only edges now, and the whole thing takes one frame (or none, when it
 * is a column of the logs page's workbench).
 */
export function LogWorkspace(props: WorkspaceProps) {
  const { source, sourceId, mode, filter, onFilterChange, onModeChange, short = false } = props
  const stack = source.kind === "stack"
  const narrow = useBelow("md")
  const { width, height, measure } = useLogSize()
  const phone = (narrow || short || (width > 0 && width < 32)) && Boolean(props.workbench)
  const oneLine = short && width >= 32
  const compact = phone || (narrow && stack)
  // A service log can be much shorter than the screen. Keep History's
  // matches in the pane and open the plot from its toolbar when the plot
  // and controls together would leave no room for the lines.
  const tightHistory =
    !props.workbench && mode === "search" && height > 0 && (width < 32 || height < 28)
  const narrowHistory = tightHistory && width < 32
  const paneId = useId()
  const forced = props.lens ?? ""
  const modes = props.modes ?? ["live", "search", "insights"]

  // The live filter trails what is being typed. Reconnecting the socket per
  // keystroke would restart the tail four times a word; waiting for a button
  // is the friction that made the old page's filter go unused. The pause is
  // short enough to read as instant and long enough to type through.
  const applied = useDebounced(filter, 400)
  const live = useLiveTail(sourceId, mode === "live" ? applied : null, props.boot, forced)

  // The lens the lines are drawn through: the one the reader forced, else the
  // one the server says it read them with, else what the source was detected
  // as. A stack whose containers disagree is read by its services.
  const served = mode === "live" ? live.meta?.lens : undefined
  const detected = props.detectedLens ?? source.lens
  const [searchedLens, setSearchedLens] = useState<string | undefined>()
  // What History's last answer was read through is that run's lens: once the
  // reader forces another, or goes back to Auto, it names nothing on screen
  // until History runs again, and Insights drew one source's figures in
  // another's vocabulary.
  const [searchedFor, setSearchedFor] = useState(forced)
  if (searchedFor !== forced) {
    setSearchedFor(forced)
    setSearchedLens(undefined)
  }
  const lensId =
    forced === "none"
      ? undefined
      : forced ||
        served ||
        searchedLens ||
        detected ||
        (source.kind === "stack" ? STACK_LENS : undefined)
  const lens = lensFor(lensId)
  const barLens = useMemo(
    () => unitJournalLens(lens, source.kind, sourceId),
    [lens, source.kind, sourceId],
  )

  const search = useHistorySearch(props, lens, setSearchedLens)
  const opening = useOpening()

  // Insights re-reads on its own when a chip, a field or the window changes;
  // Enter, Search and a zoom are the asks that carry the words in the box.
  const [insightAsk, setInsightAsk] = useState(0)
  const [insightFacets, setInsightFacets] = useState<LogSearchResult["facets"]>()

  const refreshToken = props.refreshToken ?? 0
  useEffect(() => {
    if (!refreshToken) return
    if (mode === "live") live.reconnect()
    else if (mode === "search") search.run()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the token is an explicit refresh, not a change to the question
  }, [refreshToken])

  // Arriving on a shared link that already says "history, this term" should
  // show the answer, not a form with the question typed into it. The workspace
  // is keyed on the source, so this fires once per source rather than on every
  // change to the filter.
  const started = useRef(false)
  const runSearch = search.run
  useEffect(() => {
    if (mode !== "search" || started.current) return
    started.current = true
    runSearch()
  }, [mode, runSearch])

  // A chip, a field or a switch changes the question History answered, and
  // the answer on screen must not disagree with the chips above it. Keyed on
  // what those change, and compared against the question last asked, so the
  // run a mode switch or Enter already made is not made twice.
  const rerunKey = rerunKeyOf(filter, forced)
  const rerun = search.rerunIfStale
  useEffect(() => {
    if (mode === "search") rerun()
  }, [mode, rerunKey, rerun])

  const lines = mode === "live" ? live.lines : (search.result?.lines ?? [])
  const counts = useMemo(
    () => levelTotals(mode, live.lines, search.result, insightFacets),
    [mode, live.lines, search.result, insightFacets],
  )

  const retention = usePoll(
    (signal) => get<LogRetention>("/logs/retention", { source: sourceId }, signal),
    0,
    [sourceId],
    { enabled: Boolean(source.path) || source.kind === "pm2" },
  )

  const { columns, fieldKeys } = useMemo(
    () => logFields(lens, source.kind, props.compact),
    [lens, source.kind, props.compact],
  )

  const switchMode = (next: LogMode, withFilter?: LogFilterState) => {
    if (next === mode) return
    onModeChange(next)
    if (next === "search") {
      // The arrival run above is for a link that opens on History; a switch
      // made here runs its own, and the two used to send the scan twice.
      started.current = true
      search.run({ filter: withFilter })
    }
  }

  // A window picked while the stream is on screen is a question about the
  // past: the pane goes to the reading that answers it, History where it is
  // offered, with that window.
  const windowTarget: LogMode = modes.includes("search") ? "search" : "insights"
  const leaveLive = () => {
    if (mode === "search" || mode === "insights") return false
    onModeChange(windowTarget)
    started.current = true
    return true
  }
  const pickWindow = (range: LogTimeRange) => {
    props.onRangeChange(range)
    const left = leaveLive()
    if (mode === "search" || (left && windowTarget === "search")) search.run({ range })
  }
  const pickSpan = (from: Date, to: Date) => {
    props.onCustomRange(from, to)
    const at = {
      range: "custom" as const,
      since: localInputValue(from),
      until: localInputValue(to),
    }
    const left = leaveLive()
    const target = left ? windowTarget : mode
    if (target === "search") search.run(at)
    else setInsightAsk((n) => n + 1)
  }
  const changeContext = (next: number) => {
    props.onContextChange(next)
    if (mode === "search") search.run({ context: next })
  }
  const changeArchives = (next: boolean) => {
    props.onArchivesChange(next)
    if (mode === "search") search.run({ archives: next })
  }
  const changeBoot = (next: boolean) => {
    props.onBootChange(next)
    if (mode === "search") search.run({ boot: next })
  }
  // The words and the exclusion wait for Enter in History and Insights, as a
  // scan per keystroke would; a chip that lets them go is one deliberate
  // press, so it asks again at once rather than leaving the old answer under
  // a row that no longer says it.
  const askAgain = (next: LogFilterState) => {
    if (mode === "search") search.run({ filter: next })
    else if (mode === "insights") setInsightAsk((n) => n + 1)
  }

  const view = props.views?.find((v) => v.id === mode)
  const filtered = !view || view.filtered
  // Views with no name before them end the filter's line, where it has the room.
  const joined =
    props.name !== null && !isNamed(props) && !phone && !oneLine && width >= 56 && Boolean(filtered)
  const reading = mode === "live" || mode === "search" || mode === "insights"
  const windowed = mode === "search" || mode === "insights"
  const offersWindow = modes.some((m) => m !== "live")
  const hasArchives = (source.archives ?? 0) > 0
  const journal = source.kind === "journal"
  const relensed = Boolean(props.onLensChange) && forced !== (props.pageLens ?? "")
  const lensName =
    forced === "none" ? "plain text" : forced ? (lensFor(forced)?.label ?? forced) : "Auto"
  // What Options holds, said where the narrowings are: a setting behind a
  // popover that changes the lines on screen is a reason the reader cannot see.
  const optionChips = [
    filter.exclude && (
      <FilterChip
        key="exclude"
        selected
        aria-label="Stop hiding lines"
        title={`Hiding lines containing "${filter.exclude}" — press to show them`}
        onClick={() => {
          const next = { ...filter, exclude: "" }
          onFilterChange(next)
          askAgain(next)
        }}
      >
        <EyeOff aria-hidden className="size-3 text-muted-foreground" />
        <span className="max-w-40 truncate font-id">{filter.exclude}</span>
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    mode === "search" && props.context > 0 && (
      <FilterChip
        key="context"
        selected
        aria-label="Stop showing lines around each match"
        onClick={() => changeContext(0)}
      >
        ±{props.context} lines
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    windowed && hasArchives && props.archives && (
      <FilterChip
        key="archives"
        selected
        aria-label="Leave the rotated files out"
        onClick={() => changeArchives(false)}
      >
        with rotated files
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    journal && props.boot && (
      <FilterChip
        key="boot"
        selected
        aria-label="Read every boot"
        onClick={() => changeBoot(false)}
      >
        this boot
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
    relensed && (
      <FilterChip
        key="lens"
        selected
        aria-label={`Stop reading the log as ${lensName}`}
        onClick={() => props.onLensChange?.(props.pageLens ?? "")}
      >
        <span className="text-muted-foreground">read as</span>
        {lensName}
        <Cross aria-hidden className="size-3 text-muted-foreground" />
      </FilterChip>
    ),
  ].filter(Boolean)
  // Everything the row narrows by goes at once, Options' settings with it, and
  // the reading on screen is asked again with all of them gone.
  const clearAll = () => {
    const next = { ...EMPTY_FILTER }
    onFilterChange(next)
    if (props.context > 0) props.onContextChange(0)
    if (props.archives) props.onArchivesChange(false)
    if (props.boot) props.onBootChange(false)
    if (relensed) props.onLensChange?.(props.pageLens ?? "")
    if (mode === "search") search.run({ filter: next, context: 0, archives: false, boot: false })
    else if (mode === "insights") setInsightAsk((n) => n + 1)
  }
  const requirement = requirementOf(lens, filter)

  const timeWindow =
    reading && offersWindow ? (
      <TimeWindow
        className={
          phone
            ? "h-10 max-w-[60%] shrink @max-3xs/logs:min-h-11 @max-3xs/logs:max-w-none @max-3xs/logs:shrink-0 pointer-coarse:min-h-[44px]"
            : undefined
        }
        presets={WINDOW_PRESETS}
        anchor={props.windowLabel}
        value={props.range}
        since={props.since}
        until={props.until}
        live={mode === "live"}
        onLive={modes.includes("live") ? () => switchMode("live") : undefined}
        onPreset={(id) => pickWindow(id as LogTimeRange)}
        onCustom={pickSpan}
      />
    ) : undefined
  const lensBar = (
    <LensBar
      inSheet={phone}
      lens={barLens}
      lensId={lensId}
      filter={filter}
      onFilterChange={onFilterChange}
      lines={mode === "live" ? live.lines : undefined}
      facets={
        mode === "search" ? search.result?.facets : mode === "insights" ? insightFacets : undefined
      }
      readings={props.readings}
      answered={props.answered}
      levelCounts={counts}
      applied={optionChips.length > 0 ? optionChips : undefined}
      arriving={opening || search.loading}
      onClear={
        isFilterActive(filter) || filter.regex || !filter.ignoreCase || optionChips.length > 0
          ? clearAll
          : undefined
      }
    />
  )

  const viewStrip = (
    <LogModes
      key="views"
      props={props}
      modes={modes}
      onChange={switchMode}
      phone={phone}
      oneLine={oneLine}
      joined={joined}
      timeWindow={timeWindow}
    />
  )
  const filterBar = filtered && (
    <FilterBar
      key="filter"
      mode={mode}
      short={oneLine}
      joined={joined}
      filter={filter}
      onFilterChange={onFilterChange}
      onSubmit={(next) => {
        props.onSubmitQuestion?.()
        if (mode === "search") search.run({ filter: next })
        else if (mode === "insights") setInsightAsk((n) => n + 1)
        else if (mode === "live") switchMode("search", next)
      }}
      searching={mode === "search" && search.loading}
      source={source}
      units={props.units}
      unit={props.unit}
      onUnitChange={props.onUnitChange}
      window={phone ? undefined : timeWindow}
      phoneFilters={phone ? lensBar : undefined}
      context={props.context}
      onContextChange={changeContext}
      archives={props.archives}
      onArchivesChange={changeArchives}
      boot={props.boot}
      onBootChange={changeBoot}
      paneId={paneId}
      fieldKeys={fieldKeys}
      lens={forced}
      pageLens={props.pageLens}
      detectedLens={detected}
      onLensChange={props.onLensChange}
    />
  )

  const chart = mode === "search" && (
    <HistoryChart
      search={search}
      lens={lensId}
      compact={compact || tightHistory}
      short={short || tightHistory}
      onZoom={pickSpan}
    />
  )
  const renderDetail = (line: LogLine, head: LogLine | undefined) => (
    <LineDetail
      line={line}
      head={head}
      lens={lensId}
      forcedLens={forced || undefined}
      sourceId={sourceId}
      fields={fieldsOf(filter)}
      onFieldsChange={(fields) => onFilterChange({ ...filter, fields })}
      lineVerbs={props.lineVerbs}
    />
  )

  return (
    <Pane
      flush={props.flush}
      className={cn(
        "@container/logs min-h-0 flex-1 max-sm:overflow-y-auto",
        (stack || tightHistory) && "overflow-y-auto",
        props.className,
      )}
      onKeyDown={(event) => returnToView(event, props.historyBack)}
      onPointerDownCapture={() => claimPane(paneId)}
      onFocusCapture={() => claimPane(paneId)}
    >
      {measure}
      <div className={oneLine ? ONE_LINE : joined ? "flex shrink-0 items-center" : "contents"}>
        {joined ? [filterBar, viewStrip] : [viewStrip, filterBar]}
      </div>

      {filtered && !phone && lensBar}

      {view ? (
        <div
          key={refreshToken}
          data-log-view={view.id}
          className="flex min-h-0 flex-1 flex-col overflow-auto @max-3xs/logs:min-h-full"
        >
          {view.render()}
        </div>
      ) : mode === "insights" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto @max-3xs/logs:min-h-full">
          <Insights
            tiles={props.insightTiles}
            sourceId={sourceId}
            lens={lens}
            lensId={lensId}
            forcedLens={forced}
            filter={filter}
            onFilterChange={onFilterChange}
            onShowLines={(next) => {
              onFilterChange(next)
              switchMode("search", next)
            }}
            range={props.range}
            since={props.since}
            until={props.until}
            archives={props.archives}
            boot={props.boot}
            ask={insightAsk + refreshToken}
            onZoom={(from, to) => {
              props.onCustomRange(from, to)
              setInsightAsk((n) => n + 1)
            }}
            onOverview={(result) => setInsightFacets(result?.facets)}
          />
        </div>
      ) : (
        <>
          {!short && !tightHistory && chart}

          <LogConsole
            className={tightHistory ? "min-h-40" : undefined}
            phone={phone || narrowHistory}
            short={short}
            // The place is the question's as asked, not as the live tail
            // trails it: keyed on the debounced filter, a run's question
            // opened on an empty filter for 400ms, and a record opened in
            // that window was filed where Back and Forward never look.
            stateKey={`${sourceId}.${mode}.${JSON.stringify({ filter, range: props.range, since: props.since, until: props.until, boot: props.boot, lens: forced })}`}
            lines={lines}
            filter={applied}
            leading={
              mode === "live" ? (
                <LiveState live={live} />
              ) : (
                <>
                  {tightHistory && chart}
                  <SearchSummary result={search.result} loading={search.loading} />
                  {short && !tightHistory && chart}
                </>
              )
            }
            showLineNumbers={mode === "search"}
            stack={stack}
            wrapByDefault={compact || narrowHistory}
            showSource={namesSource(source.kind, sourceId)}
            showFile={mode === "search" && (search.result?.files.length ?? 0) > 1}
            paused={mode === "live" ? live.paused : undefined}
            onPausedChange={mode === "live" && live.canPause ? live.setPaused : undefined}
            held={live.held}
            onClear={mode === "live" ? live.clear : undefined}
            lens={lensId}
            columns={columns}
            collapseRepeats={mode === "live"}
            dividers={oneService(source.kind, sourceId)}
            renderDetail={renderDetail}
            footer={
              <>
                <LevelSummary counts={counts} />
                {mode === "search" && search.result && <SearchNotes result={search.result} />}
                {retention.data && (
                  <span className="ml-auto flex max-w-full min-w-0">
                    <RetentionNote retention={retention.data} />
                  </span>
                )}
              </>
            }
            empty={
              <ConsoleEmpty
                live={mode === "live" ? live : undefined}
                search={search}
                source={source}
                archives={props.archives}
                filter={applied}
                requirement={requirement}
                onSearchHistory={() => switchMode("search")}
                onClearFilter={() => onFilterChange(EMPTY_FILTER)}
                onIncludeArchives={() => props.onArchivesChange(true)}
              />
            }
          />
        </>
      )}
    </Pane>
  )
}

function logFields(lens: LogLens | undefined, kind: LogSource["kind"], compact?: boolean) {
  // Without a lens a word like `error:` in the search field is prose.
  if (!lens) return { columns: undefined, fieldKeys: undefined }
  // Don't repeat a service or unit that already has a lane of its own.
  const lane =
    kind === "stack"
      ? ["service"]
      : kind === "journal" || kind === "journal-id"
        ? ["unit", "program"]
        : []
  const searchable = Object.keys(LOG_FIELDS).filter((key) => LOG_FIELDS[key].filterable !== false)
  return {
    columns: compact ? undefined : lens.columns?.filter((key) => !lane.includes(key)),
    fieldKeys: new Set([...searchable, ...lens.facets].filter((key) => key !== "level")),
  }
}

/** The mode, the search and the window share this line on a rotated phone. */
const ONE_LINE = "flex min-h-11.5 shrink-0 items-center gap-2 px-3"

/**
 * Whether the head has anything to say before the views: the page's picker,
 * or what the server told of the source. The workbench names it above the
 * pane (`null`), and a source nobody described has nothing to name.
 */
function isNamed({ name, source }: Pick<WorkspaceProps, "name" | "source">) {
  if (name === null) return false
  return Boolean(name || source.label || source.path || source.detail)
}

/** How long a source's first lines take to be replayed, with room to spare. */
const OPENING_MS = 1500

/**
 * Whether the pane was opened a moment ago. The stream replays the last lines
 * as it opens and the level chips come with them, so their row is held until
 * then; past it, a row with nothing in it would only be a hole.
 */
function useOpening() {
  const [opening, setOpening] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setOpening(false), OPENING_MS)
    return () => clearTimeout(timer)
  }, [])
  return opening
}

function returnToView(event: React.KeyboardEvent, back: WorkspaceProps["historyBack"]) {
  const target = event.target as HTMLElement
  if (
    !back ||
    event.key !== "Escape" ||
    event.defaultPrevented ||
    !event.currentTarget.contains(target) ||
    target.closest(
      "input, textarea, select, [contenteditable], [role=menu], [role=dialog], [aria-expanded=true]",
    )
  )
    return
  event.preventDefault()
  back.onClick()
}

function focusHistoryBack(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true })
}

function LogModes({
  props,
  modes,
  onChange,
  phone,
  oneLine,
  joined,
  timeWindow,
}: {
  props: WorkspaceProps
  modes: NonNullable<WorkspaceProps["modes"]>
  onChange: (mode: LogMode) => void
  phone: boolean
  oneLine: boolean
  /** The strip ends the filter's line rather than taking one of its own. */
  joined: boolean
  timeWindow?: React.ReactNode
}) {
  const { source, mode } = props
  const named = isNamed(props)
  const back = props.historyBack && (
    <IconAction
      ref={focusHistoryBack}
      label={`Back to ${props.historyBack.label}`}
      onClick={props.historyBack.onClick}
      className="shrink-0 pointer-coarse:size-[44px]"
    >
      <ArrowLeft />
    </IconAction>
  )
  const views = [
    ...modes.map((id) => ({
      key: id,
      label: props.workbench && id === "live" ? "Stream" : MODE_LABEL[id],
    })),
    ...(props.views ?? []).map((v) => ({
      key: v.id,
      label: (
        <>
          {v.label}
          {v.count !== undefined && v.count > 0 && (
            <ChipCount
              className={cn(
                v.countTone === "danger" && "text-destructive opacity-100",
                v.countTone === "warning" && "text-warning opacity-100",
              )}
            >
              {grouped(v.count)}
            </ChipCount>
          )}
        </>
      ),
    })),
  ]
  if (phone) {
    // Some sources add Events, Requests, Queries or Runs. A picker keeps
    // the current reading and its window in reach even on the longest list.
    return (
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-2",
          oneLine
            ? "max-w-[48%]"
            : "scroll-affordance px-[var(--tool-inset,0.75rem)] pt-1 @max-3xs/logs:compact-toolbar @max-3xs/logs:overflow-x-auto",
        )}
      >
        {back}
        {props.leading}
        <Select
          phoneTitle="Log mode"
          value={mode}
          onValueChange={onChange}
          size="sm"
          aria-label="Log mode"
          // A capsule as the window's picker beside it: it chooses a view and fills in no field.
          className="h-10 shrink rounded-full border-transparent bg-fill shadow-rim hover:border-transparent hover:bg-fill-hover @max-3xs/logs:min-h-11 @max-3xs/logs:shrink-0 pointer-coarse:min-h-[44px] pointer-coarse:text-body"
        >
          {views.map(({ key, label }) => (
            <SelectItem key={key} value={key}>
              {label}
            </SelectItem>
          ))}
        </Select>
        {timeWindow}
      </div>
    )
  }
  return (
    <div
      className={cn(
        "scroll-affordance flex min-h-10 shrink-0 flex-wrap items-stretch @max-3xs/logs:compact-toolbar @max-3xs/logs:flex-nowrap @max-3xs/logs:overflow-x-auto @max-3xs/logs:[&_button]:min-h-11",
        joined ? "flex-nowrap pr-1" : named ? paneHeadInset(Boolean(props.name)) : "pr-1 pl-2.5",
      )}
    >
      {back}
      {named ? (
        <div
          className={cn(
            "@container flex flex-1 items-center gap-2 py-1.5 @max-3xs/logs:flex-none",
            source.kind === "stack" ? "min-w-0" : "min-w-[min(10rem,100%)]",
          )}
        >
          {props.leading}
          {props.name ?? <span className="truncate text-body font-medium">{source.label}</span>}
          {props.facts}
        </div>
      ) : (
        props.leading && <div className="flex shrink-0 items-center pr-1">{props.leading}</div>
      )}
      {/* Keep Export with the scrollable strip when the source takes a line.
          In a narrow pane the strip has the next line to itself and starts on
          the pane's edge, as the search under it does. */}
      <div
        className={cn(
          "flex max-w-full min-w-0 items-stretch",
          named
            ? ["ml-auto @max-lg/logs:w-full @max-3xs/logs:w-auto", stripInset(Boolean(props.name))]
            : "flex-1",
        )}
      >
        <ViewTabs
          mode="navigation"
          size="md"
          label="Log mode"
          className="flex min-w-0 flex-auto items-stretch overflow-x-auto"
          value={mode}
          onValueChange={onChange}
          views={views}
        />
        {props.actions && (
          // The last glyph ends on the search field's right edge. Its box is
          // wider than the glyph, so the box ends nearer to the pane's side:
          // 13px under a finger, 9px under a mouse. Where the inset is less
          // than that, the glyph moves out inside its box, which stays whole
          // on the screen.
          <div className="mr-[calc(var(--tool-inset,0.8125rem)-0.8125rem)] flex shrink-0 items-center gap-1 pl-1 pointer-coarse:mr-[max(-0.125rem,var(--tool-inset,0.75rem)-1.0625rem)] pointer-coarse:[&>[data-size=icon-sm]:last-child>svg]:translate-x-[max(0px,0.9375rem-var(--tool-inset,0.75rem))]">
            {props.actions}
          </div>
        )}
      </div>
    </div>
  )
}

// The time plot used to consume the entire results area on short phones.
// Give a zoom the same action as picking that span in the time control.
function HistoryChart({
  search,
  compact,
  short,
  lens,
  onZoom,
}: {
  search: ReturnType<typeof useHistorySearch>
  compact: boolean
  short: boolean
  lens?: string
  onZoom: (from: Date, to: Date) => void
}) {
  const result = search.result
  if (!result?.histogram.length) return null
  const chart = (
    <Histogram
      key={search.runId}
      // A closed disclosure can leave a child animation pending indefinitely.
      // On compact screens the container already owns the transition.
      className={compact ? undefined : "animate-rise"}
      buckets={result.histogram}
      bucketSeconds={result.bucketSeconds ?? 60}
      by={result.histogramBy}
      lens={lens}
      onZoom={onZoom}
    />
  )
  if (!compact) return chart
  if (short) {
    return (
      <Popover phoneTitle="Timeline">
        <PopoverTrigger asChild>
          <Button size="sm" variant="ghost" className="h-11">
            Timeline
          </Button>
        </PopoverTrigger>
        <PopoverContent aria-label="Timeline" className="w-[min(32rem,90vw)] p-0">
          {chart}
        </PopoverContent>
      </Popover>
    )
  }
  return (
    <Disclosure quiet summary="Timeline" className="shrink-0 px-[var(--tool-inset,0.75rem)]">
      {chart}
    </Disclosure>
  )
}

/**
 * The server setting a quick view's lines depend on, when that view is the
 * question and nothing came back: Postgres writes no slow statements until
 * `log_min_duration_statement` says how slow is slow, and "no matches" alone
 * reads as "no slow statements".
 */
function requirementOf(lens: LogLens | undefined, filter: LogFilterState) {
  const fields = fieldsOf(filter)
  return lens?.views.find(
    (view) =>
      view.requires && Object.keys(fields).length > 0 && fieldsEqual(fields, view.fields ?? {}),
  )?.requires
}

/**
 * The live tail.
 *
 * Pausing holds what arrives rather than dropping it, which is the difference
 * between reading a busy log and choosing between reading and keeping. The
 * held lines are counted and appended on resume.
 */
function useLiveTail(sourceId: string, filter: LogFilterState | null, boot: boolean, lens: string) {
  const [{ lines, held, paused }, dispatch] = useReducer(tailBuffer, {
    lines: [],
    held: [],
    paused: false,
  })
  const [meta, setMeta] = useState<LogStreamMeta | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Opening the transport precedes the source accepting the tail. A failure
  // to follow a container, for instance, is an error frame on an open socket.
  const [ready, setReady] = useState(false)
  // The stream said it was over — a container that stopped, a file that went.
  // Reconnecting would replay its last lines once a second for ever.
  const [ended, setEnded] = useState(false)
  const onScreen = useRef<LogLine[]>([])
  const resume = useRef<Resume | null>(null)

  useEffect(() => {
    onScreen.current = held.length ? [...lines, ...held] : lines
  }, [lines, held])

  const query = useMemo(
    () =>
      filter
        ? {
            source: sourceId,
            lines: TAIL_LINES,
            boot: boot ? "true" : undefined,
            lens: lens || undefined,
            ...filterQuery(filter),
          }
        : { source: "" },
    [sourceId, filter, boot, lens],
  )
  const queryKey = JSON.stringify(query)

  // A new filter is a new question: the socket restarts with a window that
  // matches it, so mixing the answers would put lines the filter rejects above
  // the ones it keeps. Reset during render rather than in an effect — the two
  // differ by one frame, and that frame is the old log's tail drawn under the
  // new question.
  const [lastQuery, setLastQuery] = useState(queryKey)
  if (lastQuery !== queryKey) {
    setLastQuery(queryKey)
    dispatch({ type: "clear" })
    setMeta(null)
    setError(null)
    setReady(false)
    setEnded(false)
  }

  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.error) {
      setReady(false)
      setError(envelope.error)
      return
    }
    if (envelope.type === "eof") {
      dispatch({ type: "pause", paused: false })
      setReady(false)
      setEnded(true)
      return
    }
    if (envelope.type !== "meta" && envelope.type !== "logs") return
    setReady(true)
    setError(null)
    if (envelope.type === "meta") {
      setMeta(envelope.data as LogStreamMeta)
      // The same question on a new connection: keep what is on screen and
      // take only what is newer from the replay that follows.
      resume.current = resumeFrom(onScreen.current, TAIL_LINES)
      return
    }
    let batch = envelope.data as LogLine[]
    if (resume.current) {
      const next = unseen(batch, resume.current)
      batch = next.lines
      if (next.caughtUp) resume.current = null
      if (batch.length === 0) return
    }
    dispatch({ type: "append", lines: batch })
  }, [])

  const socket = useSocket("/logs/stream", {
    onMessage,
    onClose: ({ byUs }) => {
      if (!byUs) setReady(false)
    },
    query,
    enabled: Boolean(filter && sourceId) && !ended,
  })
  const state = socket.state === "open" && !ready ? "connecting" : socket.state

  const reconnect = useCallback(() => {
    setError(null)
    setEnded(false)
  }, [])

  return {
    lines,
    meta,
    error,
    state,
    ended,
    reconnect,
    paused,
    // A dropped connection retries automatically. The reader can still
    // release lines held before the drop, but cannot pause a dead source.
    canPause: !ended && (state === "open" || paused),
    setPaused: (next: boolean) => dispatch({ type: "pause", paused: next }),
    held: held.length,
    clear: () => dispatch({ type: "clear" }),
  }
}

/**
 * The history search.
 *
 * It runs on Enter rather than as you type, and that is deliberate: this scans
 * the file — and its rotated archives when asked — so a keystroke-triggered
 * version would queue a full pass over gigabytes per character. The live mode
 * next to it is the one that answers instantly. What a chip changes re-runs
 * it (`rerunIfStale`), because a chip is one deliberate press.
 */
function useHistorySearch(
  props: WorkspaceProps,
  lens: LogLens | undefined,
  onLens: (lens: string | undefined) => void,
) {
  const [result, setResult] = useState<LogSearchResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Which run the result on screen came from, so the histogram can rise once
  // per answer rather than once per mount.
  const [runId, setRunId] = useState(0)
  const abort = useRef<AbortController | null>(null)
  // Which answer is still wanted. A sequence number rather than the abort
  // signal, because "this request was superseded" and "this request was
  // cancelled" are different questions and only the first should decide
  // whether to render — reading it off the signal left the pane stuck on
  // "Searching…" forever the first time anything cancelled a live request.
  const seq = useRef(0)
  // The question the last run asked, or null before the first.
  const asked = useRef<string | null>(null)
  // The runner is called from event handlers that already know what changed,
  // so the current values are read from a ref rather than from a closure that
  // was built before the change landed.
  const latest = useRef({ props, lens })
  useEffect(() => {
    latest.current = { props, lens }
  })

  const run = useCallback(
    async (
      overrides: Partial<{
        range: LogTimeRange
        since: string
        until: string
        context: number
        archives: boolean
        boot: boolean
        filter: LogFilterState
      }> = {},
    ) => {
      const { props: p, lens: l } = latest.current
      const filter = overrides.filter ?? p.filter
      const forced = p.lens ?? ""
      const range = overrides.range ?? p.range
      const id = ++seq.current
      asked.current = rerunKeyOf(filter, forced)
      abort.current?.abort()
      const controller = new AbortController()
      abort.current = controller
      setLoading(true)
      setError(null)
      try {
        const window = resolveRange(range, overrides.since ?? p.since, overrides.until ?? p.until)
        if (window.error) throw new Error(window.error)
        if (window.since && window.until && Date.parse(window.since) >= Date.parse(window.until)) {
          throw new Error("The start of the log window must be before its end.")
        }
        // The level facet counts the chips; the lens's facets rank the
        // Fields popover's values over every match, not only those on screen.
        const facets = [...new Set(["level", ...(l?.facets ?? [])])].slice(0, FACET_LIMIT)
        const res = await get<LogSearchResult>(
          "/logs/search",
          {
            source: p.sourceId,
            ...filterQuery(filter),
            ...window,
            lens: forced || undefined,
            facets: facets.join(","),
            before: (overrides.context ?? p.context) || undefined,
            after: (overrides.context ?? p.context) || undefined,
            archives: (overrides.archives ?? p.archives) ? "true" : undefined,
            boot: (overrides.boot ?? p.boot) ? "true" : undefined,
            limit: 3000,
          },
          controller.signal,
        )
        if (id !== seq.current) return
        setResult(res)
        setRunId(id)
        onLens(res.lens || undefined)
      } catch (err) {
        if (id !== seq.current) return
        setError(errorMessage(err))
        setResult(null)
      } finally {
        if (id === seq.current) setLoading(false)
      }
    },
    [onLens],
  )

  const rerunIfStale = useCallback(() => {
    const { props: p } = latest.current
    if (asked.current !== null && asked.current !== rerunKeyOf(p.filter, p.lens)) void run()
  }, [run])

  return { result, loading, error, run, rerunIfStale, runId }
}

/**
 * The stream's state where the reader is looking — the strip over the lines —
 * with the last minute's pace beside it once the socket is open, so a tail
 * that is quiet and a tail that is dead no longer look the same.
 */
function LiveState({ live }: { live: ReturnType<typeof useLiveTail> }) {
  if (live.ended) {
    return (
      <span className="flex shrink-0 items-center gap-2 pl-1">
        <Status state="stopped" label="Stopped" announce="Log stream" className="text-hint" />
        <Button
          size="xs"
          variant="ghost"
          className="h-6 px-1.5 pointer-coarse:h-11"
          onClick={live.reconnect}
        >
          <RefreshClockwise className="size-3" />
          Reconnect
        </Button>
      </span>
    )
  }
  const following = live.state === "open" && !live.paused
  const [state, label] = live.error
    ? ["failed", "Stream error"]
    : live.state === "connecting"
      ? ["restarting", "Connecting"]
      : live.state !== "open"
        ? ["restarting", "Reconnecting"]
        : live.paused
          ? ["paused", "Paused"]
          : ["running", "Live"]
  return (
    <span className="flex shrink-0 items-center gap-3 pl-1">
      <Status
        state={state}
        label={label}
        announce="Log stream"
        live={following}
        className="text-hint font-medium"
      />
      {following && <LivePulse lines={live.lines} />}
      {live.meta?.prefill && !live.meta.prefill.complete && (
        <Tag title={live.meta.note}>partial history</Tag>
      )}
    </span>
  )
}

function SearchSummary({ result, loading }: { result: LogSearchResult | null; loading: boolean }) {
  if (loading) {
    return <span className="shrink-0 pl-1 text-hint text-muted-foreground">Searching…</span>
  }
  if (!result) return <span className="shrink-0 pl-1 text-hint text-muted-foreground">History</span>
  return (
    <span className="numeric shrink-0 pl-1 text-hint whitespace-nowrap text-muted-foreground">
      <span className="font-medium text-foreground">{grouped(result.matched)}</span>{" "}
      {result.matched === 1 ? "match" : "matches"} in {plural(result.scanned, "line")} ·{" "}
      {result.tookMillis}ms
    </span>
  )
}

/**
 * How many of what is on screen needs attention. Two figures, each a reading
 * in its own colour, and nothing when there is nothing to say.
 */
function LevelSummary({ counts }: { counts: Record<string, number> }) {
  const errors = (counts.critical ?? 0) + (counts.error ?? 0)
  const warnings = counts.warn ?? 0
  if (errors === 0 && warnings === 0) return null
  return (
    <span className="flex items-center gap-x-2">
      {errors > 0 && (
        <span className="numeric font-medium text-destructive">{plural(errors, "error")}</span>
      )}
      {warnings > 0 && (
        <span className="numeric font-medium text-warning">{plural(warnings, "warning")}</span>
      )}
    </span>
  )
}

/**
 * What was actually read. A search that spans a rotated set and finds
 * everything in yesterday's file is saying something a merged total hides, and
 * a truncated answer that does not admit it is worse than no answer.
 */
function SearchNotes({ result }: { result: LogSearchResult }) {
  const notes: string[] = []
  if (result.truncated) {
    notes.push(
      `Showing the most recent ${grouped(result.lines.length)} of ${grouped(result.matched)} matches — narrow the window to see the rest.`,
    )
  }
  if (!result.complete) {
    notes.push("The scan hit its time limit before reaching the end.")
  }
  const files = result.files.filter((f) => f.matched > 0 || f.error)
  if (notes.length === 0 && files.length <= 1) return null

  return (
    <>
      {notes.map((note) => (
        <span key={note}>{note}</span>
      ))}
      {files.length > 1 &&
        files.map((file) => (
          <span key={file.path} className="numeric" title={file.path}>
            {file.name}
            {file.archive && " (archive)"}: {file.error ?? `${grouped(file.matched)} matched`}
          </span>
        ))}
    </>
  )
}

/** What the console says when it holds no lines, from the tail or from a search. */
function ConsoleEmpty({
  live,
  search,
  source,
  archives,
  filter,
  requirement,
  onSearchHistory,
  onClearFilter,
  onIncludeArchives,
}: {
  /** The tail being read, or nothing while the pane shows History. */
  live?: ReturnType<typeof useLiveTail>
  search: ReturnType<typeof useHistorySearch>
  source: LogSource
  archives: boolean
  filter: LogFilterState
  requirement?: string
  onSearchHistory: () => void
  onClearFilter: () => void
  onIncludeArchives: () => void
}) {
  if (live) {
    return (
      <LiveEmpty
        state={live.state}
        ended={live.ended}
        error={live.error}
        held={live.held}
        onResume={() => live.setPaused(false)}
        filter={filter}
        requirement={requirement}
        onSearchHistory={onSearchHistory}
        onClearFilter={onClearFilter}
      />
    )
  }
  return (
    <SearchEmpty
      result={search.result}
      loading={search.loading}
      error={search.error}
      source={source}
      archives={archives}
      requirement={requirement}
      onIncludeArchives={() => {
        onIncludeArchives()
        search.run({ archives: true })
      }}
      onRun={() => search.run()}
    />
  )
}

function LiveEmpty({
  state,
  ended,
  error,
  held,
  onResume,
  filter,
  requirement,
  onSearchHistory,
  onClearFilter,
}: {
  state: string
  ended: boolean
  error: string | null
  /** Lines that arrived while paused, which an empty pane is not the absence of. */
  held: number
  onResume: () => void
  filter: LogFilterState
  requirement?: string
  onSearchHistory: () => void
  onClearFilter: () => void
}) {
  if (error) {
    return <ErrorState error={new Error(error)} className="max-w-lg" />
  }
  if (ended) {
    return (
      <EmptyState
        icon={ChartActivity}
        title="The stream ended"
        action={
          <Button size="sm" onClick={onSearchHistory}>
            <ClockRewind className="size-3.5" />
            Search history
          </Button>
        }
      />
    )
  }
  // Paused, a new question's lines are held like any others: the pane is
  // empty because of the pause, not because nothing matches.
  if (held > 0) {
    return (
      <EmptyState
        icon={Pause}
        title={`${plural(held, "line")} arrived while paused`}
        description="The stream holds what arrives while you read. Resume to see them."
        action={
          <Button size="sm" onClick={onResume}>
            <Play className="size-3.5" />
            Resume
          </Button>
        }
      />
    )
  }
  if (state !== "open") {
    return (
      <EmptyState
        icon={ChartActivity}
        title={state === "connecting" ? "Connecting…" : "Not connected"}
        description={state === "connecting" ? undefined : "Reconnecting automatically."}
      />
    )
  }
  if (isFilterActive(filter)) {
    return (
      <EmptyState
        icon={MagnifyingGlassMinus}
        title="Nothing in the recent window matches"
        description={
          requirement
            ? `These lines are written only when ${requirement} is set on the server — check it before reading the silence as an answer. History goes further back than a live tail can.`
            : "Search history for older matches or clear the filter."
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" onClick={onSearchHistory}>
              <ClockRewind className="size-3.5" />
              Search this log&apos;s history
            </Button>
            <Button size="sm" variant="outline" onClick={onClearFilter}>
              Clear the filter
            </Button>
          </div>
        }
      />
    )
  }
  return (
    <EmptyState
      icon={ChartActivity}
      title="Nothing new yet"
      description="This log is quiet. New lines appear here the moment they are written."
    />
  )
}

function SearchEmpty({
  result,
  loading,
  error,
  source,
  archives,
  requirement,
  onIncludeArchives,
  onRun,
}: {
  result: LogSearchResult | null
  loading: boolean
  error: string | null
  source: LogSource
  archives: boolean
  requirement?: string
  onIncludeArchives: () => void
  onRun: () => void
}) {
  if (loading) {
    return (
      <EmptyState
        icon={MagnifyingGlass}
        title="Searching…"
        description="Reading the file server-side."
      />
    )
  }
  if (error) {
    return <ErrorState retryable error={new Error(error)} onRetry={onRun} className="max-w-lg" />
  }
  if (!result) {
    return (
      <EmptyState
        icon={ClockRewind}
        title="Search the whole log, not just the tail"
        description="Type a term and press Enter. The scan happens on the server, so this works on a file far too large to send to a browser — and it reads the rotated archives too, which is where last night's answer usually is."
        action={
          <Button size="sm" onClick={onRun}>
            <MagnifyingGlass className="size-3.5" />
            Search
          </Button>
        }
      />
    )
  }
  const hasArchives = (source.archives ?? 0) > 0
  return (
    <EmptyState
      icon={MagnifyingGlassMinus}
      title="No matches in that window"
      description={
        requirement
          ? `Scanned ${plural(result.scanned, "line")}. These lines are written only when ${requirement} is set on the server.`
          : `Scanned ${plural(result.scanned, "line")} in ${result.tookMillis}ms. Widen the window, relax the level filter, or look further back.`
      }
      action={
        hasArchives && !archives ? (
          <Button size="sm" variant="outline" onClick={onIncludeArchives}>
            Include the {source.archives} rotated {source.archives === 1 ? "archive" : "archives"}
          </Button>
        ) : undefined
      }
    />
  )
}
