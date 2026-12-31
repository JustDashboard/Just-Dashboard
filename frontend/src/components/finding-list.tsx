"use client"

import { useId, useRef, useState } from "react"
import Link from "next/link"
import { CheckCircle, ChevronDown } from "@/components/icons"
import { Row, RowList } from "@/components/row-list"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { StatusDot, type DotTone } from "@/components/status-dot"
import { useArrivals } from "@/hooks/use-arrivals"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"

export type FindingAction = {
  label: string
  pending?: boolean
  disabled?: boolean
} & (
  | { href: string; onClick?: never; reveal?: never }
  | { onClick: () => void | Promise<unknown>; href?: never; reveal?: never }
  | { reveal: true; href?: never; onClick?: never }
)

export type Finding = {
  id: string
  level: "critical" | "warning" | "notice"
  title: string
  detail: string
  /** The consequence to read before opening the measured evidence. */
  summary?: string
  advice?: string
  /** Print the severity beside the source when the reader is triaging a list. */
  showLevel?: boolean
  meta?: React.ReactNode
  action?: FindingAction
  extra?: React.ReactNode
}

const LEVEL_TONE: Record<Finding["level"], DotTone> = {
  critical: "danger",
  warning: "warning",
  notice: "notice",
}

const LEVEL_WORD: Record<Finding["level"], string> = {
  critical: "Critical issue",
  warning: "Warning",
  notice: "Observation",
}

/**
 * A list of findings: each a `Row` holding the problem, its consequence and
 * the next action. The title opens a page of evidence on a phone and a popover at a desk.
 *
 * It was an accordion, and every finding opened its evidence under itself —
 * on Traffic's errors a log sample a dozen lines long pushed the list under
 * it down the page. List rows never grow (D11): one height in every state,
 * details in a popover or a page. The row keeps what a reader decides by; the
 * measured detail, the advice and whatever the caller adds (`extra`: a log
 * sample, a link to copy) are a press away, at the row they belong to.
 *
 * A short finding can share a line with its remedy. With evidence or
 * other details, the action takes its own line in a narrow column.
 */
export function FindingList({
  findings,
  emptyLabel = "No problems found in the completed checks",
  anchor,
  defaultOpen,
  emphasize = false,
}: {
  findings: Finding[]
  emptyLabel?: string
  /** The id a finding's row takes, for a link to it (`#…`). */
  anchor?: (id: string) => string
  /** The finding a link pointed at: its row is marked current and its evidence opens. */
  defaultOpen?: string[]
  /** An attention list gives its first remedy the command face; diagnostic reports stay secondary. */
  emphasize?: boolean
}) {
  const arrivals = useArrivals(findings.map((finding) => finding.id))
  const primaryId = emphasize ? findings.find((finding) => finding.action)?.id : undefined
  const linked = defaultOpen?.[0]
  if (findings.length === 0) {
    if (!emptyLabel) return null
    return (
      <div className="flex items-center gap-2.5 text-body text-muted-foreground">
        <CheckCircle aria-hidden className="size-4 shrink-0 text-success" />
        <span className="min-w-0">{emptyLabel}</span>
      </div>
    )
  }

  return (
    <RowList data-slot="finding-list" className="@container/finding">
      {findings.map((finding) => (
        <FindingRow
          key={finding.id}
          finding={finding}
          id={anchor?.(finding.id)}
          linked={finding.id === linked}
          arrived={arrivals.has(finding.id)}
          primary={finding.id === primaryId}
        />
      ))}
    </RowList>
  )
}

function FindingRow({
  finding,
  id,
  linked,
  arrived,
  primary,
}: {
  finding: Finding
  id?: string
  linked: boolean
  arrived: boolean
  primary: boolean
}) {
  // Closing holds through report refreshes. Following the link again, including
  // through Forward, is a new request to read the same evidence.
  const [wasLinked, setWasLinked] = useState(linked)
  const [open, setOpen] = useState(linked)
  if (linked !== wasLinked) {
    setWasLinked(linked)
    setOpen(linked)
  }

  const trigger = useRef<HTMLButtonElement>(null)
  function returnToLink(event: Event) {
    // A phone screen opened by the address has no previous press to return to.
    if (!linked || !trigger.current || document.activeElement !== document.body) return
    event.preventDefault()
    trigger.current.focus({ preventScroll: true })
  }

  const words = useId()
  const summary = finding.summary ?? finding.detail
  const showSummary = Boolean(summary) && summary !== finding.title
  const showDetail = Boolean(finding.detail) && finding.detail !== finding.title
  const evidence = showDetail || finding.advice || finding.extra
  const simple = !evidence && !showSummary && !finding.meta && !finding.showLevel
  const level = (
    <span
      id={`${words}-level`}
      className={cn(
        !finding.showLevel ? "sr-only" : "font-medium",
        finding.showLevel && finding.level === "critical" && "text-destructive",
        finding.showLevel && finding.level === "warning" && "text-warning",
      )}
    >
      {LEVEL_WORD[finding.level]}
    </span>
  )
  const dot = (
    <span className="flex h-5 shrink-0 items-center">
      <StatusDot tone={LEVEL_TONE[finding.level]} />
    </span>
  )
  const actions = (finding.showLevel || finding.meta || finding.action) && (
    <span
      className={cn(
        // A wrapped remedy starts under the words, past the dot.
        "flex max-w-full min-w-0 shrink-0 flex-wrap items-center gap-2 pl-4.5",
        // Beside a short title on a narrow phone the indent is what pushed it down.
        simple && "@max-xs/finding:pl-1",
        !simple && "basis-full @xl/finding:basis-auto @xl/finding:pl-0",
      )}
    >
      {(finding.showLevel || finding.meta) && (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-hint text-muted-foreground">
          {finding.showLevel && level}
          {finding.meta}
        </span>
      )}
      {finding.action && (
        <FindingActionButton
          action={finding.action}
          primary={primary}
          onReveal={() => setOpen(true)}
        />
      )}
    </span>
  )
  const heading = (
    <>
      {!finding.showLevel && level}
      {evidence ? (
        <PopoverTrigger asChild>
          <button
            ref={trigger}
            type="button"
            aria-label={finding.title}
            aria-describedby={`${words}-level${showSummary ? ` ${words}-summary` : ""}`}
            className="hit-area inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm text-left focus-ring"
          >
            <span className="min-w-0 truncate">{finding.title}</span>
            <ChevronDown
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-180",
              )}
            />
          </button>
        </PopoverTrigger>
      ) : (
        <span aria-describedby={`${words}-level`}>{finding.title}</span>
      )}
    </>
  )
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      phoneTitle={evidence ? "Finding details" : undefined}
    >
      <Row
        id={id}
        data-finding={finding.id}
        data-level={finding.level}
        current={linked}
        // The anchor's row lands under the page's sticky head, not behind it.
        style={id ? { scrollMarginTop: "5rem" } : undefined}
        className={cn(
          // The list's own gutter rather than a panel row's, wherever it is
          // put: a plain panel, a section, a sheet's column.
          "-mx-3 flex-wrap px-3",
          // Give the title its natural width so the remedy wraps before
          // the title gets squeezed. Keep the dot with the first word.
          simple
            ? "gap-x-0 gap-y-2 [&>span:first-child]:flex-auto"
            : "items-start @xl/finding:flex-nowrap @xl/finding:items-center",
          arrived && "animate-rise",
        )}
        leading={simple ? undefined : dot}
        title={
          simple ? (
            <span className="flex items-start gap-3 wrap-anywhere whitespace-normal">
              {dot}
              {heading}
            </span>
          ) : (
            heading
          )
        }
        subtitle={
          showSummary ? (
            <span id={`${words}-summary`} className="font-normal">
              {summary}
            </span>
          ) : undefined
        }
      >
        {actions}
      </Row>
      {evidence && (
        <PopoverContent
          align="start"
          collisionPadding={8}
          aria-label={finding.title}
          onCloseAutoFocus={returnToLink}
          className="w-md space-y-2 text-body leading-relaxed text-muted-foreground"
        >
          <p className="font-medium wrap-anywhere text-foreground">{finding.title}</p>
          {showDetail && <p className="wrap-anywhere">{finding.detail}</p>}
          {finding.advice && <p className="wrap-anywhere text-foreground">{finding.advice}</p>}
          {finding.extra}
        </PopoverContent>
      )}
    </Popover>
  )
}

function FindingActionButton({
  action,
  onReveal,
  primary,
}: {
  action: FindingAction
  onReveal: () => void
  primary: boolean
}) {
  const [working, setWorking] = useState(false)
  // Match the width of a pending small button's padding, spinner and gap
  // so pressing the remedy cannot send it to the next line.
  const fit =
    "h-auto min-h-(--control-h) max-w-full px-5 py-1 @max-xs/finding:px-3.5 wrap-anywhere whitespace-normal"
  if (action.href) {
    return (
      <Button size="sm" variant={primary ? "default" : "outline"} className={fit} asChild>
        <Link href={action.href}>{action.label}</Link>
      </Button>
    )
  }
  const run = async () => {
    if (working || action.disabled || action.pending) return
    setWorking(true)
    try {
      if (action.reveal) onReveal()
      else await action.onClick?.()
    } catch (error) {
      notify.error("Could not complete the action", error)
    } finally {
      setWorking(false)
    }
  }
  return (
    <Button
      type="button"
      size="sm"
      variant={primary ? "default" : "outline"}
      className={fit}
      pending={working || action.pending}
      disabled={working || action.disabled || action.pending}
      onClick={run}
    >
      {action.label}
    </Button>
  )
}
