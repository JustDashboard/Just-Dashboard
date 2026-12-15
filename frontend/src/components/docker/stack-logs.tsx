"use client"

import { useMemo } from "react"
import { get } from "@/lib/api"
import type { LogSearchResult, StackDetail } from "@/lib/types"
import { journalSource, stackServiceSource, stackSource } from "@/lib/log/sources"
import { usePoll } from "@/hooks/use-poll"
import type { ServiceLogSource } from "@/components/logs/service-logs"
import { DockerLogsWorkbench } from "@/components/docker/docker-logs-workbench"
import { logServices, type ServiceReading } from "@/components/docker/stack-service-readings"

/** How far back the picker counts a service's errors, and how often it counts again. */
const ERRORS_WINDOW_MS = 60 * 60_000
const ERRORS_REFRESH_MS = 60_000

/**
 * A stack's logs, as a workbench: the container page's (`DockerLogsWorkbench`)
 * over the stack's own sources.
 *
 * It was a grid of the services over the log — a card each with its state,
 * a sparkline of the hour, its lines and its errors — which was the row of
 * metric cards the operator had taken off the container's Logs. What the grid
 * was for is in the source picker now: **All services** (`stack:<project>`,
 * every container merged by time, the exited ones included, each line in its
 * own container's lens and named by its service in its lane colour), then
 * each service on its own (`stack:<project>/<service>`: all of its replicas,
 * and the one a redeploy left beside its replacement, read through its own
 * image's lens, so History keeps working across a recreate), then the Docker
 * daemon. A service that wrote errors in the last hour says how many beside
 * its name in the picker, in the danger ink.
 *
 * Events is what Docker did to the stack's containers, each row named by its
 * service. An exit's "Output around this" opens History on the minute either
 * side: on All services when that is what the reader has open, else on the
 * service that exited.
 */
export function StackLogsTab({
  stack,
  readings,
  productOf,
  view,
  className,
}: {
  stack: StackDetail
  readings: ServiceReading[]
  productOf: (service: string) => string | undefined
  /** "events" when the Overview's Recent asks for Events; read once, as the view mounts. */
  view?: string
  className?: string
}) {
  const all = stackSource(stack.name)
  // A service each, its replicas one source; only those with a container:
  // one compose never created has no log to read, and its source would
  // answer "not found".
  const services = logServices(readings)
  const errors = useServiceErrors(all)

  // Compared as text: the readings are a new array on every frame of the
  // socket, and the pane resets nothing for sources equal by id, but the
  // picker's items are drawn again from these.
  const key = JSON.stringify(
    services.map((s) => ({
      service: s.service,
      state: s.state,
      product: productOf(s.service),
      errors: errors?.get(s.service) || undefined,
    })),
  )
  const running = services.some((s) => s.state === "running")
  const sources = useMemo<ServiceLogSource[]>(() => {
    const each: { service: string; state: string; product?: string; errors?: number }[] =
      JSON.parse(key)
    return [
      {
        id: all,
        label: "All services",
        kind: "stack",
        status: running ? "running" : "exited",
        product: "docker-compose",
      },
      ...each.map((s) => ({
        id: stackServiceSource(stack.name, s.service),
        label: s.service,
        kind: "stack" as const,
        status: s.state,
        product: s.product,
        errors: s.errors,
      })),
      {
        id: journalSource("docker.service"),
        label: "Docker daemon",
        kind: "journal",
        product: "docker",
      },
    ]
  }, [all, running, key, stack.name])

  const known = new Set(sources.map((s) => s.id))
  return (
    <DockerLogsWorkbench
      scope={{ stack: stack.name, productOf }}
      sources={sources}
      storageKey={`docker.stack.${stack.name}.logs`}
      sourceAround={(event, picked) => {
        if (picked === "" || picked === all) return all
        const own = event.service ? stackServiceSource(stack.name, event.service) : all
        return known.has(own) ? own : all
      }}
      view={view}
      className={className}
    />
  )
}

/**
 * Each service's errors in the last hour, for the picker: one search of the
 * stack, faceted by service, that keeps no line.
 */
function useServiceErrors(source: string) {
  const { data } = usePoll<Map<string, number>>(
    async (signal) => {
      const result = await get<LogSearchResult>(
        "/logs/search",
        {
          source,
          since: new Date(Date.now() - ERRORS_WINDOW_MS).toISOString(),
          levels: "critical,error",
          facets: "service",
          facetLimit: 50,
          limit: 1,
        },
        signal,
      )
      return new Map((result.facets?.service?.values ?? []).map((v) => [v.value, v.count]))
    },
    ERRORS_REFRESH_MS,
    [source],
  )
  return data
}
