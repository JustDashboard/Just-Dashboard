"use client"

import { useState } from "react"
import { usePoll } from "@/hooks/use-poll"
import { cn } from "@/lib/utils"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ErrorState, EmptyNote } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Detail } from "@/components/detail-list"
import { sharePercent } from "@/lib/format"
import { Stale } from "@/components/stale"
import { CompactReading, PerformanceReadings } from "@/components/database/ops/performance-readings"
import { FilterChip } from "@/components/chips"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { redisCommandStats } from "@/components/database/redis/api"
import { failedCalls, micros, perSecond } from "@/components/database/redis/performance/samples"
import {
  Fig,
  ShareCell,
  ShareHead,
  TitleAside,
  TitleFact,
} from "@/components/database/ops/performance-words"

import type { RedisCommandStat, RedisCommandStats } from "@/components/database/redis/types"
import type { Redis } from "@/components/database/redis/use-redis"

type Order = "usec" | "calls" | "usecPerCall"

const ORDERS: { id: Order; label: string }[] = [
  { id: "usec", label: "Total time" },
  { id: "calls", label: "Calls" },
  { id: "usecPerCall", label: "Time per call" },
]

/**
 * What the server's time went on, command by command.
 *
 * The figures count from when the server started. Total time is the order
 * that says where the load is — a command a microsecond long, run a million
 * times, weighs more than a slow one run once — and each command's share of
 * all of it is a figure beside its time, in a column of its own: it was a bar
 * under the name until 0.8.7. Two readings of the same counters give how
 * often each is being called now.
 *
 * What the server has run in all is one fact on the title line, where four
 * tiles stood over the list.
 */
export function CommandsView({ redis }: { redis: Redis }) {
  const { id } = redis
  const stats = usePoll((signal) => redisCommandStats(id, signal), 10_000, [id])
  const [order, setOrder] = useState<Order>("usec")
  // The reading before the newest, to say how often a command runs now.
  const [pair, setPair] = useState<{ before?: RedisCommandStats; now?: RedisCommandStats }>({})
  if (stats.data && pair.now?.sampledAtMs !== stats.data.sampledAtMs) {
    setPair({ before: pair.now, now: stats.data })
  }

  if (stats.error && !stats.data)
    return <ErrorState retryable error={stats.error} onRetry={stats.refresh} />
  if (!stats.data) return <LoadingPanel plain rows={8} />
  const data = stats.data

  const earlier = new Map(pair.before?.commands.map((command) => [command.command, command.calls]))
  const seconds = pair.before ? (data.sampledAtMs - pair.before.sampledAtMs) / 1000 : 0
  const nowRate = (command: RedisCommandStat): number | null => {
    const before = earlier.get(command.command)
    if (before === undefined || seconds <= 0 || command.calls < before) return null
    return (command.calls - before) / seconds
  }
  const rows = [...data.commands].sort((a, b) => b[order] - a[order])
  const percentiles = rows.some(
    (command) => command.p99Us !== undefined || command.p50Us !== undefined,
  )
  const orderLabel = ORDERS.find((entry) => entry.id === order)?.label
  const currentRate = (command: RedisCommandStat) => {
    const now = nowRate(command)
    return now === null ? "—" : `${perSecond(now)}/s`
  }

  return (
    <div className="space-y-6">
      <Stale
        form="strip"
        error={stats.error}
        subject="command statistics"
        onRetry={stats.refresh}
      />
      <Panel plain>
        <PanelHeader
          title="Commands"
          actions={
            <>
              <div
                role="group"
                aria-label="Order"
                className="flex min-w-0 flex-wrap gap-x-1 gap-y-2 pointer-coarse:gap-y-4"
              >
                {ORDERS.map((entry) => (
                  <FilterChip
                    key={entry.id}
                    selected={order === entry.id}
                    onClick={() => setOrder(entry.id)}
                  >
                    {entry.label}
                  </FilterChip>
                ))}
              </div>
            </>
          }
        >
          <TitleAside>
            <TitleFact>
              <Fig>{data.totalCalls.toLocaleString()}</Fig> run since it started, in{" "}
              <Fig>{micros(data.totalUsec)}</Fig>
              {data.totalCalls > 0 && (
                <>
                  : <Fig>{micros(data.totalUsec / data.totalCalls)}</Fig> each
                </>
              )}
            </TitleFact>
          </TitleAside>
        </PanelHeader>
        <PanelBody flush>
          {rows.length === 0 ? (
            <EmptyNote>No command has been run yet.</EmptyNote>
          ) : (
            <PerformanceReadings
              label="Command rankings"
              tableFrom={percentiles ? 750 : 570}
              compact={() =>
                rows.map((command) => {
                  const failures = failedCalls(command)
                  return (
                    <CompactReading
                      key={command.command}
                      title={command.command}
                      label={`Details for ${command.command}`}
                      details={
                        <>
                          <Detail label="Total time">{micros(command.usec)}</Detail>
                          <Detail label="Share">
                            {data.totalUsec > 0 ? sharePercent(command.usec / data.totalUsec) : "—"}
                          </Detail>
                          <Detail label="Calls">{command.calls.toLocaleString()}</Detail>
                          <Detail label="Now">{currentRate(command)}</Detail>
                          <Detail label="Time per call">{micros(command.usecPerCall)}</Detail>
                          {percentiles && (
                            <>
                              <Detail label="Median">
                                {command.p50Us === undefined ? "—" : micros(command.p50Us)}
                              </Detail>
                              <Detail label="99 in 100">
                                {command.p99Us === undefined ? "—" : micros(command.p99Us)}
                              </Detail>
                            </>
                          )}
                          <Detail label="Failed calls">
                            {command.failed?.toLocaleString() ?? "—"}
                          </Detail>
                          <Detail label="Rejected">
                            {command.rejected?.toLocaleString() ?? "—"}
                          </Detail>
                        </>
                      }
                    >
                      <span className="font-mono font-medium">{command.command}</span>
                      <span className="flex w-full flex-wrap items-baseline justify-between gap-x-2 text-muted-foreground">
                        <span>
                          {orderLabel}{" "}
                          <Fig>
                            {order === "calls"
                              ? command.calls.toLocaleString()
                              : micros(command[order])}
                          </Fig>
                        </span>
                        <span>
                          Failed{" "}
                          <Fig tone={failures ? "warning" : undefined}>
                            {failures?.toLocaleString() ?? "—"}
                          </Fig>
                        </span>
                      </span>
                    </CompactReading>
                  )
                })
              }
            >
              {() => (
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-2/5">Command</TableHead>
                      <TableHead
                        aria-sort={order === "usec" ? "descending" : undefined}
                        className="text-right"
                      >
                        Total time
                      </TableHead>
                      <ShareHead />
                      <TableHead
                        aria-sort={order === "calls" ? "descending" : undefined}
                        className="text-right"
                      >
                        Calls
                      </TableHead>
                      <TableHead className="text-right">Now</TableHead>
                      <TableHead
                        aria-sort={order === "usecPerCall" ? "descending" : undefined}
                        className="text-right"
                      >
                        Per call
                      </TableHead>
                      {percentiles && <TableHead className="text-right">Median</TableHead>}
                      {percentiles && <TableHead className="text-right">99 in 100</TableHead>}
                      <TableHead className="text-right">Failed</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((command) => {
                      const failed = failedCalls(command)
                      return (
                        <TableRow key={command.command}>
                          <TableCell className="py-2">
                            <span className="font-mono font-medium">{command.command}</span>
                          </TableCell>
                          <TableCell className="numeric text-right">
                            {micros(command.usec)}
                          </TableCell>
                          <ShareCell part={command.usec} whole={data.totalUsec} />
                          <TableCell className="numeric text-right">
                            {command.calls.toLocaleString()}
                          </TableCell>
                          <TableCell className="numeric text-right text-muted-foreground">
                            {currentRate(command)}
                          </TableCell>
                          <TableCell className="numeric text-right">
                            {micros(command.usecPerCall)}
                          </TableCell>
                          {percentiles && (
                            <TableCell className="numeric text-right text-muted-foreground">
                              {command.p50Us === undefined ? "—" : micros(command.p50Us)}
                            </TableCell>
                          )}
                          {percentiles && (
                            <TableCell className="numeric text-right text-muted-foreground">
                              {command.p99Us === undefined ? "—" : micros(command.p99Us)}
                            </TableCell>
                          )}
                          <TableCell
                            className={cn(
                              "numeric text-right",
                              failed ? "text-warning" : "text-muted-foreground",
                            )}
                          >
                            {failed?.toLocaleString() ?? "—"}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}
            </PerformanceReadings>
          )}
        </PanelBody>
      </Panel>
    </div>
  )
}
