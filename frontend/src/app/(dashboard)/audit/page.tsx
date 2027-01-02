"use client"

import { Fragment, useMemo, useState } from "react"
import { Fact, FactLine } from "@/components/fact-line"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useFilterHistory } from "@/components/workspace/history"
import { useHeldList } from "@/components/workspace/held-list"
import { CrossCircle, Download, FileText, Notes, RefreshClockwise } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { calendarDate, clock, grouped, plural, relativeTime, timestamp } from "@/lib/format"
import type { MetricsState } from "@/lib/metrics/store"
import { notify } from "@/lib/toast"
import type { AuditEntry } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { useMetricsValue } from "@/hooks/use-metrics"
import { usePoll } from "@/hooks/use-poll"
import { useArrivals } from "@/hooks/use-arrivals"
import { dayReading, dayStart, failedWords, peopleWords } from "@/components/audit/day"
import { DayStrip } from "@/components/audit/day-strip"
import { EntryDetail, EntryResult } from "@/components/audit/entry-detail"
import { EXPORT_MOST, EXPORT_PAGE, auditCsv, exportName } from "@/components/audit/export"
import {
  AUDIT_SECTIONS,
  ActionMark,
  ActionName,
  ActorMark,
  actorName,
  isMachine,
  keyTitle,
  keyWords,
} from "@/components/audit/marks"
import { IdentityHeader } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelFooter, PanelHeader, PanelToolbar } from "@/components/panel"
import { ProductGlyph, platformProduct } from "@/components/product-logo"
import { ROW_BLEED, RowList, TABLE_BLEED } from "@/components/row-list"
import { Address, addressTitle } from "@/components/security/marks"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { FaceRun } from "@/components/system-users/marks"
import { ChipStrip, FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import {
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { VerbMenu, type Verb } from "@/components/verbs"
import { saveText } from "@/lib/download"
import { useBreakpoint } from "@/lib/breakpoints"
import { MonoValue } from "@/components/wire/mono-value"

const PAGE_SIZE = 100
const DAY_MS = 24 * 60 * 60 * 1000

/** The sections worth a chip: the ones a trail is most often narrowed to. */
const CHIPS = ["signin", "docker", "deploy", "database", "files", "terminal", "git"]

type AuditPage = { entries: AuditEntry[]; total: number }

/**
 * A sign-in can take the next line on a tablet or beside the desktop rail.
 * The loading and settled blocks reserve the same room for it, so the day
 * strip does not move as the trail arrives.
 */
const FACT_ROOM = "max-sm:min-h-14 sm:@max-5xl/audit:min-h-9"
const FACTS = `flex min-w-0 flex-wrap content-start items-center gap-x-3 gap-y-1 ${FACT_ROOM}`

/** The same room once the facts are read: a `FactLine` lays itself out. */
const FACT_LINE = `${FACT_ROOM} [&>span]:gap-y-1`

const hostOf = (state: MetricsState) => state.host

/** A row's action, underlined while the pointer is on the button it names. */
const NAME = "text-xs underline-offset-2 group-hover/entry:underline"

/**
 * Who changed this server, and what they changed.
 *
 * The page opens on what it is about, as a project's page does: an identity
 * line saying how the last day went (how much was changed, how much of it the
 * server refused, who did it, drawn as their faces, and where the last sign-in
 * came from), with the export behind its menu. Under it the day is one strip,
 * an hour to a stretch in the colour of how its changes went
 * (`audit/day-strip`). Both are read from their own query, so a filter narrows
 * the trail without narrowing the day above it. Four tiles said this until
 * 0.8.7, three of them bare figures.
 *
 * The trail is a table of readings (§16), so it keeps its frame and its
 * hairlines: each entry is one line, drawn with the mark of the part of the
 * product it touched (Docker's whale, Git's branch, the sidebar's glyph for
 * the rest), its actor as a face in their own hue, the address as the network
 * it is on and the outcome in its family's colour. The action is the row's
 * button: it opens the entry whole, with the method and path, the key's record
 * and whatever a one-line cell cut short. The rows are shelved by day, and a
 * row that arrives on a poll rises into place (§11 *arrived*). The sections a
 * trail is usually narrowed to are one row of chips over it.
 */
export default function AuditPage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  // `?action=` is how the Docker event feed hands off: an event correlated to
  // an audit entry offers a link, and a link that lands on an unfiltered list
  // of everything the dashboard has ever done is not the entry it promised.
  //
  // Settled filters are complete questions; Back restores them without racing the input.
  const [filters, setFilters] = useFilterHistory("audit.filters", {
    username: "",
    action: "",
    failed: "",
    offset: "0",
  })
  const { username, action } = filters
  const onlyFailed = filters.failed === "1"
  const offset =
    /^\d+$/.test(filters.offset) && Number.isSafeInteger(Number(filters.offset))
      ? Math.floor(Number(filters.offset) / PAGE_SIZE) * PAGE_SIZE
      : 0
  const setUsername = (username: string) => setFilters((previous) => ({ ...previous, username }))
  const setAction = (action: string) => setFilters((previous) => ({ ...previous, action }))
  const setOnlyFailed = (next: boolean) =>
    setFilters((previous) => ({ ...previous, failed: next ? "1" : "" }))
  const setOffset = (offset: number | ((value: number) => number)) =>
    setFilters(
      (previous) => ({
        ...previous,
        offset: String(typeof offset === "function" ? offset(Number(previous.offset)) : offset),
      }),
      true,
    )

  const {
    data,
    error,
    loading,
    refresh: trailRefresh,
  } = usePoll(
    (signal) =>
      get<AuditPage>(
        "/audit/",
        { username, action, failed: onlyFailed, limit: PAGE_SIZE, offset },
        signal,
      ),
    15000,
    [username, action, onlyFailed, offset],
    { enabled: admin },
  )

  // The last day, unfiltered: what the opening is about. Five hundred is the
  // most the server hands back in one page, and past it the strip and the
  // faces are read from the newest five hundred while the counts stay exact.
  const day = usePoll(
    async (signal) => {
      const start = dayStart(Date.now())
      const since = new Date(start).toISOString()
      const [recent, failed] = await Promise.all([
        get<AuditPage>("/audit/", { since, limit: 500 }, signal),
        get<AuditPage>("/audit/", { since, failed: true, limit: 1 }, signal),
      ])
      return { ...recent, failed: failed.total, start }
    },
    60000,
    [],
    { enabled: admin },
  )
  const reading = useMemo(
    () => (day.data ? dayReading(day.data.entries, day.data.start) : undefined),
    [day.data],
  )

  // The header's figure outlives a filter change: a new filter empties `data`
  // while it loads, and a total that blinked out on every keystroke would
  // read as the log emptying. Adjusted during render rather than in an
  // effect, so the figure never paints a frame behind the rows.
  const [total, setTotal] = useState<number>()
  if (data && data.total !== total) setTotal(data.total)

  const filtered = username !== "" || action !== "" || onlyFailed
  // Below `sm` the trail is rows, not a table, so it is a section rather than
  // a frame: the frame's own padding cut the rows and the chip strip short.
  const phone = !useBreakpoint("sm")
  const held = useHeldList(data?.entries, (entry) => String(entry.id), JSON.stringify(filters))
  const entries = held.rows
  const arrived = useArrivals(entries.map((entry) => String(entry.id)))
  const days = useMemo(() => byDay(entries), [entries])

  const narrow = (next: () => void) => {
    next()
    setFilters((previous) => ({ ...previous, offset: "0" }))
  }
  const refresh = () => {
    held.reveal()
    trailRefresh()
    day.refresh()
  }

  // What the filters match, as a file: every page of it, up to a bound, and
  // none of it newer than the press, so an entry written while the pages are
  // being read moves no row from one page onto the next.
  const [exporting, setExporting] = useState(false)
  const exportTrail = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const until = new Date().toISOString()
      const rows: AuditEntry[] = []
      let matching = 0
      while (rows.length < EXPORT_MOST) {
        const page = await get<AuditPage>("/audit/", {
          username,
          action,
          failed: onlyFailed,
          until,
          limit: EXPORT_PAGE,
          offset: rows.length,
        })
        matching = page.total
        rows.push(...page.entries)
        if (page.entries.length < EXPORT_PAGE || rows.length >= page.total) break
      }
      if (rows.length === 0) {
        notify.info(
          filtered ? "No entries match, so there is nothing to export" : "Nothing to export",
        )
        return
      }
      saveText(
        exportName({ username, action, failed: onlyFailed }, new Date()),
        auditCsv(rows),
        "text/csv",
      )
      notify.success(`Exported ${plural(rows.length, "entry", "entries")}`, {
        description:
          matching > rows.length
            ? `The newest ${grouped(rows.length)} of ${grouped(matching)}. Narrow the trail to export the rest.`
            : undefined,
      })
    } catch (err) {
      notify.error("Could not export the trail", err)
    } finally {
      setExporting(false)
    }
  }
  const verbs: Verb[] = [
    {
      key: "export",
      label: filtered ? "Export what matches as CSV" : "Export as CSV",
      icon: Download,
      disabled: exporting,
      run: () => void exportTrail(),
    },
    { key: "refresh", label: "Refresh", icon: RefreshClockwise, run: refresh },
  ]

  // The trail is an administrator's: it names every account, address and key.
  // The server refuses anyone else, so the page says that in place of a toolbar
  // of filters over a refusal.
  const refused = (failure: Error | null | undefined) =>
    failure instanceof ApiError && failure.status === 403
  if (!admin || refused(error) || refused(day.error)) {
    return (
      <Page rise>
        <PageContext title="Audit log" />
        <EmptyState
          icon={Notes}
          title="The audit log is for administrators"
          description="It names every account, address and key that changed this server."
        />
      </Page>
    )
  }

  return (
    <Workspace
      name="Audit"
      refresh={refresh}
      escape={() => {
        if (!filtered) return false
        setFilters({ username: "", action: "", failed: "", offset: "0" }, true)
        return true
      }}
    >
      <Page rise>
        <PageContext title="Audit log" />

        {/* The line and the day under it are one block: what happened, then
            when. Both stand at their final height before the day is read. */}
        <div className="@container/audit flex min-w-0 flex-col gap-4">
          <AuditIdentity
            day={day.data}
            reading={reading}
            failed={Boolean(day.error && !day.data)}
            verbs={verbs}
          />
          <DayStrip day={reading} error={day.error} onRetry={day.refresh} />
        </div>

        <section className="flex min-w-0 flex-col gap-3">
          <PanelHeader plain title="Recorded requests" className="@container/filters gap-x-3 pb-0">
            <span className="mr-auto flex min-w-0 items-center gap-3">
              {total !== undefined && (
                <span
                  key={total}
                  className="numeric animate-rise text-hint text-muted-foreground"
                  aria-label={
                    filtered ? `${grouped(total)} matching` : `${grouped(total)} recorded`
                  }
                >
                  {grouped(total)}
                  {filtered && " matching"}
                </span>
              )}
              {held.pending > 0 && (
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={`Show ${held.pending} new audit ${held.pending === 1 ? "entry" : "entries"}`}
                  onClick={held.reveal}
                >
                  <span role="status">
                    {held.pending} new {held.pending === 1 ? "entry" : "entries"}
                  </span>{" "}
                  · Show
                </Button>
              )}
            </span>
            <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto @max-3xs/filters:grid @max-3xs/filters:grid-cols-1">
              <SearchInput
                containerClassName="max-sm:basis-0 max-sm:flex-1 sm:w-40"
                value={username}
                onChange={(e) => narrow(() => setUsername(e.target.value))}
                placeholder="User"
                aria-label="User"
              />
              <SearchInput
                containerClassName="max-sm:basis-0 max-sm:flex-[1.4] sm:w-60"
                value={action}
                onChange={(e) => narrow(() => setAction(e.target.value))}
                data-workspace-search
                placeholder="Action"
                aria-label="Action"
              />
            </div>
          </PanelHeader>
          <PanelToolbar className="p-0">
            <ChipStrip>
              <FilterChip
                selected={onlyFailed}
                onClick={() => narrow(() => setOnlyFailed(!onlyFailed))}
              >
                <CrossCircle aria-hidden className="size-3.5 text-destructive" />
                Failures only
              </FilterChip>
              <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
              <div role="group" aria-label="Sections" className="contents">
                {AUDIT_SECTIONS.filter((section) => CHIPS.includes(section.key)).map((section) => {
                  const selected = action === section.filter
                  return (
                    <FilterChip
                      key={section.key}
                      selected={selected}
                      onClick={() => narrow(() => setAction(selected ? "" : section.filter))}
                    >
                      {section.product ? (
                        <ProductGlyph id={section.product} />
                      ) : (
                        <section.glyph aria-hidden className="size-3.5 text-muted-foreground" />
                      )}
                      {section.label}
                    </FilterChip>
                  )
                })}
              </div>
            </ChipStrip>
          </PanelToolbar>

          {/* Clip the rounded edge without making a second scroll parent.
              The heading sticks to the page as the records and pager move. */}
          <Panel framed={!phone} className="sm:overflow-clip">
            <PanelBody flush className="@container/trail">
              {loading && !data && <TrailSkeleton />}
              {error && !data && (
                <div className="p-4">
                  <ErrorState error={error} onRetry={trailRefresh} retryable />
                </div>
              )}
              {data && (
                <div key="rows" className="animate-rise">
                  {/* The outer columns take the gutter from their own cell padding,
                  so the first column starts in the title's column; the `-mx`
                  bleed that does the same on a plain panel is gated to it (§2). */}
                  <div className={cn("hidden min-w-0 @4xl/trail:block", TABLE_BLEED)}>
                    <Table className="table-fixed" containerClassName="overflow-visible">
                      <TableHeader className={stickyTableHeader}>
                        <TableRow>
                          <TableHead className="w-24">When</TableHead>
                          <TableHead className="w-1/4">Who</TableHead>
                          <TableHead className="w-1/4">Action</TableHead>
                          <TableHead>Target</TableHead>
                          <TableHead className="w-52">Result</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {days.map(({ label, entries: rows }) => (
                          <Fragment key={label}>
                            <TableRow className="border-b-0 hover:bg-transparent">
                              <TableCell colSpan={5} className="pt-4 pb-1.5">
                                <DayLabel label={label} count={rows.length} />
                              </TableCell>
                            </TableRow>
                            {rows.map((entry) => (
                              <TableRow
                                key={entry.id}
                                data-workspace-item={String(entry.id)}
                                data-workspace-name={entry.action}
                                className={cn(arrived.has(String(entry.id)) && "animate-rise")}
                              >
                                <TableCell
                                  className="numeric font-id text-xs"
                                  title={`${timestamp(entry.ts)} · ${relativeTime(entry.ts)}`}
                                >
                                  {clock(entry.ts)}
                                </TableCell>
                                <TableCell>
                                  <Actor entry={entry} />
                                </TableCell>
                                <TableCell>
                                  <EntryButton entry={entry} className="max-w-full">
                                    <ActionMark action={entry.action} />
                                    <ActionName action={entry.action} className={NAME} />
                                  </EntryButton>
                                </TableCell>
                                <TableCell>
                                  <p className="flex min-w-0 items-baseline gap-2.5">
                                    {entry.target && (
                                      <span
                                        className="min-w-0 truncate font-id text-xs"
                                        title={entry.target}
                                      >
                                        {entry.target}
                                      </span>
                                    )}
                                    {entry.detail && (
                                      <span
                                        className="min-w-12 flex-1 truncate text-hint text-muted-foreground"
                                        title={entry.detail}
                                      >
                                        {entry.detail}
                                      </span>
                                    )}
                                  </p>
                                </TableCell>
                                <TableCell>
                                  <EntryResult entry={entry} />
                                </TableCell>
                              </TableRow>
                            ))}
                          </Fragment>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {/* The sidebar can leave too little room for five columns even on a desktop.
                    At large type give the action its own line below the mark and time. */}
                  <div className="@4xl/trail:hidden">
                    {days.map(({ label, entries: rows }) => (
                      <section key={label} className="pt-4">
                        <div className="group-data-[framed]/panel:px-5">
                          <DayLabel label={label} count={rows.length} />
                        </div>
                        <RowList className="mt-1.5 group-data-[framed]/panel:py-0">
                          {rows.map((entry) => (
                            <li
                              key={entry.id}
                              data-workspace-item={String(entry.id)}
                              data-workspace-name={entry.action}
                              className={cn(
                                "min-w-0",
                                arrived.has(String(entry.id)) && "animate-rise",
                              )}
                            >
                              {/* The row's face, apart from its line: a hairline on a box
                                with rounded corners bends at both ends. */}
                              <div
                                className={cn(
                                  "flex min-w-0 items-center gap-3 py-2.5 @max-3xs/trail:flex-wrap @max-3xs/trail:gap-y-1",
                                  ROW_BLEED,
                                )}
                              >
                                <EntryButton
                                  entry={entry}
                                  className="flex-1 @max-3xs/trail:grid @max-3xs/trail:basis-full @max-3xs/trail:grid-cols-start-main @max-3xs/trail:gap-y-1"
                                >
                                  <ActionMark action={entry.action} />
                                  <span className="block min-w-0 flex-1 @max-3xs/trail:contents">
                                    <span className="flex min-w-0 items-baseline gap-2 @max-3xs/trail:contents">
                                      <ActionName
                                        action={entry.action}
                                        className={cn(
                                          NAME,
                                          "font-medium @max-3xs/trail:col-span-full @max-3xs/trail:row-start-2 @max-3xs/trail:wrap-anywhere @max-3xs/trail:whitespace-normal",
                                        )}
                                      />
                                      <span className="numeric shrink-0 text-hint text-muted-foreground">
                                        {clock(entry.ts)}
                                      </span>
                                    </span>
                                    <CompactActor entry={entry} />
                                  </span>
                                </EntryButton>
                                <EntryResult
                                  entry={entry}
                                  className="shrink-0 @max-3xs/trail:max-w-full @max-3xs/trail:[&_.truncate]:wrap-anywhere @max-3xs/trail:[&_.truncate]:whitespace-normal"
                                />
                              </div>
                            </li>
                          ))}
                        </RowList>
                      </section>
                    ))}
                  </div>
                  {entries.length === 0 && (
                    <EmptyState
                      icon={FileText}
                      title={
                        data.total === 0 && !filtered ? "Nothing recorded yet" : "No entries match"
                      }
                      description={
                        data.total === 0 && !filtered
                          ? "Every request that changes something on this host is written here."
                          : "Clear a filter, or look further back with the pager."
                      }
                      className="m-4"
                    />
                  )}
                </div>
              )}
            </PanelBody>

            <PanelFooter className="justify-between">
              <span className="numeric text-hint text-muted-foreground">
                {!data
                  ? error
                    ? "Not read"
                    : "Loading…"
                  : data.total === 0
                    ? filtered
                      ? "No matching entries"
                      : "Nothing recorded yet"
                    : `${offset + 1}–${Math.min(offset + PAGE_SIZE, data.total)} of ${grouped(data.total)}`}
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!data || offset + PAGE_SIZE >= data.total}
                  onClick={() => setOffset((o) => o + PAGE_SIZE)}
                >
                  Next
                </Button>
              </div>
            </PanelFooter>
          </Panel>
        </section>
      </Page>
    </Workspace>
  )
}

type Day = AuditPage & { failed: number; start: number }

/**
 * What the page is about, as a project's header says what a project is: the
 * log's own mark and name, how the last day went as a state beside it (what
 * the server refused, in red only when it refused something; a sign-in turned
 * away, in amber), then the day's facts in a line: this server, how much was
 * changed, who changed it, and where the last sign-in came from.
 */
function AuditIdentity({
  day,
  reading,
  failed,
  verbs,
}: {
  day: Day | undefined
  reading: ReturnType<typeof dayReading> | undefined
  /** The day could not be read, and there is no earlier reading to show. */
  failed: boolean
  verbs: Verb[]
}) {
  const host = useMetricsValue(hostOf)
  const who = reading && peopleWords(reading.people, reading.machines)
  const last = reading?.signIns.last
  return (
    <IdentityHeader
      label="About the audit log"
      fallback={Notes}
      title="Audit log"
      state={
        failed ? (
          <Status tone="danger" label="Not read" />
        ) : !day || !reading ? (
          <Skeleton className="h-4 w-28" />
        ) : (
          <>
            <Status
              tone={day.failed > 0 ? "danger" : day.total > 0 ? "running" : "stopped"}
              label={failedWords(day.failed, day.total)}
            />
            {reading.signIns.refused > 0 && (
              <Status
                tone="warning"
                label={`${plural(reading.signIns.refused, "sign-in")} refused`}
              />
            )}
          </>
        )
      }
      facts={
        failed ? (
          <span className={FACTS}>The last day could not be read.</span>
        ) : !day || !reading ? (
          <span className={FACTS}>
            <Skeleton className="my-0.5 h-3 w-96 max-w-full" />
          </span>
        ) : (
          <FactLine className={FACT_LINE}>
            {host?.hostname && (
              <Fact product={platformProduct(host.platform)}>{host.hostname}</Fact>
            )}
            <Fact className="numeric">
              <span className="text-foreground">{grouped(day.total)}</span>{" "}
              {day.total === 1 ? "change" : "changes"} in the last day
            </Fact>
            {who && (
              <Fact>
                <span className="inline-flex min-w-0 items-center gap-1.5 align-top">
                  <FaceRun names={reading.people} />
                  <span className="truncate">{who}</span>
                </span>
              </Fact>
            )}
            <Fact>
              {last ? (
                <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-1 align-top">
                  <span className="min-w-0 wrap-anywhere">
                    {plural(reading.signIns.ok, "sign-in")}, the last by{" "}
                    <span className="text-foreground">{last.username || "someone"}</span>
                  </span>{" "}
                  <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-1">
                    {last.ip && (
                      <span className="inline-flex max-w-full items-center gap-1.5">
                        from{" "}
                        <Address ip={last.ip}>
                          <MonoValue value={last.ip} className="min-w-0" />
                        </Address>
                      </span>
                    )}
                    <span className="numeric">{relativeTime(last.ts)}</span>
                  </span>
                </span>
              ) : (
                <span>nobody signed in</span>
              )}
            </Fact>
          </FactLine>
        )
      }
      command={
        <span className="max-sm:hidden">
          <WorkspaceHelp compact />
        </span>
      }
      menu={<VerbMenu verbs={verbs} label="Audit log actions" />}
    />
  )
}

/**
 * The page's entries shelved by the day they happened on, newest first, the
 * way the server orders them: "Today", "Yesterday", then the date.
 */
function byDay(entries: AuditEntry[]) {
  const today = new Date()
  const yesterday = new Date(Date.now() - DAY_MS)
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString()
  const days: { label: string; entries: AuditEntry[] }[] = []
  for (const entry of entries) {
    const at = new Date(entry.ts)
    const label = Number.isNaN(at.getTime())
      ? "Undated"
      : same(at, today)
        ? "Today"
        : same(at, yesterday)
          ? "Yesterday"
          : calendarDate(entry.ts)
    const last = days.at(-1)
    if (last?.label === label) last.entries.push(entry)
    else days.push({ label, entries: [entry] })
  }
  return days
}

function DayLabel({ label, count }: { label: string; count: number }) {
  return (
    <p className="flex items-baseline gap-2">
      <span className="eyebrow">{label}</span>
      <span className="numeric text-micro text-muted-foreground">{count}</span>
    </p>
  )
}

/**
 * Who acted, as themselves, and where they acted from, on one line: the face,
 * the name, the address as the network it is on, and the key or the session
 * they came through.
 *
 * Below `2xl` a row that came through a key, the assistant or a hub
 * session says that in the place of its address's digits and keeps the
 * network's mark: which key it was tells more than which address the key was
 * used from, and the address is in the entry the row opens.
 */
function Actor({ entry }: { entry: AuditEntry }) {
  const key = keyWords(entry)
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <ActorMark entry={entry} />
      <span
        className={cn(
          "max-w-28 shrink-0 truncate text-body @5xl/trail:max-w-36",
          !entry.username && !isMachine(entry) && "text-muted-foreground",
        )}
      >
        {actorName(entry)}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
        {entry.ip && (
          <Address
            ip={entry.ip}
            // The digits are `Address`'s second child, after the network's mark.
            className={cn("shrink-0", key && "max-2xl:[&>:nth-child(2)]:hidden")}
            // Held to the column, a long name beside it cuts the digits: the
            // hover says them whole.
            title={addressTitle(entry.ip)}
          />
        )}
        {key && (
          <span className="min-w-0 truncate" title={keyTitle(entry)}>
            · {key}
          </span>
        )}
      </span>
    </div>
  )
}

/** Reserve room for the source even when the account or target is long. */
function CompactActor({ entry }: { entry: AuditEntry }) {
  const source = keyWords(entry)
  return (
    <span className="flex min-w-0 gap-1 text-hint text-muted-foreground @max-3xs/trail:col-span-full">
      <span
        className={cn("shrink-0 truncate text-foreground", source ? "max-w-1/3" : "max-w-full")}
      >
        {actorName(entry)}
      </span>
      <span className="min-w-0 truncate">
        {source && <span title={keyTitle(entry)}>· {source}</span>}
        {(entry.target || entry.detail) && (
          <>
            {" · "}
            <span className={cn(entry.target && "font-id leading-none")}>
              {entry.target || entry.detail}
            </span>
          </>
        )}
      </span>
    </span>
  )
}

/**
 * A row's name as its button: the keyboard's place on the row (the arrows walk
 * from one to the next) and the way to the entry whole, in a popover beside
 * the row it is about, so the trail under it keeps its place.
 */
function EntryButton({
  entry,
  className,
  children,
}: {
  entry: AuditEntry
  className?: string
  children: React.ReactNode
}) {
  return (
    <Popover phoneTitle="Audit entry">
      <PopoverTrigger asChild>
        <button
          type="button"
          data-workspace-primary
          className={cn(
            "group/entry hit-area flex min-w-0 items-center gap-2.5 rounded-md text-left focus-ring",
            className,
          )}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="w-[26rem]">
        <EntryDetail entry={entry} />
      </PopoverContent>
    </Popover>
  )
}

/** The trail before it is read: the table's own rows, at their height, in grey. */
function TrailSkeleton() {
  return (
    <div aria-busy className="divide-y divide-hairline" data-testid="audit-loading">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex h-14 items-center gap-4 px-4">
          <Skeleton className="hidden h-3 w-14 @4xl/trail:block" />
          <Skeleton className="hidden size-8 shrink-0 rounded-full @4xl/trail:block" />
          <Skeleton className="hidden h-3 w-24 @4xl/trail:block" />
          <Skeleton className="size-8 shrink-0 rounded-md" />
          <Skeleton className="h-3 flex-1" style={{ maxWidth: `${30 + ((index * 13) % 30)}%` }} />
          <Skeleton className="ml-auto h-3 w-12" />
        </div>
      ))}
    </div>
  )
}
