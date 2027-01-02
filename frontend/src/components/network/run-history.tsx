"use client"

import { Panel, PanelBody } from "@/components/panel"
import { StaleNotice } from "@/components/stale"
import Link from "@/components/link"
import { ErrorState } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { timestamp } from "@/lib/format"
import {
  diagnosticReading,
  formatMetric,
  historyKeys,
  readDiagnosticHistory,
  type DiagnosticRun,
} from "@/lib/network/diagnostics"

/**
 * Every retained run of exactly this request, oldest first, with its outcome
 * and the numbers the tool measured — loss and jitter for ping, hops for a
 * traceroute, days left on a certificate. It reads saved runs only.
 */
export function RunHistory({ run }: { run: DiagnosticRun }) {
  const history = usePoll(
    async (signal) =>
      readDiagnosticHistory(
        await get<unknown>(
          `/network/diagnostics/${encodeURIComponent(run.id)}/history`,
          undefined,
          signal,
        ),
      ),
    0,
    [run.id, run.status],
  )
  const keys = history.data ? historyKeys(history.data) : []
  return (
    <section aria-label="Run history" className="min-w-0 space-y-3">
      <StaleNotice
        error={history.data ? history.error : undefined}
        refresh={history.refresh}
        lastSuccess={history.lastSuccess}
        reading="run history"
      />
      {!history.data && history.error && (
        <ErrorState error={history.error} onRetry={history.refresh} />
      )}
      {!history.data && !history.error && <LoadingPanel plain />}
      {history.data && history.data.points.length < 2 && (
        <p className="text-body text-muted-foreground">
          Only this run is retained for the request. Rerun it to build a history.
        </p>
      )}
      {history.data && history.data.points.length > 0 && (
        <Panel framed>
          <PanelBody flush>
            <Table
              containerClassName="max-h-[32rem]"
              // The day, whose run it is and how it ended fit a phone.
              className="max-sm:[&_:is(td,th)+:is(td,th)]:pl-0"
            >
              <TableHeader>
                <TableRow>
                  <TableHead>Run</TableHead>
                  <TableHead>Outcome</TableHead>
                  {keys.map((key) => (
                    <TableHead key={key.key}>{key.label}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.data.points.map((point) => (
                  <TableRow key={point.id} aria-current={point.id === run.id ? "true" : undefined}>
                    <TableCell>
                      {point.id === run.id ? (
                        <time dateTime={point.createdAt} className="font-medium">
                          {timestamp(point.createdAt)}
                          <span className="ml-1.5 font-normal text-muted-foreground">
                            (this run)
                          </span>
                        </time>
                      ) : (
                        <Link
                          href={`/network/runs/${encodeURIComponent(point.id)}?tab=history`}
                          className="rounded-sm focus-ring hover:underline"
                        >
                          <time dateTime={point.createdAt}>{timestamp(point.createdAt)}</time>
                        </Link>
                      )}
                    </TableCell>
                    <TableCell>{diagnosticReading(point).label}</TableCell>
                    {keys.map((key) => {
                      const metric = point.metrics.find((entry) => entry.key === key.key)
                      return (
                        <TableCell key={key.key} className="numeric">
                          {metric ? formatMetric(metric) : "—"}
                        </TableCell>
                      )
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </PanelBody>
        </Panel>
      )}
      {history.data?.limitations.map((line) => (
        <p key={line} className="text-hint text-muted-foreground">
          {line}
        </p>
      ))}
    </section>
  )
}
