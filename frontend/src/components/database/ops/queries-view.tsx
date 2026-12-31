"use client"

import { useMemo, useState } from "react"
import { Fact, FactLine } from "@/components/fact-line"
import {
  ClockRewind,
  CodeBracket,
  Copy,
  Filter,
  MoreHorizontal,
  Play,
  Warning,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { errorMessage, get, put } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { clock, timestamp } from "@/lib/format"
import { useLogView } from "@/lib/log/view"
import { latency, latencyTone } from "@/lib/requests"
import { notify } from "@/lib/toast"
import { useSessionState } from "@/lib/view-state"
import type {
  DbConnection,
  DbDriverInfo,
  DbHistoryEntry,
  DbQueryEntry,
  DbQueryLog,
} from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import type { ServiceLogsContext, ServiceLogsView } from "@/components/logs/service-logs"
import { laneStyle } from "@/components/logs/log-text"
import { Address } from "@/components/deploy/request-marks"
import { PaneFooter, Well } from "@/components/panel"
import { rowChosen } from "@/components/row-list"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ChipStrip, FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { VerbMenu, type Verb } from "@/components/verbs"
import { engineFor, type Engine } from "@/components/database/engine"
import { EngineGlyph, EngineMark } from "@/components/database/kit"
import { StatementsPanel } from "@/components/database/ops/statements-panel"
import type { DbSettingChange } from "@/components/database/ops/settings-parameters-model"
import {
  QUERY_RANGES,
  around,
  countWords,
  entryKeys,
  historyEntries,
  oneLine,
  queryNoun,
  rangeSince,
  refreshEvery,
  sortEntries,
  sourceWords,
  type QueryNoun,
  type QueryOrder,
  type QueryRange,
} from "@/components/database/ops/queries"
import {
  InspectionHeader,
  LogInspection,
  type InspectionControls,
  type InspectionList,
} from "@/components/logs/inspection"
import {
  handOver,
  hasRoom,
  MAX_TABS,
  NO_TABS,
  type TabsState,
} from "@/components/database/query/tabs"

/** How many rows one read asks for; the server's cap is 500. */
const LIMIT = 200

type Reading = QueryOrder | "top"

/**
 * The Queries view — Commands on Redis — of a saved connection's server log,
 * wherever that log is read: the database's page and `/logs`.
 */
export function databaseQueriesView(conn: DbConnection, onQuery?: () => void): ServiceLogsView {
  return {
    id: "queries",
    // Named before any catalogue is read: the view's word is the registry's own.
    label: queryNoun(engineFor(conn)).view,
    render: (ctx) => <DatabaseQueries conn={conn} ctx={ctx} onQuery={onQuery} />,
  }
}

/**
 * A database's queries, the way the deployment page reads its requests.
 *
 * Each statement the server itself recorded as slow — Postgres and MongoDB in
 * their server log, MySQL in its slow-log table, Redis in SLOWLOG, ClickHouse
 * in system.query_log — as one row with when, how long, what, who and from
 * where, newest first or slowest first. A row opens an inspector with the whole
 * statement and everything recorded with it, and on the one question a slow
 * statement raises that the rows cannot answer: what else the server said
 * around it, which is the log's History a minute either side. The totals
 * over every run (`/statements`) are the third reading, Top statements.
 *
 * An empty list is never left to read as "nothing was slow": when a setting
 * keeps the log from recording anything, it says which and what it is now.
 * An administrator turns it on from the notice, through the settings route
 * the Parameters page uses, which on Postgres reloads the configuration in
 * the same call; anyone else is handed the statement to copy or to run in
 * the query console. It is a button, never a side effect of reading the page:
 * turning logging on is the operator's call.
 *
 * A SQLite file has no server keeping any of this, so its list is the
 * statements this dashboard ran on it. `ctx` is the logs pane this view sits
 * in; a database whose log is not on this machine has none, and its rows
 * simply have nowhere to send the reader. `onQuery` is where the page runs a
 * statement — the Databases section's query console — offered to an account
 * that may run one, on an engine that speaks SQL.
 *
 * What the engine is — its words, whether it keeps statement statistics,
 * whether it is a server at all — is the registry's to say. The database's
 * own page hands its engine in; the host's Logs page has only the connection,
 * so the view reads the catalogue itself and the registry answers from that.
 */
export function DatabaseQueries({
  conn,
  engine: given,
  ctx,
  onQuery,
  heading,
}: {
  conn: DbConnection
  /** The registry's entry for the connection, where the page already has it. */
  engine?: Engine
  ctx?: ServiceLogsContext
  onQuery?: () => void
  /**
   * The view stands alone, with no log beside it: it draws its own title,
   * and why there is no log to read.
   */
  heading?: { why?: string }
}) {
  const { can } = useAuth()
  const catalogue = usePoll(
    (signal) => get<DbDriverInfo[]>("/databases/drivers", undefined, signal),
    0,
    [],
    { enabled: !given },
  )
  const drivers = catalogue.data
  const engine = useMemo(() => given ?? engineFor(conn, drivers), [given, conn, drivers])
  // A file has no server keeping a list: its own is what this dashboard ran.
  const sqlite = !engine.can("server")
  const [range, setRange] = useSessionState<QueryRange>(`databases.${conn.id}.queries.range`, "24h")
  const [reading, setReading] = useSessionState<Reading>(
    `databases.${conn.id}.queries.reading`,
    "latest",
  )
  const top = engine.can("statements")
  const shown: Reading = reading === "top" && !top ? "latest" : reading

  const log = usePoll(
    (signal) =>
      get<DbQueryLog>(
        `/databases/${conn.id}/querylog`,
        // The window's start is worked out at each read, not when the range
        // was chosen, or a page left open would keep asking about a morning.
        { since: rangeSince(range), limit: LIMIT },
        signal,
      ),
    refreshEvery(range),
    [conn.id, range],
    { enabled: !sqlite },
  )
  const history = usePoll(
    (signal) => get<DbHistoryEntry[]>(`/databases/${conn.id}/history`, { limit: LIMIT }, signal),
    30_000,
    [conn.id],
    { enabled: sqlite },
  )

  // Open a draft with the editor's own tab rules. The statement can contain
  // credentials or literals that must never be copied into a link or history.
  const [tabs, setTabs] = useSessionState<TabsState>(`databases.${conn.id}.query.tabs`, NO_TABS)
  const openInQuery =
    onQuery && engine.can("sql") && can("service.control")
      ? (sql: string, remember?: () => void) => {
          if (!hasRoom(tabs, { sql })) {
            notify.warning(`${MAX_TABS} tabs are open`, {
              description: "Close a tab in Query, then open the statement again.",
            })
            return
          }
          remember?.()
          setTabs((current) => handOver(current, sql))
          onQuery()
        }
      : undefined

  const result = sqlite ? history : log
  const entries = sqlite ? historyEntries(history.data ?? []) : (log.data?.entries ?? [])
  const rows = sortEntries(entries, shown === "slowest" ? "slowest" : "latest")
  const data = log.data
  const noun = queryNoun(engine, sqlite ? undefined : data?.source)
  // A global setting Postgres reports as off can be on for one database or
  // one role (ALTER DATABASE … SET), so rows in its log answer the Notice
  // better than the setting does. MySQL's rows beside it are the stand-in the
  // Notice explains, so it stays.
  // The read Turn on answered: its notice is the one that was just acted on,
  // and the next read says afresh whether the server is recording.
  const [answered, setAnswered] = useState<DbQueryLog>()
  const enable =
    data?.enable && data !== answered && (data.source !== "log" || rows.length === 0)
      ? data.enable
      : undefined
  // Each parameter through the settings route, in the order the server gave
  // them. The console took Postgres's ALTER SYSTEM and left the reload to a
  // second statement, and a server told to log slow statements logged none.
  const turnOn =
    enable?.changes?.length && engine.can("sql") && can("system.admin")
      ? async () => {
          const read = data
          const now = await log.fresh()
          let note: string | undefined
          for (const change of now.enable?.changes ?? []) {
            const answer = await put<DbSettingChange>(`/databases/${conn.id}/settings`, change)
            note ??= answer.note
          }
          setAnswered(read)
          notify.success(`${noun.title} are being recorded`, note ? { description: note } : {})
          // A reload is a signal, and the setting changes a moment after the
          // call returns: read again once it has.
          window.setTimeout(log.refresh, 1200)
        }
      : undefined

  const keys = entryKeys(rows)
  const { highlight } = useLogView()
  const header = (
    <>
      {heading && (
        // The one sentence the reader came for, beside the name and wrapping
        // rather than cut.
        <div className="flex shrink-0 items-start gap-x-2 border-b border-hairline px-2.5 py-2.5">
          <EngineGlyph engine={engine} className="mt-px" />
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="min-w-0 text-body font-medium wrap-anywhere">
              {sqlite ? "Statements run from here" : noun.title}
            </span>
            {heading.why && (
              <span className="min-w-0 basis-64 text-hint text-pretty text-muted-foreground max-sm:basis-full sm:flex-1">
                {heading.why}
              </span>
            )}
          </div>
        </div>
      )}
      {/* Keep both orders visible when three time filters would take the whole row. */}
      <div className="flex min-h-9 shrink-0 items-stretch border-b border-hairline @max-sm/queries:flex-col @max-sm/queries:gap-y-2 @max-sm/queries:py-2 pointer-coarse:min-h-[44px] @max-sm/queries:pointer-coarse:gap-y-4">
        <ChipStrip
          aria-label="Which statements"
          bleed={false}
          oneLine
          className="scroll-affordance min-w-0 flex-1 px-(--strip-edge) py-1 [--strip-edge:var(--tool-inset,0.75rem)] @max-sm/queries:flex-none pointer-coarse:min-h-[44px]"
        >
          <FilterChip selected={shown === "latest"} onClick={() => setReading("latest")}>
            Latest
          </FilterChip>
          <FilterChip selected={shown === "slowest"} onClick={() => setReading("slowest")}>
            Slowest
          </FilterChip>
          {top && (
            <FilterChip selected={shown === "top"} onClick={() => setReading("top")}>
              Top statements
            </FilterChip>
          )}
        </ChipStrip>
        {!sqlite && shown !== "top" && (
          <ChipStrip
            aria-label="Window"
            bleed={false}
            oneLine
            className="shrink-0 border-l border-hairline pr-[var(--tool-inset,0.75rem)] pl-1 [--strip-edge:0.25rem] [--strip-gap:0.125rem] @max-sm/queries:border-l-0 @max-sm/queries:pl-(--strip-edge) @max-sm/queries:[--strip-edge:var(--tool-inset,0.75rem)] pointer-coarse:min-h-[44px]"
          >
            {QUERY_RANGES.map((r) => (
              <FilterChip
                key={r.id}
                selected={range === r.id}
                onClick={() => setRange(r.id)}
                className="px-2"
              >
                {r.label}
              </FilterChip>
            ))}
          </ChipStrip>
        )}
      </div>
    </>
  )
  const footer = result.data && rows.length > 0 && (
    <PaneFooter className="gap-x-2 px-3 text-hint text-muted-foreground">
      <FactLine className="flex-1">
        <Fact className="numeric">{countWords(rows.length, noun)}</Fact>
        {sqlite ? (
          <Fact>run from this dashboard</Fact>
        ) : (
          data && (
            <>
              <Fact>from {sourceWords(data.source)}</Fact>
              {data.threshold && <Fact className="numeric">slower than {data.threshold}</Fact>}
              {data.reason ? (
                <Fact className="min-w-0 truncate text-warning" title={data.reason}>
                  {data.reason}
                </Fact>
              ) : (
                data.truncated && (
                  <Fact>the newest {LIMIT} — narrow the window to see the rest</Fact>
                )
              )}
            </>
          )
        )}
      </FactLine>
    </PaneFooter>
  )

  return (
    <div className="@container/queries flex min-h-0 min-w-0 flex-1 flex-col">
      {shown === "top" ? (
        <>
          {header}
          <div className="min-h-0 flex-1 overflow-auto p-4">
            <StatementsPanel id={conn.id} title="Top statements" onQuery={openInQuery} />
          </div>
        </>
      ) : (
        <LogInspection
          key={conn.id}
          bookmark={`queries.${conn.id}.${ctx?.sourceId ?? ""}`}
          entries={rows}
          keys={keys}
          header={() => header}
          detail={(entry, controls) => (
            <QueryDetail
              entry={entry}
              noun={noun}
              ctx={ctx}
              controls={controls}
              range={range}
              fromLog={data?.source === "log"}
              plain={!highlight}
              onQuery={openInQuery}
            />
          )}
        >
          {(list) => (
            <>
              <div
                ref={list.scrollRef}
                tabIndex={-1}
                data-slot="query-rows"
                className="@container min-h-0 flex-1 overflow-auto bg-surface-sunken"
              >
                {enable && (
                  <EnableNotice
                    enable={enable}
                    noun={noun}
                    onQuery={openInQuery}
                    onTurnOn={turnOn}
                    className="m-3"
                  />
                )}
                {result.error && !result.data ? (
                  <div className="p-6">
                    <ErrorState
                      what={`the ${noun.many}`}
                      error={result.error}
                      onRetry={result.refresh}
                      className="max-w-lg"
                    />
                  </div>
                ) : !result.data ? (
                  <LoadingRows rows={8} className="p-3" />
                ) : rows.length === 0 ? (
                  <div className="flex items-center justify-center p-6">
                    <QueriesEmpty
                      engine={engine}
                      log={sqlite ? undefined : data}
                      off={!!enable}
                      noun={noun}
                      range={range}
                    />
                  </div>
                ) : (
                  <QueryRows
                    entries={rows}
                    keys={keys}
                    noun={noun}
                    list={list}
                    plain={!highlight}
                  />
                )}
                {list.short && footer}
              </div>
              {!list.short && footer}
            </>
          )}
        </LogInspection>
      )}
    </div>
  )
}

function QueriesEmpty({
  engine,
  log,
  off,
  noun,
  range,
}: {
  engine: Engine
  log?: DbQueryLog
  /** The notice above says what keeps the list empty. */
  off: boolean
  noun: QueryNoun
  range: QueryRange
}) {
  const mark = <EngineMark engine={engine} />
  if (!log) {
    return (
      <EmptyState
        mark={mark}
        title="Nothing run from here yet"
        description="This database is a file, not a server, so nothing records its statements but this dashboard. What is run on the Query page is listed here."
      />
    )
  }
  if (!log.supported) {
    return (
      <EmptyState mark={mark} title={`No record of ${noun.many} here`} description={log.reason} />
    )
  }
  if (off && log.enable) {
    return (
      <EmptyState
        mark={mark}
        title={`No ${noun.title.toLowerCase()} recorded`}
        description={`The server writes none until ${log.enable.setting} is changed; the notice above says how.`}
      />
    )
  }
  const window = QUERY_RANGES.find((r) => r.id === range)?.label ?? range
  return (
    <EmptyState
      mark={mark}
      title={`No ${noun.title.toLowerCase()} in the last ${window}`}
      description={
        log.reason ??
        (log.threshold
          ? `Only ${noun.many} slower than ${log.threshold} from ${sourceWords(log.source)} are listed.`
          : undefined)
      }
    />
  )
}

/**
 * How the notice offers the change: Turn on, the statement for a reader who
 * runs it themselves, or the statement for somebody else to run, the account
 * this dashboard connects as being refused it.
 */
type EnableWay = "turnOn" | "statement" | "blocked"

/** What each setting is doing, and what changing it does. */
const ENABLE_WORDS: Record<string, (current: string, way: EnableWay) => string> = {
  log_min_duration_statement: (current, way) =>
    `Postgres writes a statement to its log only when it takes longer than log_min_duration_statement, which is ${current} — off. At 250ms it records every statement slower than a quarter of a second.` +
    (way === "turnOn"
      ? " Turn on sets it and reloads the configuration; nothing restarts."
      : way === "statement"
        ? " It takes effect on reload, without a restart: run SELECT pg_reload_conf(); after it."
        : ""),
  slow_query_log: (_, way) =>
    "The slow query log is off. This turns it on for statements slower than 250 ms and keeps a copy in a table this page reads" +
    (way === "turnOn" ? "." : "; it holds until the server restarts."),
  log_output: (current) =>
    `The slow query log is on, but log_output is ${current}: it goes only to a file inside the server. Adding TABLE keeps a copy this page reads.`,
}

/**
 * The setting that keeps the list empty, as the advisor draws a fix: what it
 * is, the statement that changes it, and Turn on for an administrator — or
 * the console to run the statement in, for a reader who may run one.
 */
function EnableNotice({
  enable,
  noun,
  onQuery,
  onTurnOn,
  className,
}: {
  enable: NonNullable<DbQueryLog["enable"]>
  noun: QueryNoun
  onQuery?: (sql: string) => void
  /** Makes the change; it throws the server's refusal. */
  onTurnOn?: () => Promise<void>
  className?: string
}) {
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const words = ENABLE_WORDS[enable.setting]
  const way: EnableWay = onTurnOn ? "turnOn" : enable.blocked ? "blocked" : "statement"
  const turnOn = onTurnOn
    ? async () => {
        setBusy(true)
        setRefusal(undefined)
        try {
          await onTurnOn()
        } catch (err) {
          setRefusal(errorMessage(err))
        } finally {
          setBusy(false)
        }
      }
    : undefined
  return (
    <Notice
      tone="warning"
      icon={Warning}
      className={className}
      title={`${noun.title} are not being recorded`}
    >
      <div className="max-w-3xl space-y-2">
        <p>
          {words ? words(enable.current, way) : `${enable.setting} is ${enable.current}.`}
          {enable.blocked && ` ${enable.blocked}`}
        </p>
        <Well className="text-hint whitespace-pre-wrap text-foreground">{enable.sql}</Well>
        {refusal && (
          <p role="alert" className="text-destructive">
            Could not turn it on: {refusal}
          </p>
        )}
        <div className="flex flex-wrap gap-1.5">
          {turnOn ? (
            <Button size="xs" variant="outline" onClick={() => void turnOn()} pending={busy}>
              <Play className="size-3" />
              Turn on
            </Button>
          ) : (
            // The console runs as the same account, which the server refuses.
            onQuery &&
            !enable.blocked && (
              <Button size="xs" variant="outline" onClick={() => onQuery(enable.sql)}>
                <CodeBracket className="size-3" />
                Open in Query
              </Button>
            )
          )}
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void copyText(enable.sql, "Statement copied")}
          >
            <Copy className="size-3" />
            Copy
          </Button>
        </div>
      </div>
    </Notice>
  )
}

/**
 * The statements as the request console draws requests: log lines rather
 * than a table, read down the left for the time and across for the one that
 * matters, on the console's own sunken ground. A slow figure takes amber past
 * a second and a failed statement its red edge, and the statement itself
 * stays ink — it is the message. On a phone a row is two lines.
 */
function QueryRows({
  entries,
  noun,
  list,
  keys,
  plain,
}: {
  entries: DbQueryEntry[]
  noun: QueryNoun
  list: InspectionList
  keys: string[]
  plain: boolean
}) {
  const { wide, selected, select } = list
  // A column only for what some row has: SLOWLOG knows no database and
  // Postgres's log no row count, and a column of dashes is width the
  // statement needed.
  const has = {
    user: entries.some((e) => e.user),
    db: entries.some((e) => e.db),
    client: entries.some((e) => e.client),
    rows: entries.some((e) => e.rows !== undefined),
  }

  return (
    <div className="animate-rise py-1 font-mono text-xs leading-relaxed">
      {wide && (
        <div className="sticky top-0 z-raised flex items-center gap-3 border-b border-hairline bg-surface-sunken pr-4 pb-1 pl-3 font-sans text-hint font-medium text-muted-foreground">
          <span className="w-16 shrink-0">Time</span>
          <span className="w-16 shrink-0 text-right">Took</span>
          <span className="min-w-0 flex-1 capitalize">{noun.one}</span>
          {has.user && <span className="hidden w-24 shrink-0 @2xl:block">User</span>}
          {has.db && <span className="hidden w-24 shrink-0 @2xl:block">Database</span>}
          {has.client && <span className="hidden w-32 shrink-0 @4xl:block">Client</span>}
          {has.rows && <span className="hidden w-14 shrink-0 text-right @4xl:block">Rows</span>}
        </div>
      )}
      {entries.map((entry, i) => {
        const key = keys[i]
        const slow = latencyTone(entry.durationMs) === "warning"
        const face = cn(
          "flex min-h-6 w-full cursor-default rounded-lg text-left focus-ring-inset transition-colors hover:bg-row-hover pointer-coarse:min-h-[44px]",
          wide && "scroll-mt-6",
          entry.error && !plain && "bg-wash-danger",
          selected === i && rowChosen,
        )
        const took = (
          <span
            className={cn(
              "numeric shrink-0 text-right",
              slow ? "font-medium text-warning" : "text-muted-foreground",
            )}
          >
            {latency(entry.durationMs)}
          </span>
        )
        return (
          <div
            key={key}
            className="px-1.5 [contain-intrinsic-size:auto_22px] [content-visibility:auto]"
          >
            <button
              type="button"
              data-inspect-row={i}
              aria-pressed={selected === i}
              onClick={() => select(i)}
              className={cn(face, wide ? "items-center gap-3 py-px pr-2.5 pl-1.5" : "gap-3 px-1.5")}
            >
              {wide ? (
                <>
                  <span
                    title={timestamp(entry.at)}
                    className="numeric w-16 shrink-0 text-faint select-none"
                  >
                    {clock(entry.at)}
                  </span>
                  <span className="w-16 shrink-0 text-right">{took}</span>
                  <span className="min-w-0 flex-1 truncate" title={entry.query}>
                    {oneLine(entry.query)}
                  </span>
                  {has.user && (
                    <Lane value={entry.user} plain={plain} className="hidden w-24 @2xl:block" />
                  )}
                  {has.db && (
                    <Lane value={entry.db} plain={plain} className="hidden w-24 @2xl:block" />
                  )}
                  {has.client && (
                    <span className="hidden w-32 shrink-0 truncate @4xl:block">
                      {entry.client ? (
                        <Address ip={entry.client} plain={plain} />
                      ) : (
                        <span className="text-faint">—</span>
                      )}
                    </span>
                  )}
                  {has.rows && (
                    <span className="numeric hidden w-14 shrink-0 text-right text-faint @4xl:block">
                      {entry.rows !== undefined ? entry.rows.toLocaleString() : "—"}
                    </span>
                  )}
                </>
              ) : (
                <span className="block min-w-0 flex-1 py-1">
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="min-w-0 flex-1 truncate">{oneLine(entry.query)}</span>
                    {took}
                  </span>
                  <FactLine nowrap className="font-sans text-hint text-muted-foreground">
                    <Fact className="numeric shrink-0">{clock(entry.at)}</Fact>
                    {(entry.user || entry.db) && (
                      <Fact className="truncate">
                        {[entry.user, entry.db].filter(Boolean).join(" · ")}
                      </Fact>
                    )}
                  </FactLine>
                </span>
              )}
            </button>
          </div>
        )
      })}
    </div>
  )
}

/** A name in its lane's hue, the way the log console draws who spoke. */
function Lane({ value, plain, className }: { value?: string; plain: boolean; className?: string }) {
  if (!value) return <span className={cn("shrink-0 text-faint", className)}>—</span>
  return (
    <span
      title={value}
      className={cn("shrink-0 truncate", plain && "text-muted-foreground", className)}
      style={plain ? undefined : laneStyle(value)}
    >
      {value}
    </span>
  )
}

/**
 * One statement, opened: all of it, as it ran, and what was recorded with
 * it. "Server log around this" is History a minute either side of it —
 * everything the server wrote then, not only the slow lines — because what
 * held a statement up is usually the checkpoint, the lock or the vacuum
 * beside it.
 */
function QueryDetail({
  entry,
  controls,
  noun,
  ctx,
  range,
  fromLog,
  plain,
  onQuery,
}: {
  entry: DbQueryEntry
  controls: InspectionControls
  noun: QueryNoun
  ctx?: ServiceLogsContext
  /** The list's window, which "every time this shape was slow" searches. */
  range: QueryRange
  fromLog: boolean
  plain: boolean
  onQuery?: (sql: string, remember?: () => void) => void
}) {
  const facts: [string, React.ReactNode][] = [
    ["When", timestamp(entry.at)],
    [
      "Took",
      <span
        key="took"
        className={cn(
          "numeric",
          latencyTone(entry.durationMs) === "warning" && "font-medium text-warning",
        )}
      >
        {latency(entry.durationMs)}
      </span>,
    ],
  ]
  if (entry.user) facts.push(["User", <Lane key="u" value={entry.user} plain={plain} />])
  if (entry.db) facts.push(["Database", <Lane key="d" value={entry.db} plain={plain} />])
  if (entry.client) facts.push(["Client", <Address key="c" ip={entry.client} plain={plain} />])
  if (entry.rows !== undefined) facts.push(["Rows", entry.rows.toLocaleString()])
  if (entry.examined !== undefined) facts.push(["Examined", entry.examined.toLocaleString()])
  if (entry.code) facts.push(["Code", entry.code])
  if (entry.error) {
    facts.push([
      "Error",
      <span key="e" className="text-destructive">
        {entry.error}
      </span>,
    ])
  }
  if (entry.fp) facts.push(["Shape", entry.fp])

  const verbs: Verb[] = [
    {
      key: "copy",
      label: `Copy the ${noun.one}`,
      icon: Copy,
      run: () => void copyText(entry.query, "Statement copied"),
    },
    {
      key: "json",
      label: "Copy as JSON",
      icon: Copy,
      run: () => void copyText(JSON.stringify(entry, null, 2), "Copied as JSON"),
    },
    ...(ctx && fromLog && entry.fp
      ? [
          {
            key: "shape",
            label: "Every time this shape was slow",
            icon: Filter,
            // The list's window, not the pane's: the pane's is wherever the
            // last "server log around this" left it, two minutes wide.
            run: () => {
              controls.remember("more")
              ctx.openHistory({
                since: rangeSince(range),
                until: new Date().toISOString(),
                fields: { event: ["slow"], fp: [entry.fp!] },
                levels: [],
                q: "",
              })
            },
          },
        ]
      : []),
  ]

  const action =
    "h-auto min-h-8 w-full py-1.5 font-sans whitespace-normal sm:w-auto pointer-coarse:min-h-[44px]"

  return (
    <section
      aria-label="Query details"
      data-slot="query-inspector"
      className="@container/record flex min-h-0 min-w-0 flex-1 flex-col bg-card"
    >
      <InspectionHeader
        controls={controls}
        back={`Back to ${noun.view}`}
        closeLabel={`Close the ${noun.one}`}
        previousLabel={`Previous ${noun.one}`}
        nextLabel={`Next ${noun.one}`}
      >
        <span className="capitalize">{noun.one}</span> · {clock(entry.at)}
      </InspectionHeader>
      <div
        data-inspection-body=""
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3"
      >
        <Well className="wrap-anywhere whitespace-pre-wrap">{entry.query}</Well>
        <dl className="mt-2.5 grid grid-cols-1 gap-y-1.5 text-body">
          {facts.map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-wrap gap-x-2">
              <dt className="w-20 shrink-0 font-sans text-hint leading-5 text-muted-foreground">
                {label}
              </dt>
              <dd className="min-w-0 flex-1 basis-32 wrap-anywhere [&>span]:whitespace-normal">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {ctx && (
            <Button
              size="sm"
              variant="outline"
              className={action}
              data-inspection-action="context"
              onClick={() => {
                controls.remember("context")
                ctx.openHistory({ ...around(entry.at), fields: {}, levels: [], q: "" })
              }}
            >
              <ClockRewind />
              Server log around this
            </Button>
          )}
          {onQuery && (
            <Button
              size="sm"
              variant="outline"
              className={action}
              data-inspection-action="query"
              onClick={() => onQuery(entry.query, () => controls.remember("query"))}
            >
              <CodeBracket />
              Open in Query
            </Button>
          )}
          <VerbMenu
            verbs={verbs}
            align="start"
            label={`More actions for this ${noun.one}`}
            trigger={
              <Button
                size="sm"
                variant="outline"
                className={action}
                data-inspection-action="more"
                aria-label={`More actions for this ${noun.one}`}
              >
                <MoreHorizontal />
                More actions
              </Button>
            }
          />
        </div>
      </div>
    </section>
  )
}
