"use client"

import { ArrowRight } from "@/components/icons"
import { timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useArrivals } from "@/hooks/use-arrivals"
import { useNow } from "@/hooks/use-now"
import { Panel, PanelHeader } from "@/components/panel"
import { RowLink } from "@/components/row-link"
import { StatusDot } from "@/components/status-dot"
import { ago } from "@/components/procs/units"
import { ServiceGlyph } from "@/components/docker/stack-reach"
import {
  readingOf,
  type ServiceReading,
  type ServiceChange,
} from "@/components/docker/stack-service-readings"

/** As many as the block shows; the Logs view's Events has the rest. */
const SHOWN = 6

/**
 * What just happened to the stack's services, newest first: a start, an exit
 * in its own words, an OOM kill on the exit it caused, a restart loop folded
 * to one line, a check that started failing or passed again. A stop or a
 * restart somebody asked for reads as the stop it was, never as a crash
 * (`serviceChanges`, by `settleAskedExits`' rule).
 *
 * The band's Recent said the same on a day's axis of ticks. One line a change
 * now, each naming its service, which opens its container; drawn only when
 * there is something to say.
 */
export function StackRecent({
  changes,
  readings,
  productOf,
  onOpen,
  onEvents,
}: {
  changes: ServiceChange[]
  readings: ServiceReading[]
  productOf: (service: string) => string | undefined
  onOpen: (service: string) => void
  /** Opens the stack's Logs on its Events, where every event is. */
  onEvents?: () => void
}) {
  const shown = changes.slice(0, SHOWN)
  const arrived = useArrivals(shown.map((change) => change.key))
  const now = useNow(30_000)
  if (shown.length === 0) return null
  return (
    <Panel plain aria-label="Recent" className="animate-rise">
      <PanelHeader
        title="Recent"
        actions={
          onEvents && (
            <button
              type="button"
              onClick={onEvents}
              className="hit-area flex items-center gap-1 rounded-md text-hint font-medium text-muted-foreground focus-ring hover:text-foreground"
            >
              All events <ArrowRight className="size-3" />
            </button>
          )
        }
      />
      <ul className="divide-y divide-hairline" aria-label="Recent changes">
        {shown.map((change) => (
          <li
            key={change.key}
            className={cn(
              "grid h-14 min-w-0 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2.5 py-2 @lg/reading:h-11 @lg/reading:grid-cols-[auto_auto_minmax(0,20%)_minmax(0,1fr)_auto]",
              arrived.has(change.key) && "animate-rise",
            )}
          >
            <StatusDot tone={change.tone} />
            <ServiceGlyph product={productOf(change.service)} />
            {readingOf(readings, change.service)?.containerId ? (
              <RowLink
                title={change.service}
                onClick={() => onOpen(change.service)}
                className="hit-area w-fit overflow-visible"
              >
                <span className="block truncate">{change.service}</span>
              </RowLink>
            ) : (
              <span className="truncate text-body font-medium" title={change.service}>
                {change.service}
              </span>
            )}
            <span
              className={cn(
                "col-span-2 col-start-3 row-start-2 min-w-0 truncate text-body @lg/reading:col-span-1 @lg/reading:col-start-4 @lg/reading:row-start-1",
                change.tone === "danger"
                  ? "text-destructive"
                  : change.tone === "warning"
                    ? "text-warning"
                    : "text-muted-foreground",
              )}
            >
              {change.verb}
            </span>
            <span
              className="numeric col-start-4 row-start-1 text-right text-hint text-muted-foreground @lg/reading:col-start-5"
              title={timestamp(new Date(change.at).toISOString())}
            >
              {ago(change.at / 1000, now)}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}
