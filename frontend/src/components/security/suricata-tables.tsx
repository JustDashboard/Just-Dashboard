"use client"

import { useEffect, useId, useState } from "react"
import { ApiError, get } from "@/lib/api"
import { relativeTime, timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { SuricataRule, SuricataSignature, SuricataView } from "@/lib/types"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Panel, Well } from "@/components/panel"
import { Section } from "@/components/section"
import { SearchInput } from "@/components/search-input"
import { Explain } from "@/components/explain"
import { EmptyNote } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  endpoint,
  filterEvents,
  filterSignatures,
  severityWord,
  signaturesOf,
  type SeverityFilter,
} from "@/components/security/suricata-model"

const ONE_LINE = "max-w-0 truncate"
const ROWS_SHOWN = 50

// The same signature leads both rows once it no longer fits between the
// timestamp and action. Keep the full comparison at a desk.
const ALERT_TABLE = cn(
  "@max-xl/alerts:block @max-xl/alerts:compact-toolbar @max-xl/alerts:[&_tbody]:block @max-xl/alerts:[&_thead]:sr-only",
  "@max-xl/alerts:[&_tbody_tr]:grid @max-xl/alerts:[&_tbody_tr]:items-center @max-xl/alerts:[&_tbody_tr]:gap-x-2 @max-xl/alerts:[&_tbody_tr]:px-5 @max-xl/alerts:[&_tbody_tr]:py-2",
  "@max-xl/alerts:[&_td]:min-w-0 @max-xl/alerts:[&_td]:p-0 @max-xl/alerts:[&_td]:wrap-anywhere @max-xl/alerts:[&_td]:whitespace-normal",
)

const SEVERITY_TONE = { high: "danger", medium: "warning", low: "notice", info: "unknown" } as const

function Severity({ severity }: { severity: number }) {
  const word = severityWord(severity)
  return <Status tone={SEVERITY_TONE[word]} label={word} />
}

const SEVERITY_CHIPS: { id: SeverityFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "high", label: "High" },
  { id: "medium", label: "Medium" },
  { id: "low", label: "Low" },
]

/**
 * What fired and how much, and then the events: the practical way into a log
 * where one signature fires hundreds of times. Pressing a signature narrows
 * the events to it; its rule is a press on its id. One search and one
 * severity filter serve both tables.
 */
export function SuricataAlerts({ view }: { view: SuricataView }) {
  const [severity, setSeverity] = useState<SeverityFilter>("all")
  const [query, setQuery] = useState("")
  const [sid, setSid] = useState<number>()
  const eventsId = useId()
  const signatures = signaturesOf(view)
  if (view.alerts.length === 0 && signatures.length === 0) {
    // No log read, or none written yet: the findings and the set-up say why, not an empty table.
    if (view.logError || view.logRefused || !view.log) return null
    return (
      <Section title="Signatures" count={0} slot="suricata-alerts">
        <EmptyNote>Nothing matched in the part of {view.logPath} read.</EmptyNote>
      </Section>
    )
  }
  const counts: Record<SeverityFilter, number> = {
    all: signatures.length,
    high: 0,
    medium: 0,
    low: 0,
  }
  for (const s of signatures) {
    const word = severityWord(s.severity)
    if (word !== "info") counts[word]++
  }
  return (
    <div className="flex min-w-0 flex-col gap-6 md:gap-8" data-slot="suricata-alerts">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <ChipStrip role="group" aria-label="Severity" bleed={false}>
          {SEVERITY_CHIPS.filter((c) => c.id === "all" || counts[c.id] > 0).map((c) => (
            <FilterChip key={c.id} selected={severity === c.id} onClick={() => setSeverity(c.id)}>
              {c.label}
              <ChipCount>{counts[c.id]}</ChipCount>
            </FilterChip>
          ))}
        </ChipStrip>
        <SearchInput
          dense
          clearable
          aria-label="Search the alerts"
          placeholder="Signature, address, sid"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          containerClassName="ml-auto w-64 max-sm:ml-0 max-sm:w-full"
        />
      </div>
      <SignaturesTable
        eventsId={eventsId}
        signatures={filterSignatures(signatures, severity, query)}
        total={signatures.length}
        selected={sid}
        onSelect={(next) => setSid((current) => (current === next ? undefined : next))}
      />
      <EventsTable
        id={eventsId}
        signature={signatures.find((s) => s.signatureId === sid)?.signature}
        view={view}
        sid={sid}
        severity={severity}
        query={query}
        onClear={() => setSid(undefined)}
      />
    </div>
  )
}

function SignaturesTable({
  eventsId,
  signatures,
  total,
  selected,
  onSelect,
}: {
  eventsId: string
  signatures: SuricataSignature[]
  total: number
  selected?: number
  onSelect: (sid: number) => void
}) {
  const [all, setAll] = useState(false)
  const rows = all ? signatures : signatures.slice(0, 20)
  const filterHelp = useId()
  return (
    <Section
      title="Signatures"
      count={signatures.length === total ? total : `${signatures.length} of ${total}`}
      slot="suricata-signatures"
    >
      <p id={filterHelp} className="sr-only">
        Filter the events below by this signature.
      </p>
      {rows.length === 0 ? (
        <EmptyNote>No signature matches.</EmptyNote>
      ) : (
        <Panel framed>
          <Table
            aria-label="Signatures that fired"
            containerClassName="@container/alerts"
            className={cn(
              ALERT_TABLE,
              "@max-xl/alerts:[&_tbody_tr]:grid-cols-[auto_minmax(0,1fr)_auto] @max-3xs/alerts:[&_tbody_tr]:grid-cols-main-end @max-3xs/alerts:[&_td:nth-child(2)]:col-span-full @max-3xs/alerts:[&_td:nth-child(3)]:text-left",
            )}
          >
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Signature</TableHead>
                <TableHead>Severity</TableHead>
                <TableHead className="text-right">Alerts</TableHead>
                <TableHead className="hidden text-right @2xl/alerts:table-cell">Sources</TableHead>
                <TableHead className="hidden @3xl/alerts:table-cell">Last</TableHead>
                <TableHead className="pr-5">Rule</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => (
                <TableRow
                  key={`${s.signatureId}-${s.signature}`}
                  data-sid={s.signatureId}
                  data-state={selected === s.signatureId ? "selected" : undefined}
                  className="cursor-pointer"
                  onClick={() => onSelect(s.signatureId)}
                >
                  <TableCell
                    className="w-1/2 max-w-0 py-2.5 pl-5 whitespace-normal @max-xl/alerts:col-span-full @max-xl/alerts:w-full @max-xl/alerts:max-w-full"
                    title={s.category}
                  >
                    <button
                      type="button"
                      className="flex min-h-[2lh] w-full min-w-0 items-center text-left wrap-anywhere focus-ring hover:underline pointer-coarse:min-h-11"
                      aria-controls={eventsId}
                      aria-describedby={filterHelp}
                      aria-pressed={selected === s.signatureId}
                      onClick={(event) => {
                        event.stopPropagation()
                        onSelect(s.signatureId)
                      }}
                    >
                      <span className="line-clamp-2">{s.signature}</span>
                    </button>
                  </TableCell>
                  <TableCell className="py-2.5 whitespace-nowrap">
                    <Severity severity={s.severity} />
                  </TableCell>
                  <TableCell className="numeric py-2.5 text-right">
                    {s.count.toLocaleString("en")}
                    <span className="sr-only"> alerts</span>
                    {s.blocked ? (
                      <span className="text-muted-foreground"> · {s.blocked} dropped</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="numeric hidden py-2.5 text-right text-muted-foreground @2xl/alerts:table-cell">
                    {s.sources ?? "—"}
                  </TableCell>
                  <TableCell
                    className="numeric hidden py-2.5 whitespace-nowrap text-muted-foreground @3xl/alerts:table-cell"
                    title={s.lastSeen}
                  >
                    {s.lastSeen ? relativeTime(s.lastSeen) : "—"}
                  </TableCell>
                  <TableCell className="py-2 pr-5" onClick={(event) => event.stopPropagation()}>
                    <RulePopover sid={s.signatureId} signature={s.signature} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {signatures.length > rows.length && (
            <div className="border-t border-hairline px-5 py-2.5">
              <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
                Show all {signatures.length}
              </Button>
            </div>
          )}
        </Panel>
      )}
    </Section>
  )
}

/** A signature's rule as its file has it, read when the popover opens. */
function RulePopover({ sid, signature }: { sid: number; signature: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover phoneTitle={`Rule ${sid}`} open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="xs" variant="ghost" className="font-id" aria-label={`Rule ${sid}`}>
          {sid}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(36rem,calc(100vw-2rem))]">
        {open && <RuleDetail sid={sid} signature={signature} />}
      </PopoverContent>
    </Popover>
  )
}

function RuleDetail({ sid, signature }: { sid: number; signature: string }) {
  const [state, setState] = useState<{ rule?: SuricataRule; error?: string }>({})
  useEffect(() => {
    const controller = new AbortController()
    get<SuricataRule>(`/security/suricata/rules/${sid}`, undefined, controller.signal)
      .then((rule) => setState({ rule }))
      .catch((err) => {
        if (controller.signal.aborted) return
        setState({
          error:
            err instanceof ApiError && err.status === 404
              ? "No loaded rule file holds it: an update removed it, or it came from a file no longer loaded."
              : "The rule files could not be read.",
        })
      })
    return () => controller.abort()
  }, [sid])
  const title = <span className="text-body font-medium wrap-anywhere">{signature}</span>
  const rule = state.rule
  if (!rule)
    return (
      <>
        {title}
        <p className="mt-2 text-body text-muted-foreground">{state.error ?? "Reading the rule…"}</p>
      </>
    )
  return (
    <div className="flex min-w-0 flex-col gap-3" data-slot="suricata-rule">
      <div className="flex min-w-0 flex-col gap-0.5">
        {title}
        {rule.message && rule.message !== signature && (
          <span className="text-hint wrap-anywhere">Current rule · {rule.message}</span>
        )}
        <span className="text-hint text-muted-foreground">
          <span className="font-id">
            sid {rule.signatureId}
            {rule.rev ? ` rev ${rule.rev}` : ""}
          </span>
          {rule.classtype && <> · {rule.classtype}</>}
          {!rule.enabled && <> · disabled in its file</>}
        </span>
      </div>
      <Well className="max-h-48 in-[[data-screen-content]]:max-h-none">
        <pre className="wrap-anywhere whitespace-pre-wrap">{rule.text}</pre>
      </Well>
      <span className="font-id text-hint wrap-anywhere text-muted-foreground select-text">
        {rule.file}:{rule.line}
      </span>
      {rule.references.length > 0 && (
        <ul className="flex min-w-0 flex-col gap-1 text-hint">
          {rule.references.map((ref) => (
            <li key={`${ref.kind}-${ref.value}`} className="truncate">
              <span className="text-muted-foreground">{ref.kind} </span>
              {ref.url ? (
                <a
                  className="font-id underline-offset-2 hover:underline"
                  href={ref.url}
                  rel="noreferrer"
                >
                  {ref.value}
                </a>
              ) : (
                <span className="font-id">{ref.value}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** The alerts themselves, newest first, under the same search and severity. */
function EventsTable({
  id,
  signature,
  view,
  sid,
  severity,
  query,
  onClear,
}: {
  id: string
  signature?: string
  view: SuricataView
  sid?: number
  severity: SeverityFilter
  query: string
  onClear: () => void
}) {
  const [all, setAll] = useState(false)
  const events = filterEvents(view.alerts, sid, severity, query)
  const rows = all ? events : events.slice(0, ROWS_SHOWN)
  const ips = view.mode === "ips"
  return (
    // A chosen signature names this box as what it narrows, its title and count too.
    <div id={id} data-slot="suricata-events" className="min-w-0">
      <Section
        title="Events"
        count={
          events.length === view.alerts.length
            ? view.alerts.length
            : `${events.length} of ${view.alerts.length}`
        }
        actions={
          sid !== undefined ? (
            <Button size="xs" variant="ghost" onClick={onClear}>
              Every signature
            </Button>
          ) : undefined
        }
      >
        <div className="flex min-w-0 flex-col gap-3">
          {sid !== undefined && (
            <p role="status" className="text-body wrap-anywhere">
              Events for {signature || "signature"}{" "}
              <span className="font-id text-muted-foreground">#{sid}</span>
            </p>
          )}
          {rows.length === 0 ? (
            <EmptyNote>No event matches.</EmptyNote>
          ) : (
            <Panel framed>
              <Table
                aria-label="Alert events"
                containerClassName="@container/alerts"
                className={cn(
                  ALERT_TABLE,
                  "@max-xl/alerts:[&_tbody_tr]:grid-cols-main-end @max-3xs/alerts:[&_tbody_tr]:grid-cols-1",
                )}
              >
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">When</TableHead>
                    <TableHead>Signature</TableHead>
                    <TableHead className="hidden @2xl/alerts:table-cell">From → to</TableHead>
                    <TableHead className={cn("hidden @xl/alerts:table-cell", !ips && "pr-5")}>
                      Protocol
                    </TableHead>
                    {ips && <TableHead className="pr-5">Action</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((a, index) => (
                    <TableRow key={`${a.time}-${a.signatureId}-${index}`}>
                      <TableCell
                        className="numeric py-2.5 pl-5 whitespace-nowrap text-muted-foreground"
                        title={a.time}
                      >
                        {relativeTime(a.time)}
                      </TableCell>
                      <TableCell
                        className="w-2/5 max-w-0 py-2.5 whitespace-normal @max-xl/alerts:col-span-full @max-xl/alerts:row-start-1 @max-xl/alerts:w-full @max-xl/alerts:max-w-full"
                        title={a.category}
                      >
                        <Explain
                          face="term"
                          label={`Alert ${a.signatureId} details`}
                          className="flex min-h-[2lh] w-full min-w-0 items-center text-left decoration-muted-foreground pointer-coarse:min-h-11"
                          entry={{
                            title: <span className="wrap-anywhere">{a.signature}</span>,
                            body: (
                              <div className="space-y-1 wrap-anywhere">
                                <p>
                                  Rule {a.signatureId} · {severityWord(a.severity)}
                                  {a.time && ` · ${timestamp(a.time)}`}
                                </p>
                                <p className="font-id">
                                  {endpoint(a.srcIp, a.srcPort)} → {endpoint(a.destIp, a.destPort)}
                                </p>
                                <p>
                                  {[a.category, a.proto, a.appProto].filter(Boolean).join(" · ")}
                                </p>
                              </div>
                            ),
                          }}
                        >
                          <span className="line-clamp-2 wrap-anywhere">{a.signature}</span>
                        </Explain>
                      </TableCell>
                      <TableCell
                        className={cn(
                          "hidden w-1/3 py-2.5 font-id @2xl/alerts:table-cell",
                          ONE_LINE,
                        )}
                      >
                        {endpoint(a.srcIp, a.srcPort)} <span className="text-faint">→</span>{" "}
                        {endpoint(a.destIp, a.destPort)}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "hidden py-2.5 font-id whitespace-nowrap text-muted-foreground @xl/alerts:table-cell",
                          !ips && "pr-5",
                        )}
                      >
                        {[a.proto, a.appProto].filter(Boolean).join(" ")}
                      </TableCell>
                      {ips && (
                        <TableCell className="py-2.5 pr-5 whitespace-nowrap">
                          {a.action === "blocked" ? (
                            <Status tone="danger" label="dropped" />
                          ) : (
                            "allowed"
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {events.length > rows.length && (
                <div className="border-t border-hairline px-5 py-2.5">
                  <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
                    Show all {events.length}
                  </Button>
                </div>
              )}
            </Panel>
          )}
        </div>
      </Section>
    </div>
  )
}
