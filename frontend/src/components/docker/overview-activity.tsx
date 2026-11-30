"use client"

import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo, imageProduct } from "@/components/product-logo"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { Status } from "@/components/status-dot"
import { useNow } from "@/hooks/use-now"
import { plural } from "@/lib/format"
import { ago } from "@/components/procs/units"
import { NAMED, type ContainerChange } from "@/components/docker/overview"

/**
 * What happened to the containers lately, as the host Overview's Recent
 * activity reads: the container as its product, its name over its image, and
 * what it did as a dot and a word over how long ago, newest first and one
 * line per container (`recentChanges`). A change to a container that is still
 * there opens it; one that was removed is only a line.
 *
 * It was the Recent block of the band this page opened on, ticks on a bar of
 * the last day, which the operator asked to be rid of with the rest of it.
 */
export function ContainerActivity({
  changes,
  read,
  listening,
  hrefOf,
}: {
  changes: ContainerChange[]
  /** The events have been read: until then the rows wait at their own size. */
  read: boolean
  /** Whether the events feed is connected; no changes means nothing happened only while it is. */
  listening: boolean
  /** Where a change's container is, or nothing once it has gone. */
  hrefOf: (change: ContainerChange) => string | undefined
}) {
  const now = useNow(15_000)
  return (
    <Panel plain aria-label="Activity">
      <PanelHeader
        title="Activity"
        count={read && changes.length > 0 && `${plural(changes.length, "change")} in the last day`}
        link={{ href: "/docker/events", label: "Events" }}
      />
      <PanelBody flush>
        {!read && changes.length === 0 ? (
          <RowsSkeleton rows={NAMED} className="pt-1" />
        ) : changes.length === 0 ? (
          <p className="py-4 text-body text-muted-foreground">
            {listening
              ? "Nothing has started, stopped or failed in the last day."
              : "The dashboard is not listening to Docker's events."}
          </p>
        ) : (
          <RowList aria-label="Recent changes" className="animate-rise pt-1">
            {changes.slice(0, NAMED).map((change) => (
              <Row
                key={change.name}
                href={hrefOf(change)}
                arrow={false}
                leading={
                  <ProductLogo
                    id={change.image ? imageProduct(change.image) : "docker"}
                    size="sm"
                  />
                }
                title={change.name}
                subtitle={change.image}
                mono
                trailing={
                  <span className="flex flex-col items-end gap-1">
                    <Status
                      tone={change.tone}
                      label={
                        change.crashes > 1
                          ? `${change.verb} · ${plural(change.crashes, "crash", "crashes")}`
                          : change.verb
                      }
                      className="text-hint"
                    />
                    <time
                      dateTime={new Date(change.at).toISOString()}
                      title={new Date(change.at).toLocaleString()}
                      className="numeric text-hint text-muted-foreground"
                    >
                      {ago(change.at / 1000, now)}
                    </time>
                  </span>
                }
                className="py-2.5"
              />
            ))}
          </RowList>
        )}
      </PanelBody>
    </Panel>
  )
}
