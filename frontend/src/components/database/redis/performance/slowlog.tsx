"use client"

import Link from "@/components/link"
import { Trash } from "@/components/icons"
import { plural, relativeTime, timestamp } from "@/lib/format"
import { usePoll } from "@/hooks/use-poll"
import { useArrivals } from "@/hooks/use-arrivals"
import { cn } from "@/lib/utils"
import { useConfirm } from "@/components/confirm-dialog"
import { FormFact } from "@/components/form"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ErrorState, EmptyState } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { EngineMark } from "@/components/database/kit"
import { redisSlowlog, redisSlowlogReset } from "@/components/database/redis/api"
import { bytesLabel } from "@/components/database/redis/bytes"
import { micros } from "@/components/database/redis/performance/samples"
import { argsAfterCommand } from "@/components/database/redis/performance/slowlog-line"
import { FIT_COLUMN } from "@/components/database/ops/performance-parts"
import { Fig, TitleAside, TitleFact } from "@/components/database/ops/performance-words"

import type { Redis } from "@/components/database/redis/use-redis"
import { useBreakpoint } from "@/lib/breakpoints"

/**
 * The commands the server found slow, newest first.
 *
 * The server keeps the last so many commands that ran longer than its
 * threshold, with their arguments as it abbreviated them. Both figures are
 * the server's settings and are changed under Settings; emptying the log is
 * a removal, and is offered only to a role that may remove things.
 */
export function SlowlogView({ redis }: { redis: Redis }) {
  const { id, conn, engine, href, canDestroy } = redis
  const log = usePoll((signal) => redisSlowlog(id, signal), 10_000, [id])
  const { confirm, dialog } = useConfirm(log)
  const arrived = useArrivals(log.data?.entries.map((entry) => String(entry.id)) ?? [])
  // On a phone the client's address gives its column to the command, which
  // is what the row is about; the address stays on the command's tooltip.
  const roomy = useBreakpoint("sm")

  if (log.error && !log.data)
    return <ErrorState retryable error={log.error} onRetry={log.refresh} />
  if (!log.data) return <LoadingPanel plain rows={6} />
  const data = log.data

  if (!data.supported) {
    return (
      <EmptyState
        mark={<EngineMark engine={engine} />}
        title="This server keeps no slow log"
        description={data.reason}
      />
    )
  }

  const off = data.thresholdUs !== undefined && data.thresholdUs < 0
  const slowest = data.entries.reduce((most, entry) => Math.max(most, entry.durationUs), 0)

  const reset = () =>
    confirm({
      title: "Empty the slow log",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: conn.name,
        facts: <FormFact label="Holds">{plural(data.length, "entry", "entries")}</FormFact>,
      },
      description:
        "Every entry the server has kept is discarded. It is the server's own log, so it is emptied for everybody who reads it.",
      confirmLabel: "Empty the slow log",
      action: async () => {
        await redisSlowlogReset(id)
      },
      onDone: log.refresh,
    })

  return (
    <div className="space-y-6">
      {dialog}
      {log.error && (
        <p role="status" className="text-hint text-warning">
          The log could not be read again just now: {log.error.message}
        </p>
      )}

      <Panel>
        <PanelHeader
          title="Slow commands"
          actions={
            <>
              <Button size="sm" variant="outline" asChild>
                <Link href={href("settings")}>Change the threshold</Link>
              </Button>
              {canDestroy && engine.can("queryLogReset") && data.length > 0 && (
                <Button size="sm" variant="danger" onClick={reset}>
                  <Trash />
                  Empty the log
                </Button>
              )}
            </>
          }
        >
          <TitleAside>
            {/* The server's two settings and what the log holds, where four
                tiles stood over the list. */}
            <TitleFact>
              {off ? (
                "off"
              ) : (
                <>
                  slower than <Fig>{micros(data.thresholdUs ?? 0)}</Fig>
                </>
              )}
              , holds <Fig>{data.length.toLocaleString()}</Fig> of the last{" "}
              <Fig>{(data.maxLen ?? 0).toLocaleString()}</Fig>
              {slowest > 0 && (
                <>
                  , the slowest <Fig>{micros(slowest)}</Fig>
                </>
              )}
            </TitleFact>
          </TitleAside>
        </PanelHeader>
        <PanelBody flush className={FIT_COLUMN}>
          {data.entries.length === 0 ? (
            <EmptyState
              mark={<EngineMark engine={engine} />}
              className="mt-4"
              title={off ? "The slow log is off" : "Nothing slow has been logged"}
              description={
                off
                  ? "slowlog-log-slower-than is negative, so the server records nothing. Set it under Settings."
                  : `No command has taken longer than ${micros(data.thresholdUs ?? 0)} since the log was last emptied.`
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>When</TableHead>
                  <TableHead className="text-right">Took</TableHead>
                  <TableHead className="w-full">Command</TableHead>
                  {roomy && <TableHead>Client</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.entries.map((entry) => {
                  const args = argsAfterCommand(entry.command, entry.args.map(bytesLabel)).join(" ")
                  const client = entry.clientName || entry.client
                  const line = `${entry.command} ${args}`.trim()
                  return (
                    <TableRow
                      key={entry.id}
                      className={cn(arrived.has(String(entry.id)) && "animate-rise")}
                    >
                      <TableCell className="text-muted-foreground" title={timestamp(entry.at)}>
                        {relativeTime(entry.at)}
                      </TableCell>
                      <TableCell className="numeric text-right font-medium">
                        {micros(entry.durationUs)}
                      </TableCell>
                      <TableCell className="max-w-0 font-mono">
                        <span
                          className="block truncate"
                          title={!roomy && client ? `${line} — from ${client}` : line}
                        >
                          <span className="font-medium">{entry.command}</span>{" "}
                          <span className="text-muted-foreground">{args}</span>
                        </span>
                      </TableCell>
                      {roomy && (
                        <TableCell className="font-id text-muted-foreground">
                          {client || "—"}
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </PanelBody>
      </Panel>
    </div>
  )
}
