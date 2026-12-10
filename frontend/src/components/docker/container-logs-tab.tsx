"use client"

import { useMemo } from "react"
import { dockerSource, journalSource, stackSource } from "@/lib/log/sources"
import type { ContainerDetail } from "@/lib/types"
import type { ServiceLogSource } from "@/components/logs/service-logs"
import { containerProduct } from "@/components/product-logo"
import { DockerLogsWorkbench } from "@/components/docker/docker-logs-workbench"

/**
 * A container's logs, as a workbench: `DockerLogsWorkbench`, which the
 * stack's page draws too, over the container's sources.
 *
 * It was the service logs with the lens's readings over them — Exceptions,
 * Errors, OOM, Startup failures as four reading lines — and Events as a third
 * tab beside Live and History, in a framed pane with a floor of 30rem inside
 * a scrolling tab. The readings were figures nobody came to the Logs tab to
 * read, and the lens's ranking is still a chip away on Output's own row.
 *
 * Output reads this container first, then its stack's containers merged
 * ("All services") where it has one, then the Docker daemon's journal, for
 * what the runtime did before the container had a log to write. An exit on
 * Events opens Output's History on the minute either side of it, on the
 * container itself.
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

  return (
    <DockerLogsWorkbench
      scope={{ container: detail.id, healthcheck: detail.hasHealthcheck, product }}
      sources={sources}
      // Kept for the tab, per container: the Environment tab and back is
      // not a reason to lose the question on screen.
      storageKey={`docker.container.${detail.id}.logs`}
      // An exit is this container's: its output around it is its own.
      sourceAround={() => own}
      view={view}
      moment={moment}
      className={className}
    />
  )
}
