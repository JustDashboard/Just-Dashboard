"use client"

import { useArrivals } from "@/hooks/use-arrivals"
import { Panel, PanelBody, PanelHeader, PanelToolbar } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
import { Status, StatusDot } from "@/components/status-dot"
import { EmptyNote } from "@/components/state"
import { Tag } from "@/components/tag"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Select, SelectItem } from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  stickyTableHeader,
} from "@/components/ui/table"
import {
  DRIFT_DOMAINS,
  driftCounts,
  driftKindLabel,
  driftReading,
  driftSorted,
  type DriftDomain,
  type DriftRow,
} from "@/lib/network/drift"
import { cn } from "@/lib/utils"
import { DriftMark, ShortDigest } from "@/components/network/drift/marks"
import { MonoValue } from "@/components/wire/mono-value"
import { useNetworkColumns } from "@/components/network/use-network-columns"

export type DriftScope = "all" | "differ" | "incomplete" | "matching"

const IN_SCOPE: Record<DriftScope, (row: DriftRow) => boolean> = {
  all: () => true,
  differ: (row) => ["missing", "drift", "conflict"].includes(row.status),
  incomplete: (row) => ["unreadable", "unknown"].includes(row.status),
  matching: (row) => row.status === "matching",
}

/**
 * Every comparison the inspection made, worst first, framed because it is a
 * table (§2). State chips count what differs, what could not be compared
 * and what matches. One picker keeps all scopes in reach on a phone. A
 * row whose state changes is a new row, so it rises (§11 *arrived*).
 *
 * A comparison is named the way a reader knows it — a route by where it
 * goes, an address by its prefix and device — and its evidence is read in
 * place: expected beside observed, a digest as seven characters, amber where
 * the two disagree.
 */
export function DriftTable({
  rows,
  scope,
  onScope,
  domain,
  onDomain,
  query,
  onQuery,
}: {
  rows: DriftRow[]
  scope: DriftScope
  onScope: (scope: DriftScope) => void
  domain?: DriftDomain
  onDomain: (domain?: DriftDomain) => void
  query: string
  onQuery: (query: string) => void
}) {
  const { ref, wide } = useNetworkColumns("md")
  const counts = driftCounts(rows)
  // A fresh inspection can lose a scope while it is selected. Keep its
  // name in the picker until the reader clears it.
  const domains = DRIFT_DOMAINS.map((item) => ({
    ...item,
    count: rows.filter((row) => row.domain === item.domain).length,
  })).filter((item) => item.count || item.domain === domain)
  const sorted = driftSorted(rows)
  const inDomain = domain ? sorted.filter((row) => row.domain === domain) : sorted
  const needle = query.trim().toLowerCase()
  const visible = inDomain
    .filter(IN_SCOPE[scope])
    .filter(
      (row) =>
        !needle ||
        [row.label, row.detail, row.kind, driftKindLabel(row.kind)].some((text) =>
          text?.toLowerCase().includes(needle),
        ),
    )
  const arrived = useArrivals(visible.map((row) => `${row.id}:${row.status}`))
  const chip = (value: DriftScope) => ({
    selected: scope === value,
    onClick: () => onScope(scope === value && value !== "all" ? "all" : value),
  })
  return (
    <section aria-label="Comparisons" className="flex min-w-0 flex-col">
      <PanelHeader
        plain
        title="Comparisons"
        count={visible.length < rows.length && `${visible.length} of ${rows.length}`}
      >
        {/* On a phone the chips take a row of their own, so the count stays
            at the end of the title's row. */}
        <ChipStrip aria-label="State" className="mr-auto max-sm:order-last max-sm:basis-full">
          <FilterChip {...chip("all")}>
            All <ChipCount>{rows.length}</ChipCount>
          </FilterChip>
          {(counts.differences > 0 || scope === "differ") && (
            <FilterChip {...chip("differ")}>
              <StatusDot tone={counts.conflicts ? "danger" : "warning"} />
              Differ
              <ChipCount
                className={cn(
                  "opacity-100",
                  counts.conflicts ? "text-destructive" : "text-warning",
                )}
              >
                {counts.differences}
              </ChipCount>
            </FilterChip>
          )}
          {(counts.unknown > 0 || scope === "incomplete") && (
            <FilterChip {...chip("incomplete")}>
              <StatusDot tone="stopped" />
              Incomplete <ChipCount>{counts.unknown}</ChipCount>
            </FilterChip>
          )}
          <FilterChip {...chip("matching")}>
            <StatusDot tone="running" />
            Matching <ChipCount>{counts.matching}</ChipCount>
          </FilterChip>
        </ChipStrip>
      </PanelHeader>
      <PanelToolbar className="px-0 pt-0 pb-3">
        <SearchInput
          aria-label="Search comparisons"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="File, device, address or setting"
          clearable
        />
        <Select
          aria-label="Comparison scope"
          size="sm"
          className="w-full sm:w-56"
          value={domain ?? "all"}
          onValueChange={(value) => onDomain(domains.find((item) => item.domain === value)?.domain)}
        >
          <SelectItem value="all">All scopes</SelectItem>
          {domains.map((item) => (
            <SelectItem key={item.domain} value={item.domain}>
              {item.label} <span className="numeric text-muted-foreground">{item.count}</span>
            </SelectItem>
          ))}
        </Select>
      </PanelToolbar>
      <Panel framed>
        <PanelBody ref={ref} flush className="@container/comparison">
          {visible.length === 0 ? (
            <EmptyNote
              action={{
                label: "Clear filters",
                onClick: () => {
                  onScope("all")
                  onDomain(undefined)
                  onQuery("")
                },
              }}
            >
              No comparisons match.
            </EmptyNote>
          ) : wide ? (
            <Table className="table-fixed" containerClassName="max-h-rail">
              <TableHeader className={stickyTableHeader}>
                <TableRow>
                  <TableHead className="w-44">State</TableHead>
                  <TableHead>Compared</TableHead>
                  <TableHead className="w-32">Kind</TableHead>
                  <TableHead className="w-[38%]">Evidence</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row) => (
                  <TableRow
                    key={row.id}
                    className={cn(arrived.has(`${row.id}:${row.status}`) && "animate-rise")}
                  >
                    <TableCell className="py-2.5">
                      <Status {...driftReading(row.status)} />
                    </TableCell>
                    <TableCell className="py-2.5">
                      <Compared row={row} />
                    </TableCell>
                    <TableCell className="py-2.5">
                      <KindWord kind={row.kind} />
                    </TableCell>
                    <TableCell className="py-2.5 whitespace-normal">
                      <Evidence row={row} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <ul aria-label="Comparisons" className="divide-y divide-hairline px-5">
              {visible.map((row) => (
                <li
                  key={row.id}
                  className={cn(
                    "min-w-0 space-y-2 py-3",
                    arrived.has(`${row.id}:${row.status}`) && "animate-rise",
                  )}
                >
                  <div className="flex min-w-0 items-start justify-between gap-3 @max-sm/comparison:flex-col @max-sm/comparison:gap-1">
                    <Compared row={row} />
                    <Status
                      {...driftReading(row.status)}
                      className="shrink-0 @max-sm/comparison:pl-11 @max-sm/comparison:whitespace-normal @max-3xs/comparison:pl-0"
                    />
                  </div>
                  <div className="space-y-1 pl-11 @max-3xs/comparison:pl-0">
                    <KindWord kind={row.kind} />
                    <Evidence row={row} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PanelBody>
      </Panel>
    </section>
  )
}

function Compared({ row }: { row: DriftRow }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <DriftMark row={row} />
      <div className="min-w-0">
        {/* A path or an address wraps at its separators, never mid-word:
            break-all cut "links.batch" as "link|s.batch" on a phone. */}
        <MonoValue value={row.label} className="block text-body" />
        {row.detail && (
          <MonoValue
            value={row.detail}
            className="block font-sans text-hint text-muted-foreground"
          />
        )}
      </div>
    </div>
  )
}

/**
 * A kind as a plain tag. It took a chart lane's hue, and the pink it gave
 * `file` was the pink the page uses for an address prefix.
 */
function KindWord({ kind }: { kind: string }) {
  return <Tag>{driftKindLabel(kind)}</Tag>
}

/** What was expected beside what was found, for the facts both sides name. */
function Evidence({ row }: { row: DriftRow }) {
  const keys = [
    ...new Set([...Object.keys(row.expected ?? {}), ...Object.keys(row.observed ?? {})]),
  ]
  const pairs = keys.slice(0, 3)
  return (
    <div className="min-w-0 space-y-1">
      {row.reason && (
        <p
          className={cn(
            "text-hint",
            row.status === "conflict" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {row.reason}
        </p>
      )}
      {pairs.length > 0 && (
        <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-hint">
          {pairs.map((key) => {
            const expected = row.expected?.[key]
            const observed = row.observed?.[key]
            return (
              <div
                key={key}
                className="flex min-w-0 items-center gap-1.5 @max-3xs/comparison:flex-wrap @max-3xs/comparison:gap-y-0.5"
              >
                <dt className="text-muted-foreground">{key === "sha256" ? "sha256" : key}</dt>
                <dd className="flex min-w-0 items-center gap-1 @max-3xs/comparison:flex-wrap">
                  {/* A fact only the host reported — the tool that answered — has no expected side. */}
                  <ShortDigest value={expected ?? observed} />
                  {expected !== undefined && observed !== undefined && observed !== expected && (
                    <>
                      <span aria-hidden className="text-muted-foreground">
                        →
                      </span>
                      <span className="sr-only">observed</span>
                      <ShortDigest value={observed} against={expected} />
                    </>
                  )}
                </dd>
              </div>
            )
          })}
          {keys.length > pairs.length && (
            <span className="text-muted-foreground">+{keys.length - pairs.length}</span>
          )}
        </dl>
      )}
    </div>
  )
}
