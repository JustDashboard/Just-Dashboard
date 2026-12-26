"use client"

import type { ContainerDetail, PortRoute } from "@/lib/types"
import { Warning } from "@/components/icons"
import { useColumnWidth } from "@/hooks/use-column-width"
import { Section } from "@/components/section"
import { Definition } from "@/components/docker/explain"
import { ContainerReadings, useContainerFrames } from "@/components/docker/container-readings"
import { ContainerCompany } from "@/components/docker/container-company"
import { ContainerRecent } from "@/components/docker/container-recent"
import { NetworksTable, PortsTable } from "@/components/docker/container-tables"

/**
 * What a container is doing, read top down in the order it is asked about:
 * what it is using now, what just happened to it, how it is reached, and the
 * containers it runs beside.
 *
 * The 2026-10-08 overhaul opened it on a wiring picture (the ways in on the
 * left, the container in the middle, what it keeps on the right) and a block
 * of "How it runs" facts. The operator had both taken out on 8 Dec 2026:
 * illustrations are not wanted, and every fact the picture drew is said
 * plainly where it is read. The ways in are the Ports and Networks tables
 * here, what it keeps is Storage, and how it runs is Configuration.
 */
export function ContainerOverview({
  detail,
  running,
  active,
  routes,
  onUsage,
  onEvents,
}: {
  detail: ContainerDetail
  running: boolean
  /** Whether the Overview is on screen, so its live socket is open only then. */
  active: boolean
  routes?: PortRoute[]
  /** Opens Usage, where the readings are charted and broken down. */
  onUsage: () => void
  /** Opens Logs on its Events view, where every event is. */
  onEvents: () => void
}) {
  const frames = useContainerFrames(detail.id, active && running)
  const [column, width] = useColumnWidth()
  return (
    <div ref={column} className="@container/overview flex min-w-0 flex-col gap-10">
      <ContainerReadings detail={detail} frames={frames} onUsage={onUsage} />
      <ContainerRecent detail={detail} onEvents={onEvents} />
      <Reach detail={detail} routes={routes} />
      <ContainerCompany container={detail} tab="overview" width={width} />
    </div>
  )
}

/**
 * How the container is reached: its published ports, each traced through the
 * proxy and the firewall, and the networks it is on. A container on the host's
 * own network has neither, and the one thing to know about it is that every
 * port it opens is open on the server, so that is the section.
 */
function Reach({ detail, routes }: { detail: ContainerDetail; routes?: PortRoute[] }) {
  if (detail.networkMode === "host") {
    return (
      <Section title={<Definition name="networkMode">Network</Definition>}>
        <p className="flex items-center gap-2 text-body text-warning">
          <Warning aria-hidden className="size-4 shrink-0" />
          The server&rsquo;s own network: every port it opens is open on the server.
        </p>
      </Section>
    )
  }
  if (!detail.networkDetails.length && !detail.exposure?.some((port) => port.hostPort)) return null
  return (
    <div className="grid min-w-0 items-start gap-8 @6xl/overview:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] [&>*]:min-w-0 [&>:only-child]:col-span-full">
      <PortsTable detail={detail} routes={routes} />
      <NetworksTable detail={detail} />
    </div>
  )
}
