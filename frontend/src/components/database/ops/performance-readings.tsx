"use client"

import { useId, useState, type ReactNode } from "react"
import { useColumnRoom } from "@/hooks/use-column-width"
import { cn } from "@/lib/utils"
import { Detail, DetailList } from "@/components/detail-list"
import { Modal } from "@/components/modal"
import { RowLink } from "@/components/row-link"
import { CompactList } from "@/components/database/ops/compact-list"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { FIT_COLUMN } from "./performance-parts"
import { MonoValue } from "@/components/wire/mono-value"

/** Measure the reading's own column, including when it shares a row with another panel. */
export function PerformanceReadings({
  tableFrom,
  label,
  compact,
  children,
}: {
  tableFrom: number
  label: string
  compact: () => ReactNode
  children: () => ReactNode
}) {
  const { rowRef: frame, width, scale } = useColumnRoom()
  return (
    <div ref={frame} className={FIT_COLUMN}>
      {width >= tableFrom * scale ? (
        children()
      ) : (
        <CompactList aria-label={label}>{compact()}</CompactList>
      )}
    </div>
  )
}

/**
 * A small record of the columns left out of a compact row. The row's key is
 * the server identity, so a fresh order keeps the open record and its return
 * target together. A command or a link stays outside the detail button.
 */
export function CompactReading({
  title,
  label,
  children,
  details,
  action,
}: {
  title: string
  label: string
  children: ReactNode
  details: ReactNode
  action?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const reading = useId()
  return (
    // The command's word ends where the hairlines do; its press box reaches back from there.
    <li className={cn("flex min-w-0 items-center gap-2 pl-2", action ? "pr-5" : "pr-2")}>
      <button
        type="button"
        aria-label={label}
        aria-describedby={reading}
        aria-haspopup="dialog"
        className="flex min-h-11 min-w-0 flex-1 flex-col gap-1 rounded-lg px-3 py-2.5 text-left text-xs wrap-anywhere focus-ring-inset transition-colors hover:bg-row-hover"
        onClick={() => setOpen(true)}
      >
        <span id={reading} className="contents">
          {children}
        </span>
      </button>
      {action && (
        <span className="inline-grid min-h-11 min-w-11 shrink-0 items-center justify-items-end">
          {action}
        </span>
      )}
      {open && (
        <Modal
          open
          onOpenChange={setOpen}
          title={<MonoValue value={title} className="min-w-0" />}
          size="sm"
          initialFocus="body"
        >
          <DetailList
            ruled
            stackOnNarrow
            className="[&>dd]:numeric wrap-anywhere [&>dd]:text-right"
          >
            {details}
          </DetailList>
        </Modal>
      )}
    </li>
  )
}

type DatabaseReading = {
  name: string
  mark?: ReactNode
  connected: boolean
  selected: boolean
  open: () => void
  link: string
  values?: string[]
}

/** Both engines can list a database even when the account cannot measure it. */
export function DatabaseBreakdown({
  columns,
  rows,
  primary,
}: {
  columns: string[]
  rows: DatabaseReading[]
  primary: number
}) {
  const unavailable = "This account may not measure it."
  const state = (row: DatabaseReading) =>
    row.connected ? "connects here" : row.selected ? "selected" : ""
  return (
    <PerformanceReadings
      label="Database readings"
      tableFrom={columns.length > 3 ? 680 : 430}
      compact={() =>
        rows.map((row) => (
          <CompactReading
            key={row.name}
            title={row.name}
            label={`Details for ${row.name}`}
            action={
              <RowLink
                onClick={row.open}
                aria-label={row.link}
                className="min-h-11 min-w-11 pl-1 text-right"
              >
                Open
              </RowLink>
            }
            details={
              row.values ? (
                columns.map((column, index) => (
                  <Detail key={column} label={column}>
                    {row.values?.[index]}
                  </Detail>
                ))
              ) : (
                <Detail label="Readings">{unavailable}</Detail>
              )
            }
          >
            <span className="flex w-full min-w-0 items-center gap-2">
              {row.mark}
              <span className="min-w-0 font-id font-medium">{row.name}</span>
            </span>
            <span className="flex w-full flex-wrap items-baseline justify-between gap-x-2 text-hint text-muted-foreground">
              {row.values ? (
                <span>
                  {columns[primary]}{" "}
                  <span className="numeric text-foreground">{row.values[primary]}</span>
                </span>
              ) : (
                unavailable
              )}
              {state(row)}
            </span>
          </CompactReading>
        ))
      }
    >
      {() => (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Database</TableHead>
              {columns.map((column) => (
                <TableHead key={column} className="text-right">
                  {column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.name}>
                <TableCell>
                  <span className="flex min-w-0 items-center gap-2">
                    {row.mark}
                    <RowLink mono title={row.link} onClick={row.open}>
                      {row.name}
                    </RowLink>
                    {state(row) && (
                      <span className="text-hint text-muted-foreground">{state(row)}</span>
                    )}
                  </span>
                </TableCell>
                {row.values ? (
                  row.values.map((value, index) => (
                    <TableCell key={columns[index]} className="numeric text-right">
                      {value}
                    </TableCell>
                  ))
                ) : (
                  <TableCell colSpan={columns.length} className="text-right text-muted-foreground">
                    {unavailable}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </PerformanceReadings>
  )
}
