"use client"

import { useMemo, useState } from "react"
import Link from "@/components/link"
import { useParams } from "next/navigation"
import { Fact } from "@/components/fact-line"
import { CodeBracket, Copy, Cross, StopCircle } from "@/components/icons"
import { cn } from "@/lib/utils"
import { copyText } from "@/lib/clipboard"
import { duration, timestamp } from "@/lib/format"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { IdentityHeader } from "@/components/identity-header"
import { Detail, DetailList } from "@/components/detail-list"
import { Panel, PanelBody, PanelHeader, Well } from "@/components/panel"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type Verb } from "@/components/verbs"
import { DbClientMark } from "@/components/database/client-mark"
import type { KnownClient } from "@/components/database/clients"
import { EngineMark } from "@/components/database/kit"
import { useKnownClients } from "@/components/database/use-known-clients"
import {
  SESSION_STATES,
  blockedBy,
  blockersOf,
  concernOf,
  stateSeconds,
  statusOf,
  stopsFor,
} from "@/components/database/ops/performance-activity"
import { CompactList } from "@/components/database/ops/compact-list"
import { sessionHref, unsegment } from "@/components/database/ops/performance-address"
import { readActivity } from "@/components/database/ops/performance-api"
import {
  DetailFrame,
  DetailGate,
  DetailTabs,
  useDetailTab,
  type DetailView,
} from "@/components/database/ops/performance-detail"
import { activityKey } from "@/components/database/ops/performance-lists"
import { SessionState } from "@/components/database/ops/performance-parts"
import { ClientTile, StateFigure, Who } from "@/components/database/ops/performance-session-parts"
import { useStops } from "@/components/database/ops/performance-stops"
import { settingsAddress } from "@/components/database/ops/settings-pending-model"
import type { DbActivity, DbSessionStatus } from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"

/** How often the session list is read while a session's page is open: the Sessions view's cadence. */
const EVERY_MS = 5000

type Tab = "activity" | "waits"

const isState = (value: string): value is DbSessionStatus =>
  SESSION_STATES.some((state) => state.id === value)

/**
 * One session, as a place of its own: `/databases/<id>/performance/sessions/<pid>`.
 *
 * It was a sheet over the Sessions view: what the server says about a
 * session, the whole of its statement, and the two ways of stopping it. The
 * page reads the same list the view does, at the view's cadence, so the
 * session is live while it is open — and a session does not outlast its
 * work. One that ends while its page is open stays as it was last seen, said
 * to have ended, with nothing left to stop: that is what its reader came to
 * find out, not a failure to show them.
 */
export function SessionPage() {
  const { engine, conn } = useDatabase()
  const params = useParams<{ pid: string }>()
  const pid = unsegment(params.pid ?? "")
  return (
    <DetailGate
      // An analytic engine has running queries, not sessions that sit: they
      // are read whole in their own view.
      has={engine.kind === "sql" && engine.can("sessions") && !engine.can("clickhouseViews")}
      thing="a session"
    >
      <Session key={JSON.stringify([settingsAddress(conn), conn.createdAt, pid])} pid={pid} />
    </DetailGate>
  )
}

function Session({ pid }: { pid: string | null }) {
  const { id, conn, engine, href, goto, param } = useDatabase()
  const { can } = useAuth()
  const activity = usePoll((signal) => readActivity(id, signal), EVERY_MS, [id], {
    key: activityKey(id),
    retainOnChange: true,
  })
  const stopping = useStops(activity)
  const known = useKnownClients()
  const asked = param("state")
  const state = isState(asked) ? asked : null

  const sessions = activity.data?.supported ? activity.data.sessions : undefined
  const held = useMemo(() => blockedBy(sessions ?? []), [sessions])
  const listed = pid ? sessions?.find((session) => session.pid === pid) : undefined
  const live = !activity.loading && !activity.error ? listed : undefined
  // Kept as it was last seen, so a session that ends while it is being read
  // does not take its page with it.
  const [kept, setKept] = useState<DbActivity | null>(null)
  if (live && live !== kept) setKept(live)
  // A direct recheck can retire the poll's answer just before it refreshes.
  // Keep the detail through that gap, but show it only with an authorised list.
  if (!sessions && kept && (!activity.loading || activity.error || activity.data)) setKept(null)
  const shown = listed ?? (sessions && kept)
  const ended = Boolean(shown) && !listed

  const behind = shown ? blockersOf(shown) : []
  const holding = shown ? (held.get(shown.pid) ?? []) : []
  const views = useMemo<DetailView<Tab>[]>(
    () => [
      { key: "activity", label: "Activity" },
      { key: "waits", label: "Waits", count: behind.length + holding.length },
    ],
    [behind.length, holding.length],
  )
  const [tab, setTab] = useDetailTab(views)
  const carried = { tab: tab === "activity" ? null : tab, state }

  const back = { href: href("performance", { view: "sessions", state }), label: "Sessions" }
  const head = {
    title: `${conn.name} · Session ${pid ?? ""}`,
    back,
    noun: "session",
  }
  if (!shown) {
    return (
      <DetailFrame
        head={head}
        identity={
          pid !== null && !activity.data && !activity.error ? (
            // The loaded line's form, with a place for its verbs (empty
            // until they are known), so nothing under it moves when it is read.
            <IdentityHeader
              loading
              logo={<DbClientMark size="md" />}
              title={<SessionTitle pid={pid} />}
              state={<TextShimmer className="text-xs">Reading the sessions…</TextShimmer>}
              menu={false}
            />
          ) : undefined
        }
      >
        {stopping.dialog}
        {pid !== null && !activity.data && !activity.error ? (
          <>
            {/* The page's own shape while it is read: the strip is where it will be. */}
            <DetailTabs label={`Views of session ${pid}`} views={views} tab={tab} onTab={setTab}>
              <LoadingRows />
            </DetailTabs>
          </>
        ) : activity.error && !activity.data ? (
          <ErrorState what="the sessions" error={activity.error} onRetry={activity.refresh} />
        ) : activity.data && !activity.data.supported ? (
          <EmptyState
            mark={<EngineMark engine={engine} size="md" />}
            title="The sessions cannot be listed"
            description={activity.data.reason}
          />
        ) : (
          // A session can wait on something the list does not hold: a
          // prepared transaction, another account's session this one may not
          // see. The address that asked for it is answered with that.
          <EmptyState
            mark={<EngineMark engine={engine} size="md" />}
            title={
              pid === null
                ? "That is not a session's address"
                : `Session ${pid} is not in the session list`
            }
            description="The server lists no session by this id to this account. It may be a prepared transaction, a session of the server's own, or one that has ended."
            action={
              <Button size="sm" variant="outline" asChild>
                <Link href={back.href}>Back to sessions</Link>
              </Button>
            }
          />
        )}
      </DetailFrame>
    )
  }

  const session = shown
  const status = statusOf(session)
  const offered = live && stopsFor(live, stopping.can)
  const query = session.query
  const mayQuery = Boolean(query) && engine.has("query") && can("service.control")
  const concern = live && concernOf(live)
  const menu: Verb[] = [
    ...(query && mayQuery
      ? [
          {
            key: "query",
            label: "Open in Query",
            icon: CodeBracket,
            run: () => goto("query", { sql: query }),
          },
        ]
      : []),
    ...(query
      ? [
          {
            key: "copy",
            label: "Copy statement",
            icon: Copy,
            run: () => void copyText(query, "Statement copied"),
          },
        ]
      : []),
    // Both interrupts are destructive and ask different questions. Neither
    // belongs on the identity line as its suggested command.
    ...(offered?.cancel
      ? [
          {
            key: "cancel",
            label: "Cancel statement",
            icon: StopCircle,
            danger: true,
            run: () => stopping.cancel(session),
          },
        ]
      : []),
    ...(offered?.terminate
      ? [
          {
            key: "terminate",
            label: "Terminate session",
            icon: Cross,
            danger: true,
            run: () => stopping.terminate(session),
          },
        ]
      : []),
  ]

  return (
    <DetailFrame
      head={head}
      identity={
        <IdentityHeader
          label={`About session ${session.pid}`}
          className="animate-rise"
          logo={
            <ClientTile
              session={session}
              known={known}
              size="md"
              tone={concern === "long-blocked" ? "danger" : concern ? "warning" : undefined}
            />
          }
          title={<SessionTitle pid={session.pid} />}
          state={
            ended ? (
              <Status tone="stopped" label="Ended, shown as it was last seen" />
            ) : !live ? (
              <Status tone="unknown" label="Last seen, waiting for the session list" />
            ) : (
              <>
                <SessionState status={status} late={Boolean(concern)} />
                {stateSeconds(session) !== undefined && (
                  <span className="text-xs text-muted-foreground">
                    for <StateFigure session={session} />
                  </span>
                )}
                {session.self && <Tag>this dashboard</Tag>}
              </>
            )
          }
          facts={
            <>
              <Fact>
                <Who session={session} />
              </Fact>
              {session.client && <Fact className="truncate font-id">{session.client}</Fact>}
              {session.database && <Fact className="truncate font-id">{session.database}</Fact>}
              {session.connectedAt && (
                <Fact title={timestamp(session.connectedAt)}>
                  connected {timestamp(session.connectedAt)}
                </Fact>
              )}
            </>
          }
          menu={menu.length > 0 && <VerbMenu verbs={menu} label={`More for session ${pid}`} />}
        />
      }
    >
      {stopping.dialog}

      <DetailTabs label={`Views of session ${session.pid}`} views={views} tab={tab} onTab={setTab}>
        {tab === "activity" ? (
          <Activity session={session} ended={ended} />
        ) : (
          <Waits
            behind={behind}
            holding={holding}
            sessions={sessions ?? []}
            known={known}
            carried={carried}
          />
        )}
      </DetailTabs>
    </DetailFrame>
  )
}

/** The page's name on its identity line: the word and the id on one baseline, the id as the server spells it. */
function SessionTitle({ pid }: { pid: string }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      Session <span className="truncate font-id">{pid}</span>
    </span>
  )
}

/**
 * What the session is doing: its statement, whole, and the times the server
 * keeps for it. The verbs that act on the statement are the page's own, on
 * its identity line.
 */
function Activity({ session, ended }: { session: DbActivity; ended: boolean }) {
  const status = statusOf(session)
  const running = status === "active" || status === "blocked"
  return (
    <div className="space-y-8" data-slot="session-activity">
      <Panel aria-label="Statement">
        <PanelHeader title={running && !ended ? "Statement" : "Last statement"} />
        <PanelBody>
          {session.query ? (
            <Well className="max-h-96 overflow-auto text-hint leading-relaxed whitespace-pre-wrap">
              {session.query}
            </Well>
          ) : (
            <EmptyNote>The server reports no statement.</EmptyNote>
          )}
        </PanelBody>
      </Panel>
      <Panel aria-label="Timing">
        <PanelHeader title="Timing" />
        <PanelBody>
          <DetailList>
            {running && (
              <Detail label={status === "blocked" ? "Waiting for" : "Statement running for"}>
                <StateFigure session={session} />
              </Detail>
            )}
            {session.transactionSeconds !== undefined && (
              <Detail label="Transaction open for">
                <span className="numeric" title={timestamp(session.transactionStart)}>
                  {duration(session.transactionSeconds)}
                </span>
              </Detail>
            )}
            {session.idleSeconds !== undefined && (
              <Detail label="Idle for">
                <span className="numeric">{duration(session.idleSeconds)}</span>
              </Detail>
            )}
            {session.wait && (
              // The engine's own word for what the thread is doing: a lock it
              // waits on, or only a client that has not sent its next statement.
              <Detail label={status === "blocked" ? "Waiting on" : "Doing"} mono>
                {session.wait}
              </Detail>
            )}
            {/* The engine's own word for the state, where the shared one does not already say it. */}
            {status === "background" && session.state && (
              <Detail label="State" className="font-id">
                {session.state}
              </Detail>
            )}
          </DetailList>
        </PanelBody>
      </Panel>
    </div>
  )
}

/**
 * Who the session stands behind, and who stands behind it. Each is a way to
 * that session's own page; one the list does not hold — a prepared
 * transaction, another account's session — is named and says so.
 */
function Waits({
  behind,
  holding,
  sessions,
  known,
  carried,
}: {
  behind: string[]
  holding: string[]
  sessions: readonly DbActivity[]
  known: ReadonlyMap<string, KnownClient>
  carried: { tab: string | null; state: string | null }
}) {
  if (behind.length === 0 && holding.length === 0) {
    return <EmptyNote>It waits on nothing, and nothing waits on it.</EmptyNote>
  }
  return (
    <div className="space-y-8" data-slot="session-waits">
      {behind.length > 0 && (
        <Others
          title="Blocked by"
          pids={behind}
          sessions={sessions}
          known={known}
          carried={carried}
        />
      )}
      {holding.length > 0 && (
        <Others
          title="Blocking"
          pids={holding}
          sessions={sessions}
          known={known}
          carried={carried}
        />
      )}
    </div>
  )
}

function Others({
  title,
  pids,
  sessions,
  known,
  carried,
}: {
  title: string
  pids: string[]
  sessions: readonly DbActivity[]
  known: ReadonlyMap<string, KnownClient>
  carried: { tab: string | null; state: string | null }
}) {
  const { id } = useDatabase()
  return (
    <Panel aria-label={title}>
      <PanelHeader
        title={title}
        actions={<span className="numeric text-hint">{pids.length}</span>}
      />
      <PanelBody flush>
        <CompactList>
          {pids.map((pid) => {
            const other = sessions.find((session) => session.pid === pid)
            return (
              <li key={pid}>
                <Link
                  // The waits it was opened from are what its reader follows.
                  href={sessionHref(id, pid, { ...carried, tab: "waits" })}
                  aria-label={`Open session ${pid}`}
                  className={cn(
                    "mx-2 flex h-12 min-w-0 items-center gap-3 rounded-md px-3 focus-ring-inset transition-colors hover:bg-row-hover",
                  )}
                >
                  {other ? <ClientTile session={other} known={known} /> : <DbClientMark />}
                  <span className="shrink-0 font-id text-xs">{pid}</span>
                  <span className="min-w-0 flex-1 truncate text-xs">
                    {other ? (
                      <Who session={other} />
                    ) : (
                      <span className="text-muted-foreground">not in the session list</span>
                    )}
                  </span>
                  {other && (
                    <span className="flex shrink-0 items-center gap-3 text-xs">
                      <SessionState status={statusOf(other)} late={Boolean(concernOf(other))} />
                      {/* On a phone the row keeps who it is: how long is on its own page. */}
                      <span className="max-sm:hidden">
                        <StateFigure session={other} />
                      </span>
                    </span>
                  )}
                </Link>
              </li>
            )
          })}
        </CompactList>
      </PanelBody>
    </Panel>
  )
}
