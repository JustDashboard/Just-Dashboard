"use client"

import { ArrowRight, Cross } from "@/components/icons"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { GroupSection } from "@/components/network/group-section"
import { rowChosen } from "@/components/row-list"
import { Status } from "@/components/status-dot"
import { EmptyNote } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { VerbActions, type Verb } from "@/components/verbs"
import {
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  activeCheck,
  stageReading,
  type ExternalCheck,
  type ExternalVantage,
} from "@/lib/network/external"
import {
  checkOutcome,
  checkTarget,
  checkTime,
  familyWord,
} from "@/components/network/external/reading"
import { calendarTime } from "@/components/network/external/time"

const STAGES = ["dns", "tcp", "tls"] as const
const STATUS_WORD: Record<ExternalCheck["status"], string> = {
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  expired: "Expired",
}

/**
 * Every check kept, newest first, one row each: which source, which
 * service, how the check stands and what each stage measured. A stage the
 * agent did not report reads "Unknown" — never "Failed" — because a check
 * that expired or was cancelled measured nothing.
 */
export function ExternalChecks({
  checks,
  vantages,
  loading,
  selected,
  onSelect,
  canAct,
  busy,
  onCancel,
  onCompare,
  onCompareFrom,
}: {
  checks: ExternalCheck[]
  vantages: ExternalVantage[]
  loading: boolean
  selected?: ExternalCheck
  onSelect: (id: string) => void
  canAct: boolean
  busy: boolean
  onCancel: (check: ExternalCheck) => void
  onCompare?: () => void
  onCompareFrom: (check: ExternalCheck) => void
}) {
  const sourceOf = (check: ExternalCheck) => vantages.find((v) => v.id === check.vantageId)
  const retained = checks.filter((check) => check.result).length
  return (
    <section aria-label="Checks" className="@container/results flex min-w-0 flex-col">
      <PanelHeader
        plain
        // Compare's own height from the start: it comes with the second result.
        className="min-h-11"
        title="Checks"
        count={checks.length > 0 ? checks.length : undefined}
        actions={
          onCompare && (
            <Button size="sm" variant="outline" disabled={retained < 2} onClick={onCompare}>
              Compare
            </Button>
          )
        }
      />
      <Panel framed>
        {!loading && checks.length === 0 ? (
          <EmptyNote className="px-5 py-6">
            No checks kept. Each check is kept for seven days.
          </EmptyNote>
        ) : (
          <PanelBody flush>
            {/* Capped, so the chosen check's reading under it stays near the row
              that was pressed however many checks seven days hold. */}
            <Table
              className="table-fixed"
              containerClassName="max-h-[21.5rem] @max-4xl/results:hidden"
            >
              <TableHeader className={stickyTableHeader}>
                <TableRow>
                  <TableHead className="w-[17%]">Source</TableHead>
                  <TableHead>Service</TableHead>
                  <TableHead className="w-32">State</TableHead>
                  <TableHead className="w-28">DNS</TableHead>
                  <TableHead className="w-28">TCP</TableHead>
                  <TableHead className="w-28">TLS</TableHead>
                  <TableHead className="w-32">When</TableHead>
                  <TableHead className="w-14">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              {/* Reserve the divider on the last record as well, so a poll
                adding one does not change the height of the previous row. */}
              <TableBody className="[&_tr:last-child]:border-b [&_tr:last-child]:border-transparent">
                {loading && <LoadingRows columns={8} />}
                {checks.map((check) => {
                  const source = sourceOf(check)
                  const name = source?.name ?? check.vantageId
                  return (
                    <TableRow
                      key={check.id}
                      data-state={selected?.id === check.id ? "selected" : undefined}
                      onActivate={() => onSelect(check.id)}
                      className="h-12"
                    >
                      <TableCell className="whitespace-normal">
                        <button
                          type="button"
                          aria-pressed={selected?.id === check.id}
                          onClick={() => onSelect(check.id)}
                          className="max-w-full rounded-sm text-left text-body font-medium wrap-anywhere underline-offset-4 focus-ring hover:underline"
                        >
                          {name}
                        </button>
                      </TableCell>
                      <TableCell className="font-id text-hint wrap-anywhere whitespace-normal">
                        {checkTarget(check, vantages) ?? "Unknown target"}{" "}
                        <span className="text-muted-foreground">
                          {familyWord(check.request.family)} · {check.request.port}
                        </span>
                      </TableCell>
                      <TableCell>
                        <CheckState check={check} />
                      </TableCell>
                      {STAGES.map((stage) => (
                        <TableCell key={stage} className="whitespace-normal">
                          <StageWord check={check} stage={stage} />
                        </TableCell>
                      ))}
                      <TableCell className="truncate text-muted-foreground">
                        <time dateTime={checkTime(check)} title={calendarTime(checkTime(check))}>
                          {relativeTime(checkTime(check))}
                        </time>
                      </TableCell>
                      <TableCell className="py-0 text-right">
                        <CheckVerbs
                          check={check}
                          name={name}
                          canAct={canAct}
                          busy={busy}
                          onCancel={onCancel}
                          onCompareFrom={onCompareFrom}
                        />
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
            {/* The service has its own line so checks from the same source
              keep their family and port. Every stage has its own reading. */}
            <ul
              aria-label="Checks"
              data-slot="external-checks"
              className="@container/checks divide-y divide-hairline py-1 @4xl/results:hidden"
            >
              {loading &&
                [0, 1, 2].map((i) => (
                  <li key={i} aria-hidden className="flex h-28 items-center px-5">
                    <Skeleton className="h-3.5 w-2/3" />
                  </li>
                ))}
              {checks.map((check) => {
                const name = sourceOf(check)?.name ?? check.vantageId
                return (
                  <li
                    key={check.id}
                    data-state={selected?.id === check.id ? "selected" : undefined}
                    className="flex min-h-28 min-w-0 px-2 py-1 last:border-b last:border-transparent"
                  >
                    <div
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-1 @max-3xs/checks:gap-1 @max-3xs/checks:px-0",
                        selected?.id === check.id && rowChosen,
                      )}
                    >
                      <button
                        type="button"
                        aria-pressed={selected?.id === check.id}
                        onClick={() => onSelect(check.id)}
                        className="min-w-0 flex-1 space-y-1 self-stretch rounded-sm text-left focus-ring-inset"
                      >
                        <span className="flex min-w-0 items-center gap-2 @max-3xs/checks:grid @max-3xs/checks:grid-cols-1 @max-3xs/checks:gap-1">
                          <span className="min-w-0 truncate text-body font-medium @max-3xs/checks:wrap-anywhere @max-3xs/checks:whitespace-normal">
                            {name}
                          </span>
                          <CheckState
                            check={check}
                            className="ml-auto shrink-0 @max-3xs/checks:ml-0"
                          />
                        </span>
                        <span className="flex min-w-0 items-center gap-2 font-id text-hint text-muted-foreground @max-3xs/checks:grid @max-3xs/checks:grid-cols-1 @max-3xs/checks:gap-1">
                          <span className="min-w-0 truncate @max-3xs/checks:wrap-anywhere @max-3xs/checks:whitespace-normal">
                            {checkTarget(check, vantages) ?? "Unknown target"}
                          </span>
                          <span className="ml-auto shrink-0 whitespace-nowrap @max-3xs/checks:ml-0">
                            {familyWord(check.request.family)} · {check.request.port}
                          </span>
                        </span>
                        <span className="flex flex-wrap items-center justify-between gap-1 text-hint">
                          <time
                            dateTime={checkTime(check)}
                            title={calendarTime(checkTime(check))}
                            className="numeric text-muted-foreground"
                          >
                            {relativeTime(checkTime(check))}
                          </time>
                        </span>
                        <span className="grid grid-cols-3 gap-x-1 gap-y-1 text-hint @max-3xs/checks:grid-cols-1">
                          {STAGES.map((stage) => (
                            <span
                              key={stage}
                              className="flex min-w-0 flex-col wrap-anywhere @max-3xs/checks:flex-row @max-3xs/checks:flex-wrap @max-3xs/checks:gap-x-1"
                            >
                              <span className="font-id text-micro text-muted-foreground">
                                {stage.toUpperCase()}
                              </span>
                              <StageWord check={check} stage={stage} />
                            </span>
                          ))}
                        </span>
                      </button>
                      {/* A slot of one width whether the row has verbs or not, so
                      every state word ends on the same edge. */}
                      <span className="flex w-11 shrink-0 justify-end @max-3xs/checks:compact-toolbar [&_button]:size-11">
                        <CheckVerbs
                          check={check}
                          name={name}
                          canAct={canAct}
                          busy={busy}
                          onCancel={onCancel}
                          onCompareFrom={onCompareFrom}
                        />
                      </span>
                    </div>
                  </li>
                )
              })}
            </ul>
          </PanelBody>
        )}
      </Panel>
    </section>
  )
}

/** The rows a table holds while its first read is out, at its rows' own height. */
function LoadingRows({ columns }: { columns: number }) {
  return [0, 1, 2].map((i) => (
    <TableRow key={i} aria-hidden className="h-12 hover:bg-transparent">
      <TableCell colSpan={columns}>
        <Skeleton className="h-3.5 w-2/3" />
      </TableCell>
    </TableRow>
  ))
}

/**
 * How a check stands, in one word: what it measured where it measured
 * anything, and where it is in its queue where it did not.
 */
function CheckState({ check, className }: { check: ExternalCheck; className?: string }) {
  const outcome = checkOutcome(check)
  const measured = outcome.kind !== "none" && outcome.kind !== "pending"
  const word = measured ? outcome.word : STATUS_WORD[check.status]
  return (
    <span
      title={
        check.result ? `${STATUS_WORD[check.status]} · Agent reported` : "No accepted measurement"
      }
      className={className}
    >
      <Status
        tone={outcome.tone}
        label={word[0].toUpperCase() + word.slice(1)}
        className="@max-3xs/checks:whitespace-normal"
      />
    </span>
  )
}

/** A stage's word, green or red only where the agent measured it. */
function StageWord({ check, stage }: { check: ExternalCheck; stage: (typeof STAGES)[number] }) {
  const reading = stageReading(check, stage)
  return (
    <span title={reading.detail} className={cn("text-hint", stageTone(check, stage))}>
      {reading.label}
    </span>
  )
}

function stageTone(check: ExternalCheck, name: (typeof STAGES)[number]) {
  const stage = check.result?.stages.find((item) => item.name === name)
  if (stageReading(check, name).good) return "text-success"
  if (stage?.basis === "measured" && ["failed", "refused", "unavailable"].includes(stage.state))
    return "text-destructive"
  return "text-muted-foreground"
}

function CheckVerbs({
  check,
  name,
  canAct,
  busy,
  onCancel,
  onCompareFrom,
}: {
  check: ExternalCheck
  name: string
  canAct: boolean
  busy: boolean
  onCancel: (check: ExternalCheck) => void
  onCompareFrom: (check: ExternalCheck) => void
}) {
  if (!canAct) return null
  const verbs: Verb[] = []
  if (activeCheck(check))
    verbs.push({
      key: "cancel",
      label: "Cancel check",
      icon: Cross,
      inline: true,
      disabled: busy,
      run: () => onCancel(check),
    })
  if (check.result)
    verbs.push({
      key: "compare",
      label: "Compare with…",
      icon: ArrowRight,
      run: () => onCompareFrom(check),
    })
  if (verbs.length === 0) return null
  return (
    <VerbActions
      dim
      verbs={verbs}
      menuLabel={`Actions for ${name}'s check · ${familyWord(check.request.family)} · port ${check.request.port} · ${calendarTime(checkTime(check))}`}
      className="justify-end"
    />
  )
}

/**
 * The chosen check in full: who asked and when, the path the agent took, and
 * each stage's basis, time and words. A check with no accepted measurement
 * says so rather than reading as a failure.
 */
export function CheckReading({
  check,
  vantage,
  target,
}: {
  check: ExternalCheck
  vantage?: ExternalVantage
  target?: string
}) {
  const result = check.result
  return (
    <GroupSection
      aria-label="Selected check"
      id="external-check"
      className="scroll-mt-6"
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{vantage?.name ?? check.vantageId}</span>
          <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-id">{target ?? "Unknown target"}</span>
        </span>
      }
      actions={<CheckState check={check} />}
      bodyClassName="space-y-4"
    >
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-hint text-muted-foreground">
        <span>
          {familyWord(check.request.family)} · TCP {check.request.port}
          {check.request.tls ? " · TLS requested" : ""}
        </span>
        <span>
          {STATUS_WORD[check.status]} · {result ? "agent reported" : "no accepted measurement"}
        </span>
        <span>Requested by {check.startedBy}</span>
        <span>Deadline {calendarTime(check.expiresAt)}</span>
        <span>Received {calendarTime(check.completedAt)}</span>
      </p>
      {result ? (
        <p className="font-id text-body wrap-anywhere">
          {result.sourceAddress || "Source unknown"} →{" "}
          {result.address || "No connected destination"}:{check.request.port}
        </p>
      ) : (
        <p className="text-body text-muted-foreground">
          No accepted measurement. Queue, expiry or cancellation states do not establish service
          reachability.
        </p>
      )}
      <dl className="divide-y divide-hairline">
        {STAGES.map((name) => {
          const stage = result?.stages.find((item) => item.name === name)
          const reading = stageReading(check, name)
          return (
            <div
              key={name}
              className="grid min-w-0 grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2 text-body sm:grid-cols-[3rem_9rem_7rem_minmax(0,1fr)]"
            >
              <dt className="font-id text-hint text-muted-foreground">{name.toUpperCase()}</dt>
              <dd className={cn("wrap-anywhere", stageTone(check, name), "text-body")}>
                {reading.label}
              </dd>
              {stage && (
                <>
                  <dd className="text-hint text-muted-foreground">
                    {stage.basis} · {stage.durationMs} ms
                  </dd>
                  <dd
                    className="text-hint wrap-anywhere text-muted-foreground max-sm:col-span-3 sm:truncate"
                    title={stage.detail}
                  >
                    {stage.detail}
                  </dd>
                </>
              )}
            </div>
          )
        })}
      </dl>
      {result?.certificate && (
        <p className="text-hint wrap-anywhere text-muted-foreground">
          TLS certificate SHA256: <span className="font-mono">{result.certificate.sha256}</span>
        </p>
      )}
      {result?.limitations.map((limit, i) => (
        <p key={i} className="text-hint text-muted-foreground">
          {limit}
        </p>
      ))}
    </GroupSection>
  )
}
