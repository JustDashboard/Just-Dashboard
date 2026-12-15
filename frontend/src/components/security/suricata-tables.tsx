"use client"

import { useEffect, useState } from "react"
import { ApiError, get } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { SuricataRule, SuricataSignature, SuricataView } from "@/lib/types"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Panel, PanelHeader } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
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
  const signatures = signaturesOf(view)
  if (view.alerts.length === 0 && signatures.length === 0) {
    // No log read, or none written yet: the findings and the set-up say why, not an empty table.
    if (view.logError || view.logRefused || !view.log) return null
    return (
      <Panel framed data-slot="suricata-alerts">
        <PanelHeader title="Signatures" count={0} />
        <EmptyNote className="px-5 pb-4">
          Nothing matched in the part of {view.logPath} read.
        </EmptyNote>
      </Panel>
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
        signatures={filterSignatures(signatures, severity, query)}
        total={signatures.length}
        selected={sid}
        onSelect={(next) => setSid((current) => (current === next ? undefined : next))}
      />
      <EventsTable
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
  signatures,
  total,
  selected,
  onSelect,
}: {
  signatures: SuricataSignature[]
  total: number
  selected?: number
  onSelect: (sid: number) => void
}) {
  const [all, setAll] = useState(false)
  const rows = all ? signatures : signatures.slice(0, 20)
  return (
    <Panel framed data-slot="suricata-signatures">
      <PanelHeader
        title="Signatures"
        count={signatures.length === total ? total : `${signatures.length} of ${total}`}
      />
      {rows.length === 0 ? (
        <EmptyNote className="px-5 pb-4">No signature matches.</EmptyNote>
      ) : (
        <Table aria-label="Signatures that fired">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Signature</TableHead>
              <TableHead>Severity</TableHead>
              <TableHead className="text-right">Alerts</TableHead>
              <TableHead className="hidden text-right md:table-cell">Sources</TableHead>
              <TableHead className="hidden lg:table-cell">Last</TableHead>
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
                <TableCell className={cn("py-2.5 pl-5", ONE_LINE, "w-1/2")} title={s.category}>
                  <button
                    type="button"
                    className="max-w-full truncate text-left focus-ring"
                    aria-pressed={selected === s.signatureId}
                    onClick={(event) => {
                      event.stopPropagation()
                      onSelect(s.signatureId)
                    }}
                  >
                    {s.signature}
                  </button>
                </TableCell>
                <TableCell className="py-2.5 whitespace-nowrap">
                  <Severity severity={s.severity} />
                </TableCell>
                <TableCell className="numeric py-2.5 text-right">
                  {s.count.toLocaleString("en")}
                  {s.blocked ? (
                    <span className="text-muted-foreground"> · {s.blocked} dropped</span>
                  ) : null}
                </TableCell>
                <TableCell className="numeric hidden py-2.5 text-right text-muted-foreground md:table-cell">
                  {s.sources ?? "—"}
                </TableCell>
                <TableCell
                  className="numeric hidden py-2.5 whitespace-nowrap text-muted-foreground lg:table-cell"
                  title={s.lastSeen}
                >
                  {s.lastSeen ? relativeTime(s.lastSeen) : "—"}
                </TableCell>
                <TableCell className="py-2 pr-5" onClick={(event) => event.stopPropagation()}>
                  <RulePopover sid={s.signatureId} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {signatures.length > rows.length && (
        <div className="border-t border-hairline px-5 py-2.5">
          <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
            Show all {signatures.length}
          </Button>
        </div>
      )}
    </Panel>
  )
}

/** A signature's rule as its file has it, read when the popover opens. */
function RulePopover({ sid }: { sid: number }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="xs" variant="ghost" className="font-mono" aria-label={`Rule ${sid}`}>
          {sid}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(36rem,calc(100vw-2rem))]">
        {open && <RuleDetail sid={sid} />}
      </PopoverContent>
    </Popover>
  )
}

function RuleDetail({ sid }: { sid: number }) {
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
  if (state.error) return <p className="text-body text-muted-foreground">{state.error}</p>
  const rule = state.rule
  if (!rule) return <p className="text-body text-muted-foreground">Reading the rule…</p>
  return (
    <div className="flex min-w-0 flex-col gap-3" data-slot="suricata-rule">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body font-medium">{rule.message ?? `Rule ${sid}`}</span>
        <span className="text-hint text-muted-foreground">
          <span className="font-mono">
            sid {rule.signatureId}
            {rule.rev ? ` rev ${rule.rev}` : ""}
          </span>
          {rule.classtype && <> · {rule.classtype}</>}
          {!rule.enabled && <> · disabled in its file</>}
        </span>
      </div>
      <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 font-mono text-hint break-all whitespace-pre-wrap">
        {rule.text}
      </pre>
      <span
        className="truncate font-mono text-hint text-muted-foreground"
        title={`${rule.file}:${rule.line}`}
      >
        {rule.file}:{rule.line}
      </span>
      {rule.references.length > 0 && (
        <ul className="flex min-w-0 flex-col gap-1 text-hint">
          {rule.references.map((ref) => (
            <li key={`${ref.kind}-${ref.value}`} className="truncate">
              <span className="text-muted-foreground">{ref.kind} </span>
              {ref.url ? (
                <a
                  className="font-mono underline-offset-2 hover:underline"
                  href={ref.url}
                  rel="noreferrer"
                >
                  {ref.value}
                </a>
              ) : (
                <span className="font-mono">{ref.value}</span>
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
  view,
  sid,
  severity,
  query,
  onClear,
}: {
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
    <Panel framed data-slot="suricata-events">
      <PanelHeader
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
      />
      {rows.length === 0 ? (
        <EmptyNote className="px-5 pb-4">No event matches.</EmptyNote>
      ) : (
        <Table aria-label="Alert events">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">When</TableHead>
              <TableHead>Signature</TableHead>
              <TableHead className="hidden md:table-cell">From → to</TableHead>
              <TableHead className={cn("hidden sm:table-cell", !ips && "pr-5")}>Protocol</TableHead>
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
                <TableCell className={cn("py-2.5", ONE_LINE, "w-2/5")} title={a.category}>
                  {a.signature}
                </TableCell>
                <TableCell className={cn("hidden py-2.5 font-mono md:table-cell", ONE_LINE)}>
                  {endpoint(a.srcIp, a.srcPort)} <span className="text-faint">→</span>{" "}
                  {endpoint(a.destIp, a.destPort)}
                </TableCell>
                <TableCell
                  className={cn(
                    "hidden py-2.5 font-mono whitespace-nowrap text-muted-foreground sm:table-cell",
                    !ips && "pr-5",
                  )}
                >
                  {[a.proto, a.appProto].filter(Boolean).join(" ")}
                </TableCell>
                {ips && (
                  <TableCell className="py-2.5 pr-5 whitespace-nowrap">
                    {a.action === "blocked" ? <Status tone="danger" label="dropped" /> : "allowed"}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {events.length > rows.length && (
        <div className="border-t border-hairline px-5 py-2.5">
          <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
            Show all {events.length}
          </Button>
        </div>
      )}
    </Panel>
  )
}
