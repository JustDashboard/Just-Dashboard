"use client"

import { useMemo, useState } from "react"
import { cn } from "@/lib/utils"
import { bytes, compactCount, duration, plural, relativeTime, timestamp } from "@/lib/format"
import { useViewState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"
import { Disclosure } from "@/components/form"
import { Meter } from "@/components/meter"
import { Detail, DetailList } from "@/components/detail-list"
import { FILE_FACTS } from "@/components/database/ops/fact-columns"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Status } from "@/components/status-dot"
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
import {
  readChMerges,
  readChMutations,
  readChParts,
  readSqliteFile,
} from "@/components/database/ops/performance-api"
import {
  MaintenanceList,
  MaintenanceUnread,
  useMaintenance,
} from "@/components/database/ops/performance-maintenance"
import { FIT_COLUMN, NoFigure, StatementLine } from "@/components/database/ops/performance-parts"
import {
  Fig,
  ShareCell,
  ShareHead,
  TitleAside,
  TitleFact,
} from "@/components/database/ops/performance-words"
import type { ChPartition } from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"
import { Read, Stale } from "@/components/database/kit/read"

/** How much smaller a partition is on disk than its data. */
function ratio(partition: Pick<ChPartition, "bytes" | "uncompressedBytes">): string | undefined {
  if (partition.bytes <= 0 || partition.uncompressedBytes <= 0) return undefined
  return `${(partition.uncompressedBytes / partition.bytes).toFixed(1)}×`
}

/**
 * What a MergeTree table is made of on disk: its partitions, and in each the
 * parts the server has yet to merge.
 *
 * Every insert writes a part and the server merges parts in the background;
 * a partition whose parts keep piling up is one whose inserts are arriving
 * faster than they are merged, and inserts start being delayed and then
 * refused. So a partition is read by how many parts it holds, beside what it
 * weighs. The parts themselves are reference, and fold under the partitions.
 */
export function PartsView() {
  const { id } = useDatabase()
  const [table, setTable] = useState("")
  const [open, setOpen] = useViewState(`databases.${id}.performance.parts`, false)
  const parts = usePoll((signal) => readChParts(id, {}, signal), 30_000, [id])
  const partitions = parts.data?.partitions
  const tables = useMemo(() => {
    const counts = new Map<string, number>()
    for (const partition of partitions ?? []) {
      counts.set(partition.table, (counts.get(partition.table) ?? 0) + partition.parts)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  }, [partitions])

  return (
    <Panel aria-label="Parts">
      <PanelHeader title="Partitions and parts" actions={<Stale poll={parts} />}>
        {parts.data?.truncated && (
          <TitleAside>
            <TitleFact>
              the <Fig>500</Fig> largest of more
            </TitleFact>
          </TitleAside>
        )}
      </PanelHeader>
      <Read patience poll={parts} what="the parts" skeleton={<LoadingPanel plain rows={5} />}>
        {(data) => {
          const shown = data.partitions.filter((entry) => !table || entry.table === table)
          const listed = data.parts.filter((entry) => !table || entry.table === table)
          // What a partition's share is a share of: every partition on screen.
          const whole = shown.reduce((sum, entry) => sum + Math.max(entry.bytes, 0), 0)
          return (
            <div className="animate-rise space-y-3 pt-3">
              {tables.length > 1 && (
                <ChipStrip role="group" aria-label="Narrow to one table">
                  <FilterChip selected={!table} onClick={() => setTable("")}>
                    Every table
                  </FilterChip>
                  {tables.map(([name, count]) => (
                    <FilterChip
                      key={name}
                      selected={table === name}
                      onClick={() => setTable(table === name ? "" : name)}
                    >
                      <span className="font-id">{name}</span>
                      <ChipCount>{count.toLocaleString()}</ChipCount>
                    </FilterChip>
                  ))}
                </ChipStrip>
              )}
              <PanelBody flush className={cn("@container", FIT_COLUMN)}>
                {shown.length === 0 ? (
                  <EmptyNote>
                    No table of <span className="font-id">{data.database}</span> has a part yet:
                    parts are written by inserts.
                  </EmptyNote>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead>Partition</TableHead>
                        <TableHead className="px-2 text-right">Parts</TableHead>
                        <TableHead className="px-2 text-right">Rows</TableHead>
                        <TableHead className="px-2 text-right">On disk</TableHead>
                        <ShareHead className="@max-lg:hidden" />
                        <TableHead className="px-2 text-right @max-stack:hidden">
                          Compressed
                        </TableHead>
                        <TableHead className="@max-3xl:hidden">Last written</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {shown.map((partition) => (
                        <TableRow key={`${partition.table}:${partition.partition}`}>
                          <TableCell className="py-2">
                            <span className="flex items-center gap-2">
                              <span className="font-id">{partition.table}</span>
                              <Tag mono>{partition.partition || "all"}</Tag>
                            </span>
                          </TableCell>
                          <TableCell className="numeric px-2 py-2 text-right">
                            {partition.parts.toLocaleString()}
                          </TableCell>
                          <TableCell className="numeric px-2 py-2 text-right">
                            {compactCount(partition.rows, { exactBelow: 10_000 })}
                          </TableCell>
                          <TableCell className="numeric px-2 py-2 text-right">
                            {bytes(partition.bytes)}
                          </TableCell>
                          <ShareCell
                            part={partition.bytes}
                            whole={whole}
                            className="@max-lg:hidden"
                          />
                          <TableCell className="numeric px-2 py-2 text-right text-muted-foreground @max-stack:hidden">
                            {ratio(partition) ?? <NoFigure />}
                          </TableCell>
                          <TableCell
                            className="py-2 text-muted-foreground @max-3xl:hidden"
                            title={timestamp(partition.modified)}
                          >
                            {partition.modified ? relativeTime(partition.modified) : <NoFigure />}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </PanelBody>
              {listed.length > 0 && (
                <Disclosure
                  quiet
                  open={open}
                  onOpenChange={setOpen}
                  summary={<>Every part · {listed.length.toLocaleString()}</>}
                >
                  {open && (
                    <div className={cn("@container", FIT_COLUMN)}>
                      <Table containerClassName="max-h-[28rem]">
                        <TableHeader>
                          <TableRow className="hover:bg-transparent">
                            <TableHead>Part</TableHead>
                            <TableHead className="px-2">Of</TableHead>
                            <TableHead className="px-2 text-right">Rows</TableHead>
                            <TableHead className="px-2 text-right">On disk</TableHead>
                            <TableHead className="px-2 text-right @max-stack:hidden">
                              Merged
                            </TableHead>
                            <TableHead className="@max-3xl:hidden">Stored as</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {listed.map((part) => (
                            <TableRow key={`${part.table}:${part.name}`}>
                              <TableCell className="py-2 font-id">{part.name}</TableCell>
                              <TableCell className="px-2 py-2 font-id text-muted-foreground">
                                {part.table}
                              </TableCell>
                              <TableCell className="numeric px-2 py-2 text-right">
                                {compactCount(part.rows, { exactBelow: 10_000 })}
                              </TableCell>
                              <TableCell className="numeric px-2 py-2 text-right">
                                {bytes(part.bytes)}
                              </TableCell>
                              <TableCell
                                className="numeric px-2 py-2 text-right text-muted-foreground @max-stack:hidden"
                                title="How many rounds of merging produced this part"
                              >
                                {part.level === 0 ? "not yet" : `${part.level}×`}
                              </TableCell>
                              <TableCell className="py-2 @max-3xl:hidden">
                                <span className="flex items-center gap-2.5">
                                  <Tag>{part.type}</Tag>
                                  <Tag mono>{part.disk}</Tag>
                                  {!part.active && <Tag tone="warning">inactive</Tag>}
                                </span>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </Disclosure>
              )}
            </div>
          )
        }}
      </Read>
    </Panel>
  )
}

/**
 * The server's background work on its parts: the merges running now, with
 * how far along each is, and the mutations asked of it — an `ALTER … UPDATE`
 * or `DELETE` rewrites parts one at a time, and one that cannot finish stays
 * here with the reason it failed.
 */
export function MergesView() {
  const { id } = useDatabase()
  const merges = usePoll((signal) => readChMerges(id, signal), 3000, [id])
  const mutations = usePoll((signal) => readChMutations(id, signal), 15_000, [id])
  return (
    <div className="space-y-8">
      <Panel aria-label="Merges">
        <PanelHeader title="Merges running" actions={<Stale poll={merges} />} />
        <Read patience poll={merges} what="the merges" skeleton={<LoadingPanel plain rows={3} />}>
          {(data) => (
            <PanelBody flush className={cn("@container animate-rise", FIT_COLUMN)}>
              {data.merges.length === 0 ? (
                <EmptyNote>
                  No merge is running. The server merges parts in the background as inserts arrive.
                </EmptyNote>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Table</TableHead>
                      <TableHead className="px-2">Progress</TableHead>
                      <TableHead className="px-2 text-right">For</TableHead>
                      <TableHead className="px-2 text-right">Parts</TableHead>
                      <TableHead className="px-2 text-right @max-stack:hidden">Size</TableHead>
                      <TableHead className="text-right @max-3xl:hidden">Memory</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.merges.map((merge) => (
                      <TableRow key={`${merge.table}:${merge.resultPart}`}>
                        <TableCell className="py-2">
                          <span className="flex items-center gap-2">
                            <span className="font-id">{merge.table}</span>
                            {merge.isMutation && <Tag>mutation</Tag>}
                          </span>
                          <span className="block font-id text-hint text-muted-foreground">
                            into {merge.resultPart}
                          </span>
                        </TableCell>
                        <TableCell className="px-2 py-2">
                          {/* Shorter in a phone's column: fitted to it, the
                              table has no bleed left to borrow. */}
                          <span className="flex w-36 items-center gap-2 @max-sm:w-28">
                            <Meter
                              value={merge.progress * 100}
                              size="thin"
                              label={`Merge of ${merge.table}`}
                              className="flex-1"
                            />
                            <span className="numeric text-hint text-muted-foreground">
                              {Math.round(merge.progress * 100)}%
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="numeric px-2 py-2 text-right">
                          {duration(merge.elapsed)}
                        </TableCell>
                        <TableCell className="numeric px-2 py-2 text-right">
                          {merge.parts.toLocaleString()}
                        </TableCell>
                        <TableCell className="numeric px-2 py-2 text-right @max-stack:hidden">
                          {bytes(merge.bytes)}
                        </TableCell>
                        <TableCell className="numeric py-2 text-right text-muted-foreground @max-3xl:hidden">
                          {bytes(merge.memory)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </PanelBody>
          )}
        </Read>
      </Panel>

      <Panel aria-label="Mutations">
        <PanelHeader title="Mutations" actions={<Stale poll={mutations} />} />
        <Read
          patience
          poll={mutations}
          what="the mutations"
          skeleton={<LoadingPanel plain rows={3} />}
        >
          {(data) => (
            <PanelBody flush className={cn("@container animate-rise", FIT_COLUMN)}>
              {data.mutations.length === 0 ? (
                <EmptyNote>
                  No mutation has been asked of this database. An ALTER TABLE … UPDATE or DELETE
                  appears here while it rewrites parts.
                </EmptyNote>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Table</TableHead>
                      <TableHead className="px-2">State</TableHead>
                      <TableHead className="px-2">Command</TableHead>
                      <TableHead className="@max-stack:hidden">Asked</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.mutations.map((mutation) => (
                      <TableRow key={`${mutation.table}:${mutation.id}`}>
                        <TableCell className="py-2 font-id">{mutation.table}</TableCell>
                        <TableCell className="px-2 py-2">
                          <Status
                            tone={
                              mutation.failReason ? "danger" : mutation.done ? "running" : "notice"
                            }
                            label={
                              mutation.failReason
                                ? "Failing"
                                : mutation.done
                                  ? "Done"
                                  : `${plural(mutation.partsToDo, "part")} to do`
                            }
                          />
                        </TableCell>
                        <TableCell className="w-full max-w-0 px-2 py-2">
                          <StatementLine text={mutation.command} />
                          {mutation.failReason && (
                            <span
                              className={cn("block truncate text-hint text-destructive")}
                              title={mutation.failReason}
                            >
                              {mutation.failReason}
                            </span>
                          )}
                        </TableCell>
                        <TableCell
                          className="py-2 text-muted-foreground @max-stack:hidden"
                          title={timestamp(mutation.created)}
                        >
                          {mutation.created ? relativeTime(mutation.created) : <NoFigure />}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </PanelBody>
          )}
        </Read>
      </Panel>
    </div>
  )
}

/** How many of a kind of object, in words. */
function holds(objects: Record<string, number>): string {
  return (
    (["table", "index", "view", "trigger"] as const)
      .filter((kind) => objects[kind])
      .map(
        (kind) =>
          `${objects[kind]} ${objects[kind] === 1 ? kind : kind === "index" ? "indexes" : `${kind}s`}`,
      )
      .join(" · ") || "nothing yet"
  )
}

/**
 * A file-based database has no server to watch: what there is to know is the
 * file — where it is, what it weighs, how it is paged and journalled — and
 * what can be done for it is the engine's own housekeeping, run on the whole
 * file: gather statistics, check it for damage, fold the write-ahead log back
 * in, rebuild it to hand free pages back.
 */
export function FileView() {
  const { id, engine } = useDatabase()
  const file = usePoll((signal) => readSqliteFile(id, signal), 60_000, [id])
  const maintenance = useMaintenance(file)
  const verbs = maintenance.forTarget({})
  return (
    <div className="grid items-start gap-8 lg:grid-cols-2 [&>*]:min-w-0">
      {maintenance.dialogs}
      <Panel aria-label="The file">
        <PanelHeader title="The file" actions={<Stale poll={file} />} />
        <Read patience poll={file} what="the file" skeleton={<LoadingPanel plain rows={8} />}>
          {(data) => (
            <PanelBody className="animate-rise space-y-5">
              <DetailList className={FILE_FACTS}>
                <Detail label="Path" mono>
                  {data.path}
                </Detail>
                <Detail label="Size">{bytes(data.fileBytes)}</Detail>
                <Detail label="Write-ahead log">
                  {data.walBytes > 0 ? bytes(data.walBytes) : "none"}
                </Detail>
                {data.modified && (
                  <Detail label="Last written">
                    <span title={timestamp(data.modified)}>{relativeTime(data.modified)}</span>
                  </Detail>
                )}
                <Detail label="Pages">
                  {data.pageCount.toLocaleString()} of {bytes(data.pageSize, 0)}
                </Detail>
                <Detail label="Free pages">
                  {data.freelistPages.toLocaleString()}
                  {data.reclaimableBytes > 0 && (
                    <span className="text-muted-foreground">
                      {" "}
                      · {bytes(data.reclaimableBytes)} a vacuum would return
                    </span>
                  )}
                </Detail>
                <Detail label="Holds">{holds(data.objects)}</Detail>
              </DetailList>
              <section className="space-y-2">
                <p className="eyebrow">How it is kept</p>
                <DetailList className={FILE_FACTS}>
                  <Detail label="Journal" className="font-id">
                    {data.journalMode}
                  </Detail>
                  <Detail label="Synchronous" className="font-id">
                    {data.synchronous}
                  </Detail>
                  <Detail label="Auto-vacuum" className="font-id">
                    {data.autoVacuum}
                  </Detail>
                  <Detail label="Foreign keys">
                    {data.foreignKeys ? "enforced" : "not enforced"}
                  </Detail>
                  <Detail label="Text" className="font-id">
                    {data.encoding}
                  </Detail>
                  <Detail label="Schema version">{data.schemaVersion.toLocaleString()}</Detail>
                  <Detail label="User version">{data.userVersion.toLocaleString()}</Detail>
                  <Detail label={engine.label}>{data.version}</Detail>
                </DetailList>
              </section>
              {data.attached.length > 0 && (
                <section className="space-y-2">
                  <p className="eyebrow">Attached</p>
                  <DetailList className={FILE_FACTS}>
                    {data.attached.map((entry) => (
                      <Detail
                        key={entry.name}
                        label={<span className="font-id">{entry.name}</span>}
                        mono
                        className="wrap-anywhere"
                      >
                        {entry.file || "in memory"}
                      </Detail>
                    ))}
                  </DetailList>
                </section>
              )}
              {data.compileOptions.length > 0 && (
                <Disclosure quiet summary={<>Built with · {data.compileOptions.length} options</>}>
                  <p className="flex flex-wrap gap-1.5">
                    {data.compileOptions.map((option) => (
                      <Tag key={option} mono>
                        {option}
                      </Tag>
                    ))}
                  </p>
                </Disclosure>
              )}
            </PanelBody>
          )}
        </Read>
      </Panel>

      <Panel aria-label="Maintenance">
        <PanelHeader title="Check and maintain" />
        <PanelBody>
          <Read
            patience
            poll={maintenance.list}
            what="what can be run on the file"
            skeleton={<LoadingPanel plain rows={4} />}
          >
            {() =>
              maintenance.list.error ? (
                <MaintenanceUnread maintenance={maintenance} />
              ) : verbs.length === 0 ? (
                <EmptyNote>
                  Nothing can be run on this file from here: this role may not, or the connection is
                  protected and the engine lists no check that changes nothing.
                </EmptyNote>
              ) : (
                <MaintenanceList verbs={verbs} maintenance={maintenance} on="the whole file" />
              )
            }
          </Read>
        </PanelBody>
      </Panel>
    </div>
  )
}
