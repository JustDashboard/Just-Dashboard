"use client"

import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { bytes, timestamp } from "@/lib/format"
import type {
  RequestEntry,
  RecordHeader,
  RequestRecordDetail,
  RequestRecordReading,
  RequestSummary,
} from "@/lib/types"
import { LATENCY_SHARE } from "@/lib/latency-words"
import { latency, requestIdentity } from "@/lib/requests"
import { CopyAction, CopyButton } from "@/components/copy"
import { Disclosure } from "@/components/form"
import { PaneSection } from "@/components/panel"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { queryParams, standingOf } from "@/components/deploy/request-record-model"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * The deeper part of the inspector: the address taken apart, where the
 * request stands in its window, and what the proxy's log holds beyond the row
 * — the connection, the headers and the entry itself, read back for the one
 * request that is open (`/requests/record`).
 */

export type Fact = [label: string, value: React.ReactNode, title?: string]

/** A narrow inspector gives each value the full line under its label. */
export function FactList({ facts }: { facts: Fact[] }) {
  return (
    <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs @max-2xs/record:grid-cols-1">
      {facts.map(([label, value, title]) => (
        <div key={label} className="contents">
          <dt className="text-hint leading-4 text-muted-foreground">{label}</dt>
          <dd
            className="min-w-0 truncate @max-2xs/record:wrap-anywhere @max-2xs/record:whitespace-normal"
            title={title ?? (typeof value === "string" ? value : undefined)}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** Names and values as long as they are: a header or a parameter is read whole. */
function Pairs({ pairs }: { pairs: { name: string; value: string; hidden?: boolean }[] }) {
  return (
    <dl className="space-y-2 text-xs">
      {pairs.map((pair, i) => (
        <div key={`${pair.name}:${i}`} className="min-w-0">
          <dt className="text-hint wrap-anywhere text-muted-foreground">{pair.name}</dt>
          <dd className="font-id leading-4 wrap-anywhere">
            {pair.hidden && pair.value === "hidden" ? (
              <span className="font-sans text-faint">hidden — a credential</span>
            ) : (
              pair.value || <span className="font-sans text-faint">empty</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** The whole address, to copy, and its query one parameter a line. */
export function AddressSection({ entry, url }: { entry: RequestEntry; url?: string }) {
  const params = queryParams(entry.query)
  return (
    <>
      {url && (
        <PaneSection title="Address" aside={<CopyAction text={url} label="Copy URL" />}>
          <p className="font-id text-xs leading-5 wrap-anywhere">
            <MonoValue value={url} />
          </p>
        </PaneSection>
      )}
      {params.length > 0 && (
        <PaneSection title="Query" count={params.length}>
          <Pairs pairs={params.map(([name, value]) => ({ name, value }))} />
        </PaneSection>
      )}
    </>
  )
}

/** How busy and how healthy this client and this path were in the window read. */
export function StandingSection({
  entry,
  summary,
}: {
  entry: RequestEntry
  summary: RequestSummary
}) {
  const { client, visitor, path } = standingOf(entry, summary)
  const facts: Fact[] = []
  const share = (count: number) =>
    `${count.toLocaleString()} ${count === 1 ? "request" : "requests"}`
  const failures = (errors: number, refused?: number, probes?: number) =>
    [
      errors > 0 && `${errors.toLocaleString()} failed`,
      refused && `${refused.toLocaleString()} refused`,
      probes && `${probes.toLocaleString()} probes`,
    ]
      .filter(Boolean)
      .join(" · ")
  if (client) {
    facts.push(["This client", share(client.count)])
    const wrong = failures(client.errors, client.refused, client.probes)
    if (wrong) facts.push(["Of those", wrong])
  }
  if (visitor) {
    facts.push(["Pages", visitor.pages.toLocaleString()])
    facts.push(["Downloaded", bytes(visitor.bytes)])
    facts.push(["First seen", timestamp(visitor.first)])
    facts.push(["Last seen", timestamp(visitor.last)])
    if (visitor.landing) facts.push(["Landed on", visitor.landing])
    if (visitor.journey.length > 0)
      facts.push(["Opened", visitor.journey.join(" → "), visitor.journey.join("\n")])
  }
  if (path) {
    const wrong = failures(path.errors)
    facts.push(["This path", [share(path.count), wrong].filter(Boolean).join(" · ")])
    if (path.p95 !== undefined)
      facts.push(["Path speed", `${LATENCY_SHARE.p95.toLowerCase()} inside ${latency(path.p95)}`])
  }
  if (facts.length === 0) return null
  return (
    <PaneSection title="In this window">
      <FactList facts={facts} />
    </PaneSection>
  )
}

/**
 * How long the inspector must stay on a request before its entry is read:
 * walking the list with ↓ held would otherwise start a read of the proxy's
 * files for every row passed over.
 */
const SETTLE_MS = 150

function settled(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, SETTLE_MS)
    signal.addEventListener("abort", () => {
      clearTimeout(timer)
      reject(new DOMException("aborted", "AbortError"))
    })
  })
}

/** The one request's entry in the proxy's log, read when it is opened. */
export function useRequestRecord(
  base: string,
  scope: Record<string, number> | undefined,
  entry: RequestEntry,
  enabled: boolean,
) {
  return usePoll<RequestRecordReading>(
    async (signal) => {
      await settled(signal)
      return get<RequestRecordReading>(
        `${base}/requests/record`,
        {
          ...scope,
          at: entry.time,
          method: entry.method,
          path: entry.path,
          query: entry.query,
          client: entry.remoteIp,
          status: entry.status,
          trace: entry.traceId,
        },
        signal,
      )
    },
    0,
    [base, JSON.stringify(scope), requestIdentity(entry), entry.time],
    { enabled },
  )
}

function connectionFacts(record: RequestRecordDetail): Fact[] {
  const facts: Fact[] = []
  if (record.peerIp) {
    const peer = record.peerPort
      ? `${record.peerIp.includes(":") ? `[${record.peerIp}]` : record.peerIp}:${record.peerPort}`
      : record.peerIp
    facts.push(["Peer", peer])
  }
  if (record.tls?.version) facts.push(["TLS", record.tls.version])
  if (record.tls?.cipher) facts.push(["Cipher", record.tls.cipher])
  if (record.tls?.alpn) facts.push(["ALPN", record.tls.alpn])
  if (record.tls?.serverName) facts.push(["Server name", record.tls.serverName])
  if (record.tls) facts.push(["Resumed", record.tls.resumed ? "yes" : "no"])
  if (record.remoteUser) facts.push(["Signed in as", record.remoteUser])
  if (record.upstreamTime) facts.push(["Upstream", `${record.upstreamTime} s`])
  if (record.cacheStatus) facts.push(["Cache", record.cacheStatus])
  return facts
}

function Headers({ title, headers }: { title: string; headers?: RecordHeader[] }) {
  if (!headers?.length) return null
  return (
    <PaneSection
      title={title}
      count={headers.length}
      aside={
        <CopyAction
          text={headers.map((h) => `${h.name}: ${h.value}`).join("\n")}
          label={`Copy ${title.toLowerCase()}`}
        />
      }
    >
      <Pairs pairs={headers} />
    </PaneSection>
  )
}

export function RecordSections({
  admin,
  driver,
  record,
}: {
  admin: boolean
  driver?: string
  record: ReturnType<typeof useRequestRecord>
}) {
  const note = (words: React.ReactNode) => (
    <PaneSection title="From the proxy's log">
      <p className="text-hint text-muted-foreground">{words}</p>
    </PaneSection>
  )
  if (!admin) return note("Headers and connection details are shown to administrators.")
  if (record.error && !record.data) {
    return note(
      <>
        The proxy&apos;s log could not be read.{" "}
        <Button size="xs" variant="outline" onClick={record.refresh}>
          Try again
        </Button>
      </>,
    )
  }
  if (!record.data) {
    return (
      <PaneSection title="From the proxy's log">
        <div aria-label="Reading the proxy's log" role="status" className="space-y-2">
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      </PaneSection>
    )
  }
  const detail = record.data.record
  if (!detail) {
    return note(
      "The proxy's log files no longer hold this request, so its headers and connection details are gone. The row itself is kept for longer than those files.",
    )
  }
  const connection = connectionFacts(detail)
  return (
    <>
      {connection.length > 0 && (
        <PaneSection title="Connection">
          <FactList facts={connection} />
        </PaneSection>
      )}
      <Headers title="Request headers" headers={detail.requestHeaders} />
      <Headers title="Response headers" headers={detail.responseHeaders} />
      {driver === "nginx" && note("Host nginx writes no headers into its log.")}
      {detail.raw && (
        <PaneSection
          title="Log entry"
          aside={<CopyButton text={detail.raw} label="Copy log entry" />}
        >
          <Disclosure quiet summary="Show the entry as written">
            <pre className="max-h-96 overflow-auto font-mono text-hint leading-4 wrap-anywhere whitespace-pre-wrap">
              {detail.raw}
            </pre>
          </Disclosure>
        </PaneSection>
      )}
    </>
  )
}
