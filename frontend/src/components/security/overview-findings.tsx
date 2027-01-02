"use client"

import { useEffect, useState } from "react"
import { cn } from "@/lib/utils"
import { Disclosure } from "@/components/form"
import { Bone } from "@/components/bone"
import type { Finding } from "@/components/finding-list"
import { StatusDot } from "@/components/status-dot"
import { NeedsAttention } from "@/components/security/attention"
import type { OverviewFinding } from "@/components/security/overview-model"

// On a phone the exception sits below its count. A slow read must not
// shift the rows that the operator has already started reading.
const VERDICT =
  "flex min-h-16 items-center gap-2.5 text-body text-muted-foreground sm:min-h-11 sm:pointer-fine:min-h-9"

/**
 * What is wrong across every layer and what to do about it, worst first, as
 * the section's one list of findings (`NeedsAttention`): a few words, the
 * sentence behind them, and the button that goes to the control that mends
 * it. Nothing to list is one quiet line rather than an empty section; nothing
 * is said until every read the findings are worked out from has answered, so
 * a finding never appears and then goes.
 */
export function OverviewFindings({
  findings,
  unread,
}: {
  /** Undefined while the reads are out. */
  findings: OverviewFinding[] | undefined
  /** A read failed: an empty list is then no all-clear, and this says so (`unreadLine`). */
  unread?: string
}) {
  // Once someone can be reading the table, a late variable-length list
  // must not push it away. Keep the verdict in the space of the waiting
  // line and let the reader expand it to see the remedies.
  const [fold, setFold] = useState(false)
  const pending = findings === undefined
  useEffect(() => {
    if (!pending) return
    const timer = window.setTimeout(() => setFold(true), 250)
    return () => window.clearTimeout(timer)
  }, [pending])

  if (!findings)
    return (
      <p data-slot="overview-findings" aria-busy="true" className={VERDICT}>
        <StatusDot tone="unknown" />
        <Bone className="w-44" />
      </p>
    )
  if (findings.length === 0 && unread)
    // A row that could not be read says which, with Retry.
    return (
      <p data-slot="overview-findings" data-unread="" className={cn(VERDICT, "animate-rise")}>
        <StatusDot tone="warning" />
        {unread}
      </p>
    )
  if (findings.length === 0)
    return (
      <p data-slot="overview-findings" className={cn(VERDICT, "animate-rise")}>
        <StatusDot tone="running" />
        Nothing needs attention
      </p>
    )
  const listed: Finding[] = findings.map((finding) => ({
    id: finding.id,
    level: finding.level,
    title: finding.title,
    detail: finding.text,
    action: finding.action,
  }))
  const list = <NeedsAttention findings={listed} slot="overview-findings" emphasize={false} />
  if (!fold) return list
  const critical = findings.filter((finding) => finding.level === "critical").length
  // The list is already ranked by severity. Keep a broken access boundary
  // visible even when the grade beside the title describes a private path.
  const lead =
    findings.find(({ id }) => id.startsWith("boundary.") || id.startsWith("exposure.")) ??
    findings[0]
  return (
    <Disclosure
      quiet
      className="max-sm:[&>summary]:min-h-16"
      summary={
        <span className="flex items-center gap-2.5">
          <StatusDot tone={critical ? "danger" : "warning"} />
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 whitespace-normal">
            <span>
              {findings.length === 1 ? "1 finding" : `${findings.length} findings`}
              {critical > 0 && ` · ${critical} critical`}
            </span>
            <span className="text-hint font-normal text-muted-foreground">{lead.title}</span>
          </span>
        </span>
      }
    >
      {list}
    </Disclosure>
  )
}
