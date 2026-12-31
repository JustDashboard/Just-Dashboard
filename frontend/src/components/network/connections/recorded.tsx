"use client"

import { StaleNotice } from "@/components/stale"
import Link from "@/components/link"
import { useMemo } from "react"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import { flowOwnerName, type FlowReport } from "@/lib/network/flows"
import { foldHistoricalFlows } from "@/lib/network/traffic"
import { type PollState, usePoll } from "@/hooks/use-poll"
import { ChoiceList } from "@/components/choice-row"
import { ClockRewind } from "@/components/icons"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"

import { Select, SelectItem } from "@/components/ui/select"
import { RecordedRow } from "@/components/network/connections/rows"

/**
 * Who was connected during a past hour, from the opt-in socket history,
 * folded by remote address in the live list's shape; each address opens its
 * own page on the same hour. It says what the hour's record could see: how
 * many samples were taken, which sources failed, and whether more rows were
 * kept than are shown. With the history off there is no past to choose from,
 * and it says so and where to turn it on.
 */
export function RecordedConnections({
  hours,
  hour,
  onHour,
  query,
  search,
}: {
  hours: { from: string; to: string; label: string }[]
  hour: string
  onHour: (from: string) => void
  query: string
  /** The list's search, shared with the live view, at the toolbar's end. */
  search: React.ReactNode
}) {
  const chosen = hours.find((h) => h.from === hour) ?? hours[0]
  const report = usePoll<FlowReport>(
    (signal) => get("/network/flows/", { from: chosen.from, to: chosen.to, limit: 1000 }, signal),
    60_000,
    [chosen.from],
  )
  const peers = useMemo(() => {
    const folded = foldHistoricalFlows(report.data?.rows ?? [], (row) =>
      flowOwnerName(row.socket.owner),
    )
    const q = query.trim().toLowerCase()
    return q
      ? folded.filter((p) =>
          `${p.address} ${p.owners.join(" ")} ${p.localPorts.join(" ")}`.toLowerCase().includes(q),
        )
      : folded
  }, [report.data?.rows, query])
  return (
    <RecordedHistory
      label="Recorded connections"
      report={report}
      hours={hours}
      hour={chosen.from}
      onHour={onHour}
      summary={
        <span className="numeric text-hint text-muted-foreground">
          {plural(peers.length, "address", "addresses")} · from socket history
        </span>
      }
      search={search}
      empty={
        peers.length ? undefined : query.trim() ? (
          <>No recorded address matches &ldquo;{query.trim()}&rdquo;.</>
        ) : (
          "No remote address was recorded in this hour."
        )
      }
    >
      <ChoiceList aria-label="Recorded addresses">
        {peers.map((p) => (
          <RecordedRow key={p.address} peer={p} hour={chosen.from} />
        ))}
      </ChoiceList>
    </RecordedHistory>
  )
}

/** Both views report the same coverage of one hour, but count and render different things. */
export function RecordedHistory({
  report,
  label,
  hours,
  hour,
  onHour,
  summary,
  search,
  empty,
  children,
}: {
  report: PollState<FlowReport>
  label: string
  hours: { from: string; to: string; label: string }[]
  hour: string
  onHour: (from: string) => void
  summary: React.ReactNode
  search?: React.ReactNode
  empty?: React.ReactNode
  children: React.ReactNode
}) {
  const coverage = report.data?.coverageHours.find((c) => c.hour.startsWith(hour.slice(0, 13)))
  const off = report.data && !report.data.settings.enabled && report.data.rows.length === 0
  return (
    <div
      aria-label={label}
      role="region"
      className="@container/history flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select
          value={hour}
          onValueChange={onHour}
          className="w-full max-w-full min-w-0 font-id @xl/history:w-72"
          size="sm"
          aria-label="Which hour"
        >
          {hours.map((h) => (
            <SelectItem key={h.from} value={h.from} className="font-id">
              {h.label}
            </SelectItem>
          ))}
        </Select>
        {report.data && !off && summary}
        {search && (
          <>
            <span className="flex-1" />
            {search}
          </>
        )}
      </div>
      {report.data && (
        <StaleNotice
          error={report.error}
          refresh={report.refresh}
          lastSuccess={report.lastSuccess}
          reading="socket history"
        />
      )}
      {!report.data ? (
        report.error ? (
          <ErrorState error={report.error} onRetry={report.refresh} retryable />
        ) : (
          <LoadingRows rows={4} />
        )
      ) : off ? (
        <HistoryOff />
      ) : empty ? (
        <EmptyNote>{empty}</EmptyNote>
      ) : (
        children
      )}
      {report.data && !off && (
        <p className="text-hint text-muted-foreground">
          {coverage
            ? `${plural(coverage.samples, "sample")} in this hour${coverage.failedSources ? `, ${plural(coverage.failedSources, "failed source")}` : ""}${coverage.discardedIntervals ? `, ${plural(coverage.discardedIntervals, "discarded interval")}` : ""}. `
            : "No sample was taken in this hour. "}
          {report.data.truncated && "More rows were kept than are shown. "}
          Sockets that opened and closed between two samples are not in the record; UDP has no byte
          counters.
        </p>
      )}
    </div>
  )
}

/**
 * Socket history is off and kept nothing of the hour: there is no past to
 * read, and the next step is the page that turns it on.
 */
function HistoryOff() {
  return (
    <EmptyState
      icon={ClockRewind}
      title="Socket history is off"
      description="Nothing is kept of connections once they close, so there is no past hour to read."
      action={
        <Button asChild size="sm" variant="outline">
          <Link href="/network/flows">Turn on socket history</Link>
        </Button>
      }
    />
  )
}
