"use client"

import { useMemo } from "react"
import Link from "@/components/link"
import { TextLink } from "@/components/inline-link"
import { Connection } from "@/components/icons"
import { LogoGlyph } from "@/components/logo"
import { ProductGlyph, hasProductLogo } from "@/components/product-logo"
import { ProjectFavicon } from "@/components/project-mark"
import { duration, plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { PollState } from "@/hooks/use-poll"
import { RankList, RankSkeleton, type RankItem } from "@/components/rank-list"
import { Bone } from "@/components/bone"
import { ErrorState } from "@/components/state"
import { Block } from "@/components/database/home/blocks"
import { clientOf, type KnownClient } from "@/components/database/clients"
import { useKnownClients } from "@/components/database/use-known-clients"
import {
  clientGroups,
  stateSeconds,
  statusOf,
  type ClientGroup,
} from "@/components/database/ops/performance-activity"
import type {
  DbActivity,
  DbActivityResponse,
  DbServerStats,
  DbSessionStatus,
} from "@/components/database/ops/performance-types"
import { NotAvailable } from "./performance-parts"
import { useDatabase } from "@/components/database/shell/database-context"
import { staleOf } from "@/components/database/kit/read"

/** How many clients the list names before the rest are counted. */
const SHOWN = 6

type Doing = Exclude<DbSessionStatus, "background">

/** What the sessions can be doing, in the order the session list reads them. */
const DOING: readonly { id: Doing; label: string; longest: string }[] = [
  { id: "active", label: "Running a statement", longest: "longest" },
  { id: "blocked", label: "Waiting on a lock", longest: "waiting up to" },
  { id: "idle_in_transaction", label: "Holding a transaction", longest: "open up to" },
  { id: "idle", label: "Connected, idle", longest: "idle up to" },
]

/**
 * Who is on the server right now and what they are doing: the four things a
 * session can be doing, each counted and a way to the sessions in it, over
 * the programs connected, what is wrong first and the dashboard's own pool
 * last. It is the session list read at a glance, so it moves with it.
 *
 * The four counts stand from the first paint, grey until the list lands, and
 * the clients wait as rows of their own height.
 */
export function NowBlock({
  activity,
  pool,
  ceiling,
}: {
  activity: PollState<DbActivityResponse>
  pool?: DbServerStats["pool"]
  /** The most sessions the server accepts, where it says. */
  ceiling?: number
}) {
  const { href } = useDatabase()
  const known = useKnownClients()
  const sessions = activity.data?.supported ? activity.data.sessions : undefined
  const groups = useMemo(() => clientGroups(sessions ?? []), [sessions])
  const doing = useMemo(() => doingOf(sessions ?? []), [sessions])
  const waiting = !activity.data
  const open = sessions?.length ?? 0
  // The dashboard's own row always stands, last: it carries the pool's
  // reading, which has nowhere else on the page to go.
  const own = groups.find((group) => group.self)
  const shown = own
    ? [...groups.filter((group) => !group.self).slice(0, SHOWN - 1), own]
    : groups.slice(0, SHOWN)

  const items = shown.map((group): RankItem => {
    const client = group.self
      ? {}
      : clientOf(group.named === "application" ? group.name : undefined, known)
    return {
      key: group.key,
      label: group.name,
      mono: false,
      mark: <ClientGlyph self={group.self} product={client.product} projectId={client.projectId} />,
      hint: kindOf(group, client.known),
      value: <ClientWords group={group} pool={group.self ? pool : undefined} />,
      href: client.known?.href,
      title: client.known?.href ? `Open ${client.known.name}` : undefined,
    }
  })

  return (
    <Block
      title="Right now"
      count={
        !sessions
          ? undefined
          : ceiling
            ? `${open.toLocaleString()} of ${ceiling.toLocaleString()} sessions`
            : plural(open, "session")
      }
      stale={staleOf(activity)}
      bodyClassName="space-y-4"
    >
      {activity.error && !activity.data ? (
        <ErrorState what="the sessions" error={activity.error} onRetry={activity.refresh} />
      ) : activity.data && !activity.data.supported ? (
        <NotAvailable title="The sessions cannot be listed" reason={activity.data.reason} />
      ) : (
        <>
          <ul
            aria-label="Doing"
            className="grid grid-cols-2 gap-x-3 gap-y-2 sm:gap-x-6 lg:grid-cols-4"
          >
            {DOING.map((state) => {
              const { count, longest } = doing[state.id]
              return (
                <li key={state.id} className="min-w-0">
                  <Link
                    href={href("performance", { view: "sessions", state: state.id })}
                    className="hit-area block min-w-0 rounded-sm text-body focus-ring hover:underline"
                  >
                    <span className="flex min-w-0 items-baseline gap-1.5 sm:gap-2">
                      <span
                        className={cn(
                          "numeric font-semibold",
                          count > 0 && state.id === "blocked" && "text-destructive",
                          count > 0 && state.id === "idle_in_transaction" && "text-warning",
                        )}
                      >
                        {waiting ? <Bone className="w-3" /> : count.toLocaleString()}
                      </span>
                      {/* Heard as "3 sessions Running a statement": the name is the words
                          seen, with the noun the figure counts (WCAG 2.5.3). */}
                      <span className="sr-only">{` ${count === 1 ? "session" : "sessions"} `}</span>
                      <span className="min-w-0 text-muted-foreground sm:truncate">
                        {state.label}
                      </span>
                    </span>
                    {/* Count and duration open the same sessions. Hold the space even
                        before a session has been in the state for a full second. */}
                    <span className="numeric block min-h-4 text-hint text-muted-foreground">
                      {longest !== undefined && longest >= 1
                        ? `${state.longest} ${duration(longest)}`
                        : ""}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
          <section aria-label="Connected" className="min-w-0">
            {waiting ? (
              <RankSkeleton rows={2} />
            ) : (
              <RankList items={items} emptyLabel="No session but the server's own is open." />
            )}
            {groups.length > SHOWN && (
              <p className="pt-1 text-hint text-muted-foreground">
                and{" "}
                <TextLink href={href("performance", { view: "sessions" })}>
                  {(groups.length - SHOWN).toLocaleString()} more
                </TextLink>
              </p>
            )}
          </section>
        </>
      )}
    </Block>
  )
}

/** How many sessions are in each state, and the longest any has been in it. */
function doingOf(sessions: readonly DbActivity[]) {
  const doing = Object.fromEntries(
    DOING.map((state) => [state.id, { count: 0, longest: undefined as number | undefined }]),
  ) as Record<Doing, { count: number; longest?: number }>
  for (const session of sessions) {
    const status = statusOf(session)
    if (status === "background" || session.self) continue
    const entry = doing[status]
    entry.count += 1
    const seconds = stateSeconds(session)
    if (seconds !== undefined) entry.longest = Math.max(entry.longest ?? 0, seconds)
  }
  return doing
}

/** A client as the program it is: the dashboard as its J, a deployment by its icon, or its product. */
function ClientGlyph({
  self,
  product,
  projectId,
}: {
  self?: boolean
  product?: string
  projectId?: number
}) {
  if (self) return <LogoGlyph small className="size-3.5 text-brand" />
  const known = hasProductLogo(product) ? product : undefined
  return (
    <ProjectFavicon
      projectId={projectId}
      className="size-3.5"
      fallback={
        known ? (
          <ProductGlyph id={known} />
        ) : (
          <Connection aria-hidden className="size-3.5 text-muted-foreground" />
        )
      }
    />
  )
}

/** What a client is, the way the map knows it, or the kind of name it gave. */
function kindOf(group: ClientGroup, known: KnownClient | undefined): string {
  if (group.self) return "Its own connections"
  if (known) return known.kind === "deployment" ? "Deployment" : "Container"
  return group.named === "account" ? "Account" : "Application"
}

/** A client's sessions in words: how many, and what the ones that are not idle are doing. */
function ClientWords({ group, pool }: { group: ClientGroup; pool?: DbServerStats["pool"] }) {
  const parts = [
    pool ? `${pool.open} of ${pool.maxOpen} pooled open` : plural(group.sessions, "session"),
    pool && pool.waitCount > 0 ? `waited for one ${plural(pool.waitCount, "time")}` : undefined,
    group.counts.active > 0 ? `${group.counts.active} running` : undefined,
    group.counts.blocked > 0 ? `${group.counts.blocked} waiting on a lock` : undefined,
    group.counts.idle_in_transaction > 0
      ? `${group.counts.idle_in_transaction} in a transaction`
      : undefined,
  ].filter(Boolean)
  return (
    <span
      className={cn(
        "font-normal",
        group.worst === "blocked" || group.worst === "long-blocked"
          ? "text-destructive"
          : group.worst && "text-warning",
      )}
    >
      {parts.join(" · ")}
    </span>
  )
}
