"use client"

import { useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { Copy } from "@/components/icons"
import { copyText } from "@/lib/clipboard"
import { bytes, compactCount, plural } from "@/lib/format"
import { usePoll } from "@/hooks/use-poll"
import { useColumnWidth } from "@/hooks/use-column-width"
import { RowLink } from "@/components/row-link"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { cn } from "@/lib/utils"
import { EmptyNote } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Tag } from "@/components/tag"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { VerbMenu, type Verb } from "@/components/verbs"
import { tableHref } from "@/components/database/ops/performance-address"
import { STORAGE_LIMIT, readIndexStats } from "@/components/database/ops/performance-api"
import {
  MaintenanceUnread,
  useMaintenance,
} from "@/components/database/ops/performance-maintenance"
import {
  FILTER_HEAD,
  FIT_COLUMN,
  NoFigure,
  NotAvailable,
  Notes,
  ObjectName,
  RETURNS_FOCUS,
  ScopeChips,
} from "@/components/database/ops/performance-parts"
import {
  countFlags,
  flaggedBytes,
  indexFlags,
  qualified,
  schemasOf,
  type IndexFlag,
} from "@/components/database/ops/performance-storage"
import {
  Fig,
  ShareCell,
  ShareHead,
  TitleAside,
  TitleFact,
} from "@/components/database/ops/performance-words"
import type { DbIndexStat } from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"
import { COMPACT_ROW, CompactList } from "@/components/database/ops/compact-list"
import { Read, Stale } from "@/components/database/kit/read"
import { agree } from "@/components/database/kit/figures"

const FLAGS: { id: IndexFlag; chip: string; words: (count: number) => string }[] = [
  {
    id: "invalid",
    chip: "Invalid",
    words: (n) => `${agree(n, "is", "are")} invalid, and used by no query`,
  },
  {
    id: "duplicate",
    chip: "Duplicate",
    words: (n) => `${agree(n, "repeats", "repeat")} another index exactly`,
  },
  {
    id: "covered",
    chip: "Covered",
    words: (n) => `${agree(n, "is", "are")} the leading columns of a wider index`,
  },
  {
    id: "unused",
    chip: "Unused",
    words: (n) => `${agree(n, "has", "have")} never been scanned`,
  },
]

const isFlag = (value: string): value is IndexFlag => FLAGS.some((flag) => flag.id === value)

/**
 * The widths the view changes shape at, measured on the view itself. Under
 * the first the indexes are drawn down as rows; under the second the columns
 * each index covers are written under its name rather than in a column of
 * their own.
 */
const TABLE_FROM = 600
const COLUMNS_FROM = 840

/**
 * Every index, by what it weighs and whether it earns it: its size, how often
 * it has been scanned, and the four reasons one is dead weight — it was never
 * used, it repeats another, a wider one already covers it, or it is invalid
 * and no query can use it.
 *
 * An index costs every write to its table, so the ones that give nothing back
 * are what this view is for: a chip per reason narrows the list to them and
 * says how much disk they hold. An index is called unused only where the
 * engine counts scans; where it does not, the engine's own note says so and
 * no index is accused.
 */
export function IndexesView() {
  const { id, engine, param, select } = useDatabase()
  const router = useRouter()
  const [frame, width] = useColumnWidth<HTMLDivElement>()
  const stats = usePoll((signal) => readIndexStats(id, signal), 60_000, [id])
  const maintenance = useMaintenance(stats.refresh)
  const [filter, setFilter] = useState("")
  const asked = param("flag")
  const flag = isFlag(asked) ? asked : null

  const all = stats.data?.indexes
  const schemas = useMemo(() => schemasOf(all ?? []), [all])
  // A schema the address names and the list does not hold narrows nothing.
  const askedScope = param("scope")
  const scope = all && !schemas.some((schema) => schema.name === askedScope) ? "" : askedScope
  useEffect(() => {
    if (askedScope && !scope) select({ scope: null })
  }, [askedScope, scope, select])
  const inScope = useMemo(
    () => (all ?? []).filter((index) => !scope || index.schema === scope),
    [all, scope],
  )
  const counts = useMemo(() => countFlags(inScope), [inScope])
  // What a row's share is a share of: every index listed in the scope.
  const whole = useMemo(
    () => inScope.reduce((sum, index) => sum + Math.max(index.bytes, 0), 0),
    [inScope],
  )
  const counted = inScope.some((index) => index.scans >= 0)
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    return inScope.filter(
      (index) =>
        (!flag || indexFlags(index).includes(flag)) &&
        (!needle ||
          `${index.name} ${qualified(index.schema, index.table)} ${index.columns.join(" ")}`
            .toLowerCase()
            .includes(needle)),
    )
  }, [inScope, flag, filter])

  const verbsFor = (index: DbIndexStat): Verb[] => [
    ...maintenance.verbsFor({ schema: index.schema, table: index.table, index: index.name }),
    ...(index.definition
      ? [
          {
            key: "copy",
            label: "Copy definition",
            icon: Copy,
            run: () => void copyText(index.definition ?? "", "Definition copied"),
          },
        ]
      : []),
  ]

  const wide = width >= COLUMNS_FROM
  // The table an index is on, as the way to it: the table's own page.
  const toTable = (index: DbIndexStat) =>
    router.push(tableHref(id, index.schema, index.table, { scope: scope || null }))
  const onTable = (index: DbIndexStat) => (
    <span className="flex min-w-0 items-center gap-1 text-hint text-muted-foreground">
      on
      <RowLink mono className="text-hint font-normal" onClick={() => toTable(index)}>
        <span className="sr-only">Open the table </span>
        <ObjectName schema={schemas.length > 1 ? index.schema : undefined} name={index.table} />
      </RowLink>
      {!wide && index.columns.length > 0 && (
        <span className="min-w-0 truncate font-id" title={index.columns.join(", ")}>
          ({index.columns.join(", ")})
        </span>
      )}
    </span>
  )
  return (
    <Panel aria-label="Indexes" ref={frame} className="focus-ring" {...RETURNS_FOCUS}>
      {maintenance.dialogs}
      <PanelHeader
        title="Indexes"
        className={FILTER_HEAD}
        actions={
          <>
            <Stale poll={stats} />
            <SearchInput
              dense
              aria-label="Filter the indexes"
              placeholder="Filter indexes"
              aria-description="Filter by name, table or column"
              value={filter}
              containerClassName="sm:w-60"
              onChange={(event) => setFilter(event.target.value)}
            />
          </>
        }
      >
        {stats.data?.truncated && (
          <TitleAside>
            <TitleFact title="A copy smaller than the cut can go unmarked.">
              the <Fig>{STORAGE_LIMIT}</Fig> largest of more
            </TitleFact>
          </TitleAside>
        )}
      </PanelHeader>
      <Read
        patience
        poll={stats}
        what="the indexes"
        locking={engine.can("locks")}
        skeleton={<LoadingPanel plain rows={8} />}
      >
        {(data) =>
          !data.supported ? (
            <div className="pt-4">
              <NotAvailable title="The index statistics cannot be read" reason={data.reason} />
            </div>
          ) : (
            <div className="animate-rise space-y-3 pt-3">
              <MaintenanceUnread maintenance={maintenance} />
              <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2 pointer-coarse:gap-y-4">
                <ChipStrip role="group" aria-label="Indexes by what is wrong with them">
                  <FilterChip selected={!flag} onClick={() => select({ flag: null })}>
                    All
                    <ChipCount>{inScope.length.toLocaleString()}</ChipCount>
                  </FilterChip>
                  {FLAGS.filter((entry) => counts[entry.id] > 0 || entry.id === flag).map(
                    (entry) => (
                      <FilterChip
                        key={entry.id}
                        selected={flag === entry.id}
                        onClick={() => select({ flag: flag === entry.id ? null : entry.id })}
                      >
                        {entry.chip}
                        <ChipCount>{counts[entry.id].toLocaleString()}</ChipCount>
                      </FilterChip>
                    ),
                  )}
                </ChipStrip>
                <div className="min-w-0 sm:ml-auto">
                  <ScopeChips
                    schemas={schemas}
                    scope={scope}
                    onScope={(schema) => select({ scope: schema || null })}
                    noun={engine.nouns.containers}
                  />
                </div>
              </div>
              {flag && counts[flag] > 0 && (
                <p className="text-body">
                  <span className="numeric font-medium">
                    {plural(counts[flag], "index", "indexes")}
                  </span>{" "}
                  <span className="text-muted-foreground">
                    {FLAGS.find((entry) => entry.id === flag)?.words(counts[flag])}, holding{" "}
                    {bytes(flaggedBytes(inScope, flag))}.
                  </span>
                </p>
              )}
              <PanelBody flush className={FIT_COLUMN}>
                {data.indexes.length === 0 ? (
                  <EmptyNote>
                    {data.notes?.length
                      ? "The engine lists no index here."
                      : `No ${engine.nouns.object} of this database has an index.`}
                  </EmptyNote>
                ) : rows.length === 0 ? (
                  <EmptyNote>No index matches.</EmptyNote>
                ) : width < TABLE_FROM ? (
                  <CompactList>
                    {rows.map((index) => {
                      const verbs = verbsFor(index)
                      return (
                        <li
                          key={`${index.schema}.${index.table}.${index.name}`}
                          data-list-row="index"
                          className={cn(COMPACT_ROW, "space-y-1.5 py-2.5 text-xs")}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate font-id" title={index.name}>
                              {index.name}
                            </span>
                            <span className="numeric shrink-0">{bytes(index.bytes)}</span>
                            {verbs.length > 0 && (
                              <VerbMenu verbs={verbs} label={`Actions for index ${index.name}`} />
                            )}
                          </div>
                          {onTable(index)}
                          {/* One line in every state: an index with nothing
                              to say keeps it, and one with much is cut. */}
                          <span className="flex h-5 min-w-0 items-center gap-x-3 overflow-hidden whitespace-nowrap">
                            {counted && index.scans >= 0 && (
                              <span className="numeric text-hint text-muted-foreground">
                                {compactCount(index.scans, { exactBelow: 10_000 })}{" "}
                                {agree(index.scans, "scan", "scans")}
                              </span>
                            )}
                            <IndexTags index={index} oneLine />
                          </span>
                        </li>
                      )
                    })}
                  </CompactList>
                ) : (
                  // Laid out fixed: the name has what the other columns leave,
                  // so the table is exactly as wide as the view.
                  <Table className="table-fixed">
                    <colgroup>
                      <col />
                      {wide && <col className="w-52" />}
                      <col className="w-20" />
                      <col className="w-14" />
                      {counted && <col className="w-16" />}
                      <col className={wide ? "w-72" : "w-52"} />
                      <col className="w-12" />
                    </colgroup>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead>Index</TableHead>
                        {wide && <TableHead className="px-2">Columns</TableHead>}
                        <TableHead className="px-2 text-right">Size</TableHead>
                        <ShareHead />
                        {counted && <TableHead className="px-2 text-right">Scans</TableHead>}
                        <TableHead className="px-2">Notes</TableHead>
                        <TableHead className="px-2">
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((index) => {
                        const verbs = verbsFor(index)
                        return (
                          <TableRow
                            key={`${index.schema}.${index.table}.${index.name}`}
                            data-list-row="index"
                          >
                            <TableCell className="py-2">
                              <span className="block truncate font-id" title={index.name}>
                                {index.name}
                              </span>
                              {onTable(index)}
                            </TableCell>
                            {wide && (
                              <TableCell
                                className="px-2 py-1.5 whitespace-normal"
                                title={index.columns.join(", ")}
                              >
                                <span className="flex max-h-9 flex-wrap items-center gap-x-1 gap-y-0.5 overflow-hidden">
                                  {index.columns.map((column) => (
                                    <Tag key={column} mono className="max-w-full truncate">
                                      {column}
                                    </Tag>
                                  ))}
                                  {index.method && (
                                    <span className="text-hint text-muted-foreground">
                                      {index.method}
                                    </span>
                                  )}
                                </span>
                              </TableCell>
                            )}
                            <TableCell className="numeric px-2 py-2 text-right">
                              {bytes(index.bytes)}
                            </TableCell>
                            <ShareCell part={index.bytes} whole={whole} />
                            {counted && (
                              <TableCell className="numeric px-2 py-2 text-right">
                                {index.scans < 0 ? (
                                  <NoFigure />
                                ) : (
                                  compactCount(index.scans, { exactBelow: 10_000 })
                                )}
                              </TableCell>
                            )}
                            <TableCell className="px-2 py-1.5 whitespace-normal">
                              <IndexTags index={index} />
                            </TableCell>
                            <TableCell className="px-2 py-1 text-right">
                              {verbs.length > 0 && (
                                <VerbMenu verbs={verbs} label={`Actions for index ${index.name}`} />
                              )}
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                )}
              </PanelBody>
              <Notes notes={data.notes} />
            </div>
          )
        }
      </Read>
    </Panel>
  )
}

/** What an index is, and what is wrong with it, as the words at its row's edge. */
function IndexTags({
  index,
  oneLine,
}: {
  index: DbIndexStat
  /** On one line, where the name of another index is what gives way. */
  oneLine?: boolean
}) {
  const names = cn("max-w-full min-w-0", oneLine && "shrink")
  return (
    // Two lines at most, which is what a row's name and its table already
    // take: an index with a third thing wrong does not make its row taller
    // than its neighbours, and the chips over the list narrow to each.
    <span
      className={cn(
        "flex min-w-0 items-center gap-x-2.5 overflow-hidden",
        !oneLine && "max-h-9 flex-wrap gap-y-0.5",
      )}
    >
      {index.primary ? <Tag>primary key</Tag> : index.unique && <Tag>unique</Tag>}
      {!index.valid && <Tag tone="danger">invalid</Tag>}
      {index.duplicateOf && (
        <Tag tone="warning" className={names} title={`An identical index: ${index.duplicateOf}`}>
          <span className="truncate">
            duplicate of <span className="font-id">{index.duplicateOf}</span>
          </span>
        </Tag>
      )}
      {index.coveredBy && (
        <Tag
          tone="warning"
          className={names}
          title={`A wider index starts with these columns: ${index.coveredBy}`}
        >
          <span className="truncate">
            covered by <span className="font-id">{index.coveredBy}</span>
          </span>
        </Tag>
      )}
      {index.unused && <Tag tone="warning">unused</Tag>}
    </span>
  )
}
