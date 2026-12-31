"use client"

import { Fragment, useState } from "react"
import { del } from "@/lib/api"
import { relativeTime, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { CrowdSecView } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Explain } from "@/components/explain"
import { useConfirm } from "@/components/confirm-dialog"
import { Panel } from "@/components/panel"
import { Section } from "@/components/section"
import { SearchInput } from "@/components/search-input"
import { EmptyNote } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  blocklistLine,
  detections,
  filterDecisions,
  originGroup,
  releaseEach,
  originWords,
  releaseWords,
  scopeWord,
  untilWords,
  type Decision,
  type OriginFilter,
} from "@/components/security/crowdsec-model"
import { pullAge } from "@/components/security/enforcement"
import { YOUR_ADDRESS } from "@/components/security/logins-reading"

/** Past this many rows a table is a wall; the rest is one press away. */
export const ROWS_SHOWN = 50

/** A cell that keeps to one line and cuts its words: rows never grow. */
const ONE_LINE = "max-w-0 truncate"
/** An alert's address or scenario at large text: the row's whole width, and never cut. */
const WHOLE_LINE =
  "@max-3xs/caught:col-span-full @max-3xs/caught:wrap-anywhere @max-3xs/caught:whitespace-normal"

const ORIGIN_CHIPS: { id: OriginFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "here", label: "This server" },
  { id: "manual", label: "By hand" },
  { id: "lists", label: "Lists" },
]

/**
 * Deletes an address's decisions, one request each, and says what came of
 * them in one toast: a decision already gone is not a failure. Resolves to
 * "reported" so the confirm dialog adds no "completed" of its own.
 */
export async function releaseDecisions(
  ids: readonly (number | string)[],
  value: string,
  confirm: string | undefined,
): Promise<"reported"> {
  const { released, gone, error } = await releaseEach(ids, (id) =>
    del(`/security/crowdsec/decisions/${encodeURIComponent(String(id))}`, { confirm }),
  )
  // A refusal is the dialog's to show; what was released before or after it
  // is said here, so it is not taken for nothing having happened.
  if (error !== undefined) {
    if (released > 0) notify.success(releaseWords(value, released, gone))
    throw error
  }
  const words = releaseWords(value, released, gone)
  if (released === 0) notify.info(words)
  else notify.success(words)
  return "reported"
}

/** Releasing a decision re-admits the address: an administrator's, and marked destructive. */
export function useRelease(onChanged: () => void) {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const allowed = can("system.admin") && can("destructive")
  const release = (decision: Decision) =>
    confirm({
      title: `Release ${decision.value}`,
      confirmLabel: "Release",
      description: (
        <p>
          CrowdSec decision <span className="font-id">#{decision.id}</span> is deleted and the
          address may connect again at the bouncers&apos; next pull. If it misbehaves again,
          CrowdSec decides about it again.
          <span className="mt-2 block wrap-anywhere">
            {originWords(decision.origin)}
            {decision.scenario && ` · ${decision.scenario}`}
            {decision.until && ` · until ${timestamp(decision.until)}`}
          </span>
        </p>
      ),
      action: async (c) => {
        try {
          return await releaseDecisions([decision.id], decision.value, c)
        } finally {
          onChanged()
        }
      },
    })
  return { allowed, release, dialog }
}

/**
 * The decisions in force: what is decided about, what kind, from whom, why,
 * until when, and the release. Read down its columns; the community blocklist
 * and the subscribed lists, thousands of addresses, are the one line above it
 * rather than rows.
 */
export function DecisionsTable({ view, onChanged }: { view: CrowdSecView; onChanged: () => void }) {
  const [origin, setOrigin] = useState<OriginFilter>("all")
  const [query, setQuery] = useState("")
  const [all, setAll] = useState(false)
  const { allowed, release, dialog } = useRelease(onChanged)
  const decisions = view.decisions
  const shown = filterDecisions(decisions, origin, query)
  const rows = all ? shown : shown.slice(0, ROWS_SHOWN)
  const counts = {
    all: decisions.length,
    here: decisions.filter((d) => originGroup(d.origin) === "here").length,
    manual: decisions.filter((d) => originGroup(d.origin) === "manual").length,
    lists: decisions.filter((d) => originGroup(d.origin) === "lists").length,
  }
  const lists = blocklistLine(view)
  if (decisions.length === 0 && !lists) {
    return (
      <Section title="Decisions" count={0} slot="crowdsec-decisions">
        <EmptyNote>Nothing is banned.</EmptyNote>
      </Section>
    )
  }
  const cap = view.decisionsCapped && (
    <span data-slot="decisions-cap">
      The read stops at the newest {decisions.length}; more of this server&apos;s are in force.
    </span>
  )
  return (
    <Section
      title="Decisions"
      count={view.decisionsCapped ? `newest ${decisions.length}` : decisions.length}
      slot="crowdsec-decisions"
      actions={
        decisions.length > 8 ? (
          <SearchInput
            dense
            clearable
            aria-label="Search the decisions"
            placeholder="Address, scenario, country"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            // On a phone the count shares the search's line, as on the
            // blocked list; a full-width field left it alone above.
            containerClassName="w-56 max-sm:w-40"
          />
        ) : undefined
      }
      toolbar={
        (counts.manual > 0 || counts.lists > 0) && (
          // The box takes the space around it: the strip's own padding is the
          // room its chips' press boxes take under a finger (`ChipStrip`).
          <div className="min-w-0">
            <ChipStrip role="group" aria-label="Who decided">
              {ORIGIN_CHIPS.filter((chip) => chip.id === "all" || counts[chip.id] > 0).map(
                (chip) => (
                  <FilterChip
                    key={chip.id}
                    selected={origin === chip.id}
                    onClick={() => setOrigin(chip.id)}
                  >
                    {chip.label}
                    <ChipCount>{counts[chip.id]}</ChipCount>
                  </FilterChip>
                ),
              )}
            </ChipStrip>
          </div>
        )
      }
    >
      {dialog}
      {lists && (
        <p data-slot="blocklist-line" className="text-hint text-muted-foreground">
          {lists}
        </p>
      )}
      {rows.length === 0 ? (
        <>
          <EmptyNote>
            {decisions.length === 0
              ? "Nothing of this server's own is banned."
              : "No decision matches."}
          </EmptyNote>
          {cap && <p className="text-center text-hint text-muted-foreground">{cap}</p>}
        </>
      ) : (
        <Panel framed>
          <Table
            aria-label="Decisions in force"
            containerClassName="@container/decisions"
            className="@max-sm/decisions:block @max-sm/decisions:compact-toolbar @max-sm/decisions:[&_tbody]:block @max-sm/decisions:[&_thead]:sr-only"
          >
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Decided about</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="hidden @3xl/decisions:table-cell">From</TableHead>
                <TableHead className="hidden @3xl/decisions:table-cell">Scenario</TableHead>
                <TableHead className={cn(!allowed && "pr-5")}>Until</TableHead>
                {allowed && (
                  <TableHead className="pr-5">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((d) => {
                const scope = scopeWord(d.scope)
                const yours = view.yours?.includes(d.id)
                return (
                  <TableRow
                    key={d.id}
                    data-decision={d.id}
                    className={cn(
                      "@max-sm/decisions:grid @max-sm/decisions:grid-cols-[minmax(0,1fr)_auto_auto] @max-sm/decisions:items-center @max-sm/decisions:gap-x-3 @max-sm/decisions:px-5 @max-sm/decisions:py-3",
                      "@max-sm/decisions:[&>td]:min-w-0 @max-sm/decisions:[&>td]:p-0 @max-sm/decisions:[&>td]:wrap-anywhere @max-sm/decisions:[&>td]:whitespace-normal",
                      "@max-sm/decisions:[&>td:first-child]:col-span-full @max-sm/decisions:[&>td:first-child]:max-w-full @max-sm/decisions:[&>td:first-child]:overflow-visible",
                      "@max-3xs/decisions:grid-cols-main-end @max-3xs/decisions:[&>td:nth-child(2)]:col-span-full",
                    )}
                  >
                    {/* The address takes the whole first line below 24rem.
                      Only a wide pane has room to compare scenario columns. */}
                    <TableCell className="w-full max-w-0 overflow-hidden py-2.5 pl-5 font-id text-ellipsis whitespace-normal @3xl/decisions:w-1/3">
                      <DecisionValue value={d.value} />
                      {scope && (
                        <Tag
                          className="ml-2 align-middle font-sans @max-3xl/decisions:hidden"
                          tone="default"
                        >
                          {scope}
                        </Tag>
                      )}
                      {yours && (
                        <Tag
                          className="ml-2 align-middle font-sans @max-3xl/decisions:hidden"
                          tone="danger"
                        >
                          {YOUR_ADDRESS}
                        </Tag>
                      )}
                      <DecisionMarks
                        decision={d}
                        words={[
                          ...(yours ? [YOUR_ADDRESS] : []),
                          ...[scope, originWords(d.origin)].filter((word): word is string =>
                            Boolean(word),
                          ),
                        ]}
                        yours={!!yours}
                      />
                    </TableCell>
                    <TableCell className="py-2.5 whitespace-nowrap">
                      {d.type}
                      {d.simulated && (
                        <span
                          className="text-muted-foreground"
                          title="Recorded and sent to no bouncer"
                        >
                          {" "}
                          · simulated
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden py-2.5 whitespace-nowrap text-muted-foreground @3xl/decisions:table-cell">
                      {originWords(d.origin)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "hidden w-1/4 py-2.5 font-id text-muted-foreground @3xl/decisions:table-cell",
                        ONE_LINE,
                      )}
                      title={d.scenario}
                    >
                      <DecisionDetail decision={d}>
                        <span className="block truncate">{d.scenario || "Details"}</span>
                      </DecisionDetail>
                    </TableCell>
                    <TableCell
                      className={cn("numeric py-2.5 whitespace-nowrap", !allowed && "pr-5")}
                      title={d.until}
                    >
                      {untilWords(d.until)}
                    </TableCell>
                    {allowed && (
                      <TableCell className="py-2 pr-5 text-right">
                        <Button
                          size="xs"
                          variant="outline"
                          aria-label={`Release ${d.value}`}
                          onClick={() => release(d)}
                        >
                          Release
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {(shown.length > rows.length || view.decisionsCapped) && (
            <div className="flex flex-wrap items-center gap-3 border-t border-hairline px-5 py-2.5 text-hint text-muted-foreground">
              {shown.length > rows.length && (
                <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
                  Show all {shown.length}
                </Button>
              )}
              {cap}
            </div>
          )}
        </Panel>
      )}
    </Section>
  )
}

function DecisionDetail({
  decision,
  className,
  children,
}: {
  decision: Decision
  className?: string
  children: React.ReactNode
}) {
  return (
    <Explain
      face="term"
      label={`CrowdSec decision #${decision.id} for ${decision.value}`}
      className={cn(
        "flex w-full min-w-0 items-center text-left decoration-muted-foreground pointer-coarse:min-h-11",
        className,
      )}
      entry={{
        title: (
          <span className="font-id wrap-anywhere">
            {decision.value} · #{decision.id}
          </span>
        ),
        body: (
          <div className="space-y-1 wrap-anywhere">
            <p>
              {originWords(decision.origin)} · {decision.type}
            </p>
            {decision.scenario && <p className="font-id">{decision.scenario}</p>}
            <p>{decision.until ? `Until ${timestamp(decision.until)}` : "Expiry not reported"}</p>
          </div>
        ),
      }}
    >
      {children}
    </Explain>
  )
}

/** In a narrow pane the source doubles as the full decision's read-only
 * trigger. The reader's own address must stand out even on a long list. */
function DecisionMarks({
  decision,
  words,
  yours,
}: {
  decision: Decision
  words: string[]
  yours: boolean
}) {
  return (
    <span className="block min-w-0 @3xl/decisions:hidden">
      {/* Each word is a box of its own, which a line under the trigger's text
          would pass over: the words carry the line themselves. */}
      <DecisionDetail decision={decision} className={cn(words.length > 0 && "no-underline")}>
        <span
          data-slot="decision-marks"
          className="block font-sans text-hint wrap-anywhere text-muted-foreground"
        >
          {words.length === 0
            ? "Details"
            : words.map((word, index) => (
                <Fragment key={index}>
                  {index > 0 &&
                    (index === 1 && yours ? (
                      <span className="@max-sm/decisions:hidden"> · </span>
                    ) : (
                      " · "
                    ))}
                  <span
                    className={cn(
                      "inline-block max-w-full underline decoration-muted-foreground decoration-dotted underline-offset-4",
                      yours && index === 0 && "text-destructive @max-sm/decisions:block",
                    )}
                  >
                    {word}
                  </span>
                </Fragment>
              ))}
        </span>
      </DecisionDetail>
    </span>
  )
}

/**
 * A decision's value, read whole: an address is never cut to an ellipsis. An
 * IPv4 address never breaks. A range may break before its prefix length, and
 * an IPv6 address, too long for a phone's column or a third of a tablet's,
 * after its colons, onto lines of their own. The text is the value as it is,
 * so a copy or a search reads it so.
 */
function DecisionValue({ value }: { value: string }) {
  if (!/[:/]/.test(value)) return <span className="whitespace-nowrap">{value}</span>
  const parts = value.split(/(?<=:)|(?=\/)/)
  return (
    <span data-slot="decision-value" className="whitespace-normal">
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </span>
  )
}

/**
 * What this server's own scenarios caught: when, what, from where, how much, and
 * what it led to. On a phone each is two lines, the address and its age over the
 * scenario and the outcome: as columns the scenario and the address were both cut
 * to their first letters. At large text the address and the scenario each take the
 * row's width.
 */
export function AlertsTable({ view }: { view: CrowdSecView }) {
  const [all, setAll] = useState(false)
  const caught = detections(view.alerts)
  if (caught.length === 0) return null
  const rows = all ? caught : caught.slice(0, 20)
  return (
    <Section title="Alerts" count={caught.length} slot="crowdsec-alerts" grouped>
      <Table
        aria-label="Alerts this server raised"
        containerClassName="@container/caught"
        className="@max-md/caught:block @max-md/caught:[&_tbody]:block @max-md/caught:[&_thead]:sr-only"
      >
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">When</TableHead>
            <TableHead>Scenario</TableHead>
            <TableHead>Source</TableHead>
            <TableHead className="hidden text-right @md/caught:table-cell">Events</TableHead>
            <TableHead className="pr-5">Decision</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((a) => {
            const source = a.source.ip || a.source.value || "—"
            return (
              <TableRow
                key={a.id}
                className="@max-md/caught:grid @max-md/caught:grid-cols-main-end @max-md/caught:gap-x-3 @max-md/caught:gap-y-0.5 @max-md/caught:px-5 @max-md/caught:py-2.5 @max-md/caught:[&>td]:max-w-full @max-md/caught:[&>td]:min-w-0 @max-md/caught:[&>td]:p-0"
              >
                <TableCell
                  className="numeric py-2.5 pl-5 whitespace-nowrap text-muted-foreground @max-md/caught:col-start-2 @max-md/caught:row-start-1 @max-md/caught:text-right @max-3xs/caught:col-start-1 @max-3xs/caught:row-start-3 @max-3xs/caught:text-left"
                  title={a.createdAt}
                >
                  {relativeTime(a.createdAt)}
                </TableCell>
                <TableCell
                  className={cn(
                    "w-2/5 py-2.5 font-id @max-md/caught:col-start-1 @max-md/caught:row-start-2 @max-md/caught:w-auto @max-md/caught:text-muted-foreground",
                    ONE_LINE,
                    WHOLE_LINE,
                  )}
                  title={a.scenario}
                >
                  {a.scenario}
                </TableCell>
                <TableCell
                  className={cn(
                    "w-1/4 py-2.5 @max-md/caught:col-start-1 @max-md/caught:row-start-1 @max-md/caught:w-auto",
                    ONE_LINE,
                    WHOLE_LINE,
                  )}
                  title={source}
                >
                  <span className="font-id">{source}</span>
                  {a.source.country && (
                    <span className="text-muted-foreground"> · {a.source.country}</span>
                  )}
                </TableCell>
                <TableCell className="numeric hidden py-2.5 text-right @md/caught:table-cell">
                  {a.eventsCount}
                </TableCell>
                <TableCell className="py-2.5 pr-5 whitespace-nowrap text-muted-foreground @max-md/caught:col-start-2 @max-md/caught:row-start-2 @max-md/caught:text-right @max-3xs/caught:row-start-3">
                  {a.decisions > 0 ? (a.type ?? "ban") : "none"}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
      {caught.length > rows.length && (
        <div className="border-t border-hairline px-5 py-2.5">
          <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
            Show all {caught.length}
          </Button>
        </div>
      )}
    </Section>
  )
}

/** Each bouncer: what it enforces, when it last pulled, whether its key holds. */
export function BouncersTable({ view }: { view: CrowdSecView }) {
  if (view.bouncers.length === 0) return null
  const evidence = new Map((view.enforcement?.bouncers ?? []).map((b) => [b.name, b]))
  return (
    <Section title="Bouncers" count={view.bouncers.length} slot="crowdsec-bouncers" grouped>
      <Table aria-label="Bouncers">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Name</TableHead>
            <TableHead>Enforces</TableHead>
            <TableHead className="pr-5">Last pull</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {view.bouncers.map((b) => {
            const e = evidence.get(b.name)
            const kind = e?.kind === "firewall" ? "every port" : e?.kind === "proxy" ? "HTTP" : "—"
            const pulled =
              b.revoked || !b.valid ? (
                <Status tone="danger" label="key revoked" />
              ) : e && e.pullAgeSeconds >= 0 ? (
                <Status
                  tone={e.fresh ? "running" : "warning"}
                  label={`${pullAge(e.pullAgeSeconds)} ago`}
                />
              ) : b.lastPull ? (
                relativeTime(b.lastPull)
              ) : (
                <Status tone="warning" label="never" />
              )
            return (
              <TableRow key={b.name}>
                <TableCell className={cn("py-2.5 pl-5 font-id", ONE_LINE, "w-1/2")} title={b.name}>
                  {b.name}
                </TableCell>
                <TableCell className="py-2.5 whitespace-nowrap text-muted-foreground">
                  {kind}
                </TableCell>
                <TableCell className="py-2.5 pr-5 whitespace-nowrap">{pulled}</TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Section>
  )
}

/** What the engine reads, as configured, and what it has read since it started. */
export function AcquisitionTable({ view }: { view: CrowdSecView }) {
  const acquisition = view.acquisition ?? []
  if (acquisition.length === 0) return null
  return (
    <Section title="Reads" count={acquisition.length} slot="crowdsec-acquisition" grouped>
      <Table aria-label="What CrowdSec reads">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Source</TableHead>
            <TableHead>Type</TableHead>
            <TableHead className="pr-5 text-right">Lines read</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {acquisition.map((a, index) => (
            <TableRow key={`${a.file}-${index}`} title={a.file}>
              <TableCell className={cn("py-2.5 pl-5 font-id", ONE_LINE, "w-3/5")}>
                {a.source === "file" ? a.target : `${a.source} ${a.target}`.trim()}
                {a.exists === false && (
                  <span className="font-sans text-muted-foreground"> · no such file</span>
                )}
              </TableCell>
              <TableCell className="py-2.5 font-id whitespace-nowrap text-muted-foreground">
                {a.type ?? "—"}
              </TableCell>
              <TableCell className="numeric py-2.5 pr-5 text-right whitespace-nowrap">
                {a.read ? (
                  <span title={`${a.parsed} parsed, ${a.unparsed} not parsed`}>
                    {a.lines.toLocaleString("en")}
                    <span className="text-muted-foreground">
                      {" "}
                      · {a.parsed.toLocaleString("en")} parsed
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">nothing yet</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  )
}

/** Hub items that are not as the hub has them; nothing where every one is. */
export function HubTable({ view }: { view: CrowdSecView }) {
  const items = view.hub?.attention ?? []
  if (items.length === 0) return null
  return (
    <Section title="Hub items" count={items.length} slot="crowdsec-hub" grouped>
      <Table aria-label="Hub items to look at">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Item</TableHead>
            <TableHead>Kind</TableHead>
            <TableHead className="pr-5">State</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={`${item.kind}/${item.name}`}>
              <TableCell className={cn("py-2.5 pl-5 font-id", ONE_LINE, "w-1/2")}>
                {item.name}
              </TableCell>
              <TableCell className="py-2.5 text-muted-foreground">{item.kind}</TableCell>
              <TableCell className="py-2.5 pr-5 whitespace-nowrap">
                {item.status === "outdated" ? (
                  <Status tone="warning" label="out of date" />
                ) : (
                  <span
                    title="Edited by hand: an upgrade leaves it alone"
                    className="text-muted-foreground"
                  >
                    edited by hand
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  )
}
