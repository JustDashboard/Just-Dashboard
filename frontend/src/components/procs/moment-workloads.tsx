"use client"

import { Clock, Cpu } from "@/components/icons"
import { LoadingPanel } from "@/components/loading"
import { PanelBody } from "@/components/panel"
import { Section } from "@/components/section"
import { ProductGlyph } from "@/components/product-logo"
import { RowLink } from "@/components/row-link"
import { EmptyState, ErrorState } from "@/components/state"
import {
  ROW_NAME,
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useWorkloadMoments } from "@/hooks/use-workloads"
import { clockAt, dayMinuteAt, rate } from "@/lib/format"
import {
  momentColumns,
  rankReadings,
  workloadName,
  type ResourceSpec,
} from "@/lib/metrics/workloads"
import type { ProcessGroup, WorkloadReading } from "@/lib/types"
import { cn } from "@/lib/utils"
import { groupProduct } from "@/components/procs/shared"

/**
 * Who was heavy at the pinned moment, in the live table's place: the
 * workloads the recorder kept from the sample nearest it, ranked by the
 * resource on screen, everything else last. Its title says it is the past
 * and when the sample was taken; the moment's own strip above (the Metrics
 * page's `MomentInspector`) is the one press back to now.
 *
 * A workload's name narrows the live table to it and lets the moment go,
 * which is the question that follows "what was it": what is it doing now.
 * Framed, as the live table is: it is a table in the table's place.
 */
export function MomentWorkloads({
  at,
  spec,
  onOpen,
}: {
  /** The pinned instant, epoch ms. */
  at: number
  spec: ResourceSpec
  onOpen: (key: string) => void
}) {
  const read = useWorkloadMoments([at], spec.measure)
  const moment = read.data?.moments[0]
  const recording = read.data?.recording ?? true
  const sampled = moment?.ts ? Date.parse(moment.ts) : null
  return (
    <Section
      grouped
      slot="moment-workloads"
      title="Workloads"
      // The strip above says the pinned instant; this says when the sample the
      // table reads was taken, which is the nearest one and can be a few
      // seconds off. Two full timestamps side by side read as a mistake, so
      // this is the time alone where the day is the pin's.
      count={sampled === null ? undefined : `recorded ${recordedAt(sampled, at)}`}
    >
      <PanelBody flush>
        {read.loading && !read.data ? (
          <LoadingPanel />
        ) : read.error && !read.data ? (
          <ErrorState error={read.error} />
        ) : !recording ? (
          <EmptyState
            icon={Clock}
            title="Nothing is recorded"
            description="History is not kept on this server."
            className="my-4"
          />
        ) : !moment?.ts ? (
          <EmptyState
            icon={Clock}
            title="Nothing recorded then"
            description="No sample lies within five minutes of this moment."
            className="my-4"
          />
        ) : (
          <MomentTable
            readings={rankReadings(moment.workloads, spec)}
            spec={spec}
            onOpen={onOpen}
          />
        )}
      </PanelBody>
    </Section>
  )
}

function MomentTable({
  readings,
  spec,
  onOpen,
}: {
  readings: WorkloadReading[]
  spec: ResourceSpec
  onOpen: (key: string) => void
}) {
  // The chosen resource's column at every width; the others from `sm`.
  const shown = (key: ResourceSpec["key"]) =>
    key === spec.key ? "table-cell" : "hidden sm:table-cell"
  // Network only where the sample measured some workload's.
  const columns = momentColumns(readings, spec)
  return (
    <Table className="table-fixed" containerClassName="max-h-rail">
      <TableHeader className={stickyTableHeader}>
        <TableRow>
          <TableHead>Workload</TableHead>
          <TableHead className="hidden w-28 text-right md:table-cell">Processes</TableHead>
          {columns.map((r) => (
            <TableHead key={r.key} className={cn("w-28 text-right", shown(r.key))}>
              {r.column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {readings.map((w) => {
          const name = w.other ? w.name : workloadName(w)
          const product = w.other ? undefined : groupProduct(w as unknown as ProcessGroup)
          return (
            <TableRow key={w.key}>
              <TableCell className="py-2">
                <div className="flex min-w-0 items-center gap-2">
                  {product ? (
                    <ProductGlyph id={product} className="size-3.5 shrink-0" />
                  ) : (
                    <Cpu aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  {w.other ? (
                    <span className="truncate text-muted-foreground">{name}</span>
                  ) : (
                    <RowLink
                      {...ROW_NAME}
                      title={`Show ${name}'s processes now`}
                      onClick={() => onOpen(w.key)}
                    >
                      {name}
                    </RowLink>
                  )}
                </div>
              </TableCell>
              <TableCell className="numeric hidden py-2 text-right text-muted-foreground md:table-cell">
                {w.count}
              </TableCell>
              {columns.map((r) => {
                const value = r.ofReading(w)
                return (
                  <TableCell
                    key={r.key}
                    className={cn(
                      "numeric py-2 text-right font-id",
                      shown(r.key),
                      r.key === spec.key ? "text-foreground" : "text-muted-foreground",
                    )}
                    title={
                      r.key === "network"
                        ? w.netRx === null || w.netTx === null
                          ? "Not measured"
                          : `Received ${rate(w.netRx)} · sent ${rate(w.netTx)}`
                        : undefined
                    }
                  >
                    {value === null ? "—" : r.format(value)}
                  </TableCell>
                )
              })}
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

/** The sample's time: the clock alone on the pin's day, else the day with it. */
function recordedAt(sampled: number, pinned: number): string {
  return new Date(sampled).toDateString() === new Date(pinned).toDateString()
    ? clockAt(sampled)
    : dayMinuteAt(sampled)
}
