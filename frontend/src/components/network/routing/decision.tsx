"use client"

import type { NetworkRouting } from "@/lib/types"
import { ChipStrip, FilterChip } from "@/components/chips"
import { Bone } from "@/components/bone"
import { TextLink } from "@/components/inline-link"
import type { RouteFamily } from "./decision-reading"
import { AnswerLine, TargetField, type RouteLookup, type RouteQuestion } from "./route-lookup"

/** Put the answer beside the question. The rule that leads there is marked in Policy rules. */
export function DecisionMap({
  routing,
  family,
  onFamily,
  question,
  onQuestion,
  lookup,
}: {
  routing: NetworkRouting
  family: RouteFamily
  onFamily: (family: RouteFamily) => void
  question: RouteQuestion
  onQuestion: (next: RouteQuestion) => void
  lookup: RouteLookup
}) {
  return (
    <section
      aria-label="How a packet is routed"
      data-slot="decision-map"
      className="@container/decision min-w-0"
    >
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3">
        <ChipStrip aria-label="Route decision family">
          <FilterChip selected={family === "inet"} onClick={() => onFamily("inet")}>
            IPv4
          </FilterChip>
          <FilterChip selected={family === "inet6"} onClick={() => onFamily("inet6")}>
            IPv6
          </FilterChip>
        </ChipStrip>
        <TextLink href="#policy-rules" face="onward" className="max-sm:ml-auto">
          Policy rules
        </TextLink>
        <TargetField question={question} onChange={onQuestion} className="ml-auto max-sm:w-full" />
      </div>
      {(question.source.trim() || question.mark.trim()) && (
        <p className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-hint wrap-anywhere text-muted-foreground">
          {question.source.trim() && (
            <span>
              Source <span className="font-mono">{question.source.trim()}</span>
            </span>
          )}
          {question.mark.trim() && (
            <span>
              Mark <span className="font-mono">{question.mark.trim()}</span>
            </span>
          )}
        </p>
      )}
      <AnswerLine routing={routing} question={question} lookup={lookup} family={family} />
    </section>
  )
}

export function DecisionMapWaiting() {
  return (
    <section aria-label="How a packet is routed" aria-busy data-slot="decision-map">
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex items-center gap-1.5">
          <Bone className="h-7 w-12 rounded-md" />
          <Bone className="h-7 w-12 rounded-md" />
        </div>
        <Bone className="h-3 w-20 max-sm:ml-auto" />
        <Bone className="ml-auto h-11 w-full rounded-md sm:h-8 sm:w-[22.375rem] pointer-coarse:h-11" />
      </div>
      <p className="flex min-h-10 items-start text-xs sm:min-h-5 pointer-coarse:min-h-11 pointer-coarse:items-center">
        <Bone className="mt-1 h-2.5 w-72 max-w-full pointer-coarse:mt-0" />
      </p>
    </section>
  )
}
