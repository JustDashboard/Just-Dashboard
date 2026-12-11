"use client"

import Link from "next/link"
import { Bone } from "@/components/bone"
import { Section } from "@/components/section"
import { StatusDot } from "@/components/status-dot"
import type { DotTone } from "@/components/tone"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { FindingLevel, OverviewFinding } from "@/components/security/overview-model"

const LEVEL: Record<FindingLevel, { tone: DotTone; word: string; ink: string }> = {
  critical: { tone: "danger", word: "Critical", ink: "text-destructive" },
  warning: { tone: "warning", word: "Warning", ink: "text-warning" },
  notice: { tone: "notice", word: "Notice", ink: "text-muted-foreground" },
}

/**
 * What is wrong and what to do about it, worst first: each finding a row of
 * its severity (a dot and a word), one sentence, and the one button that goes
 * to the control that fixes it. Nothing to list is one quiet line rather
 * than an empty section; nothing is said until every read the findings are
 * worked out from has answered, so a finding never appears and then goes.
 *
 * A row is one height in every state: the sentence is the backend's or the
 * model's own and is not cut, the button stands at its end, and nothing opens
 * under it. On a narrow column the button moves under the words, which it
 * does for every row alike.
 */
export function OverviewFindings({
  findings,
}: {
  /** Undefined while the reads are out. */
  findings: OverviewFinding[] | undefined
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
  return (
    <Section title="Needs attention" count={findings.length}>
      <ul
        data-slot="overview-findings"
        aria-label="Needs attention"
        className="@container/findings -mt-4 flex animate-rise flex-col"
      >
        {findings.map((finding) => (
          <FindingRow key={finding.id} finding={finding} />
        ))}
      </ul>
    </Section>
  )
}

function FindingRow({ finding }: { finding: OverviewFinding }) {
  const level = LEVEL[finding.level]
  // On a narrow column the severity and the button share the first line and
  // the sentence has the width under them; from a wide one the three stand
  // in columns, the sentence between.
  return (
    <li
      data-finding={finding.id}
      data-level={finding.level}
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 border-b border-hairline py-3 last:border-b-0",
        "@2xl/findings:grid-cols-[6.5rem_minmax(0,1fr)_auto]",
      )}
    >
      <span className={cn("flex items-center gap-2 text-hint font-medium", level.ink)}>
        <StatusDot tone={level.tone} />
        {level.word}
      </span>
      <span className="col-span-2 row-start-2 min-w-0 text-body text-foreground @2xl/findings:col-span-1 @2xl/findings:col-start-2 @2xl/findings:row-start-1">
        {finding.text}
      </span>
      <span className="col-start-2 row-start-1 justify-self-end @2xl/findings:col-start-3">
        <Button size="sm" variant="outline" asChild>
          <Link href={finding.action.href} aria-label={`${finding.action.label}: ${finding.text}`}>
            {finding.action.label}
          </Link>
        </Button>
      </span>
    </li>
  )
}
