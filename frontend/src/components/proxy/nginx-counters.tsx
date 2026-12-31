"use client"

import { useId, useRef, useState } from "react"
import { Warning } from "@/components/icons"
import { ApiError, get, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { ProxyMetrics } from "@/lib/proxy/types-metrics"
import { usePoll } from "@/hooks/use-poll"
import { GROUP } from "@/components/panel"
import { Stale } from "@/components/stale"
import { Status } from "@/components/status-dot"
import { ErrorState, Notice } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ProductLogo } from "@/components/product-logo"
import { cn } from "@/lib/utils"
import {
  connectionStates,
  mergeSeries,
  metricsCursor,
  perSecond,
  statusAddress,
  readingsStopped,
  type MetricsSeries,
} from "@/components/proxy/live-metrics-series"

/**
 * nginx's own requests and connections, as its stub_status counts them: a
 * card under the Traffic page's sites rather than a headline, because it
 * counts only what nginx answers. It stood under a chart of the hour on the
 * proxy's overview, which went when the overview was cut to what its reader
 * asks first (11 Dec 2026); the hour is this page's.
 *
 * The server reads the counters every five seconds from a status server it
 * writes into conf.d on loopback only, and only while an administrator has
 * the switch on: the file is the switch. The page asks for the readings it
 * lacks on the same cadence, and not while the tab is hidden. It is a poll,
 * so nothing here is drawn as live (§11).
 */
export function NginxCounters({ admin }: { admin: boolean }) {
  const held = useRef<MetricsSeries | undefined>(undefined)
  const [switching, setSwitching] = useState<"on" | "off">()
  // Not asked while a switch is in flight: the file goes in before nginx
  // reloads, and a reading taken between the two said "No answer" about a
  // server that was about to answer.
  const metrics = usePoll(
    async (signal) => {
      const report = await get<ProxyMetrics>("/proxy/metrics", metricsCursor(held.current), signal)
      held.current = mergeSeries(held.current, report)
      return { report, series: held.current }
    },
    5_000,
    [],
    { enabled: switching === undefined },
  )
  const report = metrics.data?.report

  const flip = async (on: boolean) => {
    setSwitching(on ? "on" : "off")
    try {
      const next = await put<ProxyMetrics>("/proxy/metrics", { enabled: on })
      if (on) {
        notify.success("Live metrics on", {
          description: `nginx answers on ${statusAddress(next)}, read every ${next.interval} seconds.`,
        })
      } else {
        notify.success("Live metrics off", {
          description: "The status server is out of conf.d and nginx reloaded without it.",
        })
      }
    } catch (err) {
      if (!on && err instanceof ApiError && err.code === "reload_failed") {
        // The file is out whatever nginx did: the switch is off, and the
        // message says whether the status server still answers until a reload.
        notify.warning("Live metrics off, nginx not reloaded", { description: err.message })
      } else {
        notify.error(on ? "Live metrics not switched on" : "Live metrics not switched off", err)
      }
    } finally {
      // Whatever happened, the next poll reads the switch as it now is.
      setSwitching(undefined)
    }
  }

  const state = switching ? (
    <Status state="activating" label={switching === "on" ? "Switching on…" : "Switching off…"} />
  ) : metrics.error && report ? (
    <Stale error={metrics.error} />
  ) : report?.enabled ? (
    report.error ? (
      <Status verdict="warning" label="No answer" />
    ) : // The switch beside it already says on or off; a word saying it again
    // is kept for the reader who has no switch.
    admin ? undefined : (
      <Status verdict="ok" label="On" />
    )
  ) : report && !admin ? (
    <Status tone="stopped" label="Off" />
  ) : undefined

  const switchId = useId()
  const switchable = Boolean(
    admin && report && !report.foreign && (report.supported || report.enabled),
  )
  const description =
    metrics.loading && !report ? (
      <Skeleton className="h-4 w-48" />
    ) : !report ? (
      metrics.error && <ErrorState error={metrics.error} onRetry={metrics.refresh} />
    ) : report.foreign ? (
      "Left alone: the status file is somebody else's."
    ) : !report.enabled ? (
      !report.supported ? (
        report.reason
      ) : admin ? (
        <span
          title={`Switching on adds a loopback-only status server to conf.d, tests the configuration and reloads nginx; its counters are then read every ${report.interval} seconds.`}
        >
          Off. Switch on to count requests and open connections as nginx itself answers them.
        </span>
      ) : (
        "Off. An administrator can switch these counters on."
      )
    ) : (
      <Readings report={report} failure={metrics.error} />
    )
  // The whole card is the switch's label, so a press anywhere on it flips
  // it: only the 36px switch at the far end answered, beside a strip of text
  // that looked as pressable and did nothing.
  const Card = switchable ? "label" : "div"
  return (
    <section
      aria-label="nginx counters"
      className="@container/counters flex min-w-0 flex-col gap-3"
    >
      <Card
        {...(switchable ? { htmlFor: switchId } : {})}
        className={cn(
          GROUP,
          "flex min-h-14 min-w-0 items-center gap-3 px-3 py-2.5",
          // Words too large for a third of a phone's line go under the mark
          // and its switch.
          "@max-3xs/counters:flex-wrap @max-3xs/counters:justify-between",
          switchable && "cursor-pointer transition-colors hover:bg-muted",
        )}
      >
        {/* Named for what it counts; stub_status is the module, said in the tooltip. */}
        <ProductLogo id="nginx" />
        <div className="min-w-0 flex-1 @max-3xs/counters:order-last @max-3xs/counters:basis-full">
          <p className="flex min-w-0 flex-wrap items-center gap-x-3 text-body leading-snug font-medium">
            nginx counters
            {state && <span className="text-hint font-normal">{state}</span>}
          </p>
          <div className="min-w-0 text-hint leading-snug text-pretty text-muted-foreground">
            {description}
          </div>
        </div>
        {admin && report && (
          <Switch
            id={switchId}
            aria-label="Live metrics"
            className="shrink-0"
            checked={switching ? switching === "on" : report.enabled}
            disabled={
              switching !== undefined ||
              Boolean(report.foreign) ||
              (!report.supported && !report.enabled)
            }
            onCheckedChange={flip}
          />
        )}
      </Card>
      {report?.foreign && (
        <Notice tone="warning" icon={Warning} title="The status file is not the dashboard's">
          <span className="font-id">{report.path}</span> was written by somebody else, so it is left
          alone. Move it aside to switch live metrics on from here.
        </Notice>
      )}
    </section>
  )
}

/**
 * The two readings stub_status has — requests as a rate from its counter, and
 * the connections open now — on one line. Readings that stopped lose their
 * figure: the last one is not the traffic now.
 */
function Readings({
  report,
  failure,
}: {
  report: ProxyMetrics
  /** Why the last poll failed: the report is the one before it, not now. */
  failure?: Error
}) {
  const current = report.error || failure ? undefined : report.current
  const rate = current?.requests
  const stopped = failure ? `Not updating: ${failure.message}` : readingsStopped(report)
  if (stopped) return <span className="text-warning">{stopped}</span>
  return (
    <span
      className="numeric flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1"
      title={`nginx's stub_status on ${statusAddress(report)}, read every ${report.interval} seconds; the dashboard's own reads are left out.`}
    >
      <span>
        <span className="font-medium text-foreground">{rate != null ? perSecond(rate) : "—"}</span>{" "}
        requests a second
      </span>
      <span>
        <span className="font-medium text-foreground">
          {current ? current.active.toLocaleString() : "—"}
        </span>{" "}
        connections open{current && ` (${connectionStates(current)})`}
      </span>
      {report.hourDropped > 0 && (
        <span className="text-warning">
          {report.hourDropped.toLocaleString()} turned away: worker_connections is full
        </span>
      )}
    </span>
  )
}
