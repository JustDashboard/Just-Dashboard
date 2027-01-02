"use client"

import { gauge, sqlSample } from "@/components/database/home/samples"
import { useSamples } from "@/components/database/home/use-samples"
import { BlockedState, SectionFrame } from "@/components/database/kit"
import { tallySessions } from "@/components/database/ops/performance-activity"
import { formerSheetHref } from "@/components/database/ops/performance-address"
import { readActivity } from "@/components/database/ops/performance-api"
import { FileView, MergesView, PartsView } from "@/components/database/ops/performance-engine"
import { type LiveSessions } from "@/components/database/ops/performance-figures"
import { StatementHistoryView } from "@/components/database/ops/performance-history"
import { IndexesView } from "@/components/database/ops/performance-indexes"
import { LocksView } from "@/components/database/ops/performance-locks"
import { OverviewView } from "@/components/database/ops/performance-overview"
import { ServerDown, isDown } from "@/components/database/ops/performance-parts"
import { ReplicationView } from "@/components/database/ops/performance-replication"
import { activityKey } from "@/components/database/ops/performance-lists"
import { SessionsView } from "@/components/database/ops/performance-sessions"
import { StatementsView } from "@/components/database/ops/performance-statements"
import { StatementsSetupHost } from "@/components/database/ops/statements-setup"
import { TablesView } from "@/components/database/ops/performance-tables"
import type { DbServerStats } from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"
import { ErrorState, Notice } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { ViewTabs } from "@/components/tabs"
import { TabsContent } from "@/components/ui/tabs"
import { usePoll } from "@/hooks/use-poll"
import { useRouter } from "next/navigation"
import { useEffect, useMemo } from "react"
import { capitalize } from "@/components/database/kit/figures"

type View =
  | "overview"
  | "file"
  | "sessions"
  | "locks"
  | "statements"
  | "history"
  | "tables"
  | "indexes"
  | "parts"
  | "merges"
  | "replication"

export function SqlPerformance() {
  const { status } = useDatabase()
  return (
    <SectionFrame section="performance">
      <StatementsSetupHost>
        {isDown(status.state) ? <ServerDown what="Performance" /> : <Answering key="answering" />}
      </StatementsSetupHost>
    </SectionFrame>
  )
}

/** How often the session list is read while the page is open. */
const SESSIONS_EVERY_MS = 5000

/** One live session list supplies the views and their counts. */
function useLiveSessions(id: number, enabled: boolean) {
  // Named, so a session's own page and this list are one request and one
  // answer: a session opens on what the list already held.
  const poll = usePoll((signal) => readActivity(id, signal), SESSIONS_EVERY_MS, [id], {
    enabled,
    key: activityKey(id),
    retainOnChange: true,
  })
  const { data, error } = poll
  const live = useMemo<LiveSessions | undefined>(() => {
    // A list whose poll has failed since is the reading before: the server's
    // own counters, which are still arriving, are the truer figure then.
    const tally = error ? undefined : tallySessions(data)
    return tally ? { tally } : undefined
  }, [data, error])
  return { activity: poll, live }
}

function Answering() {
  const { id, engine, param, href } = useDatabase()
  const router = useRouter()
  const analytic = engine.can("clickhouseViews")
  const { activity, live } = useLiveSessions(id, engine.can("sessions") && !analytic)
  const stats = useSamples<DbServerStats>(
    id,
    sqlSample,
    engine.can("stats"),
    engine.can("stats") && !engine.can("fileBased"),
  )

  const objects = engine.nouns.objects
  const views = useMemo<{ id: View; label: string }[]>(
    () => [
      // A file has no rates to chart: its Overview would be six flat lines.
      ...(engine.can("stats") && !engine.can("fileBased")
        ? [{ id: "overview" as const, label: "Overview" }]
        : []),
      ...(engine.can("sqliteFile") ? [{ id: "file" as const, label: "File" }] : []),
      ...(engine.can("sessions")
        ? [
            {
              id: "sessions" as const,
              label: engine.can("clickhouseViews") ? "Running queries" : "Sessions",
            },
          ]
        : []),
      ...(engine.can("locks") ? [{ id: "locks" as const, label: "Locks" }] : []),
      ...(engine.can("statements") ? [{ id: "statements" as const, label: "Statements" }] : []),
      ...(engine.can("statementHistory")
        ? [{ id: "history" as const, label: "Statement history" }]
        : []),
      ...(engine.can("tableStats") ? [{ id: "tables" as const, label: capitalize(objects) }] : []),
      ...(engine.can("indexStats") ? [{ id: "indexes" as const, label: "Indexes" }] : []),
      ...(engine.can("clickhouseViews")
        ? [
            { id: "parts" as const, label: "Parts" },
            { id: "merges" as const, label: "Merges" },
          ]
        : []),
      ...(engine.can("replication") ? [{ id: "replication" as const, label: "Replication" }] : []),
    ],
    [engine, objects],
  )
  const wanted = param("view")
  const view: View | undefined = views.some((entry) => entry.id === wanted)
    ? (wanted as View)
    : views[0]?.id
  const scope = param("scope")
  const open = (next: View) => {
    if (next === view) return
    // Only the query changes. Give this list its history entry before a
    // row can open a detail page. A second router.push could interrupt
    // the first and send Back past the list to the previous view.
    const to = href("performance", {
      ...(next === views[0].id ? {} : { view: next }),
      ...(scope && (next === "tables" || next === "indexes") ? { scope } : {}),
    })
    window.history.pushState(null, "", to)
  }

  // A statement, a table and a session were each a sheet over their list,
  // opened by a key of this address. Each is a page now, and the address
  // that opened the sheet goes to it — replaced, so Back is not the sheet.
  // A string or nothing: it is what the effect below is keyed on.
  const former = formerSheetHref(id, view, { get: (name) => param(name) || null })
  useEffect(() => {
    if (former) router.replace(former)
  }, [former, router])

  const samples = stats.samples
  const answer = stats.answer
  const unread = stats.error && samples.length === 0 ? stats.error : undefined
  const refused = answer && !answer.supported ? answer : undefined
  // The filters count the sessions the account can list. A sampled server
  // total can be older, or include sessions this account cannot inspect.
  const sessions =
    !activity.error && activity.data?.supported ? activity.data.sessions.length : undefined
  const waiting = live ? live.tally.waiting : gauge(samples, "sessionsWaiting")
  const merging = gauge(samples, "runningMerges")
  const count = (entry: View): number | undefined =>
    entry === "sessions"
      ? analytic
        ? gauge(samples, "runningQueries")
        : sessions
      : entry === "locks"
        ? waiting || undefined
        : entry === "merges"
          ? merging || undefined
          : undefined

  // The page it is on its way to draws itself: this one holds its shape.
  if (former) return <LoadingPanel plain rows={8} />

  if (!view) {
    return (
      <BlockedState engine={engine} thing="performance readings">
        This server&apos;s engine reports none of what this page reads.
      </BlockedState>
    )
  }

  return (
    <>
      {refused && (
        <Notice title="This server's statistics are not available">
          <p className="wrap-anywhere">{refused.reason}</p>
        </Notice>
      )}
      {unread && (
        <ErrorState what="the server's statistics" error={unread} onRetry={stats.refresh} />
      )}

      <ViewTabs
        pageViews
        hideWhenSingle
        label="Performance views"
        value={view}
        onValueChange={open}
        views={views.map((entry) => ({
          key: entry.id,
          label: entry.label,
          count: count(entry.id),
        }))}
      >
        <TabsContent value={view}>
          {view === "overview" ? (
            <OverviewView
              samples={samples}
              stats={answer}
              loading={stats.loading}
              error={stats.error}
              hours={stats.hours}
              onHours={stats.setHours}
              retentionHours={stats.retentionHours}
              activity={engine.can("sessions") && !analytic ? activity : undefined}
            />
          ) : view === "file" ? (
            <FileView />
          ) : view === "sessions" ? (
            <SessionsView activity={activity} />
          ) : view === "locks" ? (
            <LocksView activity={activity} />
          ) : view === "statements" ? (
            <StatementsView />
          ) : view === "history" ? (
            <StatementHistoryView />
          ) : view === "tables" ? (
            <TablesView />
          ) : view === "indexes" ? (
            <IndexesView />
          ) : view === "parts" ? (
            <PartsView />
          ) : view === "merges" ? (
            <MergesView />
          ) : (
            <ReplicationView />
          )}
        </TabsContent>
      </ViewTabs>
    </>
  )
}
