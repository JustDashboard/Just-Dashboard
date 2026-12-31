"use client"

import { Bug } from "@/components/icons"
import { cn } from "@/lib/utils"
import { grouped } from "@/lib/format"
import type { BlocksView } from "@/lib/types"
import type { useConfirm } from "@/components/confirm-dialog"
import type { Finding, FindingAction } from "@/components/finding-list"
import { NeedsAttention } from "@/components/security/attention"
import { Bone } from "@/components/bone"
import { OpenCard } from "@/components/open-card"
import { ProductLogo } from "@/components/product-logo"
import { Section } from "@/components/section"
import { Status } from "@/components/status-dot"
import { BlurFade } from "@/components/ui/blur-fade"
import { Button } from "@/components/ui/button"
import { BlocksPanel } from "@/components/security/blocks-panel"
import {
  ENGINE_READS,
  engineNote,
  type EngineId,
  type EngineStanding,
  type IntrusionFinding,
} from "@/components/security/intrusion-model"

/**
 * The Intrusion page's first view: what is wrong and what fixes it, the three
 * engines as three cards, and every address anything refuses.
 *
 * It stands where the picture stood (internet, this server, a tile per
 * engine, two of them "not installed" placeholders), which drew what the
 * cards say and asked the reader to read it off a diagram. The findings come
 * first and are only ever things to do; the engines are three cards whatever
 * is installed, each opening its view or, for an engine that is not on this
 * host, its way to install it, with what each holds as its figure; and the
 * merged list is the table the page is opened for.
 */
export function IntrusionOverview({
  findings,
  remedy,
  engines,
  onOpen,
  blocks,
  client,
  admin,
  destroy,
  confirm,
  onChanged,
}: {
  findings: IntrusionFinding[]
  /** What a finding's button does, or nothing where this account may not. */
  remedy: (finding: IntrusionFinding) => FindingAction | undefined
  engines: EngineStanding[]
  onOpen: (engine: EngineId) => void
  blocks: { data?: BlocksView; error?: Error; loading: boolean; refresh: () => void }
  client?: string
  admin: boolean
  destroy: boolean
  confirm: ReturnType<typeof useConfirm>["confirm"]
  onChanged: () => void
}) {
  const listed: Finding[] = findings.map((finding) => ({
    id: finding.id,
    level: finding.level,
    title: finding.title,
    detail: finding.detail,
    action: remedy(finding),
  }))
  return (
    <>
      <NeedsAttention findings={listed} />
      <EngineCards engines={engines} onOpen={onOpen} admin={admin} />
      <BlocksPanel
        data={blocks.data}
        error={blocks.error}
        loading={blocks.loading && !blocks.data}
        onRetry={blocks.refresh}
        client={client}
        admin={admin}
        destroy={destroy}
        confirm={confirm}
        onChanged={onChanged}
      />
    </>
  )
}

/**
 * The three engines as three cards across, one height whatever each is
 * doing: the engine's mark and name with its state, what it reads, and what
 * it holds now as the card's figure. A card opens the engine's view; an
 * engine that is not installed says so and offers to install it, which opens
 * the same view on its install step. One this reader may not read is a card
 * that opens nothing.
 *
 * They were a table of three rows (13 Dec 2026) whose four columns ran across
 * the whole sheet; the operator asked for "more important stuff larger": what
 * each engine holds is the figure the Overview is opened for, and each engine
 * is a thing you open, which is a card (D5), drawn without an arrow.
 *
 * The section has no count: the identity line says how many engines watch,
 * and a count over three cards that are always three read as how many cards
 * it holds, rising 1, 2, 3 as the reads landed. Three go across once the
 * section holds every card's name beside its state word (`@4xl`, 56rem);
 * narrower, a tablet beside the rail or a laptop's half, they stand one above
 * the other, as a card grid answers to its container (`layout-phone.md`).
 */
function EngineCards({
  engines,
  onOpen,
  admin,
}: {
  engines: EngineStanding[]
  onOpen: (engine: EngineId) => void
  admin: boolean
}) {
  return (
    <Section title="Engines" className="@container/engines">
      <ul
        aria-label="Engines"
        className="@container/open-card grid min-w-0 gap-3 @4xl/engines:grid-cols-3"
      >
        {engines.map((engine, index) => (
          <li key={engine.id} data-slot="engine-row" data-engine={engine.id} className="min-w-0">
            <EngineCard
              engine={engine}
              index={index}
              admin={admin}
              onOpen={() => onOpen(engine.id)}
            />
          </li>
        ))}
      </ul>
    </Section>
  )
}

function EngineCard({
  engine,
  index,
  admin,
  onOpen,
}: {
  engine: EngineStanding
  index: number
  /** Only an administrator can install: a reader's card still opens the view that names the package. */
  admin: boolean
  onOpen: () => void
}) {
  const absent = engine.kind === "absent"
  const mark = (
    <ProductLogo
      id={engine.id === "suricata" ? undefined : engine.id}
      fallback={Bug}
      className="size-9 shrink-0 rounded-lg [&_img]:size-5 [&>svg]:size-4"
    />
  )
  const reads = (
    <p className="truncate text-hint leading-5 text-muted-foreground @max-3xs/open-card:whitespace-normal">
      reads {ENGINE_READS[engine.id]}
    </p>
  )
  const body = (
    <div className="flex min-w-0 items-center justify-between gap-3 px-3.5 pt-3 pb-3.5 @max-3xs/open-card:flex-wrap @max-3xs/open-card:gap-y-1 @max-3xs/open-card:px-2 @max-3xs/open-card:py-2">
      <EngineFigure engine={engine} />
      {absent && admin && (
        <Button
          size="xs"
          variant="outline"
          // Three cards can each offer it: the name says which engine it installs.
          aria-label={`Install ${engine.name}`}
          onClick={(event) => {
            event.stopPropagation()
            onOpen()
          }}
        >
          Install
        </Button>
      )}
    </div>
  )
  // A card this reader may not open: on its neighbours' ground and arriving
  // with them, with no press, no name to press and no edge that lights, and
  // no state beside the name, since its body already says whose it is.
  if (engine.kind === "closed")
    return (
      <BlurFade delay={Math.min(index, 11) * 0.03} className="h-full">
        <div
          data-slot="closed-card"
          className="flex h-full min-w-0 flex-col rounded-xl border border-border bg-card bg-clip-padding"
        >
          <div className="flex min-w-0 items-start gap-3 px-3.5 pt-3.5 @max-3xs/open-card:flex-col @max-3xs/open-card:gap-1 @max-3xs/open-card:px-2 @max-3xs/open-card:pt-2">
            {mark}
            <div className="min-w-0 flex-1">
              <p className="truncate text-title leading-5 font-semibold @max-3xs/open-card:whitespace-normal">
                {engine.name}
              </p>
              {reads}
            </div>
          </div>
          {body}
        </div>
      </BlurFade>
    )
  return (
    <OpenCard
      index={index}
      onOpen={onOpen}
      title={engine.name}
      mark={mark}
      aside={
        <Status
          truncate
          tone={engine.tone}
          label={engine.word}
          className="text-xs @max-3xs/open-card:[&>span:last-child]:whitespace-normal"
        />
      }
      subtitle={reads}
    >
      {body}
    </OpenCard>
  )
}

/**
 * A figure or a short phrase fills one 32px line while a card waits and
 * when it lands. Below 16rem the words can wrap. An engine that protects nothing,
 * stopped or failing, keeps its figure muted: what it holds is not being
 * enforced, and its state word carries the colour.
 */
function EngineFigure({ engine }: { engine: EngineStanding }) {
  if (engine.kind === "unknown") return <Bone className="h-8 w-28" />
  if (engine.figure)
    return (
      <p className="flex h-8 min-w-0 items-baseline gap-2 @max-3xs/open-card:h-auto">
        <span
          data-slot="engine-figure"
          className={cn(
            "numeric text-2xl leading-8 font-semibold tracking-tight",
            (engine.kind === "stopped" || engine.kind === "failing") && "text-muted-foreground",
          )}
        >
          {grouped(engine.figure.value)}
          {engine.figure.atLeast && "+"}
        </span>{" "}
        <span className="truncate text-body text-muted-foreground @max-3xs/open-card:wrap-anywhere @max-3xs/open-card:whitespace-normal">
          {engine.figure.unit}
          {engine.figure.more && <span className="text-faint"> · {engine.figure.more}</span>}
        </span>
      </p>
    )
  return (
    <p
      data-slot="engine-note"
      className="truncate text-body leading-8 text-muted-foreground @max-3xs/open-card:leading-5 @max-3xs/open-card:whitespace-normal"
    >
      {engineNote(engine)}
    </p>
  )
}
