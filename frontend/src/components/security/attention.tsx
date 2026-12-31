"use client"

import { FindingList, type Finding } from "@/components/finding-list"
import { Section } from "@/components/section"

/**
 * What is wrong and what to do about it, the first block of every Security
 * page's reading view: the product's one list of findings (`FindingList`)
 * under one head, so the overview, sshd, intrusion, a jail and the logins say
 * it the same way. Each finding is a few words, the sentence behind them, and
 * the one press that goes to the control that mends it; the first remedy
 * takes the command's face.
 *
 * Nothing to list draws nothing: a page with no finding opens on its facts.
 */
export function NeedsAttention({
  findings,
  slot = "needs-attention",
  emphasize = true,
}: {
  /** Worst first. */
  findings: Finding[]
  /** The block's `data-slot`, for a page whose tests find it by name. */
  slot?: string
  emphasize?: boolean
}) {
  if (findings.length === 0) return null
  return (
    <Section title="Needs attention" count={findings.length} className="gap-0">
      <div data-slot={slot} className="min-w-0">
        <FindingList findings={findings} emptyLabel="" emphasize={emphasize} />
      </div>
    </Section>
  )
}
