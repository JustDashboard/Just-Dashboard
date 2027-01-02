"use client"

import { ONWARD_LINK } from "@/components/inline-link"
import { ArrowRight } from "@/components/icons"
import { clock, timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useArrivals } from "@/hooks/use-arrivals"
import { useNow } from "@/hooks/use-now"
import { Panel, PanelHeader } from "@/components/panel"
import { RowLink } from "@/components/row-link"
import { ago } from "@/components/procs/units"
import { EventMark } from "@/components/docker/event-marks"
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
 * Each row is drawn as the container's and the network's Recent draw theirs:
 * the thing it happened to with what happened in its corner, and when under
 * it. The service's name opens its container. Drawn only when there is
 * something to say.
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
    <Panel aria-label="Recent" className="animate-rise">
      <PanelHeader
        title="Recent"
        actions={
          onEvents && (
            <button type="button" onClick={onEvents} className={ONWARD_LINK}>
              All events <ArrowRight className="size-3" />
            </button>
          )
        }
      />
      <ul className="divide-y divide-hairline" aria-label="Recent changes">
        {shown.map((change) => {
          const at = new Date(change.at).toISOString()
          return (
            <li
              key={change.key}
              className={cn(
                "flex min-w-0 items-center gap-3 py-2.5",
                arrived.has(change.key) && "animate-rise",
              )}
            >
              <EventMark
                event={change.event}
                product={productOf(change.service)}
                loop={change.loop}
              />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-baseline gap-1 text-body leading-5 font-medium">
                  {readingOf(readings, change.service)?.containerId ? (
                    <RowLink
                      title={change.service}
                      onClick={() => onOpen(change.service)}
                      className="hit-area max-w-1/2 shrink-0 overflow-visible"
                    >
                      <span className="block truncate">{change.service}</span>
                    </RowLink>
                  ) : (
                    <span className="max-w-1/2 shrink-0 truncate" title={change.service}>
                      {change.service}
                    </span>
                  )}
                  <span className="truncate" title={change.verb}>
                    {change.verb}
                  </span>
                </p>
                <p className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
                  <span className="numeric" title={timestamp(at)}>
                    {clock(at)}
                  </span>
                  <span className="text-faint">·</span>
                  <span className="numeric truncate">{ago(change.at / 1000, now)}</span>
                </p>
              </div>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}
