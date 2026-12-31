"use client"

import { useEffect } from "react"
import Link from "@/components/link"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo, imageProduct } from "@/components/product-logo"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { EmptyNote } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { plural } from "@/lib/format"
import { useViewState } from "@/lib/view-state"
import { ago } from "@/components/procs/units"
import { NAMED, type ContainerChange } from "@/components/docker/overview"
import { listeningAgo } from "@/components/docker/words"

// Below 16rem a long event can claim the entire line. Its words and time
// take the next line instead, including when the rows are still loading.
const ACTIVITY_ROWS =
  "@max-3xs:[&>li>*]:flex-wrap @max-3xs:[&>li>*]:items-start @max-3xs:[&>li>*]:gap-x-1.5 @max-3xs:[&>li>*]:gap-y-1 @max-3xs:[&>li>*>:last-child]:w-full @max-3xs:[&_.truncate]:whitespace-normal @max-3xs:[&_.truncate]:wrap-anywhere pt-1"

/**
 * What happened to the containers lately, as the host Overview's Recent
 * activity reads: the container as its product, its name over its image, and
 * what it did as a dot and a word over how long ago, newest first and one
 * line per container (`recentChanges`). A change to a container that is still
 * there opens it; one that was removed is only a line.
 *
 * It waits as the rows it drew last time, and a quiet day, a feed that is not
 * listening and a read that failed each say so in one row's box, which is
 * what it waits as next time: a small host's page did not move when its
 * events landed.
 *
 * It was the Recent block of the band this page opened on, ticks on a bar of
 * the last day, which the operator asked to be rid of with the rest of it.
 */
export function ContainerActivity({
  changes,
  read,
  failed = false,
  onRetry,
  listening,
  stale = false,
  reach = { span: "in the last day" },
  hrefOf,
  now,
}: {
  changes: ContainerChange[]
  /** The events have been read: until then the rows wait at their own size. */
  read: boolean
  /** The read was refused or failed, and nothing has come down the socket since. */
  failed?: boolean
  /** Reads the events again, after a failed read. */
  onRetry?: () => void
  /** Whether the events feed is connected; no changes means nothing happened only while it is. */
  listening: boolean
  /** The events socket dropped after the read: nothing new is arriving. */
  stale?: boolean
  /**
   * How far back the read reached (`activityWindow`): a full read of a busy
   * hour is not a day, and nor is a log the dashboard began ten minutes ago.
   */
  reach?: { span: "in the last day" | "lately"; since?: number }
  /** Where a change's container is, or nothing once it has gone. */
  hrefOf: (change: ContainerChange) => string | undefined
  now: number
}) {
  const shown = changes.slice(0, NAMED)
  // The read's reach in full: since when the dashboard began listening, where
  // that is inside the day, as the container page says it.
  const reachWords =
    reach.since !== undefined
      ? `since the dashboard began listening, ${listeningAgo(reach.since, now)}`
      : reach.span
  const waiting = !read && changes.length === 0
  const [rows, rememberRows] = useViewState("docker.overview.activity.rows", NAMED)
  const landed = Math.max(1, shown.length)
  useEffect(() => {
    if (!waiting && rows !== landed) rememberRows(landed)
  }, [waiting, rows, landed, rememberRows])

  return (
    // A container of its own, so the count drops its window where the column
    // is a phone's, and the head stays one line when the events land.
    <Panel aria-label="Activity" className="@container">
      <PanelHeader
        title="Activity"
        // One line a container, so it counts containers: ten restarts of one
        // are one line, and "10 changes" over it was a count of nothing drawn.
        count={
          waiting ? undefined : stale ? (
            <Status
              tone="warning"
              label="Not updating"
              title="The live feed of events dropped. Nothing that happens now is listed until it reconnects."
            />
          ) : (
            changes.length > 0 && (
              <span title={`${plural(changes.length, "container")} changed ${reachWords}`}>
                {plural(changes.length, "container")} changed
                <span className="@max-sm:hidden"> {reach.span}</span>
              </span>
            )
          )
        }
        link={{ href: "/docker/events", label: "Events" }}
      />
      <PanelBody flush>
        {waiting ? (
          <RowsSkeleton rows={rows} className={ACTIVITY_ROWS} />
        ) : changes.length === 0 ? (
          <div className="pt-1">
            {/* A `Row`'s box: py-3 round a 20px title over a 16px line, 18px
                on a phone. At least, so a sentence a narrow screen wraps grows the box
                rather than running out of it; the two with an action are set
                dense, which leaves a touch screen's 32px button its room. */}
            <EmptyNote
              as="div"
              dense={failed || !listening}
              className="flex min-h-15 flex-col items-center justify-center py-0 phone-screen:min-h-15.5"
              action={failed && onRetry ? { label: "Try again", onClick: onRetry } : undefined}
            >
              {failed ? (
                "Docker's events could not be read."
              ) : listening ? (
                `Nothing has started, stopped or failed ${reachWords}.`
              ) : (
                <>
                  The dashboard is not listening to Docker&apos;s events.
                  {/* The way on is a place, so a link in the action's face. */}
                  <span className="mt-1.5 flex justify-center">
                    <Button size="xs" variant="ghost" asChild>
                      <Link href="/docker/events">Events</Link>
                    </Button>
                  </span>
                </>
              )}
            </EmptyNote>
          </div>
        ) : (
          <RowList aria-label="Recent changes" className={`animate-rise ${ACTIVITY_ROWS}`}>
            {shown.map((change) => (
              <Row
                key={change.name}
                href={hrefOf(change)}
                leading={
                  <ProductLogo
                    id={change.image ? imageProduct(change.image) : "docker"}
                    size="sm"
                    className="@max-3xs:size-5 @max-3xs:[&_img]:size-4"
                  />
                }
                title={<span title={change.name}>{change.name}</span>}
                subtitle={change.image}
                mono
                // Cap the event only while it shares the name's line. Its two
                // lines stand as tall as the name over its image.
                trailing={
                  <span className="flex max-w-52 min-w-0 flex-col items-end gap-1 @max-3xs:w-full @max-3xs:max-w-none @max-3xs:flex-row @max-3xs:flex-wrap @max-3xs:items-baseline @max-3xs:justify-between phone-screen:gap-0.5">
                    <Status
                      tone={change.tone}
                      label={
                        change.crashes > 1
                          ? `${change.verb} · ${plural(change.crashes, "crash", "crashes")}`
                          : change.verb
                      }
                      truncate
                      className="text-hint"
                    />
                    <time
                      dateTime={new Date(change.at).toISOString()}
                      title={new Date(change.at).toLocaleString()}
                      className="numeric text-hint text-muted-foreground"
                    >
                      {ago(change.at / 1000, Math.max(now, change.at))}
                    </time>
                  </span>
                }
                // The Row's own pitch (py-3), which is the pitch its ghost
                // (RowsSkeleton) keeps: at py-2.5 every row landed 4px shorter
                // than it waited, and five rows 20px.
              />
            ))}
          </RowList>
        )}
      </PanelBody>
    </Panel>
  )
}
