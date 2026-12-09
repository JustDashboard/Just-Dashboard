"use client"

import { useMemo, useState } from "react"
import { Tabs as TabsPrimitive } from "radix-ui"
import { Lightning, Terminal } from "@/components/icons"
import { get } from "@/lib/api"
import { clock, dayAt, minuteSpan, plural } from "@/lib/format"
import { useBelow } from "@/lib/breakpoints"
import { disruptionsSince } from "@/lib/docker-events"
import { dockerSource, journalSource, stackSource } from "@/lib/log/sources"
import type { ContainerDetail, DockerEventFeed } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { cn } from "@/lib/utils"
import { ServiceLogs, type LogWindow, type ServiceLogSource } from "@/components/logs/service-logs"
import { PaneBar, type PaneStop } from "@/components/phone-panes"
import { containerProduct } from "@/components/product-logo"
import { ViewTabList } from "@/components/tabs"
import { TabsContent } from "@/components/ui/tabs"
import { AROUND_MS, ContainerEvents } from "@/components/docker/container-events"

/** The two readings of a container's logs. */
export type ContainerLogsView = "output" | "events"

const VIEW_LABEL: Record<ContainerLogsView, string> = { output: "Output", events: "Events" }
const VIEW_GLYPH: Record<ContainerLogsView, React.ReactNode> = {
  output: <Terminal />,
  events: <Lightning />,
}

/** What a link may ask for: the two views, and the readings Output's own strip names. */
function viewOf(asked: string | undefined): ContainerLogsView | undefined {
  if (asked === "events") return "events"
  if (asked === "output" || asked === "live" || asked === "search") return "output"
  return undefined
}

/**
 * A container's logs, as a workbench (`recipes/workbench.md`), drawn as a
 * deployment's Logs page draws its own (`components/deploy/project-logs.tsx`).
 *
 * It was the service logs with the lens's readings over them — Exceptions,
 * Errors, OOM, Startup failures as four reading lines — and Events as a third
 * tab beside Live and History, in a framed pane with a floor of 30rem inside
 * a scrolling tab. The readings were figures nobody came to the Logs tab to
 * read, and the lens's ranking is still a chip away on Output's own row
 * (`LensBar`), where pressing it narrows the lines.
 *
 * Now it runs to the sheet's edges and owns its scrolling, three layers:
 *
 *   the strip — **Output** · **Events**, Events counting the container's
 *   disruptions in the last hour (failed exits, OOM kills, restarts) in
 *   amber, as the deployment's does;
 *   the source and its question — Output's row: the source, Live or
 *   History, the filter and the lens's chips;
 *   the lines.
 *
 * Insights is not offered: the deployment's Output dropped it too, and what
 * it ranked (exceptions, startup failures) is the lens's chips.
 *
 * Output reads this container first, then its stack's containers merged
 * ("All services") where it has one, then the Docker daemon's journal, for
 * what the runtime did before the container had a log to write. An exit on
 * Events opens Output's History on the minute either side of it.
 *
 * On a phone it is one pane, the whole height, and the two views are the
 * stops of a bar along its foot.
 */
export function ContainerLogsTab({
  detail,
  view,
  moment,
  className,
}: {
  detail: ContainerDetail
  /**
   * The view a press elsewhere on the page asked for — Events, from the
   * Overview's Recent — read once, as the tab mounts.
   */
  view?: string
  /** An instant to open Output's History around, a minute either side. */
  moment?: string
  className?: string
}) {
  const [shown, setShown] = useState<ContainerLogsView>(() => viewOf(view) ?? "output")
  const [around, setAround] = useState(moment)
  // A moment is this container's, until the reader picks another source on
  // it: Output is drawn again each time it is chosen on the strip, and
  // handing the container over again then undid the reader's pick.
  const [aroundOwn, setAroundOwn] = useState(Boolean(moment))
  const phone = useBelow("md")
  const product = containerProduct(detail)
  const stack = detail.composeStack
  const own = dockerSource(detail.id)

  const sources = useMemo<ServiceLogSource[]>(
    () => [
      { id: own, label: detail.name, kind: "docker", status: detail.state, product },
      ...(stack
        ? [
            {
              id: stackSource(stack),
              label: "All services",
              kind: "stack" as const,
              product: "docker-compose",
            },
          ]
        : []),
      {
        id: journalSource("docker.service"),
        label: "Docker daemon",
        kind: "journal",
        product: "docker",
      },
    ],
    [own, detail.name, detail.state, product, stack],
  )

  const window = useMemo<LogWindow | undefined>(() => {
    const at = around ? Date.parse(around) : NaN
    if (!Number.isFinite(at)) return undefined
    // The day too when it is not today's: the record runs back days, and
    // "Around 21:02" from last week reads as this evening.
    const today = new Date(at).toDateString() === new Date().toDateString()
    return {
      since: new Date(at - AROUND_MS).toISOString(),
      until: new Date(at + AROUND_MS).toISOString(),
      label: `Around ${today ? "" : `${dayAt(new Date(at))}, `}${clock(around!)}`,
    }
  }, [around])

  // The hour's disruptions, for the count on Events. The hour is worked out
  // in the fetcher, which runs in an effect, rather than in render.
  const disruptions =
    usePoll<number>(
      async (signal) => {
        const feed = await get<DockerEventFeed>(
          "/docker/events",
          { container: detail.id, limit: 500 },
          signal,
        )
        return disruptionsSince(feed.events, Date.now() - 3_600_000)
      },
      30_000,
      [detail.id],
    ).data ?? 0

  const choose = (next: ContainerLogsView) => setShown(next)
  const stops: PaneStop<ContainerLogsView>[] = (["output", "events"] as const).map((id) => ({
    key: id,
    label: VIEW_LABEL[id],
    icon: VIEW_GLYPH[id],
    count: id === "events" ? disruptions : undefined,
    countClassName: "bg-warning",
  }))

  return (
    <TabsPrimitive.Root
      value={shown}
      onValueChange={(next) => choose(next as ContainerLogsView)}
      data-slot="logs-workbench"
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-card", className)}
    >
      {/* Chosen once by width, so the views are in the document once: the
          strip at a desk, the bar at the pane's foot on a phone. */}
      {!phone && (
        <ViewTabList
          label="Log view"
          value={shown}
          className="bg-surface-header px-2"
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

      <TabsContent value={shown} className="flex min-h-0 flex-col">
        {shown === "output" ? (
          <ServiceLogs
            sources={sources}
            // A moment from Events is this container's.
            source={around && aroundOwn ? own : null}
            onSourceChange={() => setAroundOwn(false)}
            // Kept for the tab, per container: the Environment tab and back
            // is not a reason to lose the question on screen.
            storageKey={`docker.container.${detail.id}.logs`}
            modes={["live", "search"]}
            window={window}
            onLeaveWindow={() => setAround(undefined)}
            pickerLabel="Source"
            // The header above already says what the container is and how;
            // the row says only the moment History was opened on.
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
        ) : (
          <ContainerEvents
            containerId={detail.id}
            healthcheck={detail.hasHealthcheck}
            product={product}
            onOutput={(event) => {
              setAround(event.time)
              setAroundOwn(true)
              setShown("output")
            }}
          />
        )}
      </TabsContent>

      <PaneBar label="Log view" until="md" stops={stops} active={shown} onPick={choose} />
    </TabsPrimitive.Root>
  )
}
