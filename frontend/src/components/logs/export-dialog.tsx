"use client"

import { useState } from "react"
import { Download } from "@/components/icons"
import { downloadUrl } from "@/lib/api"
import { notify } from "@/lib/toast"
import { bytes } from "@/lib/format"
import type { LogSource } from "@/lib/types"
import { filterQuery, isFilterActive, resolveRange, TIME_RANGES } from "@/lib/log/filter"
import type { LogFilterState, LogTimeRange } from "@/components/logs/types"
import { Modal } from "@/components/modal"
import { Field, FieldRow, FormNote, OptionList, OptionRow } from "@/components/form"
import { IconAction } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import { Select, SelectItem } from "@/components/ui/select"
import { Input } from "@/components/ui/input"

/**
 * The export takes the filter with it.
 *
 * It used to ignore it entirely: narrow the view to one request id, press
 * Export, and get the whole file — so the download and the screen described two
 * different logs and only one of them was the one being read. The dialog says
 * in a sentence what is about to be written, because an export nobody can
 * predict is one nobody uses twice.
 */
export function ExportDialog({
  sourceId,
  source,
  filter,
  boot,
  lens,
  compact,
}: {
  sourceId: string
  source: LogSource | null
  filter: LogFilterState
  boot: boolean
  /** The lens the reader forced; the filter's fields are read through it. */
  lens?: string
  /** The glyph alone, for a log pane's strip, where it sits among the views' tabs. */
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [range, setRange] = useState<LogTimeRange>("all")
  const [since, setSince] = useState("")
  const [until, setUntil] = useState("")
  const [withFilter, setWithFilter] = useState(true)
  const [archives, setArchives] = useState(false)

  const window = resolveRange(range, since, until)
  const native = /^(?:docker|stack|journal|journal-id|kernel):/.test(sourceId)
  const journal = /^(?:journal|journal-id|kernel):/.test(sourceId)
  const hasArchives = (source?.archives ?? 0) > 0
  const href = window.error
    ? undefined
    : downloadUrl("/logs/download", {
        source: sourceId,
        ...(withFilter ? filterQuery(filter) : {}),
        // The same reading as the screen, so `f=event:slow` exports the lines
        // that were slow there rather than whatever an undetected file calls slow.
        lens: lens || undefined,
        since: window.since,
        until: window.until,
        archives: archives && hasArchives ? "true" : undefined,
        boot: boot ? "true" : undefined,
      })

  const rangeLabel = TIME_RANGES.find((r) => r.id === range)?.label.toLowerCase() ?? "everything"
  const summary = [
    withFilter && isFilterActive(filter)
      ? "the lines this filter keeps"
      : native
        ? "available lines"
        : "every line",
    range === "all" ? (native ? "in available native history" : "on disk") : `from ${rangeLabel}`,
    archives && hasArchives ? `including ${source?.archives} rotated archives` : null,
  ]
    .filter(Boolean)
    .join(", ")

  return (
    <>
      {compact ? (
        <IconAction label="Export" onClick={() => setOpen(true)}>
          <Download />
        </IconAction>
      ) : (
        // The glyph alone on a phone, where the line's width is the source's
        // name's: the word stays the button's name.
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          <Download className="size-4" />
          <span className="max-sm:sr-only">Export</span>
        </Button>
      )}
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={<>Export {source?.label ?? sourceId}</>}
        description="A plain text file, oldest line first. Lines with no parseable timestamp are kept —
            they continue the record above them."
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            {href ? (
              <Button asChild onClick={() => notify.success("Export started")}>
                <a href={href} download>
                  <Download className="size-4" />
                  Download
                </a>
              </Button>
            ) : (
              <Button disabled>
                <Download className="size-4" />
                Download
              </Button>
            )}
          </>
        }
      >
        <div className="grid gap-4">
          <Field label="Window" htmlFor="export-window">
            <Select
              value={range}
              onValueChange={(v) => setRange(v as LogTimeRange)}
              id="export-window"
              className="w-full"
            >
              {TIME_RANGES.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {native && r.id === "all" ? "Available history" : r.label}
                </SelectItem>
              ))}
            </Select>
          </Field>

          {range === "custom" && (
            <FieldRow>
              <Field label="From" htmlFor="export-since" error={window.sinceError}>
                <Input
                  id="export-since"
                  type="datetime-local"
                  value={since}
                  aria-invalid={Boolean(window.sinceError) || undefined}
                  onChange={(e) => setSince(e.target.value)}
                />
              </Field>
              <Field label="To" htmlFor="export-until" error={window.untilError}>
                <Input
                  id="export-until"
                  type="datetime-local"
                  value={until}
                  aria-invalid={Boolean(window.untilError) || undefined}
                  onChange={(e) => setUntil(e.target.value)}
                />
              </Field>
            </FieldRow>
          )}

          {(isFilterActive(filter) || hasArchives) && (
            <OptionList>
              {isFilterActive(filter) && (
                <OptionRow
                  title="Apply the filter that is on screen"
                  hint="Only the lines the current search, exclusion, levels and fields keep."
                  checked={withFilter}
                  onCheckedChange={setWithFilter}
                />
              )}
              {hasArchives && (
                <OptionRow
                  title={`Include ${source?.archives} rotated ${source?.archives === 1 ? "archive" : "archives"}`}
                  hint={`${bytes(source?.archiveBytes)} of older generations, read in order.`}
                  checked={archives}
                  onCheckedChange={setArchives}
                />
              )}
            </OptionList>
          )}

          {window.error && !window.sinceError && !window.untilError && (
            <p role="alert" className="text-hint text-destructive">
              {window.error}
            </p>
          )}
          {native && (
            <FormNote>
              Native exports include at most the first 20,000 selected lines, with a five-minute
              scan limit. The downloaded file records caps, unfinished scans and unavailable source
              reads.
              {journal &&
                !boot &&
                !window.since &&
                " Without a start date, the journal is limited to the last 48 hours."}
            </FormNote>
          )}
          <FormNote>Downloads {summary}.</FormNote>
        </div>
      </Modal>
    </>
  )
}
