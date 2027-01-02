"use client"

import { useMemo } from "react"
import { ApiError } from "@/lib/api"
import { useComparisonTable } from "@/hooks/use-comparison-table"
import { useBreakpoint } from "@/lib/breakpoints"
import { relativeTime, timestamp } from "@/lib/format"
import type { AttackSummary, Exposure, LoginHistory, LoginSession } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useNow } from "@/hooks/use-now"
import type { PollState } from "@/hooks/use-poll"
import type { Finding } from "@/components/finding-list"
import { NeedsAttention } from "@/components/security/attention"
import { Section } from "@/components/section"
import { useBlockAddress, useEndSession } from "@/components/security/logins-actions"
import {
  howWords,
  idleWords,
  isAddress,
  loginFindings,
  refusedBy,
  sessionEndPath,
  sessionFrom,
  YOUR_ADDRESS,
  type LoginFinding,
} from "@/components/security/logins-reading"
import {
  WaitingItems,
  WaitingRows,
  LIST_ROW,
  LoginList,
  LoginTable,
  NothingRow,
  TABLE_ROW,
  noRecord,
} from "@/components/security/logins-table"
import { Address } from "@/components/security/marks"
import { ErrorState } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { InitialsMark } from "@/components/user-avatar"

/** Where the SSH settings open on the directive a finding is about. */
const SSH_SETTING = (key: string) => `/security/ssh?tab=settings&setting=${key}`

/**
 * Who is on now: the findings about this moment, then the sessions as a
 * table read down its columns. The reader's own session is marked, and the
 * dashboard's own terminals are named as such, since both are sessions on
 * the host and neither is an intruder.
 */
export function SessionsView({
  sessions,
  history,
  summary,
  exposure,
  denied,
  admin,
  onBlocked,
}: {
  sessions: PollState<LoginSession[]>
  history: PollState<LoginHistory>
  summary: PollState<AttackSummary>
  exposure: Exposure | undefined
  denied: string[]
  admin: boolean
  onBlocked: () => void
}) {
  const now = useNow(60_000)
  const ending = useEndSession(sessions.refresh)
  const blocking = useBlockAddress(onBlocked)
  const found = useMemo(
    () =>
      loginFindings({
        sessions: sessions.data,
        history: history.data,
        historyError: noRecord(history.error) ? history.error?.message : undefined,
        summaryError:
          admin && noRecord(summary.error) && summary.error instanceof ApiError
            ? summary.error.message
            : undefined,
        exposure,
        now,
      }),
    [sessions.data, history.data, history.error, summary.error, admin, exposure, now],
  )
  const findings = found.map((finding) => findingRow(finding, { ending, blocking, denied, admin }))

  return (
    <>
      <NeedsAttention findings={findings} slot="login-findings" />
      {/* No count: the tab and the line's state both carry it. */}
      <Section title="Signed in now">
        <SessionsTable poll={sessions} end={ending} />
      </Section>
      {ending.dialog}
    </>
  )
}

/** A finding with the one button that answers it: End, Block, or the SSH setting. */
function findingRow(
  finding: LoginFinding,
  {
    ending,
    blocking,
    denied,
    admin,
  }: {
    ending: ReturnType<typeof useEndSession>
    blocking: ReturnType<typeof useBlockAddress>
    denied: string[]
    admin: boolean
  },
): Finding {
  const { session, address } = finding
  const endable = session && sessionEndPath(session) && ending.may ? session : undefined
  const blockable =
    address && blocking.may && !refusedBy(address, denied) && !blocking.blocked.includes(address)
      ? address
      : undefined
  const end = endable && { label: "End", onClick: () => void ending.end(endable) }
  const block = blockable && {
    label: "Block",
    pending: blocking.blocking === blockable,
    onClick: () => blocking.block(blockable),
  }
  const action = (() => {
    switch (finding.kind) {
      case "breach":
        return end || block || undefined
      // SSH's configuration is an administrator's read: a reader without it
      // is not sent to a page that refuses it. ListenAddress is not a setting
      // the page edits, so the SSH page itself is where its listeners are read.
      case "public":
        return end || (admin ? { label: "SSH", href: "/security/ssh" } : undefined)
      case "root-password":
        return admin ? { label: "Settings", href: SSH_SETTING("permitrootlogin") } : undefined
      case "first":
        return end || block || undefined
      case "record":
      case "failed-record":
        return admin ? { label: "Packages", href: "/packages" } : undefined
    }
  })()
  return {
    id: finding.id,
    level: finding.level,
    title: finding.title,
    // The title stands alone on its line; the whole sentence, with the
    // address, is what pressing it opens.
    summary: finding.title,
    detail: finding.sentence,
    action,
  }
}

// Leave room for the network mark and all 15 characters of an IPv4 address.
const COLUMNS =
  "grid-cols-[minmax(0,1fr)_minmax(9.5rem,1.1fr)_5.5rem_7rem_6.5rem_4.5rem_minmax(0,1fr)_3rem]"
const ROW_HEIGHT = "h-12"
const ITEM_HEIGHT = "min-h-22"

const HEADING = [
  { label: "Account" },
  { label: "From" },
  { label: "Terminal" },
  { label: "How" },
  { label: "Since" },
  { label: "Idle" },
  { label: "Running" },
  { label: "Actions", hidden: true },
]

function SessionsTable({
  poll,
  end,
}: {
  poll: PollState<LoginSession[]>
  end: ReturnType<typeof useEndSession>
}) {
  const [measure, fits] = useComparisonTable(54)
  const wide = useBreakpoint("lg") && fits
  const { data, error, refresh } = poll
  if (error && !data)
    return <ErrorState error={error} onRetry={refresh} retryable what="sessions" />
  return (
    <div ref={measure} className="min-w-0">
      {!wide ? (
        <LoginList label="Signed in now" className="@container/sessions">
          {!data ? (
            <WaitingItems rows={2} height={ITEM_HEIGHT} />
          ) : data.length === 0 ? (
            <li className={cn(LIST_ROW, ITEM_HEIGHT, "text-body text-muted-foreground")}>
              Nobody is signed in.
            </li>
          ) : (
            data.map((session, i) => (
              <SessionItem key={sessionKey(session, i)} session={session} end={end} />
            ))
          )}
        </LoginList>
      ) : (
        <LoginTable label="Signed in now" columns={COLUMNS} heading={HEADING} busy={!data}>
          {!data ? (
            <WaitingRows rows={2} height={ROW_HEIGHT} columns={COLUMNS} cells={7} />
          ) : data.length === 0 ? (
            <NothingRow height={ROW_HEIGHT}>Nobody is signed in.</NothingRow>
          ) : (
            <div role="rowgroup">
              {data.map((session, i) => (
                <SessionRow key={sessionKey(session, i)} session={session} end={end} />
              ))}
            </div>
          )}
        </LoginTable>
      )}
    </div>
  )
}

const sessionKey = (session: LoginSession, i: number) =>
  `${session.id ?? session.pid ?? i}:${session.user}:${session.tty}`

function Account({ session }: { session: LoginSession }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5 @max-xs/sessions:flex-wrap @max-xs/sessions:gap-y-0">
      <InitialsMark name={session.user} className="size-6" />
      <span className="truncate font-id text-body text-foreground">{session.user}</span>
      {session.you && <Tag className="shrink-0">{YOUR_ADDRESS}</Tag>}
    </span>
  )
}

function From({ session }: { session: LoginSession }) {
  const from = sessionFrom(session)
  return isAddress(from) ? (
    <Address ip={from} className="max-w-full" />
  ) : (
    <span className="truncate text-muted-foreground">{from}</span>
  )
}

function EndButton({
  session,
  end,
}: {
  session: LoginSession
  end: ReturnType<typeof useEndSession>
}) {
  // A session with neither a process nor logind's id cannot be ended; the
  // cell stays. One whose leader has gone is ended by its id.
  if (!end.may || !sessionEndPath(session)) return null
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={`End ${session.user}'s session on ${session.tty || "this server"}`}
      onClick={() => void end.end(session)}
    >
      End
    </Button>
  )
}

function SessionRow({
  session,
  end,
}: {
  session: LoginSession
  end: ReturnType<typeof useEndSession>
}) {
  return (
    <div
      role="row"
      data-workspace-item={sessionKey(session, 0)}
      data-workspace-name={session.user}
      data-you={session.you || undefined}
      className={cn(TABLE_ROW, ROW_HEIGHT, COLUMNS, "hover:bg-row-hover")}
    >
      <div role="cell" className="min-w-0">
        <Account session={session} />
      </div>
      <div role="cell" className="flex min-w-0 items-center">
        <From session={session} />
      </div>
      <div role="cell" className="min-w-0 truncate font-id text-muted-foreground">
        {session.tty || "—"}
      </div>
      <div role="cell" className="min-w-0 truncate text-muted-foreground" title={howWords(session)}>
        {howWords(session)}
      </div>
      <div
        role="cell"
        className="numeric min-w-0 truncate"
        title={session.loginTime ? timestamp(session.loginTime) : undefined}
      >
        {session.loginTime ? relativeTime(session.loginTime) : "—"}
      </div>
      <div role="cell" className="numeric min-w-0 truncate text-muted-foreground">
        {idleWords(session)}
      </div>
      <div
        role="cell"
        className="min-w-0 truncate font-id text-muted-foreground"
        title={session.running}
      >
        {session.running || "—"}
      </div>
      <div role="cell" className="flex justify-end">
        <EndButton session={session} end={end} />
      </div>
    </div>
  )
}

function SessionItem({
  session,
  end,
}: {
  session: LoginSession
  end: ReturnType<typeof useEndSession>
}) {
  return (
    <li
      data-workspace-item={sessionKey(session, 0)}
      data-workspace-name={session.user}
      data-you={session.you || undefined}
      className={cn(
        LIST_ROW,
        ITEM_HEIGHT,
        // Keep End beside the account and let the source and terminal
        // use the full line beneath them when the words grow.
        "py-2 @max-xs/sessions:grid @max-xs/sessions:grid-cols-main-end @max-xs/sessions:gap-1",
        "[&_.truncate]:wrap-anywhere [&_.truncate]:whitespace-normal",
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1 @max-xs/sessions:contents">
        <span className="flex min-w-0 items-center gap-2 @max-xs/sessions:flex-col @max-xs/sessions:items-start @max-xs/sessions:gap-1">
          <Account session={session} />
          <span className="flex-1 @max-xs/sessions:hidden" />
          <span
            className="numeric shrink-0 text-hint text-muted-foreground"
            title={session.loginTime ? timestamp(session.loginTime) : undefined}
          >
            {session.loginTime ? relativeTime(session.loginTime) : ""}
          </span>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-8.5 text-hint text-muted-foreground @max-xs/sessions:col-span-full @max-xs/sessions:row-start-2 @max-xs/sessions:pl-0">
          <span className="min-w-0 truncate @max-xs/sessions:basis-full [&>*]:align-top">
            <From session={session} />
          </span>
          <span className="shrink-0 font-id">{session.tty}</span>
          {/* A session with no address is named by its way in already ("this
              dashboard"), and the way in again took the row a third line. */}
          {session.from.trim() && <span className="shrink-0">{howWords(session)}</span>}
          <span className="numeric shrink-0">{idleWords(session)}</span>
        </span>
        {session.running && (
          <span className="min-w-0 pl-8.5 font-id text-hint wrap-anywhere text-muted-foreground @max-xs/sessions:col-span-full @max-xs/sessions:row-start-3 @max-xs/sessions:pl-0">
            <span className="sr-only">Running </span>
            {session.running}
          </span>
        )}
      </span>
      <EndButton session={session} end={end} />
    </li>
  )
}
