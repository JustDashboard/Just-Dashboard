"use client"

import { useMemo } from "react"
import Link from "next/link"
import { bytes, duration, rate, relativeTime } from "@/lib/format"
import { usePoll } from "@/hooks/use-poll"
import { ChartPanel } from "@/components/chart-panel"
import { ChartReadings, SeriesReading } from "@/components/metrics/chart-reading"
import type { Series } from "@/components/metrics/metric-chart"
import { RowLink } from "@/components/row-link"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ErrorState, EmptyNote } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { redisLatency } from "@/components/database/redis/api"
import {
  countScale,
  perSecond,
  type StatRow,
} from "@/components/database/redis/performance/samples"

import type { Redis } from "@/components/database/redis/use-redis"

// Module constants: `ChartPanel` is memoised on its props, and a series or a
// formatter made fresh each render would redraw every chart on every sample.
// Each line in its measurement's hue (§10), the database home's: work done
// violet, what is held blue, hits green against misses magenta.
const OPS: Series[] = [{ key: "ops", label: "Commands", color: "var(--chart-4)", kind: "area" }]
const MEMORY: Series[] = [
  { key: "memory", label: "Used by data", color: "var(--chart-2)", kind: "area" },
  { key: "rss", label: "Held from the system", color: "var(--chart-4)", kind: "line" },
]
const LOOKUPS: Series[] = [
  { key: "hits", label: "Hits", color: "var(--chart-5)", kind: "area" },
  { key: "misses", label: "Misses", color: "var(--chart-3)", kind: "line" },
]
const CLIENTS: Series[] = [
  { key: "clients", label: "Connected", color: "var(--chart-2)", kind: "area" },
  { key: "blocked", label: "Blocked", color: "var(--chart-3)", kind: "line" },
]
const NETWORK: Series[] = [
  { key: "netIn", label: "Received", color: "var(--chart-2)", kind: "area" },
  { key: "netOut", label: "Sent", color: "var(--chart-5)", kind: "area" },
]
const EXPIRY: Series[] = [
  { key: "expired", label: "Expired", color: "var(--chart-4)", kind: "area" },
  { key: "evicted", label: "Evicted", color: "var(--chart-3)", kind: "line" },
]

const perSecondLabel = (value: number) => `${perSecond(value)}/s`
const bytesLabel = (value: number) => bytes(value)
const bytesAxis = (value: number) => bytes(value, 0)
const rateLabel = (value: number) => rate(value)
const countLabel = (value: number) =>
  Number.isInteger(value) ? value.toLocaleString() : value.toFixed(2)
const wholeLabel = (value: number) => Math.round(value).toLocaleString()
const percentLabel = (value: number) => `${value.toFixed(1)}%`

/** The newest reading a series has in the rows on screen. */
function latest(rows: readonly StatRow[], key: Exclude<keyof StatRow, "ts">): number | null {
  for (let index = rows.length - 1; index >= 0; index--) {
    const value = rows[index][key]
    if (value !== null) return value
  }
  return null
}

/**
 * The page's own samples as charts, and the two readings that sit beside
 * them: how the keys are spread over the numbered databases, and the spikes
 * the server's latency monitor has caught.
 *
 * The charts are live samples and say so. A rate needs two of them, so a
 * chart is empty for the first few seconds, and a series the server does not
 * report is left out rather than drawn at zero.
 */
export function OverviewView({
  redis,
  rows,
  everyMs,
  recorded,
}: {
  redis: Redis
  rows: StatRow[]
  everyMs: number
  /** The rows open on the recorder's hour, before the page's own samples. */
  recorded: boolean
}) {
  const { id, server, href, engine } = redis
  const latency = usePoll((signal) => redisLatency(id, signal), 15_000, [id], {
    enabled: engine.can("latency"),
  })
  const waiting = `A rate is the difference between two readings: the first appears ${Math.round((everyMs * 2) / 1000)} seconds after the page opens.`
  const keyspace = server.data?.keyspace
  // Clients come whole: the axis is whole numbers up to the most seen. Held
  // by that figure, so the chart's props stay the same from sample to sample.
  const most = rows.reduce((top, row) => Math.max(top, row.clients ?? 0, row.blocked ?? 0), 0)
  const clientScale = useMemo(() => countScale(most), [most])
  const ceiling = server.data?.memory.max ?? 0
  const memory = latest(rows, "memory")

  return (
    <div className="space-y-8">
      <div className="grid gap-x-8 gap-y-6 lg:grid-cols-2 [&>*]:min-w-0">
        <ChartPanel
          plain
          title="Throughput"
          actions={
            <ChartReadings>
              <SeriesReading
                series={OPS[0]}
                value={latest(rows, "ops")}
                format={perSecondLabel}
                note="commands"
              />
            </ChartReadings>
          }
          rows={rows}
          series={OPS}
          format={perSecondLabel}
          note={waiting}
        />
        <ChartPanel
          plain
          title="Memory"
          actions={
            <ChartReadings>
              <SeriesReading
                series={MEMORY[0]}
                value={memory}
                format={bytesLabel}
                note={ceiling > 0 ? `of ${bytes(ceiling)}` : "used"}
                meter={ceiling > 0 && memory !== null ? (memory / ceiling) * 100 : undefined}
              />
            </ChartReadings>
          }
          rows={rows}
          series={MEMORY}
          format={bytesLabel}
          axisFormat={bytesAxis}
          note="The server does not report its memory."
        />
        <ChartPanel
          plain
          title="Lookups"
          actions={
            <ChartReadings>
              <SeriesReading
                series={LOOKUPS[0]}
                value={latest(rows, "hitRate")}
                format={percentLabel}
                note="hit"
              />
              <SeriesReading
                series={LOOKUPS[1]}
                value={latest(rows, "misses")}
                format={perSecondLabel}
                note="misses"
              />
            </ChartReadings>
          }
          rows={rows}
          series={LOOKUPS}
          format={perSecondLabel}
          note={waiting}
        />
        <ChartPanel
          plain
          title="Clients"
          actions={
            <ChartReadings>
              <SeriesReading
                series={CLIENTS[0]}
                value={latest(rows, "clients")}
                format={wholeLabel}
                note="connected"
              />
              <SeriesReading
                series={CLIENTS[1]}
                value={latest(rows, "blocked")}
                format={wholeLabel}
                note="blocked"
              />
            </ChartReadings>
          }
          rows={rows}
          series={CLIENTS}
          format={countLabel}
          axisFormat={wholeLabel}
          domain={clientScale.domain}
          yTicks={clientScale.ticks}
        />
        <ChartPanel
          plain
          title="Network"
          actions={
            <ChartReadings>
              <SeriesReading
                series={NETWORK[0]}
                value={latest(rows, "netIn")}
                format={rateLabel}
                note="in"
              />
              <SeriesReading
                series={NETWORK[1]}
                value={latest(rows, "netOut")}
                format={rateLabel}
                note="out"
              />
            </ChartReadings>
          }
          rows={rows}
          series={NETWORK}
          format={rateLabel}
          note={waiting}
        />
        <ChartPanel
          plain
          title="Keys leaving"
          actions={
            <ChartReadings>
              <SeriesReading
                series={EXPIRY[0]}
                value={latest(rows, "expired")}
                format={perSecondLabel}
                note="expired"
              />
              <SeriesReading
                series={EXPIRY[1]}
                value={latest(rows, "evicted")}
                format={perSecondLabel}
                note="evicted"
              />
            </ChartReadings>
          }
          rows={rows}
          series={EXPIRY}
          format={perSecondLabel}
          note={waiting}
        />
      </div>
      <p className="text-hint text-muted-foreground">
        {recorded
          ? `The last hour as the recorder kept it, every 30 seconds, then sampled every ${Math.round(everyMs / 1000)} seconds since this page was opened.`
          : `Sampled every ${Math.round(everyMs / 1000)} seconds since this page was opened. The recorder has kept nothing for this server yet.`}
      </p>

      <div className="grid items-start gap-8 lg:grid-cols-2 [&>*]:min-w-0">
        <Panel plain>
          <PanelHeader title="Databases" />
          <PanelBody flush className="group-data-[plain]/panel:-mx-4">
            {server.error && !server.data ? (
              <ErrorState
                retryable
                error={server.error}
                onRetry={server.refresh}
                className="my-3"
              />
            ) : !keyspace ? (
              <LoadingRows rows={3} className="py-3" />
            ) : keyspace.length === 0 ? (
              <EmptyNote>No database holds a key.</EmptyNote>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Database</TableHead>
                    <TableHead className="text-right">Keys</TableHead>
                    <TableHead className="text-right">Set to expire</TableHead>
                    <TableHead className="text-right">Average time left</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {keyspace.map((space) => (
                    <TableRow key={space.db}>
                      <TableCell>
                        <RowLink mono onClick={() => redis.goto("data", { db: String(space.db) })}>
                          db{space.db}
                          {space.db === server.data?.db ? " · connects here" : ""}
                        </RowLink>
                      </TableCell>
                      <TableCell className="numeric text-right">
                        {space.keys.toLocaleString()}
                      </TableCell>
                      <TableCell className="numeric text-right">
                        {space.expires.toLocaleString()}
                      </TableCell>
                      <TableCell className="numeric text-right text-muted-foreground">
                        {space.expires > 0 ? duration(space.avgTtlMs / 1000) : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </PanelBody>
        </Panel>

        {engine.can("latency") && (
          <Panel plain>
            <PanelHeader title="Latency spikes" />
            <PanelBody flush className="group-data-[plain]/panel:-mx-4">
              {latency.error && !latency.data ? (
                <ErrorState
                  retryable
                  error={latency.error}
                  onRetry={latency.refresh}
                  className="my-3"
                />
              ) : !latency.data ? (
                <LoadingRows rows={3} className="py-3" />
              ) : latency.data.events.length === 0 ? (
                <EmptyNote className="text-pretty">
                  {latency.data.reason ??
                    `Nothing has taken longer than ${latency.data.thresholdMs ?? 0} ms.`}{" "}
                  {!latency.data.enabled && latency.data.supported && (
                    <>
                      Set <span className="font-mono text-xs">latency-monitor-threshold</span> under{" "}
                      <Link href={href("settings")} className="underline underline-offset-2">
                        Settings
                      </Link>{" "}
                      to record them.
                    </>
                  )}
                </EmptyNote>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>What stalled</TableHead>
                      <TableHead className="text-right">Latest</TableHead>
                      <TableHead className="text-right">Worst</TableHead>
                      <TableHead className="text-right">Last seen</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {latency.data.events.map((event) => (
                      <TableRow key={event.event}>
                        <TableCell className="font-mono">{event.event}</TableCell>
                        <TableCell className="numeric text-right">{event.latestMs} ms</TableCell>
                        <TableCell className="numeric text-right">{event.maxMs} ms</TableCell>
                        <TableCell className="text-right text-muted-foreground">
                          {relativeTime(event.at)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </PanelBody>
          </Panel>
        )}
      </div>
    </div>
  )
}
