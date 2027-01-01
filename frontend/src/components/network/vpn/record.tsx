"use client"

import { StaleNotice } from "@/components/stale"
import { useMemo, useState } from "react"
import { get, put, del } from "@/lib/api"
import { bytes, plural, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { WGEndpointEvidence, WGEvent, WGHistory, WGInterface, WGPeer } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { ChartPanel } from "@/components/chart-panel"
import { Detail, DetailList } from "@/components/detail-list"
import { Panel } from "@/components/panel"
import { Row, RowList } from "@/components/row-list"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Field } from "@/components/form"
import { Meter, utilisationTone } from "@/components/meter"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Segments } from "@/components/segments"
import { WindowPicker } from "@/components/window-picker"
import { useConfirm } from "@/components/confirm-dialog"

import {
  HISTORY_WINDOWS,
  type HistoryWindow,
  VERDICT_LABEL,
  eventLabel,
  outcomeTone,
  parseBudget,
  quotaPercent,
  quotaReset,
  verdictTone,
} from "./record-logic"
import { axisRate, formatRate, inOutSeries } from "@/components/in-out"

const TREND_SERIES = inOutSeries({ rx: "From it", tx: "To it" })
const iso = (unix: number) => new Date(unix * 1000).toISOString()

export function WindowToggle({
  value,
  onChange,
}: {
  value: HistoryWindow
  onChange: (next: HistoryWindow) => void
}) {
  return (
    <WindowPicker
      label="How far back the trend reaches"
      value={value}
      onChange={onChange}
      windows={HISTORY_WINDOWS.map((w) => ({ value: w, label: w }))}
    />
  )
}

/** One record: a trend, read from the server's samples. */
export function useHistory(tunnel: string, peer: string | undefined, span: HistoryWindow) {
  return usePoll<WGHistory>(
    (signal) =>
      get(
        `/network/vpn/wireguard/${encodeURIComponent(tunnel)}/history`,
        { window: span, ...(peer ? { peer } : {}) },
        signal,
      ),
    60_000,
    [tunnel, peer, span],
  )
}

export function Trend({ history, title }: { history: WGHistory | undefined; title: string }) {
  const rows = useMemo(
    () => (history?.points ?? []).map((p) => ({ ts: p.t * 1000, rx: p.rx, tx: p.tx })),
    [history],
  )
  if (history && history.recording === false) {
    return (
      <Notice title="Nothing is recorded">
        The metrics retention is zero (JD_METRICS_RETENTION), so no WireGuard traffic history is
        kept. Lifecycle events are recorded either way.
      </Notice>
    )
  }
  return (
    <ChartPanel
      title={title}
      level={3}
      rows={rows}
      series={TREND_SERIES}
      format={formatRate}
      axisFormat={axisRate}
      showPeaks={false}
      height={160}
      note="Nothing recorded for this window yet; the record reads every five minutes."
    />
  )
}

/** A tunnel's or a peer's lifecycle, newest first, each entry with its outcome. */
export function EventList({ events, label }: { events: WGEvent[]; label: string }) {
  if (events.length === 0) return <EmptyNote>Nothing recorded yet.</EmptyNote>
  return (
    <Panel framed>
      <RowList aria-label={label} className="@container/rows">
        {events.map((e) => (
          <Row
            key={e.id}
            title={
              <>
                {eventLabel(e.kind)}
                {e.peerName ? <span className="text-muted-foreground"> · {e.peerName}</span> : null}
              </>
            }
            subtitle={
              <>
                {/* The time has the row's end where there is room; narrower it
                    leads this line, so the event's own name is not cut for it. */}
                <span className="@md/rows:hidden">
                  {relativeTime(iso(e.at))}
                  {(e.detail || e.actor) && " · "}
                </span>
                {[e.detail, e.actor && `by ${e.actor}`].filter(Boolean).join(" · ")}
              </>
            }
            trailing={
              <>
                <Status tone={outcomeTone(e.outcome)} label={e.outcome} />
                <time
                  dateTime={iso(e.at)}
                  className="text-hint text-muted-foreground @max-md/rows:hidden"
                >
                  {relativeTime(iso(e.at))}
                </time>
              </>
            }
          />
        ))}
      </RowList>
    </Panel>
  )
}

type PeerRead = ReturnType<typeof useHistory>

/**
 * A peer's Traffic view: its traffic over time, how its encrypted packets
 * leave this server, every address it was seen dialling from, and its usage
 * budget. Its history is the page's other view, read by the same request.
 */
export function PeerTraffic({
  tunnel,
  peer,
  history,
  span,
  onSpan,
  onChanged,
}: {
  tunnel: WGInterface
  peer: WGPeer
  history: PeerRead
  span: HistoryWindow
  onSpan: (next: HistoryWindow) => void
  onChanged: () => void
}) {
  const endpoints = history.data?.endpoints ?? []
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-title font-semibold">Traffic</h2>
          <WindowToggle value={span} onChange={onSpan} />
        </div>
        {history.error && !history.data ? (
          <ErrorState error={history.error} onRetry={history.refresh} />
        ) : !history.data ? (
          <LoadingRows rows={2} />
        ) : (
          <>
            <StaleNotice
              error={history.error}
              refresh={history.refresh}
              lastSuccess={history.lastSuccess}
              reading="WireGuard record"
            />
            <Trend history={history.data} title={`${peer.name || peer.address} · ${span}`} />
          </>
        )}
      </div>
      {peer.transport && (
        <DetailList>
          <Detail label="Transport">
            <span className="flex flex-wrap items-center gap-2">
              <Status
                tone={peer.transport.state === "native" ? "running" : "warning"}
                label={
                  peer.transport.state === "native"
                    ? `through ${peer.transport.device}`
                    : peer.transport.state
                }
              />
              <span className="text-hint text-muted-foreground">
                checked {relativeTime(iso(peer.transport.checkedAt))}
              </span>
            </span>
            {peer.transport.reason && (
              <p className="text-hint text-muted-foreground">{peer.transport.reason}</p>
            )}
          </Detail>
        </DetailList>
      )}
      <div className="flex min-w-0 flex-col gap-2">
        <h2 className="text-title font-semibold">Seen from</h2>
        {endpoints.length === 0 ? (
          <p className="text-hint text-muted-foreground">
            No endpoint recorded yet: one appears once the peer dials in.
          </p>
        ) : (
          <Panel framed>
            <RowList aria-label={`Where ${peer.name || peer.address} was seen from`}>
              {endpoints.map((e) => (
                <Row
                  key={e.endpoint}
                  title={<span className="font-id">{e.endpoint}</span>}
                  subtitle={`first ${relativeTime(iso(e.firstSeen))} · ${plural(e.observations, "reading")}`}
                  trailing={
                    <time dateTime={iso(e.lastSeen)} className="text-hint text-muted-foreground">
                      last {relativeTime(iso(e.lastSeen))}
                    </time>
                  }
                />
              ))}
            </RowList>
          </Panel>
        )}
      </div>
      {peer.id > 0 && tunnel.managed && (
        <PeerBudget tunnel={tunnel} peer={peer} onChanged={onChanged} />
      )}
    </div>
  )
}

/** What was done to one peer, newest first, each with its outcome. */
export function PeerHistory({ peer, history }: { peer: WGPeer; history: PeerRead }) {
  if (history.error && !history.data)
    return <ErrorState error={history.error} onRetry={history.refresh} />
  if (!history.data)
    return (
      <Panel framed>
        <LoadingRows rows={4} className="p-5" />
      </Panel>
    )
  return (
    <EventList events={history.data.events ?? []} label={`${peer.name || peer.address} history`} />
  )
}

/**
 * A usage budget: a threshold the record measures the peer's traffic
 * against, in UTC calendar periods. It alerts; it never disconnects, because
 * a background cut could take the operator's own way in with it.
 */
function PeerBudget({
  tunnel,
  peer,
  onChanged,
}: {
  tunnel: WGInterface
  peer: WGPeer
  onChanged: () => void
}) {
  const { confirm, dialog } = useConfirm({ refresh: onChanged })
  // Clearing a budget is a destructive route; setting one is not.
  const { can } = useAuth()
  const [chosen, setPeriod] = useState<"day" | "week" | "month">()
  const period = chosen ?? peer.quota?.period ?? "month"
  const [limit, setLimit] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const base = `/network/vpn/wireguard/${encodeURIComponent(tunnel.name)}/peers/${peer.id}/quota`
  const parsed = parseBudget(limit)
  const problem = limit.trim() && !parsed ? "Use a figure in MB, GB or TB, at least 1 MB." : ""
  const save = async () => {
    if (!parsed) return
    setBusy(true)
    setError(undefined)
    try {
      await put(base, { period, limitBytes: parsed })
      notify.success(`${peer.name}'s budget is ${bytes(parsed)} a ${period}`)
      setLimit("")
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const clear = () =>
    confirm({
      title: `Clear ${peer.name}'s budget`,
      confirmLabel: "Clear",
      description: <p>Its recorded usage stays; only the threshold and its alert go.</p>,
      action: async () => {
        await del(base)
        notify.success("Budget cleared")
        onChanged()
      },
    })
  const q = peer.quota
  const reset = q && quotaReset(q)
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h2 className="text-title font-semibold">Budget</h2>
      {q && (
        <div className="space-y-1.5" aria-label={`${peer.name} budget`}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-body">
            <span className="numeric">
              {q.state === "unmeasured"
                ? "Not measured"
                : `${bytes(q.usedBytes)} of ${bytes(q.limitBytes)}`}
            </span>
            <span className="text-hint text-muted-foreground">
              this {q.period}
              {q.state === "exceeded" ? " · passed" : q.state === "warning" ? " · over 80%" : ""}
            </span>
          </div>
          {q.state !== "unmeasured" && (
            <Meter
              value={quotaPercent(q)}
              tone={q.state === "exceeded" ? "danger" : utilisationTone(quotaPercent(q))}
              mark={80}
              label={`${peer.name} budget used`}
            />
          )}
          <p className="text-hint text-muted-foreground">
            {reset && <>Resets {reset} at midnight UTC. </>}
            An alert, not a limit: the peer stays connected past it.
          </p>
          {can("destructive") && (
            <Button size="xs" variant="outline" onClick={clear}>
              Clear the budget
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <Field label="Per">
          <Segments
            label="Budget period"
            value={period}
            onChange={setPeriod}
            options={(["day", "week", "month"] as const).map((value) => ({ value, label: value }))}
          />
        </Field>
        <Field label={q ? "New budget" : "Budget"} htmlFor={`budget-${peer.id}`} error={problem}>
          <Input
            id={`budget-${peer.id}`}
            value={limit}
            placeholder="50 GB"
            onChange={(event) => setLimit(event.target.value)}
            aria-invalid={Boolean(problem)}
            className="w-32 font-id"
          />
        </Field>
        <Button
          size="sm"
          variant="outline"
          className="self-end"
          onClick={() => void save()}
          disabled={!parsed || busy}
          pending={busy}
        >
          Set budget
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-hint text-destructive">
          {error}
        </p>
      )}
      {dialog}
    </div>
  )
}

export function EndpointEvidence({ evidence }: { evidence: WGEndpointEvidence }) {
  return (
    <div className="space-y-2" aria-label="Endpoint evidence">
      <Status tone={verdictTone(evidence.verdict)} label={VERDICT_LABEL[evidence.verdict]} />
      <p className="text-hint text-muted-foreground">{evidence.explanation}</p>
      <DetailList>
        <Detail label="Endpoint">
          <span className="font-id">{evidence.endpoint}</span>
        </Detail>
        {evidence.addresses.map((a) => (
          <Detail key={a.address} label={evidence.kind === "hostname" ? "Resolves to" : "Address"}>
            <span className="font-id">{a.address}</span>
            <span className="text-muted-foreground">
              {" · "}
              {a.onHost ? `held on ${a.device}` : "not held here"}
              {a.public ? " · public" : " · private"}
            </span>
          </Detail>
        ))}
        <Detail label="UDP port">
          {evidence.port} ·{" "}
          {evidence.listening ? "a socket holds it here" : "nothing holds it here"}
        </Detail>
      </DetailList>
    </div>
  )
}
