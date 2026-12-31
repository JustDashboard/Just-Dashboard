"use client"

import Link from "next/link"
import { useMemo, useState } from "react"
import { ChevronDown, Notes, ShieldCheck, SignIn, Terminal, Warning } from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductGlyph, ProductLogo, processProduct } from "@/components/product-logo"
import { Row, RowList } from "@/components/row-list"
import { Address } from "@/components/security/marks"
import { EmptyState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ACCESS_ROW, useAccount } from "@/components/system-users/account-page"
import { AccountMark } from "@/components/system-users/marks"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { usePoll } from "@/hooks/use-poll"
import { del, get } from "@/lib/api"
import { plural, relativeTime } from "@/lib/format"
import type { AccountActivity, AccountHistory, AccountSession, AuditEntry } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * What the account is doing this minute. It draws nothing at all when the answer
 * is nothing, because most accounts on a server are not doing anything and a
 * panel saying so is one more thing to read past.
 */
export function ActivityPanel() {
  const { user, path, readOnly, query } = useAccount()
  const { confirm, dialog } = useConfirm()
  const { data, refresh } = usePoll(
    (signal) => get<AccountActivity>(`${path}/activity`, undefined, signal),
    15000,
    [path],
  )
  if (!data) return null
  const idle = data.sessions.length === 0 && data.processes === 0 && data.cronJobs === 0
  if (idle) return null

  // By its process, or by logind's id for a sign-in whose leader has gone: it
  // lists with no process, and logind still ends what its scope holds.
  const end = (session: AccountSession) =>
    confirm({
      title: "End this sign-in",
      confirmLabel: "End",
      description: <p>The shell gets the same hangup a dropped connection would send it.</p>,
      action: async (typed) => {
        const which = session.pid ? { pid: session.pid } : { session: session.id }
        try {
          await del(`${path}/sessions`, { confirm: typed, query: { ...query, ...which } })
        } finally {
          // Gone already (404) or still open (409): the list is read again
          // either way, as the Logins page's End does, so a row that has
          // ended does not stay until the next poll.
          refresh()
        }
      },
    })

  return (
    <Panel plain aria-label="Right now">
      <PanelHeader
        title="Right now"
        actions={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-hint text-muted-foreground">
            {data.processes > 0 && (
              <Link
                href={`/processes?user=${encodeURIComponent(user.username)}`}
                className="inline-flex items-center gap-1.5 rounded-sm focus-ring hover:text-foreground"
              >
                {data.busiest.map((process) => {
                  const product = processProduct(process.name)
                  return product ? <ProductGlyph key={process.pid} id={product} /> : null
                })}
                <span className="numeric">{plural(data.processes, "process", "processes")}</span>
              </Link>
            )}
            {data.cronJobs > 0 && (
              <Link
                href="/processes/scheduled"
                className="numeric rounded-sm focus-ring hover:text-foreground"
              >
                {plural(data.cronJobs, "scheduled job")}
              </Link>
            )}
          </span>
        }
      />
      {data.sessions.length > 0 && (
        <PanelBody flush>
          <RowList className="@container/access animate-rise">
            {data.sessions.map((session, index) => (
              <Row
                className={cn(
                  ACCESS_ROW,
                  "@max-3xs/access:wrap-anywhere @max-3xs/access:[&_.truncate]:whitespace-normal",
                )}
                key={session.pid ?? session.id ?? `${session.tty}-${index}`}
                leading={<ProductLogo size="sm" fallback={Terminal} />}
                title={
                  <span className="flex flex-wrap items-center gap-x-2">
                    {session.from ? <Address ip={session.from} /> : "On this machine"}
                    <span className="font-mono text-hint text-muted-foreground">{session.tty}</span>
                  </span>
                }
                subtitle={[
                  session.loginTime && `Since ${relativeTime(session.loginTime)}`,
                  session.idle && `idle ${session.idle}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                trailing={
                  !readOnly &&
                  (session.pid || session.id) && (
                    <Button size="xs" variant="outline" onClick={() => end(session)}>
                      End
                    </Button>
                  )
                }
              />
            ))}
          </RowList>
        </PanelBody>
      )}
      {dialog}
    </Panel>
  )
}

type Kind = "signin" | "failed" | "sudo" | "dashboard"

type HistoryEvent = {
  id: string
  at: number
  kind: Kind
  title: React.ReactNode
  detail?: React.ReactNode
  bad?: boolean
}

const KIND_MARK = {
  signin: SignIn,
  failed: Warning,
  sudo: ShieldCheck,
  dashboard: Notes,
} as const

const KIND_LABEL: Record<Kind, string> = {
  signin: "Sign-ins",
  failed: "Refused",
  sudo: "sudo",
  dashboard: "Dashboard",
}

/** The dashboard's own audit words for what it did to an account. */
const AUDIT_WORDS: Record<string, string> = {
  "system.user.create": "Account created",
  "system.user.update": "Account changed",
  "system.user.password.set": "Password set",
  "system.user.password.remove": "Password removed",
  "system.user.sudo.set": "sudo rule changed",
  "system.user.sudo.rule.remove": "sudo rule removed",
  "system.user.sshkey.add": "SSH key added",
  "system.user.sshkey.update": "SSH key changed",
  "system.user.sshkey.remove": "SSH key revoked",
  "system.user.sshkey.import": "SSH keys imported",
  "system.user.sshkey.generate": "SSH key generated",
  "system.user.sshkey.copy": "SSH key given to another account",
  "system.user.limits.set": "Limits changed",
  "system.user.session.end": "A sign-in was ended",
  "system.user.sessions.end": "Everything it was running was ended",
  "system.user.failed-attempts.reset": "Failed attempts cleared",
}

const SHOWN = 12

/**
 * Who got in, who was refused, what they ran as root and what the dashboard did,
 * as one line of time. The server keeps these in four different places, and the
 * question is one question: what happened to this account.
 *
 * It is a view of the account's page, so it has no title of its own: the chips
 * that narrow it stand where a title would, with how many events there are at
 * the line's end. An account with nothing on record is drawn as itself with one
 * sentence saying what would be here.
 */
export function HistoryPanel() {
  const { user, path } = useAccount()
  const [kind, setKind] = useState<Kind | "all">("all")
  const [more, setMore] = useState(false)
  const { data, error } = usePoll(
    (signal) => get<AccountHistory>(`${path}/history`, undefined, signal),
    60000,
    [path],
  )
  const { data: audit } = usePoll(
    (signal) =>
      get<{ entries: AuditEntry[] }>(
        "/audit/",
        { action_prefix: "system.user", limit: 300 },
        signal,
      ),
    60000,
    [],
  )

  const events = useMemo<HistoryEvent[]>(() => {
    const out: HistoryEvent[] = []
    for (const login of data?.logins ?? []) {
      if (!login.loginTime) continue
      out.push({
        id: `in-${login.loginTime}-${login.tty}`,
        at: new Date(login.loginTime).getTime(),
        kind: "signin",
        title: login.active ? "Signed in, still here" : "Signed in",
        detail: login.from && <Address ip={login.from} />,
      })
    }
    for (const failed of data?.failed ?? []) {
      if (!failed.loginTime) continue
      out.push({
        id: `no-${failed.loginTime}-${failed.tty}`,
        at: new Date(failed.loginTime).getTime(),
        kind: "failed",
        title: "Sign-in refused",
        detail: failed.from && <Address ip={failed.from} />,
        bad: true,
      })
    }
    for (const event of data?.sudo ?? []) {
      out.push({
        id: `sudo-${event.at}-${event.command}`,
        at: new Date(event.at).getTime(),
        kind: "sudo",
        title: event.failed ? `sudo refused: ${event.reason}` : "Ran as " + event.runAs,
        detail: <span className="truncate font-mono">{event.command}</span>,
        bad: event.failed,
      })
    }
    for (const entry of audit?.entries ?? []) {
      if (!entry.target.split(",").includes(user.username)) continue
      out.push({
        id: `audit-${entry.id}`,
        at: new Date(entry.ts).getTime(),
        kind: "dashboard",
        title: AUDIT_WORDS[entry.action] ?? entry.action.replace(/^system\.user\./, ""),
        detail: entry.username && `by ${entry.username}`,
        bad: !entry.success,
      })
    }
    return out.filter((e) => !Number.isNaN(e.at)).sort((a, b) => b.at - a.at)
  }, [data, audit, user.username])

  const counts = (name: Kind) => events.filter((e) => e.kind === name).length
  const present = (Object.keys(KIND_LABEL) as Kind[]).filter((name) => counts(name) > 0)
  const filtered = kind === "all" ? events : events.filter((e) => e.kind === kind)
  const shown = more ? filtered : filtered.slice(0, SHOWN)

  return (
    <Panel plain aria-label="History" className="pb-6">
      {events.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-hairline pb-3">
          <ChipStrip aria-label="Show">
            <FilterChip selected={kind === "all"} onClick={() => setKind("all")}>
              All <ChipCount>{events.length}</ChipCount>
            </FilterChip>
            {present.length > 1 &&
              present.map((name) => (
                <FilterChip key={name} selected={kind === name} onClick={() => setKind(name)}>
                  {KIND_LABEL[name]} <ChipCount>{counts(name)}</ChipCount>
                </FilterChip>
              ))}
          </ChipStrip>
          <span className="numeric text-hint text-muted-foreground">
            {plural(filtered.length, "event")}
          </span>
        </div>
      )}
      <PanelBody flush>
        {!data && !error ? (
          <LoadingRows rows={6} />
        ) : shown.length === 0 ? (
          <EmptyState
            mark={<AccountMark user={user} size="lg" />}
            title={`Nothing on record for ${user.username}`}
            description="Its sign-ins, the ones that were refused, what it ran as root and what was changed here appear as they happen."
          />
        ) : (
          <ol className="@container/history animate-rise">
            {shown.map((event) => {
              const Mark = KIND_MARK[event.kind]
              return (
                <li
                  key={event.id}
                  data-slot="history-row"
                  className="flex min-w-0 items-center gap-3 border-b border-hairline py-2 text-body last:border-b-0 @max-3xs/history:grid @max-3xs/history:grid-cols-start-main @max-3xs/history:gap-y-1 @max-3xs/history:wrap-anywhere @max-3xs/history:[&_.truncate]:whitespace-normal"
                >
                  <Mark
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0",
                      event.bad ? "text-warning" : "text-muted-foreground",
                    )}
                  />
                  <span className={cn("shrink-0", event.bad && "text-warning")}>{event.title}</span>
                  <span className="flex min-w-0 flex-1 items-center text-hint text-muted-foreground @max-3xs/history:col-span-full">
                    {event.detail}
                  </span>
                  <span className="numeric shrink-0 text-hint text-muted-foreground @max-3xs/history:col-span-full">
                    {relativeTime(new Date(event.at).toISOString())}
                  </span>
                </li>
              )
            })}
          </ol>
        )}
        {filtered.length > SHOWN && (
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={more}
            onClick={() => setMore((value) => !value)}
            className="mt-2 text-muted-foreground"
          >
            {more ? "Fewer" : `${filtered.length - SHOWN} more`}
            <ChevronDown aria-hidden className={cn("size-3", more && "rotate-180")} />
          </Button>
        )}
      </PanelBody>
    </Panel>
  )
}
