"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { Fact } from "@/components/fact-line"
import { RefreshClockwise, SignIn } from "@/components/icons"
import { get } from "@/lib/api"
import { relativeTime, timestamp } from "@/lib/format"
import type { MetricsState } from "@/lib/metrics/store"
import type { AttackSummary, BlocksView, LoginHistory, LoginSession } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useBelow } from "@/lib/breakpoints"
import { useViewState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { useMetricsValue } from "@/hooks/use-metrics"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useDetailTab } from "@/components/detail-page"
import { IdentityHeader } from "@/components/identity-header"
import { deniedSources } from "@/components/network/firewall-reading"
import { Page, PageContext } from "@/components/page"
import { platformProduct } from "@/components/product-logo"
import { FailedView } from "@/components/security/logins-failed"
import { HistoryView } from "@/components/security/logins-history"
import {
  FAILED_WINDOWS,
  LOGIN_VIEWS,
  askedView,
  attemptsWords,
  signedInWords,
  unexpectedSession,
  windowWords,
  type LoginView,
} from "@/components/security/logins-reading"
import { SessionsView } from "@/components/security/logins-sessions"
import { HISTORY_PAGE, noRecord } from "@/components/security/logins-table"
import { ReadingView, ViewHead, ViewBody } from "@/components/security/view-frame"
import { Address } from "@/components/security/marks"
import { useSecurity } from "@/components/security/security-context"
import { Status } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import { Tabs } from "@/components/ui/tabs"
import { VerbMenu } from "@/components/verbs"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"

const hostOf = (state: MetricsState) => state.host

/**
 * Who is on this machine, who got in, and who is trying: three views of the
 * host's own login accounting under the line that says how things stand.
 *
 * Sessions is the default because "who is on now" is the question asked
 * first, and the findings stand at its head because they are about the same
 * moment. History and Failed attempts are long, searched tables that each
 * want the window's height and their heading held at the top as they scroll,
 * so they are views rather than sections of one page. Failed attempts is
 * offered to administrators only: a name typed at a login prompt is
 * sometimes a password.
 */
export function LoginsPanels() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const { firewall, refreshFirewall, exposure } = useSecurity()
  const host = useMetricsValue(hostOf)
  const search = useSearchParams()

  const views: readonly LoginView[] = admin ? LOGIN_VIEWS : ["sessions", "history"]
  const [asked, setTab, seen] = useDetailTab(views)
  // Until the effect below rewrites it, an old `?failed=1` is drawn as the
  // view it now names, so the page does not open on Sessions for a frame.
  const legacy = admin && search.get("failed") === "1" && !search.get("tab")
  const tab: LoginView = legacy ? "failed" : asked
  const visited = legacy ? new Set<LoginView>([...seen, "failed"]) : seen
  // The old address of the failed listing (`?failed=1`) is Failed attempts now.
  useEffect(() => {
    if (search.get("failed") !== "1") return
    const url = new URL(window.location.href)
    url.searchParams.delete("failed")
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
    if (askedView(search) === "failed" && !search.get("tab")) setTab("failed")
  }, [search, setTab])

  const [limit, setLimit] = useState(HISTORY_PAGE)
  // The shorter page stands while the longer one is read, so "Older" adds
  // rows under the reader rather than emptying the table first.
  const [seed, setSeed] = useState<LoginHistory>()
  const [hours, setHours] = useViewState<number>("security.logins.window", 168)
  const windowHours = (FAILED_WINDOWS as readonly number[]).includes(hours) ? hours : 168

  const sessions = usePoll(
    (signal) => get<LoginSession[]>("/ssh-sessions", undefined, signal),
    10_000,
  )
  const history = usePoll(
    (signal) => get<LoginHistory>("/logins/history", { limit }, signal),
    60_000,
    [limit],
    { seed },
  )
  const summary = usePoll<AttackSummary>(
    (signal) => get("/logins/attackers", { hours: windowHours, top: 100 }, signal),
    120_000,
    [windowHours],
    { enabled: admin },
  )
  // What already refuses an address is only asked once the view that shows
  // it is opened: three engines are read for it.
  const blocks = usePoll<BlocksView>(
    (signal) => get("/security/blocks", undefined, signal),
    30_000,
    [],
    { enabled: admin && visited.has("failed") },
  )
  const denied = useMemo(() => deniedSources(firewall), [firewall])

  const refresh = useCallback(() => {
    sessions.refresh()
    history.refresh()
    summary.refresh()
    blocks.refresh()
    refreshFirewall()
  }, [sessions, history, summary, blocks, refreshFirewall])

  const failedCount = summary.data?.addresses
  const compact = useBelow("lg")
  return (
    <Workspace name="Logins" memory openItems={false} refresh={refresh}>
      <Page fill="workspace" under>
        {/* Each reading scrolls under the fixed header so table headings stay reachable. */}
        <ViewHead>
          <PageContext title="Logins" />
          <LoginsIdentity
            hostname={host?.hostname}
            platform={host?.platform}
            sessions={sessions}
            history={history}
            summary={summary}
            admin={admin && !compact}
            refresh={refresh}
          />
        </ViewHead>
        <ViewBody>
          <Tabs
            pageViews
            value={tab}
            onValueChange={(next) => setTab(next)}
            className="min-h-0 flex-1"
          >
            <ViewTabList
              label="Views of the login record"
              trailing={
                admin && compact && tab !== "failed" ? (
                  <button
                    type="button"
                    // Its words end where the views' do, which keep a scrollbar's room.
                    // At large text the picker leaves a column one word wide, so the
                    // reading takes the line under it and starts where the picker does.
                    className="ml-auto min-h-11 min-w-0 flex-[1_1_9rem] rounded-md text-right text-hint text-balance wrap-anywhere text-muted-foreground focus-ring hover:underline md:[scrollbar-gutter:stable] md:overflow-hidden @max-2xs/view-controls:text-left"
                    onClick={() => setTab("failed")}
                  >
                    <FailedSummary summary={summary} />
                  </button>
                ) : undefined
              }
              views={[
                { key: "sessions", label: "Sessions", count: sessions.data?.length, countRoom: 2 },
                { key: "history", label: "History" },
                ...(admin
                  ? [
                      {
                        key: "failed" as const,
                        label: "Failed attempts",
                        count: failedCount,
                        countRoom: 3 as const,
                      },
                    ]
                  : []),
              ]}
              value={tab}
            />
            <ReadingView value="sessions" open={tab === "sessions"}>
              <SessionsView
                sessions={sessions}
                history={history}
                summary={summary}
                exposure={exposure}
                denied={denied}
                admin={admin}
                onBlocked={refreshFirewall}
              />
            </ReadingView>
            <ReadingView value="history" open={tab === "history"}>
              {visited.has("history") && (
                <HistoryView
                  history={history}
                  limit={limit}
                  onOlder={() => {
                    setSeed(history.data)
                    setLimit((n) => Math.min(n + HISTORY_PAGE, 2000))
                  }}
                />
              )}
            </ReadingView>
            {admin && (
              <ReadingView value="failed" open={tab === "failed"}>
                {visited.has("failed") && (
                  <FailedView
                    summary={summary}
                    blocks={blocks}
                    denied={denied}
                    hours={windowHours}
                    onHours={setHours}
                    onBlocked={() => {
                      refreshFirewall()
                      blocks.refresh()
                    }}
                  />
                )}
              </ReadingView>
            )}
          </Tabs>
        </ViewBody>
      </Page>
    </Workspace>
  )
}

/**
 * The line the page opens on: this server, how many are signed in, and a
 * second state only when one of them is not what anybody expects. Its facts
 * are the last login and the failed attempts in the window; the views under
 * it hold the rest.
 */
function LoginsIdentity({
  hostname,
  platform,
  sessions,
  history,
  summary,
  admin,
  refresh,
}: {
  hostname: string | undefined
  platform: string | undefined
  sessions: PollState<LoginSession[]>
  history: PollState<LoginHistory>
  summary: PollState<AttackSummary>
  admin: boolean
  refresh: () => void
}) {
  const list = sessions.data
  const records = history.data?.records
  const odd = list && unexpectedSession(list, records)
  const latest = records?.find((record) => record.kind === "login" && record.loginTime)
  const waiting = !list && !sessions.error
  return (
    <IdentityHeader
      mark={platformProduct(platform)}
      fallback={SignIn}
      label="Logins on this server"
      title={<span className="truncate">{hostname || "This server"}</span>}
      loading={waiting}
      state={
        list ? (
          <>
            <Status
              tone={list.length > 0 ? "running" : "stopped"}
              label={signedInWords(list.length)}
            />
            {odd && (
              <Status
                tone="warning"
                label={odd.why === "root" ? "root from the internet" : "new address"}
              />
            )}
          </>
        ) : sessions.error ? (
          <Status tone="warning" label="Sessions unread" />
        ) : (
          true
        )
      }
      facts={
        waiting ? undefined : (
          <>
            <Fact>
              {latest ? (
                <span className="inline-flex min-w-0 items-center gap-1.5 align-top">
                  <span>last login</span>
                  <span className="font-id text-foreground">{latest.user}</span>
                  <span className="numeric" title={timestamp(latest.loginTime)}>
                    {relativeTime(latest.loginTime)}
                  </span>
                  {latest.from && (
                    <>
                      <span>from</span>
                      <Address ip={latest.from} className="text-foreground" />
                    </>
                  )}
                </span>
              ) : noRecord(history.error) ? (
                <span>no login record this server can read</span>
              ) : history.error && !history.data ? (
                <span className="text-warning">login record unread</span>
              ) : history.data ? (
                <span>no login on record</span>
              ) : (
                <span>reading the login record</span>
              )}
            </Fact>
            {admin && (
              <Fact>
                <FailedSummary summary={summary} />
              </Fact>
            )}
          </>
        )
      }
      command={<WorkspaceHelp compact />}
      menu={
        <VerbMenu
          label="Logins actions"
          verbs={[{ key: "refresh", label: "Refresh", icon: RefreshClockwise, run: refresh }]}
        />
      }
    />
  )
}

/** The switcher counts source addresses. This reading counts attempts,
 * including the window and a lower bound when the record was capped. */
function FailedSummary({ summary }: { summary: PollState<AttackSummary> }) {
  const attacks = summary.data
  return attacks ? (
    <span className="numeric">
      <span className={cn(attacks.attempts > 0 && "text-foreground")}>
        {attemptsWords(attacks)}
      </span>{" "}
      failed {attacks.attempts === 1 ? "attempt" : "attempts"} in {windowWords(attacks.windowHours)}
    </span>
  ) : noRecord(summary.error) ? (
    <span>no failed-login record</span>
  ) : summary.error ? (
    <span className="text-warning">failed attempts unread</span>
  ) : (
    <span>counting failed attempts</span>
  )
}
