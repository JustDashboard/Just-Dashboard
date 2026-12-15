"use client"

import { useMemo, useState } from "react"
import type { NetworkRouting } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ProductGlyph } from "@/components/product-logo"
import { LogoGlyph } from "@/components/logo"
import { Route as RouteGlyph } from "@/components/icons"
import { WireMark } from "@/components/wire/wire"
import { ChipStrip, FilterChip } from "@/components/chips"
import { Bone } from "@/components/bone"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { addressFamily, decisionRules, decisionTables, type RouteFamily } from "./decision-reading"
import { parseTarget, replyHighlight, ruleSelectors, ruleThen } from "./route-reading"
import { AnswerLine, TargetField, type RouteLookup, type RouteQuestion } from "./route-lookup"

/**
 * How the kernel picks a route, said as the decision it is: the policy rules
 * in the order they are asked — priority first — each a line with what it
 * selects and what it does then, and for a rule that looks in a table, how
 * many routes that table holds and its default way out. A wiring picture of
 * the rules joined to their tables until 0.9.22 (#721).
 *
 * Its head is the question: the family, and the address a packet is going
 * to. With nothing asked, the rule behind this browser's replies says so at
 * its end, or, without a rule the server could name, each rule looking in
 * the table the replies leave by. The table is the one the kernel reports
 * answering; the rule is the one the server's model evaluated to that table,
 * named only when model and kernel agree, and without that answer the older
 * inference from routes is said and labelled as such. With an address asked
 * about, the rule is named only where one rule alone leads to the table the
 * kernel named for it. Each rule's mark says whose it is: the dashboard's
 * own mark, Tailscale's logo, or a route's glyph for the system's; a rule the
 * dashboard made has its priority in the brand's blue, the colour of where
 * the reader is (§3).
 */
export function DecisionMap({
  routing,
  question,
  onQuestion,
  lookup,
}: {
  routing: NetworkRouting
  question: RouteQuestion
  onQuestion: (next: RouteQuestion) => void
  lookup: RouteLookup
}) {
  const asked = question.target.trim()
  // The list follows the family of what is asked about, and of this browser
  // with nothing asked; a chip pressed holds until the question changes.
  const [picked, setPicked] = useState<{ family: RouteFamily; asked: string }>()
  const family =
    picked?.asked === asked
      ? picked.family
      : (parseTarget(asked)?.family ?? addressFamily(routing.clientPath.address))
  const rules = useMemo(() => decisionRules(routing, family), [routing, family])
  const tables = useMemo(() => decisionTables(routing, rules, family), [routing, rules, family])

  const answer = lookup.state === "answer" && lookup.result.family === family ? lookup : undefined
  const reply = asked ? undefined : replyHighlight(routing, family)
  // Only a rule can send a packet to a table, so where one rule alone looks
  // in the table the kernel named, that rule is the one that matched.
  const towards = answer
    ? rules.filter((r) => r.action === "lookup" && r.table === answer.result.table)
    : []
  const answering = answer
    ? { rule: towards.length === 1 ? towards[0] : undefined, table: answer.result.table }
    : reply
      ? { rule: rules.find((r) => r.priority === reply.rulePriority), table: reply.table }
      : undefined
  const ruleLabel = answer
    ? "the one rule that looks there"
    : reply?.basis === "kernel"
      ? "your replies (evaluated)"
      : "your replies (inferred)"
  const tableLabel = answer
    ? `answers ${answer.target} (kernel)`
    : reply?.basis === "inferred"
      ? "answers you (inferred)"
      : "answers you (kernel)"

  return (
    <section aria-label="How a packet is routed" data-slot="decision-map" className="min-w-0">
      <div className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <ChipStrip aria-label="Route decision family">
          <FilterChip
            selected={family === "inet"}
            onClick={() => setPicked({ family: "inet", asked })}
          >
            IPv4
          </FilterChip>
          <FilterChip
            selected={family === "inet6"}
            onClick={() => setPicked({ family: "inet6", asked })}
          >
            IPv6
          </FilterChip>
        </ChipStrip>
        <TargetField question={question} onChange={onQuestion} className="max-sm:w-full" />
      </div>
      <AnswerLine routing={routing} question={question} lookup={lookup} family={family} />
      <section aria-label="Policy rules, in the order they are asked" className="mt-4 min-w-0">
        <p className="eyebrow mb-1">Asked in this order</p>
        {rules.length === 0 ? (
          <p className="py-3 text-body text-muted-foreground">
            No visible {family === "inet6" ? "IPv6" : "IPv4"} policy rules.
          </p>
        ) : (
          <RowList>
            {rules.map((rule) => {
              const table =
                rule.action === "lookup" ? tables.find((t) => t.id === rule.table) : undefined
              const carries = answering?.rule !== undefined && answering.rule === rule
              const looksThere =
                !answering?.rule && table !== undefined && answering?.table === table.id
              const said = carries ? ruleLabel : looksThere ? tableLabel : undefined
              return (
                <Row
                  key={`${rule.priority}:${rule.id}`}
                  data-answers={said ? "" : undefined}
                  // The mark says whose rule it is, as the rules table's
                  // Whose does; the priority is said once, in the title.
                  leading={
                    <WireMark tone="logo" size="sm">
                      {/* The glyphs are hidden from a screen reader; whose it is in words. */}
                      <span className="sr-only">{OWNER_WORDS[rule.owner]}</span>
                      {rule.owner === "tailscale" ? (
                        <ProductGlyph id="tailscale" />
                      ) : rule.owner === "just-dashboard" ? (
                        <LogoGlyph small className="h-3.5 w-auto text-brand" />
                      ) : (
                        <RouteGlyph className="size-3.5 text-muted-foreground" aria-hidden />
                      )}
                    </WireMark>
                  }
                  title={
                    <>
                      <span
                        className={cn(
                          "numeric",
                          rule.managed ? "text-brand" : "text-muted-foreground",
                        )}
                      >
                        {rule.priority}
                      </span>{" "}
                      <span className="font-mono text-xs">
                        {ruleSelectors(rule).join(" ") || "everything"}
                      </span>
                    </>
                  }
                  subtitle={
                    <>
                      then {ruleThen(rule)}
                      {table && (
                        <>
                          {" · "}
                          {table.routes.length} route{table.routes.length === 1 ? "" : "s"}
                          {defaultOf(table.routes, family)}
                        </>
                      )}
                    </>
                  }
                  trailing={said && <span className="text-hint text-brand">{said}</span>}
                />
              )
            })}
          </RowList>
        )}
      </section>
    </section>
  )
}

/**
 * The list before the first read: its head and as many rules as it said last
 * time, grey, at a row's own height, so the tables under it are where they
 * will be when the read lands.
 */
export function DecisionMapWaiting({ rules }: { rules: number }) {
  return (
    <section aria-label="How a packet is routed" aria-busy data-slot="decision-map">
      <div className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex items-center gap-1.5">
          <Bone className="h-7 w-12 rounded-md" />
          <Bone className="h-7 w-12 rounded-md" />
        </div>
        {/* The lookup field's own heights: 44px on a phone and under a finger. */}
        <Bone className="h-11 w-full rounded-md sm:h-8 sm:w-[22.375rem] pointer-coarse:h-11" />
      </div>
      <p className="flex min-h-10 items-start text-xs sm:min-h-5">
        <Bone className="mt-1 h-2.5 w-72 max-w-full" />
      </p>
      <div className="mt-4 min-w-0">
        <p className="eyebrow mb-1">Asked in this order</p>
        <RowsSkeleton rows={Math.max(1, rules)} />
      </div>
    </section>
  )
}

/** Whose a rule is, for a screen reader, as the rules table's Whose says it. */
const OWNER_WORDS: Record<NetworkRouting["rules"][number]["owner"], string> = {
  "just-dashboard": "Made here:",
  tailscale: "Tailscale's:",
  system: "The system's:",
}

function defaultOf(routes: NetworkRouting["tables"][number]["routes"], family: RouteFamily) {
  const d = routes.find((r) => r.destination === "default" && r.family === family)
  if (!d) return ""
  return ` · default via ${d.gateway ?? d.device ?? "—"}`
}
