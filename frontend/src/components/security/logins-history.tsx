"use client"

import { useMemo } from "react"
import Link from "next/link"
import { useBreakpoint } from "@/lib/breakpoints"
import { calendarDate, plural, relativeTime, timestamp } from "@/lib/format"
import type { LoginHistory, LoginRecord } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { useNow } from "@/hooks/use-now"
import type { PollState } from "@/hooks/use-poll"
import { FilterChip } from "@/components/chips"
import { ProductLogo } from "@/components/product-logo"
import { SearchInput } from "@/components/search-input"
import { Section } from "@/components/section"
import {
  filterRecords,
  historyRows,
  historySourceWords,
  lastedWords,
  machineWords,
  methodWords,
  recordAccounts,
  sourceName,
  type HistoryFilters,
  type HistoryRow,
} from "@/components/security/logins-reading"
import {
  WaitingItems,
  WaitingRows,
  LIST_ROW,
  LoginList,
  LoginTable,
  NothingRow,
  TABLE_ROW,
  noRecord,
} from "@/components/security/logins-table"
import { Address } from "@/components/security/marks"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { ListToolbar } from "@/components/toolbar"
import { Button } from "@/components/ui/button"
import { Select, SelectItem } from "@/components/ui/select"
import { InitialsMark } from "@/components/user-avatar"
import { useFilterHistory } from "@/components/workspace/history"

const ANY = "__any__"
const DEFAULTS: HistoryFilters = { q: "", account: "", internet: "" }

const COLUMNS = "grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_6rem_7.5rem_9.5rem_minmax(0,1fr)]"
const ROW_HEIGHT = "h-11"
const HEAD_HEIGHT = "h-9"
const ITEM_HEIGHT = "h-14"
// Once the words are twice their size a phone's line has no room for four facts:
// the account and the address each take a line, and the row grows with them.
const LARGE_ROW = "@max-3xs/history:h-auto @max-3xs/history:py-2.5"
const LARGE_LINE =
  "@max-3xs/history:flex-wrap @max-3xs/history:gap-y-0 @max-3xs/history:justify-between @max-3xs/history:*:first:basis-full @max-3xs/history:*:first:wrap-anywhere @max-3xs/history:*:first:whitespace-normal @max-3xs/history:[&>.flex-1]:hidden"

const HEADING = [
  { label: "Account" },
  { label: "From" },
  { label: "Terminal" },
  { label: "When" },
  { label: "Lasted" },
  { label: "Signed in with" },
]

/**
 * The host's login record, newest first and grouped by day: who, from where,
 * on which terminal, when, how long it lasted and how it signed in. Restarts
 * and shutdowns stand between the logins they explain. "Older" asks for a
 * longer page rather than a cut at a time, which would lose the end of every
 * session spanning it.
 */
export function HistoryView({
  history,
  limit,
  onOlder,
}: {
  history: PollState<LoginHistory>
  limit: number
  onOlder: () => void
}) {
  const { can } = useAuth()
  const now = useNow(60_000)
  const wide = useBreakpoint("lg")
  const [filters, setFilters] = useFilterHistory("security.logins.history", DEFAULTS)
  const set = (next: Partial<HistoryFilters>, push = true) =>
    setFilters((previous) => ({ ...previous, ...next }), push)
  const { data, error, loading, refresh } = history
  const records = useMemo(() => data?.records ?? [], [data])
  const accounts = useMemo(() => recordAccounts(records), [records])
  const shown = useMemo(() => filterRecords(records, filters), [records, filters])
  const rows = useMemo(() => historyRows(shown, now), [shown, now])
  const logins = shown.filter((record) => record.kind === "login").length
  const filtering = Boolean(filters.q.trim() || filters.account || filters.internet === "1")

  if (noRecord(error) && !data) {
    return (
      <EmptyState
        data-slot="no-record"
        title="No login record can be read on this server"
        description={error?.message}
        action={
          can("system.admin") ? (
            <Button asChild size="xs" variant="outline">
              <Link href="/packages">Packages</Link>
            </Button>
          ) : undefined
        }
      />
    )
  }

  const source = data && historySourceWords(data)
  return (
    <>
      <Section
        title="History"
        count={
          data &&
          (filtering ? `${logins} of ${plural(records.length, "record")}` : plural(logins, "login"))
        }
      >
        <ListToolbar
          className="max-sm:*:w-full"
          search={
            <SearchInput
              data-workspace-search
              aria-label="Search the login record"
              placeholder="Account, address or terminal"
              value={filters.q}
              onChange={(event) => set({ q: event.target.value }, false)}
            />
          }
          sort={
            accounts.length > 1 && (
              <Select
                value={filters.account || ANY}
                onValueChange={(value) => set({ account: value === ANY ? "" : value })}
                size="sm"
                className="w-40 max-sm:grow"
                aria-label="Account"
              >
                <SelectItem value={ANY}>Every account</SelectItem>
                {accounts.map((account) => (
                  <SelectItem key={account} value={account} className="font-id">
                    {account}
                  </SelectItem>
                ))}
              </Select>
            )
          }
          actions={
            <FilterChip
              selected={filters.internet === "1"}
              onClick={() => set({ internet: filters.internet === "1" ? "" : "1" })}
            >
              From the internet
            </FilterChip>
          }
        />
        {error && !data ? (
          <ErrorState error={error} onRetry={refresh} retryable what="login record" />
        ) : wide ? (
          <LoginTable label="Login history" columns={COLUMNS} heading={HEADING} busy={!data}>
            {!data ? (
              <WaitingRows rows={6} height={ROW_HEIGHT} columns={COLUMNS} cells={6} />
            ) : rows.length === 0 ? (
              <Nothing filtering={filtering} onClear={() => set(DEFAULTS)} />
            ) : (
              <div role="rowgroup">
                {rows.map((row) => (
                  <HistoryLine key={row.key} row={row} />
                ))}
              </div>
            )}
          </LoginTable>
        ) : (
          <LoginList label="Login history" className="@container/history">
            {!data ? (
              <WaitingItems rows={6} height={ITEM_HEIGHT} />
            ) : rows.length === 0 ? (
              <li className={cn(LIST_ROW, ITEM_HEIGHT, "text-body text-muted-foreground")}>
                {filtering ? "No login matches." : "No login on record."}
              </li>
            ) : (
              rows.map((row) => <HistoryItem key={row.key} row={row} />)
            )}
          </LoginList>
        )}
        {data && (
          <HistoryFoot
            history={data}
            limit={limit}
            loading={loading}
            source={source}
            onOlder={onOlder}
          />
        )}
      </Section>
    </>
  )
}

function Nothing({ filtering, onClear }: { filtering: boolean; onClear: () => void }) {
  return (
    <NothingRow
      height={ROW_HEIGHT}
      action={
        filtering ? (
          <Button size="xs" variant="ghost" onClick={onClear}>
            Clear
          </Button>
        ) : undefined
      }
    >
      {filtering ? "No login matches." : "No login on record."}
    </NothingRow>
  )
}

/**
 * Under the table: "Older" while the record holds more, and where the record
 * comes from and begins when that is not the usual answer.
 */
function HistoryFoot({
  history,
  limit,
  loading,
  source,
  onOlder,
}: {
  history: LoginHistory
  limit: number
  loading: boolean
  source: string | undefined
  onOlder: () => void
}) {
  const facts = [
    source,
    history.begins && `the record begins ${calendarDate(history.begins)}`,
    history.methodsFrom &&
      `sign-in methods from ${sourceName(history.methodsFrom)}${history.methodsSince ? ` since ${calendarDate(history.methodsSince)}` : ""}`,
  ].filter(Boolean)
  const older = history.more && limit < 2000
  if (!older && facts.length === 0) return null
  return (
    <div
      data-slot="history-foot"
      className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-hint text-muted-foreground"
    >
      {older && (
        <Button
          size="xs"
          variant="outline"
          disabled={loading}
          aria-label="Load older logins"
          onClick={onOlder}
        >
          {loading ? "Loading…" : "Older"}
        </Button>
      )}
      {history.more && !older && <span>The record holds more than {limit.toLocaleString()}.</span>}
      {facts.length > 0 && (
        <span data-slot="history-source" className="min-w-0">
          {facts.join(" · ")}
        </span>
      )}
    </div>
  )
}

/** The account a record names, or the machine for the lines that are its own. */
function RecordMark({ record }: { record: LoginRecord }) {
  return record.kind === "login" ? (
    <InitialsMark name={record.user} className="size-6" />
  ) : (
    <ProductLogo id="linux" size="sm" className="size-6 [&_img]:size-4" />
  )
}

function Lasted({ record }: { record: LoginRecord }) {
  if (record.active) return <Status state="active" label="still open" className="flex" />
  const words = lastedWords(record)
  return (
    <span
      className={cn("numeric", record.ended === "crash" ? "text-warning" : "text-muted-foreground")}
    >
      {words}
    </span>
  )
}

function Method({ record }: { record: LoginRecord }) {
  const method = methodWords(record)
  if (!method) return <span className="text-faint">—</span>
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={record.key || undefined}>
      <span className={method.password ? "text-foreground" : "text-muted-foreground"}>
        {method.label}
      </span>
      {method.detail && (
        <span className="min-w-0 truncate font-id text-hint text-faint">{method.detail}</span>
      )}
    </span>
  )
}

function When({ record }: { record: LoginRecord }) {
  return (
    <span
      className="numeric truncate"
      title={record.loginTime ? timestamp(record.loginTime) : undefined}
    >
      {record.loginTime ? relativeTime(record.loginTime) : "—"}
    </span>
  )
}

function HistoryLine({ row }: { row: HistoryRow }) {
  if (row.kind === "day") {
    return (
      <div role="row" data-slot="history-day" className={cn(TABLE_ROW, HEAD_HEIGHT, "grid-cols-1")}>
        <div role="cell" className="text-hint font-medium text-muted-foreground">
          {row.label}
        </div>
      </div>
    )
  }
  const { record } = row
  if (row.kind === "machine") {
    return (
      <div
        role="row"
        data-slot="history-machine"
        className={cn(
          TABLE_ROW,
          HEAD_HEIGHT,
          "grid-cols-[minmax(0,1fr)_auto] text-hint text-faint",
        )}
      >
        <div role="cell" className="flex min-w-0 items-center gap-2.5 truncate">
          {machineWords(record)}
        </div>
        <div role="cell" className="numeric" title={timestamp(record.loginTime)}>
          {relativeTime(record.loginTime)}
        </div>
      </div>
    )
  }
  return (
    <div
      role="row"
      data-workspace-item={row.key}
      data-workspace-name={record.user}
      className={cn(TABLE_ROW, ROW_HEIGHT, COLUMNS, "hover:bg-row-hover")}
    >
      <div role="cell" className="flex min-w-0 items-center gap-2.5">
        <RecordMark record={record} />
        <span className="truncate font-id text-body text-foreground">{record.user}</span>
      </div>
      <div role="cell" className="flex min-w-0 items-center">
        {record.from ? (
          <Address ip={record.from} className="max-w-full" />
        ) : (
          <span className="truncate text-muted-foreground">console</span>
        )}
      </div>
      <div role="cell" className="min-w-0 truncate font-id text-muted-foreground">
        {record.tty || "—"}
      </div>
      <div role="cell" className="min-w-0">
        <When record={record} />
      </div>
      <div role="cell" className="min-w-0 truncate">
        <Lasted record={record} />
      </div>
      <div role="cell" className="min-w-0">
        <Method record={record} />
      </div>
    </div>
  )
}

function HistoryItem({ row }: { row: HistoryRow }) {
  if (row.kind === "day") {
    return (
      <li
        data-slot="history-day"
        className={cn(LIST_ROW, HEAD_HEIGHT, "text-hint font-medium text-muted-foreground")}
      >
        {row.label}
      </li>
    )
  }
  const { record } = row
  if (row.kind === "machine") {
    return (
      <li
        data-slot="history-machine"
        className={cn(LIST_ROW, HEAD_HEIGHT, LARGE_ROW, "text-hint text-faint")}
      >
        <span className="min-w-0 flex-1 truncate @max-3xs/history:whitespace-normal">
          {machineWords(record)}
        </span>
        <span className="numeric shrink-0">{relativeTime(record.loginTime)}</span>
      </li>
    )
  }
  const method = methodWords(record)
  return (
    <li
      data-workspace-item={row.key}
      data-workspace-name={record.user}
      className={cn(LIST_ROW, ITEM_HEIGHT, LARGE_ROW)}
    >
      <RecordMark record={record} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={cn("flex min-w-0 items-center gap-2", LARGE_LINE)}>
          <span className="truncate font-id text-body text-foreground">{record.user}</span>
          {method && (
            <span
              className={cn(
                "shrink-0 text-hint",
                method.password ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {method.label}
            </span>
          )}
          <span className="flex-1" />
          <span className="shrink-0 text-hint">
            <When record={record} />
          </span>
        </span>
        <span
          className={cn(
            "flex min-w-0 items-center gap-2 text-hint text-muted-foreground",
            LARGE_LINE,
          )}
        >
          <span className="min-w-0 truncate [&>*]:align-top">
            {record.from ? <Address ip={record.from} /> : "console"}
          </span>
          <span className="shrink-0 font-id">{record.tty}</span>
          <span className="flex-1" />
          <span className="shrink-0">{record.active ? "still open" : lastedWords(record)}</span>
        </span>
      </span>
    </li>
  )
}
