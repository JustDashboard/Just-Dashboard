"use client"

import { useState } from "react"
import { bytes } from "@/lib/format"
import { containerRateLabel, containerRates } from "@/lib/container-usage"
import type { ContainerDetail, ContainerStats } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useContainerFrame } from "@/hooks/use-container-live"
import { Section } from "@/components/section"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { TrafficBar } from "@/components/metrics/hardware-panels"
import { HUE } from "@/components/live-figure"

/** The network chart's two hues (`deploy/runtime-usage.tsx`), so a row reads as its chart. */
const RECEIVED = HUE.net
const SENT = "var(--chart-2)"

/**
 * Each interface's traffic now, as the Metrics page draws the host's: in and
 * out as one bar against the busiest, so which interface carries the traffic
 * is seen before a figure is read. Only with two or more: one interface is
 * the Network chart over it, said again. Errors and drops are columns only
 * when an interface has some; they are the exception worth a column.
 */
export function ContainerInterfaces({
  detail,
  running,
}: {
  detail: Pick<ContainerDetail, "id" | "networkMode">
  running: boolean
}) {
  const frame = useContainerFrame(detail.id)
  const [pair, setPair] = useState<{ current?: ContainerStats; previous?: ContainerStats }>({})
  if (frame.stats !== pair.current) setPair({ current: frame.stats, previous: pair.current })
  const stats = running ? pair.current : undefined
  const rows = stats ? containerRates(stats, pair.previous).interfaces : []
  if (rows.length < 2) return null
  const busiest = Math.max(1, ...rows.map((row) => (row.rx ?? 0) + (row.tx ?? 0)))
  const faults = rows.some((row) => row.rxErrors + row.txErrors + row.rxDropped + row.txDropped > 0)
  const shared = detail.networkMode.startsWith("container:")

  return (
    <Section grouped title="Interfaces" count={shared ? "shared namespace" : rows.length}>
      <Table aria-label="Interfaces">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Interface</TableHead>
            <TableHead className="w-[28%] max-sm:hidden">Traffic</TableHead>
            <TableHead className="text-right">In</TableHead>
            <TableHead className={cn("text-right", !faults && "max-md:pr-5")}>Out</TableHead>
            <TableHead className={cn("text-right max-md:hidden", !faults && "pr-5")}>
              Moved
            </TableHead>
            {faults && <TableHead className="text-right">Errors</TableHead>}
            {faults && <TableHead className="pr-5 text-right">Drops</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const errors = row.rxErrors + row.txErrors
            const drops = row.rxDropped + row.txDropped
            return (
              <TableRow key={row.name}>
                <TableCell className="py-2.5 pl-5 font-id">{row.name}</TableCell>
                <TableCell className="py-2.5 max-sm:hidden">
                  <TrafficBar
                    iface={{ recvRate: row.rx ?? 0, sendRate: row.tx ?? 0 }}
                    busiest={busiest}
                    colors={{ in: RECEIVED, out: SENT }}
                  />
                </TableCell>
                <TableCell className="numeric py-2.5 text-right font-id">
                  {containerRateLabel(row.rx)}
                </TableCell>
                <TableCell
                  className={cn("numeric py-2.5 text-right font-id", !faults && "max-md:pr-5")}
                >
                  {containerRateLabel(row.tx)}
                </TableCell>
                <TableCell
                  className={cn(
                    "numeric py-2.5 text-right font-id text-muted-foreground max-md:hidden",
                    !faults && "pr-5",
                  )}
                >
                  {bytes(row.rxBytes)} in · {bytes(row.txBytes)} out
                </TableCell>
                {faults && (
                  <TableCell
                    className={cn(
                      "numeric py-2.5 text-right font-id",
                      errors > 0 ? "text-warning" : "text-muted-foreground",
                    )}
                  >
                    {errors.toLocaleString()}
                  </TableCell>
                )}
                {faults && (
                  <TableCell
                    className={cn(
                      "numeric py-2.5 pr-5 text-right font-id",
                      drops > 0 ? "text-warning" : "text-muted-foreground",
                    )}
                  >
                    {drops.toLocaleString()}
                  </TableCell>
                )}
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Section>
  )
}
