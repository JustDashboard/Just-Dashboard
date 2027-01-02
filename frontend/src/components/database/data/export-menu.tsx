"use client"

import { Download } from "@/components/icons"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { MenuItemText } from "@/components/ui/menu-item-text"
import { EXPORT_FORMATS, EXPORT_ROWS, EXPORT_ROWS_MAX } from "@/components/database/data/export"
import { useDatabase } from "@/components/database/shell/database-context"
import { grouped } from "@/lib/format"
import type { DbExportFormat } from "@/lib/types"

/** The table and query choose the scope and keep the limit for the lifetime of their own view. */
export function RowExportMenu({
  source,
  pending,
  rows,
  onRowsChange,
  onExport,
  children,
}: {
  source: { kind: "table"; filtered: boolean } | { kind: "query"; truncated: boolean }
  pending: boolean
  rows: number
  onRowsChange: (rows: number) => void
  onExport: (format: DbExportFormat) => void
  children?: React.ReactNode
}) {
  const { engine } = useDatabase()
  const scope =
    source.kind === "table"
      ? source.filtered
        ? "The rows these filters match"
        : "Every row of the table"
      : source.truncated
        ? "Every row the statement returns, not only the ones shown"
        : "Every row the statement returns"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size={source.kind === "table" ? "sm" : "xs"}
          variant="outline"
          aria-label="Export"
          pending={pending}
        >
          <Download />
          {source.kind === "table" ? (
            <span data-verb-label="">Export</span>
          ) : (
            <span className="max-sm:hidden">Export</span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent phoneTitle="Export rows" align="end" className="w-64">
        <p className="px-2 pt-1.5 pb-1 text-hint text-muted-foreground">
          {scope}, up to {grouped(rows)}
          {source.kind === "query" && ". The server runs it again as a read."}
        </p>
        {engine.capabilities.exportFormats.map((format) => (
          <DropdownMenuItem key={format} onSelect={() => onExport(format)}>
            <MenuItemText hint={EXPORT_FORMATS[format].detail}>
              {EXPORT_FORMATS[format].label}
            </MenuItemText>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={rows === EXPORT_ROWS_MAX}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={(checked) =>
            onRowsChange(checked === true ? EXPORT_ROWS_MAX : EXPORT_ROWS)
          }
        >
          Up to {grouped(EXPORT_ROWS_MAX)} rows
        </DropdownMenuCheckboxItem>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
