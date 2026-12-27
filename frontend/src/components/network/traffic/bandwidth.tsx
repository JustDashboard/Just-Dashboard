"use client"

import { StaleNotice } from "@/components/stale"
import type { ContainerTraffic, NetworkLink } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"

import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ErrorState } from "@/components/state"
import type { LiveTraffic } from "@/components/network/use-live-traffic"
import { InterfaceCharts, TrafficRangePicker, type ChartDevices } from "./interface-charts"
import { LiveContext } from "./live-context"
import type { RecordedWindow, TrafficSpan } from "./span"
import { TrafficWorkloads } from "./workloads"

/**
 * The page's first view: what is moving, on which device, and who moves it.
 *
 * The chart leads, with one shared period for the other devices and workloads.
 * The live readings between them always describe this host, even when the
 * selected device is a tunnel or someone is looking at a historical period.
 * Live uses the page's two-second ring. A recorded window uses samples from
 * that period, including a range typed in the picker or dragged on a chart.
 * The programs and containers moving the most follow the devices.
 */
export function Bandwidth({
  live,
  links,
  charts,
  containers,
  range,
  span,
  onSpan,
}: {
  live: LiveTraffic
  links: PollState<NetworkLink[]>
  charts: ChartDevices
  containers: PollState<ContainerTraffic>
  range: RecordedWindow
  span: TrafficSpan
  onSpan: (next: TrafficSpan) => void
}) {
  const { phone, uplink } = charts
  const health = <LiveContext live={live} uplink={uplink} />
  const period = <TrafficRangePicker value={span} onChange={onSpan} />
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Panel plain aria-label="Bandwidth by device">
        {phone ? (
          <div className="min-w-0">
            <h2 className="sr-only">Devices</h2>
            {period}
          </div>
        ) : (
          <PanelHeader title="Devices" actions={period} />
        )}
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
            <>
              <ErrorState error={links.error} onRetry={links.refresh} retryable />
              {health}
            </>
          ) : (
            <InterfaceCharts
              health={health}
              charts={charts}
              live={live.series}
              span={span}
              onSpan={onSpan}
            />
          )}
        </PanelBody>
      </Panel>

      <Panel plain aria-label="Traffic by workload">
        <PanelHeader title="Traffic by workload" />
        <PanelBody>
          <TrafficWorkloads span={span} range={range} containers={containers} />
        </PanelBody>
      </Panel>
    </div>
  )
}
