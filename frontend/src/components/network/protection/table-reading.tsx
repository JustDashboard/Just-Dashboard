"use client"

import { Table } from "@/components/icons"
import type { ProtectionView } from "@/lib/types"
import { cn } from "@/lib/utils"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"

/**
 * How full the kernel's connection table is: the table filling up is what a
 * flood is aiming for, so the line takes its level's colour. The lists,
 * limits, exceptions and the addresses nothing may refuse are each a section
 * under it with its own counts; this is the one reading of the server's own
 * that none of them says.
 *
 * Until 0.9.22 it was said on the middle node of a wiring picture of who is
 * refused and what gets through (#721), whose other nodes were those sections
 * again.
 */
export function TableReading({ view }: { view: ProtectionView | undefined }) {
  const table = view?.conntrack
  const tone =
    table?.level === "critical" ? "danger" : table?.level === "warning" ? "warning" : "default"
  return (
    <ReadingLines data-slot="protection-table" data-loading={!view || undefined}>
      <ReadingLine
        mark={<ReadingMark glyph={Table} tone={tone} hue="var(--chart-5)" />}
        name="Connection table"
        hint={
          table?.available
            ? `${table.count.toLocaleString()} of ${table.max.toLocaleString()} tracked`
            : view
              ? "this server does not track connections"
              : " "
        }
      >
        {!view ? (
          <NoReading>Reading…</NoReading>
        ) : table?.available ? (
          <span
            role="meter"
            aria-label="Connection table fullness"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={table.percent}
            className={cn(
              "numeric",
              table.level === "warning" && "text-warning",
              table.level === "critical" && "text-destructive",
            )}
          >
            {table.percent}% full
          </span>
        ) : (
          <NoReading>Not tracked</NoReading>
        )}
      </ReadingLine>
    </ReadingLines>
  )
}
