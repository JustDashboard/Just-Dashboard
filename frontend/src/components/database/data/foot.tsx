"use client"

import { useState } from "react"
import { ChevronLeft, ChevronRight } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { Spinner } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import type { ChangeCounts, ChangeProblem } from "@/components/database/grid"
import { changeSummary } from "@/components/database/data/rows"
import type { BrowsePage } from "@/components/database/data/types"
import { PAGE_SIZES, pageFacts, readableDuration } from "@/components/database/data/view"
import { grouped } from "@/lib/format"

/**
 * The foot of the grid while nothing is staged: how long the page took, which
 * rows it is and of how many, and the way to another page.
 *
 * "Of how many" is said honestly. The engine's own estimate is printed with
 * its tilde and only for the whole table — it knows nothing of the filters —
 * and the exact figure is counted when the reader asks, because on a large
 * table counting is a scan. "Next" follows the server's word that a page
 * exists rather than a guess from how full this one is.
 */
export function Pager({
  page,
  filtered,
  exact,
  counting,
  countError,
  onCount,
  pageNumber,
  pageSize,
  onPage,
  onPageSize,
}: {
  page: BrowsePage
  /** Conditions are applied, so the table's estimate is not these rows'. */
  filtered: boolean
  exact: number | null
  counting: boolean
  countError?: Error
  onCount: () => void
  pageNumber: number
  pageSize: number
  onPage: (page: number) => void
  onPageSize: (size: number) => void
}) {
  const estimate =
    !filtered && page.estimatedRows !== null && page.estimatedRows >= 0 ? page.estimatedRows : null
  const facts = pageFacts(page, exact)
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <span className="numeric text-hint whitespace-nowrap text-muted-foreground max-lg:hidden">
        {readableDuration(page.duration)}
      </span>
      {page.sort.length === 0 && page.rowCount > 0 && (
        // No key and no sort chosen: the engine promises no order, and pages
        // of an unordered table can repeat a row or skip one. Said, not hidden.
        <span
          className="text-hint whitespace-nowrap text-muted-foreground"
          title="Nothing orders these rows: the table has no key and no sort is chosen, so two pages may show the same row or miss one. Sort by a column to page reliably."
        >
          in no order
        </span>
      )}
      <span className="numeric text-hint whitespace-nowrap text-muted-foreground">
        {facts.from > 0 ? `${grouped(facts.from)}–${grouped(facts.to)}` : "0"}
        {exact !== null ? (
          <> of {grouped(exact)}</>
        ) : (
          estimate !== null && (
            <span title="The engine's own estimate"> of ~{grouped(estimate)}</span>
          )
        )}
      </span>
      {exact === null && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="text-muted-foreground max-sm:hidden pointer-coarse:min-h-11"
          pending={counting}
          title={countError?.message}
          onClick={onCount}
        >
          {countError ? "Count again" : "Count exactly"}
        </Button>
      )}
      <PageControls
        pageSize={pageSize}
        sizes={PAGE_SIZES}
        sizeLabel="Rows a page"
        onPageSize={onPageSize}
        onPrevious={facts.hasPrevious ? () => onPage(pageNumber - 1) : undefined}
        onNext={facts.hasNext ? () => onPage(pageNumber + 1) : undefined}
      >
        <PageField page={pageNumber} last={facts.lastPage} onPage={onPage} />
      </PageControls>
    </div>
  )
}

// An expanded hit area would cover the page field and the adjacent arrow.
const PAGE_ARROW = "size-6 max-sm:size-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11"

/**
 * The controls of a pager, the same on every grid of rows or documents: how
 * many a page, and the previous and next page, at one size — 24px on a
 * desktop, 44px under a finger — with the size picker left to a desktop,
 * where there is room for it. Between the two arrows goes whatever says
 * where the reader is (SQL's page field). What a page is, and the words for
 * its range, are the engine's own and stay with its caller.
 */
export function PageControls({
  pageSize,
  sizes,
  sizeLabel,
  onPageSize,
  onPrevious,
  onNext,
  children,
}: {
  pageSize: number
  sizes: readonly number[]
  /** The picker's name: "Rows a page", "Documents a page". */
  sizeLabel: string
  onPageSize: (size: number) => void
  /** Absent where there is no page before this one. */
  onPrevious?: () => void
  /** Absent where there is no page after it. */
  onNext?: () => void
  children?: React.ReactNode
}) {
  return (
    <>
      <Select
        value={String(pageSize)}
        onValueChange={(next) => onPageSize(Number(next))}
        size="sm"
        aria-label={sizeLabel}
        className="h-6 gap-1 px-1.5 text-hint max-sm:hidden sm:data-[size=sm]:h-6 pointer-coarse:min-h-11"
        align="end"
      >
        {sizes.map((size) => (
          <SelectItem key={size} value={String(size)} className="text-xs">
            {size} a page
          </SelectItem>
        ))}
      </Select>
      <div className="flex max-w-full shrink-0 items-center gap-0.5 pointer-coarse:gap-0">
        <IconAction
          label="Previous page"
          className={PAGE_ARROW}
          disabled={!onPrevious}
          onClick={() => onPrevious?.()}
        >
          <ChevronLeft />
        </IconAction>
        {children}
        <IconAction
          label="Next page"
          className={PAGE_ARROW}
          disabled={!onNext}
          onClick={() => onNext?.()}
        >
          <ChevronRight />
        </IconAction>
      </div>
    </>
  )
}

/** The page number as a field: type one and press Enter to go there. */
function PageField({
  page,
  last,
  onPage,
}: {
  page: number
  last: number | null
  onPage: (page: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const go = () => {
    const wanted = Number(draft)
    setDraft(null)
    if (!Number.isInteger(wanted) || wanted < 1) return
    // With a total in hand a page past the end is the last one; without one
    // the page says where it is and how to get back.
    const target = last === null ? wanted : Math.min(wanted, last)
    if (target !== page) onPage(target)
  }
  const value = draft ?? String(page)
  // Reserve the widest known page so the arrows stay still while typing.
  // The field has one character of space on either side of the digits.
  const digits = Math.max(value.length, String(last ?? page).length)
  return (
    <span className="numeric flex min-w-0 flex-wrap items-center justify-center gap-1 text-hint text-muted-foreground">
      <Input
        value={value}
        style={{ width: `${digits + 2}ch` }}
        inputMode="numeric"
        aria-label="Page"
        className="h-8 max-w-full min-w-11 px-1 text-center text-xs sm:h-6 sm:text-xs"
        onChange={(event) => setDraft(event.target.value.replace(/\D/g, ""))}
        onBlur={() => draft !== null && go()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            go()
          } else if (event.key === "Escape") {
            setDraft(null)
          }
        }}
      />
      {last !== null && <span className="whitespace-nowrap">of {grouped(last)}</span>}
    </span>
  )
}

/**
 * The foot of the grid while edits are staged: what the set is made of, and
 * the three things to do with it. Apply is the surface's one command.
 *
 * A set that cannot be sent as it stands — a row whose key was only partly
 * loaded, more rows than one request takes — says why in place of its
 * summary, and offers neither Review nor Apply: there is no request to show.
 */
export function ChangeBar({
  counts,
  problems,
  applying,
  reviewing,
  confirms = false,
  onReview,
  onDiscard,
  onApply,
}: {
  counts: ChangeCounts
  problems: readonly ChangeProblem[]
  applying: boolean
  reviewing: boolean
  /**
   * Apply reads the statements back before it writes: its word carries the
   * ellipsis of a verb that asks first.
   */
  confirms?: boolean
  onReview: () => void
  onDiscard: () => void
  onApply: () => void
}) {
  const blocked = problems.length > 0
  return (
    <div data-slot="change-bar" className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      {blocked ? (
        <span
          role="alert"
          className="min-w-0 truncate text-hint text-destructive"
          title={problems[0].reason}
        >
          {problems[0].reason}
        </span>
      ) : (
        <span className="numeric min-w-0 truncate text-hint font-medium">
          {changeSummary(counts)}
        </span>
      )}
      <Button type="button" size="xs" variant="outline" disabled={applying} onClick={onDiscard}>
        Discard
      </Button>
      {/* Busy, not disabled, while the statements are fetched: a button that
          is switched off under the keyboard drops it on the document, and the
          review that opens next would have nothing to come back to. */}
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={blocked || applying}
        aria-busy={reviewing || undefined}
        onClick={onReview}
      >
        {reviewing && <Spinner className="size-3" />}
        Review
      </Button>
      <Button
        type="button"
        size="xs"
        disabled={blocked}
        aria-busy={applying || reviewing || undefined}
        onClick={onApply}
      >
        {applying && <Spinner className="size-3" />}
        {confirms ? "Apply…" : "Apply"}
      </Button>
    </div>
  )
}
