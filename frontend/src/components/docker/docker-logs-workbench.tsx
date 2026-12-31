"use client"

import { useMemo, useRef, useState } from "react"
import { Lightning, Terminal } from "@/components/icons"
import { get } from "@/lib/api"
import { clock, dayAt, minuteSpan, plural } from "@/lib/format"
import { useBelow } from "@/lib/breakpoints"
import { disruptionsSince } from "@/lib/docker-events"
import type { DockerEvent, DockerEventFeed } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { cn } from "@/lib/utils"
import { useSessionState } from "@/lib/view-state"
import { ServiceLogs, type LogWindow, type ServiceLogSource } from "@/components/logs/service-logs"
import { PaneBar, type PaneStop } from "@/components/phone-panes"
import { ViewTabList } from "@/components/tabs"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { AROUND_MS, ContainerEvents } from "@/components/docker/container-events"

/** The two readings of a container's or a stack's logs. */
type DockerLogsView = "output" | "events"

const VIEW_LABEL: Record<DockerLogsView, string> = { output: "Output", events: "Events" }
const VIEW_GLYPH: Record<DockerLogsView, React.ReactNode> = {
  output: <Terminal />,
  events: <Lightning />,
}

/** What a link may ask for: the two views, and the readings Output's own strip names. */
function logsViewOf(asked: string | undefined): DockerLogsView | undefined {
  if (asked === "events") return "events"
  if (asked === "output" || asked === "live" || asked === "search") return "output"
  return undefined
}

/** The moment History opens on, and the source it is read in. */
type Around = { at: string; source: string }

/** Whose events the workbench reads: one container, or every container of a compose project. */
export type DockerLogsScope =
  | { container: string; healthcheck?: boolean; product?: string }
  | { stack: string; productOf?: (service: string) => string | undefined }

/**
 * A container's or a stack's logs, as a workbench (`recipes/workbench.md`),
 * drawn as a deployment's Logs page draws its own
 * (`components/deploy/project-logs.tsx`). The container's page and the
 * stack's page draw this one component, so the two read the same.
 *
 * It runs to the sheet's edges and owns its scrolling, three layers:
 *
 *   the strip — **Output** · **Events**, Events counting the disruptions of
 *   the last hour (failed exits, OOM kills, restarts) in amber, as the
 *   deployment's does;
 *   the source and its question — Output's row: the source, Live or
 *   History, the filter and the lens's chips;
 *   the lines.
 *
 * No readings over the pane and no Insights: the deployment's Output dropped
 * them too, and what they ranked is the lens's chips, a press from the lines.
 *
 * An exit on Events opens Output's History on the minute either side of it,
 * on the source the page says (`sourceAround`).
 *
 * On a phone it is one pane, the whole height, and the two views are the
 * stops of a bar along its foot.
 */
export function DockerLogsWorkbench({
  scope,
  sources,
  storageKey,
  sourceAround,
  view,
  moment,
  className,
}: {
  scope: DockerLogsScope
  sources: ServiceLogSource[]
  /** Where the reader's question is kept for the tab. Never "logs.*". */
  storageKey: string
  /**
   * The source an exit's "Output around this" opens on, given the one the
   * reader has open ("" before any was picked).
   */
  sourceAround: (event: DockerEvent, picked: string) => string
  /**
   * The view a press elsewhere on the page asked for — Events, from the
   * Overview's Recent — read once, as the workbench mounts.
   */
  view?: string
  /** An instant to open Output's History around, a minute either side, on the first source. */
  moment?: string
  className?: string
}) {
  const [shown, setShown] = useState<DockerLogsView>(() => logsViewOf(view) ?? "output")
  const [around, setAround] = useState<Around | undefined>(() =>
    moment ? { at: moment, source: sources[0]?.id ?? "" } : undefined,
  )
  // A moment's source is handed to the pane until the reader picks another
  // on it: Output is drawn again each time it is chosen on the strip, and
  // handing the moment's source over again then undid the reader's pick.
  const [aroundHanded, setAroundHanded] = useState(Boolean(moment))
  // The source the reader has open, as the pane keeps it, for an exit's
  // "Output around this" to keep where the page says it may.
  const [picked] = useSessionState(`${storageKey}.source`, "")
  const phone = useBelow("md")
  const output = useRef<HTMLDivElement>(null)

  const window = useMemo<LogWindow | undefined>(() => {
    const at = around ? Date.parse(around.at) : NaN
    if (!Number.isFinite(at)) return undefined
    // The day too when it is not today's: the record runs back days, and
    // "Around 21:02" from last week reads as this evening.
    const today = new Date(at).toDateString() === new Date().toDateString()
    return {
      since: new Date(at - AROUND_MS).toISOString(),
      until: new Date(at + AROUND_MS).toISOString(),
      label: `Around ${today ? "" : `${dayAt(new Date(at))}, `}${clock(around!.at)}`,
    }
  }, [around])

  const query = "container" in scope ? { container: scope.container } : { stack: scope.stack }
  const scopeKey = "container" in scope ? `container:${scope.container}` : `stack:${scope.stack}`
  // The hour's disruptions, for the count on Events. The hour is worked out
  // in the fetcher, which runs in an effect, rather than in render.
  const disruptions =
    usePoll<number>(
      async (signal) => {
        const feed = await get<DockerEventFeed>("/docker/events", { ...query, limit: 500 }, signal)
        return disruptionsSince(feed.events, Date.now() - 3_600_000)
      },
      30_000,
      [scopeKey],
    ).data ?? 0

  const choose = (next: DockerLogsView) => setShown(next)
  const stops: PaneStop<DockerLogsView>[] = (["output", "events"] as const).map((id) => ({
    key: id,
    label: VIEW_LABEL[id],
    icon: VIEW_GLYPH[id],
    count: id === "events" ? disruptions : undefined,
    countClassName: "bg-warning",
  }))

  return (
    <Tabs
      value={shown}
      onValueChange={(next) => choose(next as DockerLogsView)}
      data-slot="logs-workbench"
      className={cn("min-h-0 min-w-0 flex-1 gap-0 bg-card", className)}
    >
      {/* Chosen once by width, so the views are in the document once: the
          strip at a desk, the switcher above the panes on a phone. */}
      {!phone && (
        <ViewTabList
          label="Log view"
          value={shown}
          // The strip's track is painted 2px inside its box.
          className="px-[calc(var(--tool-inset)-2px)] pt-2"
          views={(["output", "events"] as const).map((id) => ({
            key: id,
            // The count is beside the name rather than in it, so the tab is
            // "Events" to a screen reader and a test alike.
            label:
              id === "events" && disruptions > 0 ? (
                <>
                  {VIEW_LABEL[id]}
                  <span
                    aria-hidden
                    data-slot="disruptions"
                    title={`${plural(disruptions, "exit or restart", "exits or restarts")} in the last hour`}
                    className="numeric text-hint text-warning"
                  >
                    {disruptions}
                  </span>
                </>
              ) : (
                VIEW_LABEL[id]
              ),
          }))}
        />
      )}

      {/* The phone bar is navigation. Its panels name themselves since the
          desktop tab triggers Radix points to are absent. */}
      <TabsContent
        ref={output}
        value="output"
        className="flex min-h-0 flex-col focus-ring-inset"
        {...(phone && {
          role: "region",
          "aria-label": "Output",
          "aria-labelledby": undefined,
          tabIndex: -1,
        })}
      >
        <ServiceLogs
          sources={sources}
          source={around && aroundHanded ? around.source : null}
          onSourceChange={() => setAroundHanded(false)}
          // Kept for the tab: another view and back is not a reason to
          // lose the question on screen.
          storageKey={storageKey}
          modes={["live", "search"]}
          window={window}
          onLeaveWindow={() => setAround(undefined)}
          pickerLabel="Source"
          // The header above already says what this is and how; the row
          // says only the moment History was opened on.
          facts={
            window ? (
              <span className="numeric min-w-0 truncate text-hint text-muted-foreground max-sm:hidden">
                {window.label} · {minuteSpan(window.since, window.until)}
              </span>
            ) : (
              <></>
            )
          }
          flush
          className="min-h-0 flex-1"
        />
      </TabsContent>
      <TabsContent
        value="events"
        className="flex min-h-0 flex-col"
        {...(phone && { role: undefined, "aria-labelledby": undefined, tabIndex: undefined })}
      >
        <ContainerEvents
          {...("container" in scope
            ? { containerId: scope.container, healthcheck: scope.healthcheck }
            : { stack: scope.stack, productOf: scope.productOf })}
          product={"container" in scope ? scope.product : undefined}
          onOutput={(event) => {
            const source = sourceAround(event, picked)
            setAround({ at: event.time, source })
            setAroundHanded(true)
            setShown("output")
            // The exit button disappears. Wait for Radix to unhide Output
            // before moving focus there, and leave normal tab switches alone.
            requestAnimationFrame(() => output.current?.focus({ preventScroll: true }))
          }}
        />
      </TabsContent>

      <PaneBar label="Log view" until="md" stops={stops} active={shown} onPick={choose} />
    </Tabs>
  )
}
