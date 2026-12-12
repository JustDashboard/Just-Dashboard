"use client"

import { Bone } from "@/components/bone"
import type { Finding } from "@/components/finding-list"
import { StatusDot } from "@/components/status-dot"
import { NeedsAttention } from "@/components/security/attention"
import type { OverviewFinding } from "@/components/security/overview-model"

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
  unread = false,
}: {
  /** Undefined while the reads are out. */
  findings: OverviewFinding[] | undefined
  /** A read failed: an empty list is then no all-clear (`somethingUnread`). */
  unread?: boolean
}) {
  if (!findings)
    return (
      <p
        data-slot="overview-findings"
        aria-busy="true"
        className="flex items-center gap-2.5 text-body text-muted-foreground"
      >
        <StatusDot tone="unknown" />
        <Bone className="w-44" />
      </p>
    )
  if (findings.length === 0 && unread)
    // The rows that could not be read say which, with Retry.
    return (
      <p
        data-slot="overview-findings"
        data-unread=""
        className="flex animate-rise items-center gap-2.5 text-body text-muted-foreground"
      >
        <StatusDot tone="warning" />
        Not every layer could be read
      </p>
    )
  if (findings.length === 0)
    return (
      <p
        data-slot="overview-findings"
        className="flex animate-rise items-center gap-2.5 text-body text-muted-foreground"
      >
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
  return <NeedsAttention findings={listed} slot="overview-findings" />
}
