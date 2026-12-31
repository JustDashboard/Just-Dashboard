"use client"

import { useState } from "react"
import { Field } from "@/components/form"
import { SidePanel } from "@/components/side-panel"
import { Explain } from "@/components/explain"
import { ArrowRight, Download, Filter } from "@/components/icons"
import { IconAction } from "@/components/icon-action"

import { Panel, PanelFooter, PanelHeader, PanelToolbar } from "@/components/panel"
import { GroupSection } from "@/components/network/group-section"
import { rowChosen } from "@/components/row-list"
import { ProductGlyph } from "@/components/product-logo"
import { EmptyNote } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import {
  ROW_NAME,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  stickyTableHeader,
} from "@/components/ui/table"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  flowBytes,
  flowDateRange,
  flowIsKernelRow,
  flowKernelTotals,
  flowOwnerName,
  flowTotals,
  type FlowRow,
} from "@/lib/network/flows"
import { UTCTime, counted, dayWords } from "@/components/network/flows/marks"

export type FlowFilters = { day: string; address: string; containerId: string }

const rowKey = (row: FlowRow) => `${row.id}:${row.hour}`
function channelWord(row: FlowRow, detail = false) {
  if (flowIsKernelRow(row)) return detail ? "Kernel transport payload" : "Kernel payload"
  if (row.evidence) return detail ? "Unrecognized evidence" : "Unrecognized"
  if (row.socket.protocol === "tcp") return detail ? "Native TCP counter deltas" : "Native TCP"
  if (row.socket.protocol === "udp") return detail ? "Native UDP samples" : "Native UDP"
  return "Unknown"
}

/** When the protocol has its own place in a narrow row, name just its source. */
function sourceWord(row: FlowRow) {
  if (flowIsKernelRow(row)) return "Kernel"
  if (row.evidence) return "Unknown"
  return row.socket.protocol === "tcp" || row.socket.protocol === "udp" ? "Native" : "Unknown"
}

/** The bytes one direction of a row measured, in the channel that measured them. */
function bytesOf(row: FlowRow, direction: "tx" | "rx") {
  if (flowIsKernelRow(row))
    return flowBytes(direction === "tx" ? row.observedTxBytes : row.observedRxBytes)
  if (row.evidence) return "Unknown"
  if (row.socket.protocol === "udp") return "Unavailable for UDP"
  if (row.socket.protocol !== "tcp") return "Unknown"
  return flowBytes(direction === "tx" ? row.txBytes : row.rxBytes)
}
const localOf = (row: FlowRow) =>
  row.socket.localEndpoint || `${row.socket.localAddress}:${row.socket.localPort}`
const peerOf = (row: FlowRow) =>
  row.socket.remoteAddress ? row.socket.remoteEndpoint : "Peer unknown"

/**
 * The socket-hour rows of one UTC day, a line each, with the day and the two
 * narrowing filters as the table's toolbar and what the rows shown add up to
 * as its foot. Native counter deltas and kernel payload observations are two
 * channels and are totalled apart; a figure nothing measured reads "Unknown".
 */
export function FlowsTable({
  day,
  coverage,
  rows,
  loading,
  truncated,
  draft,
  onDraft,
  onRead,
  onExport,
  exporting,
  disabled,
  selected,
  onSelect,
}: {
  /** The applied UTC day. The editable date can already name a different one. */
  day: string
  coverage: React.ReactNode
  rows: FlowRow[]
  loading: boolean
  /** The period has more matching rows than are shown. */
  truncated: boolean
  draft: FlowFilters
  onDraft: (draft: FlowFilters) => void
  onRead: (filters: FlowFilters) => void
  onExport: () => void
  exporting: boolean
  /** No fresh reading to act on: the export waits for one. */
  disabled: boolean
  selected?: FlowRow
  onSelect: (key: string) => void
}) {
  const [pending, setPending] = useState<FlowFilters | null>(null)
  const filters = Number(Boolean(draft.address)) + Number(Boolean(draft.containerId))
  const filterLabel = filters ? `Filters (${filters})` : "Filters"
  const totals = flowTotals(rows)
  const observed = flowKernelTotals(rows)
  return (
    <section
      id="flow-rows"
      aria-label="Socket hours"
      className="@container/sockets flex min-w-0 scroll-mt-6 flex-col"
    >
      <PanelHeader
        plain
        title={`${dayWords(day)} UTC`}
        count={!loading && rows.length > 0 ? plural(rows.length, "row") : undefined}
        actions={
          <IconAction
            label="Export bounded JSON"
            size="sm"
            className="text-muted-foreground max-sm:w-(--control-h) max-sm:px-0"
            disabled={disabled}
            pending={exporting}
            onClick={onExport}
          >
            <Download className="size-3.5" />
            <span className="max-sm:hidden">Export bounded JSON</span>
          </IconAction>
        }
      />
      <PanelToolbar className="@container/period justify-between gap-x-4 gap-y-1 px-0 pt-0 pb-3 pointer-coarse:gap-y-1">
        <form
          className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full"
          onSubmit={(event) => {
            event.preventDefault()
            if (flowDateRange(draft.day)) onRead(draft)
          }}
        >
          <Input
            type="date"
            aria-label="Day (UTC)"
            title="Day (UTC)"
            value={draft.day}
            onChange={(event) => onDraft({ ...draft, day: event.target.value })}
            className="min-w-36 flex-1 sm:h-8 sm:w-44 sm:flex-none @max-3xs/period:min-w-0 @max-3xs/period:basis-full @max-3xs/period:px-1"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            aria-label="Read period"
            disabled={!flowDateRange(draft.day)}
          >
            {/* One child, or the button's own gap would stand between the two words. */}
            <span>
              Read<span className="hidden sm:inline"> period</span>
            </span>
          </Button>
          <IconAction
            type="button"
            size="sm"
            variant="outline"
            label={filterLabel}
            className="@max-xs/period:w-11 @max-xs/period:px-0"
            onClick={() => setPending(draft)}
          >
            <Filter className="@xs/period:hidden" />
            <span className="@max-xs/period:hidden">{filterLabel}</span>
            {filters > 0 && <span className="@xs/period:hidden">{filters}</span>}
          </IconAction>
        </form>
        {coverage}
        {truncated && (
          <div className="flex basis-full items-center gap-2 text-hint text-warning">
            <span>
              Displayed rows are capped
              <span className="sr-only">
                . The period has more matching rows; narrow the peer or container filter.
              </span>
            </span>
            <Explain label="About the cap">
              The period has more matching rows. These figures cover only the rows below; narrow the
              peer or container filter. Exports have separate row and byte caps.
            </Explain>
          </div>
        )}
      </PanelToolbar>
      <SidePanel
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null)
        }}
        title="Socket filters"
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="socket-filters"
              disabled={!pending || !flowDateRange(pending.day)}
            >
              Apply filters
            </Button>
          </>
        }
      >
        {pending && (
          <form
            id="socket-filters"
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault()
              if (!flowDateRange(pending.day)) return
              onRead(pending)
              setPending(null)
            }}
          >
            <Field label="Observed peer IP" htmlFor="flow-peer">
              <Input
                id="flow-peer"
                placeholder="Any peer, or an IP address"
                value={pending.address}
                onChange={(event) => setPending({ ...pending, address: event.target.value })}
                className="font-id placeholder:font-sans"
                spellCheck={false}
              />
            </Field>
            <Field label="Container identity" htmlFor="flow-container">
              <Input
                id="flow-container"
                placeholder="Any owner, or a full Docker ID"
                value={pending.containerId}
                onChange={(event) => setPending({ ...pending, containerId: event.target.value })}
                className="font-id placeholder:font-sans"
                spellCheck={false}
              />
            </Field>
            <Button
              type="button"
              variant="ghost"
              disabled={!pending.address && !pending.containerId}
              onClick={() => setPending({ ...pending, address: "", containerId: "" })}
            >
              Clear filters
            </Button>
          </form>
        )}
      </SidePanel>
      {/* The column headings stay with the table as its rows scroll inside this frame. */}
      <Panel framed>
        {!loading && rows.length === 0 ? (
          <EmptyNote className="px-5 py-6">
            No retained socket rows match this period and filter. No contact or bandwidth conclusion
            can be drawn.
          </EmptyNote>
        ) : (
          <>
            {/* The outside edges keep the panel gutter. The inside cells share
              that much space so the peer and both byte readings fit. */}
            <Table
              className="table-fixed [&_tr>:not(:first-child)]:pl-2 [&_tr>:not(:last-child)]:pr-2"
              containerClassName="max-h-[25rem] @max-3xl/sockets:hidden"
            >
              <TableHeader className={stickyTableHeader}>
                <TableRow>
                  <TableHead className="w-16">
                    Hour<span className="sr-only"> (UTC)</span>
                  </TableHead>
                  <TableHead className="w-38 @4xl/sockets:w-48">Owner</TableHead>
                  <TableHead className="w-30">Socket</TableHead>
                  <TableHead>Local → observed peer</TableHead>
                  <TableHead className="w-27 @max-4xl/sockets:hidden">Measured by</TableHead>
                  <TableHead className="w-22 text-right">Sent</TableHead>
                  <TableHead className="w-24 text-right">Received</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading &&
                  [0, 1, 2].map((i) => (
                    <TableRow key={i} aria-hidden className="h-11 hover:bg-transparent">
                      <TableCell colSpan={7}>
                        <Skeleton className="h-3.5 w-2/3" />
                      </TableCell>
                    </TableRow>
                  ))}
                {rows.map((row) => {
                  const key = rowKey(row)
                  const chosen = selected !== undefined && rowKey(selected) === key
                  return (
                    <TableRow
                      key={key}
                      data-state={chosen ? "selected" : undefined}
                      onActivate={() => onSelect(key)}
                      className="h-11"
                    >
                      <TableCell className="font-id text-hint text-muted-foreground">
                        <UTCTime value={row.hour} form="hour" />
                      </TableCell>
                      {/* The owner is a 20px body line: on the cell's own 12px
                        padding it filled the 44 by itself, the hairline made
                        a row 45 and the last row, which draws none, 44.5. */}
                      <TableCell className="truncate py-2.5">
                        <span className="flex min-w-0 items-center gap-2">
                          <OwnerGlyph row={row} />
                          <button
                            {...ROW_NAME}
                            type="button"
                            aria-pressed={chosen}
                            title={ownerEvidence(row)}
                            onClick={() => onSelect(key)}
                            className="min-w-0 truncate rounded-sm text-body font-medium underline-offset-4 focus-ring hover:underline"
                          >
                            <span>{flowOwnerName(row.socket.owner)}</span>
                            <span className="sr-only">
                              {" · "}
                              <UTCTime value={row.hour} form="hour" /> UTC · {sourceWord(row)}{" "}
                              {row.socket.protocol.toUpperCase()} · {localOf(row)} to {peerOf(row)}
                            </span>
                          </button>
                        </span>
                      </TableCell>
                      <TableCell
                        className="truncate font-id text-hint @max-4xl/sockets:py-1 @max-4xl/sockets:leading-4"
                        title={`${row.socket.protocol.toUpperCase()} ${row.socket.state} · ${channelWord(row, true)}`}
                      >
                        {row.socket.protocol.toUpperCase()}{" "}
                        <span className="text-muted-foreground">{row.socket.state}</span>
                        <span className="block font-sans text-muted-foreground @4xl/sockets:hidden">
                          {sourceWord(row)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <SocketEndpoints row={row} />
                      </TableCell>
                      <TableCell className="truncate text-hint text-muted-foreground @max-4xl/sockets:hidden">
                        {channelWord(row)}
                      </TableCell>
                      <TableCell className="text-right text-hint">
                        <Bytes value={bytesOf(row, "tx")} />
                      </TableCell>
                      <TableCell className="text-right text-hint">
                        <Bytes value={bytesOf(row, "rx")} />
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
            {/* On a phone the hour stays beside the owner, leaving a full
              line for the endpoints and one for the socket and its readings. */}
            <ul
              aria-label="Socket hours"
              className="divide-y divide-hairline py-1 @3xl/sockets:hidden"
            >
              {loading &&
                [0, 1, 2].map((i) => (
                  <li key={i} aria-hidden className="flex h-20 items-center px-5">
                    <Skeleton className="h-3.5 w-2/3" />
                  </li>
                ))}
              {rows.map((row) => {
                const key = rowKey(row)
                const chosen = selected !== undefined && rowKey(selected) === key
                return (
                  <li
                    key={key}
                    data-state={chosen ? "selected" : undefined}
                    className="flex h-20 min-w-0 px-2 py-1 @max-3xs/sockets:h-auto @max-3xs/sockets:min-h-32"
                  >
                    <button
                      type="button"
                      aria-pressed={chosen}
                      onClick={() => onSelect(key)}
                      className={cn(
                        "flex min-w-0 flex-1 flex-col justify-center gap-1 rounded-lg px-3 text-left focus-ring-inset @max-3xs/sockets:py-1",
                        chosen && rowChosen,
                      )}
                    >
                      <span className="flex w-full min-w-0 items-center gap-2 @max-3xs/sockets:flex-wrap @max-3xs/sockets:gap-y-0.5">
                        <OwnerGlyph row={row} />
                        <span className="min-w-0 truncate text-body font-medium">
                          {flowOwnerName(row.socket.owner)}
                        </span>
                        <span className="ml-auto shrink-0 text-hint text-muted-foreground">
                          {sourceWord(row)} · <UTCTime value={row.hour} form="hour" /> UTC
                        </span>
                      </span>
                      <SocketEndpoints row={row} />
                      <span className="numeric flex w-full min-w-0 items-center justify-between gap-2 text-hint @max-3xs/sockets:flex-wrap @max-3xs/sockets:gap-y-0.5">
                        <span className="truncate font-id text-muted-foreground">
                          {row.socket.protocol.toUpperCase()} {row.socket.state}
                        </span>
                        <MobileBytes row={row} />
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </>
        )}
        {!loading && rows.length > 0 && (
          <PanelFooter className="gap-x-6 gap-y-1 text-hint text-muted-foreground">
            <Total
              name="TCP sent"
              value={flowBytes(totals.tx.value)}
              basis={`${totals.tx.known} rows with measured sent deltas`}
            />
            <Total
              name="TCP received"
              value={flowBytes(totals.rx.value)}
              basis={`${totals.rx.known} rows with measured received deltas`}
            />
            <Total
              name="Retransmits"
              value={totals.retrans.value?.toString() ?? "Unknown"}
              basis="Sampled sender counter deltas"
            />
            {observed.rows > 0 && (
              <span
                aria-label="Kernel packet observations"
                role="group"
                className="flex basis-full flex-wrap items-center gap-x-6 gap-y-1"
              >
                <Total
                  name="Kernel sent"
                  value={flowBytes(observed.tx.value)}
                  basis={`${observed.tx.known} rows with known payload bytes · ${observed.tx.unknown} without`}
                />
                <Total
                  name="Kernel received"
                  value={flowBytes(observed.rx.value)}
                  basis={`${observed.rx.known} rows with known payload bytes · ${observed.rx.unknown} without`}
                />
                <Total
                  name="Packets"
                  value={observed.packets.value?.toString() ?? "Unknown"}
                  basis={`${observed.packets.known} counted rows · ${observed.packets.unknown} unknown`}
                />
                <Total
                  name="Byte gaps"
                  value={`${observed.txGaps.value?.toString() ?? "Unknown"} sent · ${
                    observed.rxGaps.value?.toString() ?? "Unknown"
                  } received`}
                  basis={`Rows without gap counts: sent ${observed.txGaps.unknown}, received ${observed.rxGaps.unknown}`}
                />
                <Explain label="What the kernel subtotals leave out">
                  Subtotals include only retained events with known transport payload lengths; they
                  are not complete host bandwidth or billing. The two channels are never added
                  together.
                </Explain>
              </span>
            )}
          </PanelFooter>
        )}
      </Panel>
    </section>
  )
}

function OwnerGlyph({ row }: { row: FlowRow }) {
  return row.socket.owner.status === "verified_container" ? (
    <ProductGlyph id="docker" />
  ) : (
    <span aria-hidden className="hidden size-3.5 shrink-0 @3xl/sockets:block" />
  )
}

const ownerEvidence = (row: FlowRow) =>
  row.socket.owner.containerId ?? row.socket.owner.reason ?? row.socket.owner.status

/** If an IPv6 pair runs long, keep a share of the line for each address.
 * The selected reading below always wraps the complete endpoints.
 */
function SocketEndpoints({ row }: { row: FlowRow }) {
  const local = localOf(row)
  const peer = peerOf(row)
  return (
    <span
      className="flex w-full min-w-0 items-center gap-1.5 font-id text-hint max-sm:text-muted-foreground"
      title={`${local} → ${peer}`}
    >
      <span className="truncate">{local}</span>
      <ArrowRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span className="sr-only"> to </span>
      <span className="truncate">{peer}</span>
    </span>
  )
}

/** Unmeasured bytes are one fact. Kernel UDP can have measured payload. */
function MobileBytes({ row }: { row: FlowRow }) {
  const sent = bytesOf(row, "tx")
  const received = bytesOf(row, "rx")
  if (sent === "Unavailable for UDP")
    return <span className="shrink-0 text-muted-foreground">Bytes unavailable</span>
  if (sent === "Unknown" && received === "Unknown")
    return <span className="shrink-0 text-muted-foreground">Bytes unknown</span>
  return (
    <span className="shrink-0 @max-3xs/sockets:max-w-full">
      <Bytes value={sent} /> <span className="text-muted-foreground">sent · </span>
      <Bytes value={received} /> <span className="text-muted-foreground">received</span>
    </span>
  )
}

/** A figure in ink where it was measured, and stepped back where it was not. */
function Bytes({ value }: { value: string }) {
  const known = !/^(Unknown|Unavailable)/.test(value)
  return (
    <span className={cn(!known && "text-muted-foreground")}>
      {value === "Unavailable for UDP" ? "Unavailable" : value}
    </span>
  )
}

function Total({ name, value, basis }: { name: string; value: string; basis: string }) {
  return (
    <span data-slot="flow-total" title={basis} className="numeric">
      {name} <span className="font-medium text-foreground">{value}</span>
      <span className="sr-only"> ({basis})</span>
    </span>
  )
}

/**
 * The chosen socket hour in full: what was measured and by which channel,
 * how well the hour was covered, and the identities that tie the row to a
 * socket. Every counter nothing measured reads "Unknown".
 */
export function FlowRowReading({ row }: { row: FlowRow }) {
  const kernel = flowIsKernelRow(row)
  const sameDay =
    Math.floor(Date.parse(row.firstSeen) / 86_400_000) ===
    Math.floor(Date.parse(row.lastSeen) / 86_400_000)
  const facts: [string, React.ReactNode][] = kernel
    ? [
        ["Sent subtotal", flowBytes(row.observedTxBytes)],
        ["Received subtotal", flowBytes(row.observedRxBytes)],
        [
          "Observed flags",
          `SYN ${counted(row.observedSyn)} · FIN ${counted(row.observedFin)} · RST ${counted(
            row.observedRst,
          )}; lifecycle completeness unknown`,
        ],
        ["Observed packets", counted(row.observedPackets)],
        [
          "Sent known lengths",
          `${counted(row.observedTxKnownPackets)}/${counted(row.observedTxPackets)} · byte gaps ${counted(row.observedTxByteGaps)}`,
        ],
        [
          "Received known lengths",
          `${counted(row.observedRxKnownPackets)}/${counted(row.observedRxPackets)} · byte gaps ${counted(row.observedRxByteGaps)}`,
        ],
        ["Cgroup", <Mono key="cgroup">{row.socketCgroup ?? "unknown"}</Mono>],
      ]
    : row.evidence
      ? [["Bytes", "Unrecognized evidence source; byte interpretation unknown"]]
      : [
          ["Sent", bytesOf(row, "tx")],
          ["Received", bytesOf(row, "rx")],
          ["Retransmits", counted(row.retransmissions)],
          ["Most counted lost at once", counted(row.lostGaugeMax)],
          [
            "Samples",
            `${row.samples} samples · ${row.measuredIntervals} measured · ${row.skippedIntervals} skipped`,
          ],
          [
            "Intervals",
            `Sent ${row.txIntervals} · Received ${row.rxIntervals} · Retransmits ${row.retransIntervals}`,
          ],
        ]
  facts.push(
    [
      "Seen, UTC",
      <span key="window">
        <UTCTime value={row.firstSeen} /> →{" "}
        <UTCTime value={row.lastSeen} form={sameDay ? "clock" : "full"} />
      </span>,
    ],
    [
      "Window",
      row.timestampUncertain
        ? "UTC timestamp uncertain; inspect observer clock evidence"
        : kernel
          ? "Retained packet window; full connection span unknown"
          : "Observed span; no close event",
    ],
    ["How its owner is known", <Mono key="owner">{ownerEvidence(row)}</Mono>],
    [
      "Socket identity",
      <Mono key="identity">
        Cookie {row.socket.cookie ?? "unknown"} · Inode {row.socket.inode ?? "unknown"} · Namespace{" "}
        {row.namespace}
      </Mono>,
    ],
    [
      "Read by",
      <Mono key="via">
        {row.sourceName} · Boot {row.bootId}
      </Mono>,
    ],
  )
  return (
    <GroupSection
      aria-label="Selected socket hour"
      className="@container/reading"
      title={flowOwnerName(row.socket.owner)}
      actions={<span className="text-hint text-muted-foreground">{channelWord(row, true)}</span>}
      bodyClassName="px-5 py-2"
    >
      <dl className="grid gap-x-10 @3xl/reading:grid-cols-2">
        <div className="col-span-full min-w-0 py-2 text-hint">
          <dt className="sr-only">Socket</dt>
          <dd className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 font-id wrap-anywhere">
            <span className="text-muted-foreground">
              {row.socket.protocol.toUpperCase()} {row.socket.state}
            </span>
            <span>
              {localOf(row)} → {peerOf(row)}
            </span>
          </dd>
        </div>
        {facts.map(([name, value]) => (
          <div
            key={name}
            className="grid min-w-0 grid-cols-[min(38%,11rem)_minmax(0,1fr)] gap-3 border-t border-hairline py-2 text-body"
          >
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </GroupSection>
  )
}

function Mono({ children }: { children: React.ReactNode }) {
  return <span className="font-id text-hint wrap-anywhere">{children}</span>
}

export { rowKey as flowRowKey }
