"use client"

import { useMemo } from "react"
import { useRouter } from "next/navigation"
import { Cross, StopCircle } from "@/components/icons"
import { cn } from "@/lib/utils"
import { bytes, compactCount, duration, plural } from "@/lib/format"
import { useSessionState, useViewState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useColumnWidth } from "@/hooks/use-column-width"
import { Disclosure, FormFact } from "@/components/form"
import { IconAction, PlainActions } from "@/components/icon-action"
import { TextLink } from "@/components/inline-link"
import { Meter } from "@/components/meter"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelHeader, Well } from "@/components/panel"
import { EmptyNote } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Tag } from "@/components/tag"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { EngineMark } from "@/components/database/kit"
import { engineFor } from "@/components/database/engine"
import type { KnownClient } from "@/components/database/clients"
import { useKnownClients } from "@/components/database/use-known-clients"
import {
  SESSION_STATES,
  THRESHOLDS,
  blockedBy,
  blockersOf,
  concernOf,
  countByState,
  heldUp,
  longestRunning,
  matchesSession,
  orderSessions,
  sameRunningQuery,
  statusOf,
  stopsFor,
} from "@/components/database/ops/performance-activity"
import { sessionHref } from "@/components/database/ops/performance-address"
import {
  ChangedPerformanceTarget,
  beforePerformanceWrite,
  endSession,
  readChQueries,
} from "@/components/database/ops/performance-api"
import {
  FILTER_HEAD,
  FIT_COLUMN,
  Named,
  NoFigure,
  NotAvailable,
  RETURNS_FOCUS,
  SessionState,
  StatementLine,
  useAsk,
} from "@/components/database/ops/performance-parts"
import { sessionsFilterKey, sessionsIdleKey } from "@/components/database/ops/performance-lists"
import { ClientTile, StateFigure, Who } from "@/components/database/ops/performance-session-parts"
import { useStops } from "@/components/database/ops/performance-stops"
import type {
  ChQuery,
  DbActivity,
  DbActivityResponse,
  DbSessionStatus,
} from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"
import { COMPACT_ROW, CompactList } from "@/components/database/ops/compact-list"
import { Read, Stale } from "@/components/database/kit/read"

/**
 * How wide the view has to be for the sessions to be a table. Measured on
 * the view itself, not the window: the rail beside the page takes its share
 * of every window, and more of a narrow one.
 */
const TABLE_FROM = 780

const isState = (value: string): value is DbSessionStatus =>
  SESSION_STATES.some((state) => state.id === value)

/**
 * Who is on the server and what each is doing.
 *
 * A session is read by its state: running a statement, waiting on a lock,
 * holding a transaction open while it does nothing, or only connected. The
 * one figure on its row is how long it has been in that state — a statement's
 * running time is a working session's alone, so an idle pooled connection is
 * never the longest-running statement — and it takes a tone once it has gone
 * on too long: thirty seconds of running, ten of waiting, ten of an idle
 * transaction.
 *
 * The idle sessions are most of any pooled server and none of what the reader
 * came for, so they are folded under the list. A session held up names the
 * one it is behind, and that one says how many it holds; pressing either
 * opens the other. A session opens as a page of its own
 * (`performance-session`).
 *
 * Stopping a statement and ending a session change no data, so they are
 * offered on a protected connection too — to a role that may remove things.
 */
export function SessionsView({ activity }: { activity: PollState<DbActivityResponse> }) {
  const { engine } = useDatabase()
  // An analytic engine has no sessions that sit idle: what is on it is the
  // queries running now, and it has more to say about each.
  return engine.can("clickhouseViews") ? <RunningQueries /> : <Sessions activity={activity} />
}

function Sessions({ activity }: { activity: PollState<DbActivityResponse> }) {
  const { id, param, select } = useDatabase()
  const router = useRouter()
  const [frame, width] = useColumnWidth<HTMLDivElement>()
  const wide = width >= TABLE_FROM
  // Keep this tab's search and the idle group's fold on return from a session.
  const [filter, setFilter] = useSessionState(sessionsFilterKey(id), "")
  const [idleOpen, setIdleOpen] = useViewState(sessionsIdleKey(id), false)

  const asked = param("state")
  const state = isState(asked) ? asked : null

  const sessions = activity.data?.sessions
  const held = useMemo(() => blockedBy(sessions ?? []), [sessions])
  const queued = useMemo(() => heldUp(sessions ?? []), [sessions])
  const counts = useMemo(() => countByState(sessions ?? []), [sessions])
  const ordered = useMemo(() => orderSessions(sessions ?? []), [sessions])
  const longest = useMemo(() => longestRunning(sessions ?? []), [sessions])
  // Carry the selected state for the link back.
  const openSession = (pid: string) => router.push(sessionHref(id, pid, { state }))

  const stopping = useStops(activity)
  const stops = stopping.can

  const known = useKnownClients()
  const rowProps = {
    known,
    held,
    queued,
    stops,
    wide,
    onOpen: openSession,
    onCancel: stopping.cancel,
    onTerminate: stopping.terminate,
  }

  return (
    <Panel aria-label="Sessions" ref={frame} className="focus-ring" {...RETURNS_FOCUS}>
      {stopping.dialog}
      <PanelHeader
        title="Sessions"
        className={FILTER_HEAD}
        actions={
          <>
            <Stale poll={activity} />
            <SearchInput
              dense
              aria-label="Filter the sessions"
              placeholder="Filter sessions"
              aria-description="Filter by session ID, account, application, database, client, statement or wait"
              value={filter}
              containerClassName="sm:w-72"
              onChange={(event) => setFilter(event.target.value)}
            />
          </>
        }
      />
      <Read patience poll={activity} what="the sessions" skeleton={<LoadingPanel plain rows={6} />}>
        {(data) => {
          if (!data.supported) {
            return (
              <div className="pt-4">
                <NotAvailable title="The sessions cannot be listed" reason={data.reason} />
              </div>
            )
          }
          const matching = ordered.filter((session) => matchesSession(session, filter))
          // Idle sessions are folded away unless they are what was asked for.
          const listed = matching.filter((session) =>
            state ? statusOf(session) === state : statusOf(session) !== "idle",
          )
          const idle = state ? [] : matching.filter((session) => statusOf(session) === "idle")
          const longestIdle = idle.reduce(
            (most, session) => Math.max(most, session.idleSeconds ?? 0),
            0,
          )
          return (
            <div className="animate-rise space-y-3 pt-3">
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 max-sm:flex-col max-sm:flex-nowrap max-sm:items-stretch">
                <ChipStrip aria-label="Sessions by state" role="group" className="sm:flex-1">
                  {SESSION_STATES.filter((entry) => counts[entry.id] > 0 || entry.id === state).map(
                    (entry) => (
                      <FilterChip
                        key={entry.id}
                        selected={state === entry.id}
                        onClick={() => select({ state: state === entry.id ? null : entry.id })}
                      >
                        {entry.chip}
                        <ChipCount>{counts[entry.id].toLocaleString()}</ChipCount>
                      </FilterChip>
                    ),
                  )}
                </ChipStrip>
                {longest && longest.seconds >= 1 && (
                  <TextLink
                    face="onward"
                    href={sessionHref(id, longest.pid, { state })}
                    aria-label={`Longest statement ${duration(longest.seconds)}, open session ${longest.pid}`}
                    className="min-h-6 max-w-full flex-wrap whitespace-normal max-sm:self-start pointer-coarse:min-h-11"
                  >
                    Longest statement{" "}
                    <span
                      className={cn(
                        "numeric",
                        longest.seconds >= THRESHOLDS.active ? "text-warning" : "text-foreground",
                      )}
                    >
                      {duration(longest.seconds)}
                    </span>
                  </TextLink>
                )}
              </div>

              <PanelBody flush className={FIT_COLUMN}>
                {data.sessions.length === 0 ? (
                  <EmptyNote>
                    The server listed no session to this account. It lists the sessions an account
                    may see, and showing every account&apos;s takes a grant.
                  </EmptyNote>
                ) : listed.length === 0 ? (
                  <EmptyNote>
                    {filter.trim()
                      ? `No session matches ${filter.trim()}.`
                      : state
                        ? "No session is in that state now."
                        : "Nobody is running anything: every session is idle."}
                  </EmptyNote>
                ) : (
                  <SessionRows sessions={listed} {...rowProps} />
                )}
              </PanelBody>

              {idle.length > 0 && (
                <Disclosure
                  quiet
                  open={idleOpen}
                  onOpenChange={setIdleOpen}
                  summary={<>{plural(idle.length, "idle session")}</>}
                  facts={
                    longestIdle > 0 ? `connected and waiting, up to ${duration(longestIdle)}` : ""
                  }
                >
                  {idleOpen && (
                    <div className={FIT_COLUMN}>
                      <SessionRows sessions={idle} {...rowProps} continued />
                    </div>
                  )}
                </Disclosure>
              )}
            </div>
          )
        }}
      </Read>
    </Panel>
  )
}

type RowTools = {
  /** What uses this database, for drawing a session as the deployment it names. */
  known: ReadonlyMap<string, KnownClient>
  held: Map<string, string[]>
  /** How many sessions stand behind each, however long the queue. */
  queued: Map<string, number>
  stops: { cancel: boolean; kill: boolean }
  wide: boolean
  onOpen: (pid: string) => void
  onCancel: (session: DbActivity) => void
  onTerminate: (session: DbActivity) => void
}

/**
 * What a session waits on, and the sessions on either side of it in the
 * queue. Only a session that is held up is waiting on something a reader can
 * act on: the engine's word for what every other thread is doing — a client
 * that has not sent its next statement, a sleep — is its state, not a wait,
 * and is in the session's panel.
 */
function Waiting({
  session,
  queued,
  onOpen,
  quiet,
}: {
  session: DbActivity
  queued: Map<string, number>
  onOpen: (pid: string) => void
  /** Drawn down a phone, a session waiting on nothing has no line for it. */
  quiet?: boolean
}) {
  const behind = blockersOf(session)
  const holding = queued.get(session.pid) ?? 0
  const lock = statusOf(session) === "blocked" && behind.length === 0 ? session.wait : undefined
  if (behind.length === 0 && holding === 0 && !lock) return quiet ? null : <NoFigure />
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-x-2 gap-y-0.5",
        // On a row's first line it is one line, cut where it runs out.
        quiet ? "overflow-hidden whitespace-nowrap" : "flex-wrap",
      )}
    >
      {holding > 0 && (
        <Tag tone={holding > THRESHOLDS.blocking ? "danger" : "warning"}>
          blocking {holding.toLocaleString()}
        </Tag>
      )}
      {behind.length > 0 && (
        <span className="flex min-w-0 items-center gap-1 text-hint text-muted-foreground">
          behind
          {behind.slice(0, 3).map((pid) => (
            <button
              key={pid}
              type="button"
              onClick={() => onOpen(pid)}
              aria-label={`Open session ${pid}, which this one waits on`}
              className="rounded-sm font-id text-foreground focus-ring hover:underline"
            >
              {pid}
            </button>
          ))}
          {behind.length > 3 && <span>+{behind.length - 3}</span>}
        </span>
      )}
      {lock && (
        <span className="min-w-0 truncate text-hint text-muted-foreground" title={lock}>
          {lock}
        </span>
      )}
    </span>
  )
}

function Stops({
  session,
  stops,
  onCancel,
  onTerminate,
}: {
  session: DbActivity
} & Pick<RowTools, "stops" | "onCancel" | "onTerminate">) {
  const offered = stopsFor(session, stops)
  if (!offered.cancel && !offered.terminate) return null
  return (
    <PlainActions className="justify-end">
      {offered.cancel && (
        <IconAction
          label={`Cancel the statement of session ${session.pid}`}
          onClick={() => onCancel(session)}
        >
          <StopCircle />
        </IconAction>
      )}
      {offered.terminate && (
        <IconAction label={`Terminate session ${session.pid}`} onClick={() => onTerminate(session)}>
          <Cross />
        </IconAction>
      )}
    </PlainActions>
  )
}

/**
 * The sessions as a table where there is room for one, and drawn down — a
 * state, who, the statement, what it waits on — where there is not: chosen
 * once by the width of the view rather than drawn twice and half hidden.
 *
 * The columns are a fixed width each and the statement takes the rest, so
 * the idle sessions folded under the list stand in the same columns as the
 * ones above them. That second run is the same table continued: its head is
 * there for a screen reader and not drawn again.
 */
function SessionRows({
  sessions,
  continued,
  ...tools
}: { sessions: DbActivity[]; continued?: boolean } & RowTools) {
  const { known, queued, wide, onOpen } = tools
  if (!wide) {
    return (
      <CompactList>
        {sessions.map((session) => (
          // Three lines in every state: what a session waits on stands
          // beside its state, and one with no statement keeps the line.
          <li
            key={session.pid}
            data-list-row="session"
            className={cn(COMPACT_ROW, "space-y-1.5 py-2.5")}
          >
            <div className="flex h-6 min-w-0 items-center justify-between gap-3 pointer-coarse:h-11">
              <span className="flex min-w-0 items-center gap-2 overflow-hidden">
                <SessionState status={statusOf(session)} late={Boolean(concernOf(session))} />
                {session.self && <Tag>this dashboard</Tag>}
                <Waiting session={session} queued={queued} onOpen={onOpen} quiet />
              </span>
              <div className="flex shrink-0 items-center gap-2 text-xs">
                <StateFigure session={session} />
                <Stops session={session} {...tools} />
              </div>
            </div>
            <button
              type="button"
              onClick={() => onOpen(session.pid)}
              aria-label={`Open session ${session.pid}`}
              className="flex w-full min-w-0 flex-col gap-1 rounded-sm text-left text-xs focus-ring"
            >
              <span className="flex min-w-0 items-center gap-2">
                <ClientTile session={session} known={known} />
                <span className="font-id text-muted-foreground">{session.pid}</span>
                <Who session={session} />
              </span>
              {session.query ? (
                <StatementLine text={session.query} className="text-hint text-muted-foreground" />
              ) : (
                <span className="text-hint text-muted-foreground">no statement</span>
              )}
            </button>
          </li>
        ))}
      </CompactList>
    )
  }
  return (
    <Table className="table-fixed">
      <colgroup>
        <col className="w-40" />
        <col className="w-56" />
        <col className="w-14" />
        <col className="w-40" />
        <col />
        <col className="w-[5.5rem] pointer-coarse:w-28" />
      </colgroup>
      <TableHeader className={continued ? "sr-only" : undefined}>
        <TableRow className="hover:bg-transparent">
          <TableHead>State</TableHead>
          <TableHead className="px-2">Session</TableHead>
          <TableHead className="px-2 text-right">For</TableHead>
          <TableHead className="px-2">Waiting on</TableHead>
          <TableHead className="px-2">Statement</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sessions.map((session) => (
          <TableRow
            key={session.pid}
            data-list-row="session"
            onActivate={() => onOpen(session.pid)}
            aria-label={`Session ${session.pid}`}
          >
            <TableCell className="py-2">
              <span className="flex min-w-0 items-center gap-2">
                <SessionState status={statusOf(session)} late={Boolean(concernOf(session))} />
                {session.self && <Tag className="truncate">this dashboard</Tag>}
              </span>
            </TableCell>
            <TableCell className="px-2 py-2">
              <span className="flex min-w-0 items-center gap-2.5">
                <ClientTile session={session} known={known} />
                <span className="min-w-0">
                  <Who session={session} />
                  <span className="flex min-w-0 items-center gap-1.5 font-id text-hint text-muted-foreground">
                    <span>{session.pid}</span>
                    {session.client && <span className="truncate">· {session.client}</span>}
                  </span>
                </span>
              </span>
            </TableCell>
            <TableCell className="px-2 py-2 text-right">
              <StateFigure session={session} />
            </TableCell>
            <TableCell className="px-2 py-2">
              <Waiting session={session} queued={queued} onOpen={onOpen} />
            </TableCell>
            <TableCell className="px-2 py-2">
              {session.query ? <StatementLine text={session.query} /> : <NoFigure />}
            </TableCell>
            <TableCell className="py-1">
              <Stops session={session} {...tools} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/**
 * What is running on an analytic engine now, with what each query has read
 * and how far along it says it is. Stopping one is the engine's own kill,
 * which there ends the query and not a session.
 */
function RunningQueries() {
  const { id, conn, engine, powerTarget } = useDatabase()
  const { can } = useAuth()
  const queries = usePoll((signal) => readChQueries(id, signal), 3000, [id])
  const [frame, width] = useColumnWidth<HTMLDivElement>()
  const ready = Boolean(powerTarget && queries.data && !queries.loading && !queries.error)
  const mayStop = ready && can("destructive") && engine.can("kill")
  const { confirm, dialog } = useAsk({ queries, ready, mayStop, powerTarget })
  const progress = (query: ChQuery) =>
    query.cancelled ? (
      <Tag tone="warning">stopping</Tag>
    ) : query.progress >= 0 ? (
      <span className="flex w-28 items-center gap-2">
        <Meter
          value={query.progress * 100}
          size="thin"
          label="Rows read of the estimate"
          className="flex-1"
        />
        <span className="numeric text-hint text-muted-foreground">
          {Math.round(query.progress * 100)}%
        </span>
      </span>
    ) : (
      <span className="text-hint text-muted-foreground">no estimate</span>
    )
  const elapsed = (query: ChQuery) => (
    <span
      className={cn("numeric", query.elapsed >= THRESHOLDS.active && "font-medium text-warning")}
    >
      {query.elapsed < 1 ? "<1s" : duration(query.elapsed)}
    </span>
  )
  const stopper = (query: ChQuery) =>
    mayStop &&
    !query.cancelled && (
      <IconAction label={`Stop query ${query.id}`} onClick={() => stop(query)}>
        <StopCircle />
      </IconAction>
    )

  const stop = (query: ChQuery) =>
    confirm((now) => {
      const changed = "This query is no longer available to stop. Check the running queries again."
      const reason = !now.ready
        ? "Waiting for the server to confirm the running query."
        : now.powerTarget !== powerTarget ||
            !now.mayStop ||
            !sameRunningQuery(query, now.queries.data?.queries ?? [])
          ? changed
          : undefined
      return {
        title: "Stop query",
        restsOn: now.queries,
        held: Boolean(reason),
        subject: {
          mark: <EngineMark engine={engine} size="sm" />,
          name: <span className="font-id">{query.id}</span>,
          facts: (
            <>
              <FormFact label="As">{query.user}</FormFact>
              <FormFact label="On">{conn.name}</FormFact>
            </>
          ),
        },
        description: reason ?? (
          <>
            <p>The server stops this query. What it had read is discarded.</p>
            <Well className="max-h-32 overflow-auto text-hint whitespace-pre-wrap">
              {query.query}
            </Well>
          </>
        ),
        confirmLabel: "Stop query",
        action: async () => {
          if (reason) throw new Error(reason)
          const current = await beforePerformanceWrite(
            conn,
            powerTarget,
            "activity",
            async (signal, server) => {
              const live = engineFor(server)
              return (
                live.can("clickhouseViews") &&
                live.can("kill") &&
                sameRunningQuery(query, (await readChQueries(id, signal)).queries)
              )
            },
          )
          if (!current) {
            queries.refresh()
            throw new ChangedPerformanceTarget(changed)
          }
          await endSession(id, query.id)
        },
        onDone: queries.refresh,
      }
    })

  return (
    <Panel aria-label="Running queries" ref={frame} className="focus-ring" {...RETURNS_FOCUS}>
      {dialog}
      <PanelHeader title="Running queries" actions={<Stale poll={queries} />} />
      <Read
        patience
        poll={queries}
        what="the running queries"
        skeleton={<LoadingPanel plain rows={4} />}
      >
        {(data) => {
          const others = data.queries.filter((query) => !query.self)
          return (
            <PanelBody flush className={cn("animate-rise", FIT_COLUMN)}>
              {others.length === 0 ? (
                <EmptyNote>Nothing is running but this page&apos;s own read of the list.</EmptyNote>
              ) : width < TABLE_FROM ? (
                // Drawn down where a table has no room: nothing is dropped.
                <CompactList>
                  {others.map((query) => (
                    <li key={query.id} className={cn(COMPACT_ROW, "space-y-1.5 py-2.5 text-xs")}>
                      <div className="flex min-w-0 items-center justify-between gap-3">
                        <span className="flex min-w-0 items-center gap-2">
                          <Named name={query.user} className="font-medium" />
                          <span className="truncate font-id text-hint text-muted-foreground">
                            {[query.kind, query.clientName].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          {elapsed(query)}
                          {stopper(query)}
                        </span>
                      </div>
                      <StatementLine
                        text={query.query}
                        className="text-hint text-muted-foreground"
                      />
                      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-hint text-muted-foreground">
                        {progress(query)}
                        <span className="numeric">
                          {compactCount(query.rowsRead, { exactBelow: 10_000 })} rows ·{" "}
                          {bytes(query.bytesRead)} read
                        </span>
                        <span className="numeric">{bytes(query.memory)} held</span>
                      </div>
                    </li>
                  ))}
                </CompactList>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Query</TableHead>
                      <TableHead className="px-2">Account</TableHead>
                      <TableHead className="px-2 text-right">For</TableHead>
                      <TableHead className="px-2">Progress</TableHead>
                      <TableHead className="px-2 text-right">Read</TableHead>
                      <TableHead className="px-2 text-right">Memory</TableHead>
                      <TableHead>
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {others.map((query) => (
                      <TableRow key={query.id}>
                        <TableCell className="w-full max-w-0 py-2">
                          <StatementLine text={query.query} />
                          <span className="block truncate font-id text-hint text-muted-foreground">
                            {[query.kind, query.clientName, query.client]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </TableCell>
                        <TableCell className="px-2 py-2">
                          <Named name={query.user} />
                        </TableCell>
                        <TableCell className="px-2 py-2 text-right">{elapsed(query)}</TableCell>
                        <TableCell className="px-2 py-2">{progress(query)}</TableCell>
                        <TableCell className="numeric px-2 py-2 text-right">
                          {compactCount(query.rowsRead, { exactBelow: 10_000 })} rows
                          <span className="block text-hint text-muted-foreground">
                            {bytes(query.bytesRead)}
                          </span>
                        </TableCell>
                        <TableCell className="numeric px-2 py-2 text-right">
                          {bytes(query.memory)}
                          <span className="block text-hint text-muted-foreground">
                            peak {bytes(query.peakMemory)}
                          </span>
                        </TableCell>
                        <TableCell className="py-1 text-right">{stopper(query)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </PanelBody>
          )
        }}
      </Read>
    </Panel>
  )
}
