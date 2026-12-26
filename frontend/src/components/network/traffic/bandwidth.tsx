"use client"

import { StaleNotice } from "@/components/stale"
import { plural } from "@/lib/format"
import type { ContainerTraffic, NetworkLink } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"

import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ErrorState } from "@/components/state"
import type { LiveTraffic } from "@/components/network/use-live-traffic"
import { InterfaceCharts, TrafficRangePicker } from "./interface-charts"
import { LiveContext } from "./live-context"
import type { RecordedWindow, TrafficSpan } from "./span"
import { TrafficWorkloads } from "./workloads"

/**
 * The page's first view: what is moving, on which device, and who moves it.
 *
 * Two readings the byte rates cannot carry — the uplink's packets and TCP's
 * health — then device charts, or a single chart and rates on a phone. The
 * window on the section's title line applies to the chart and rates together.
 * Live uses the page's two-second ring. A recorded window uses samples from
 * that period, including a range typed in the picker or dragged on a chart.
 * The programs and containers moving the most follow the devices.
 */
export function Bandwidth({
  live,
  links,
  containers,
  range,
  span,
  onSpan,
}: {
  live: LiveTraffic
  links: PollState<NetworkLink[]>
  containers: PollState<ContainerTraffic>
  range: RecordedWindow
  span: TrafficSpan
  onSpan: (next: TrafficSpan) => void
}) {
  const uplink = links.data?.find((l) => l.role === "uplink")?.name
  const shown = links.data?.filter(
    (l) => l.role !== "container" && l.owner !== "kernel" && l.adminUp,
  ).length
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <LiveContext live={live} uplink={uplink} />

      <Panel plain aria-label="Bandwidth by device">
        <PanelHeader
          title="Devices"
          actions={
            <span className="flex max-w-full min-w-0 flex-wrap items-start justify-end gap-x-4 gap-y-2">
              {/* From `sm`: on a phone the count and the windows are wider than
                  the row beside "Devices", so the count landing put them on a
                  row of their own and moved every device down. The devices
                  are drawn under it, one each. */}
              {shown !== undefined && (
                <span className="numeric flex h-8 items-center text-hint text-muted-foreground max-sm:hidden">
                  {plural(shown, "device")}
                </span>
              )}
              <TrafficRangePicker value={span} onChange={onSpan} />
            </span>
          }
        />
        <PanelBody className="flex flex-col gap-6">
          {links.data && (
            <StaleNotice
              error={links.error}
              refresh={links.refresh}
              lastSuccess={links.lastSuccess}
              reading="link inventory"
            />
          )}
          {span === "live" && live.error && live.now > 0 && (
            <StaleNotice
              error={live.error}
              refresh={live.refresh}
              lastSuccess={live.lastSuccess}
              reading="live throughput"
            />
          )}
          {!links.data && links.error ? (
            <ErrorState error={links.error} onRetry={links.refresh} retryable />
          ) : (
            <InterfaceCharts links={links.data} live={live.series} span={span} onSpan={onSpan} />
          )}
        </PanelBody>
      </Panel>

      <Panel plain aria-label="Who is moving them">
        <PanelHeader title="Who is moving them" />
        <PanelBody>
          <TrafficWorkloads span={span} range={range} containers={containers} />
        </PanelBody>
      </Panel>
    </div>
  )
}
