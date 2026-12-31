"use client"

import { useEffect } from "react"
import { get } from "@/lib/api"
import { ago } from "@/lib/format"
import type { AuditEntry } from "@/lib/types"
import { useNow } from "@/hooks/use-now"
import { usePoll } from "@/hooks/use-poll"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { useViewState } from "@/lib/view-state"
import { ActionMark, ActionName, actorName } from "@/components/audit/marks"
import { cn } from "@/lib/utils"

/**
 * The audit families that change what the proxy serves: its own config and
 * engine, the certificates, and the packages nginx and certbot arrive
 * through. Repeated rather than joined, so the server matches each as a
 * prefix and a certificate action never matches a substring elsewhere.
 */
const FAMILIES = ["proxy.", "certificates.", "system.packages."]
/** How many changes the overview names. */
const LIMIT = 5

const QUERY = FAMILIES.map((p) => `action_prefix=${encodeURIComponent(p)}`).join("&")

/**
 * What was done to the proxy lately, and by whom, from the audit log. A
 * failure is said as one in its row: a reload nginx refused or a renewal
 * that did not go through is the change most worth seeing here. Read by
 * the accounts that may read the audit log, which is system.admin.
 *
 * Five read-only rows in step with the certificate destinations beside them: the
 * action's mark, what was done over what it was done to and by whom, and
 * when. The rest are the audit log's.
 */
export function RecentChanges() {
  const activity = usePoll(
    (signal) =>
      get<{ entries: AuditEntry[]; total: number }>(
        `/audit/?${QUERY}&limit=${LIMIT}`,
        undefined,
        signal,
      ),
    60_000,
  )
  const entries = activity.data?.entries
  // To the minute: "14m 11s ago" is a precision no reader of a change wants.
  const now = useNow(30_000)
  const when = (entry: AuditEntry) => ago(new Date(entry.ts).getTime(), now)
  // It waits as the number of rows it drew last time: a host with one change
  // on record does not wait as five and pull the log under it up.
  const [waiting, rememberWaiting] = useViewState("proxy.overview.changes.rows", LIMIT)
  const landed = Math.max(1, entries?.length ?? 0)
  useEffect(() => {
    if (entries && waiting !== landed) rememberWaiting(landed)
  }, [entries, waiting, landed, rememberWaiting])

  return (
    <Panel plain>
      <PanelHeader title="Recent changes" link={{ href: "/audit", label: "Audit log" }} />
      <PanelBody flush>
        {activity.error && !entries ? (
          // A failed read is a failure with the way to ask again, not an
          // empty list in grey with its reason in a tooltip.
          <ErrorState
            error={activity.error}
            what="the audit log"
            onRetry={activity.refresh}
            className="mt-3"
          />
        ) : !entries ? (
          <RowsSkeleton rows={waiting} className="space-y-1.5 divide-y-0 pt-1" />
        ) : entries.length === 0 ? (
          <div className="pt-1">
            {/* A `Row`'s box, which is what the list waits as next time. */}
            <EmptyNote as="div" className="flex min-h-15 items-center justify-center py-0">
              No proxy, certificate or package changes recorded yet.
            </EmptyNote>
          </div>
        ) : (
          <RowList
            reflow
            aria-label="Recent changes"
            className="animate-rise space-y-1.5 divide-y-0 pt-1"
          >
            {entries.map((entry) => (
              <Row
                key={entry.id}
                leading={<ActionMark action={entry.action} />}
                // A block, so the mono face sets the line's height rather than
                // standing 2px over the sans line it would be inline in; the
                // rows are then the height of the certificates' beside them.
                title={
                  <ActionName
                    action={entry.action}
                    className="block @max-3xs/rows:whitespace-normal"
                  />
                }
                subtitle={
                  <span title={entry.target ? `${entry.target} · ${actorName(entry)}` : undefined}>
                    {entry.target && (
                      <span
                        className={cn("align-top font-mono", !entry.success && "text-foreground")}
                      >
                        {entry.target}
                      </span>
                    )}
                    {entry.target && " · "}
                    {actorName(entry)}
                    {!entry.success && ` · ${when(entry)}`}
                  </span>
                }
                trailing={
                  entry.success ? (
                    <span className="numeric text-hint whitespace-nowrap text-muted-foreground">
                      {when(entry)}
                    </span>
                  ) : (
                    <Status
                      tone="danger"
                      label={`Failed · ${entry.status}`}
                      className="text-hint"
                    />
                  )
                }
              />
            ))}
          </RowList>
        )}
      </PanelBody>
    </Panel>
  )
}
