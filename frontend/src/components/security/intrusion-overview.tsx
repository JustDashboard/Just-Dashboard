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
import { Button } from "@/components/ui/button"
import { BlocksPanel } from "@/components/security/blocks-panel"
import {
  ENGINE_READS,
  installed,
  type EngineId,
  type EngineStanding,
  type IntrusionFinding,
} from "@/components/security/intrusion-model"

/**
 * The Intrusion page's first view: what is wrong and what fixes it, the three
 * engines in a table, and every address anything refuses.
 *
 * It stands where the picture stood (internet, this server, a tile per
 * engine, two of them "not installed" placeholders), which drew what the
 * table says and asked the reader to read it off a diagram. The findings come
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
      <EnginesTable engines={engines} onOpen={onOpen} />
      <BlocksPanel
        data={blocks.data}
        error={blocks.error}
        loading={blocks.loading}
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
 */
function EnginesTable({
  engines,
  onOpen,
}: {
  engines: EngineStanding[]
  onOpen: (engine: EngineId) => void
}) {
  return (
    <Section
      title="Engines"
      count={engines.filter((engine) => installed(engine)).length || undefined}
    >
      <ul aria-label="Engines" className="grid min-w-0 gap-3 md:grid-cols-3">
        {engines.map((engine, index) => (
          <li key={engine.id} data-slot="engine-row" data-engine={engine.id} className="min-w-0">
            <EngineCard engine={engine} index={index} onOpen={() => onOpen(engine.id)} />
          </li>
        ))}
      </ul>
    </Section>
  )
}

function EngineCard({
  engine,
  index,
  onOpen,
}: {
  engine: EngineStanding
  index: number
  onOpen: () => void
}) {
  const absent = installed(engine) === false && engine.kind === "absent"
  const mark = (
    <ProductLogo
      id={engine.id === "suricata" ? undefined : engine.id}
      fallback={Bug}
      className="size-9 shrink-0 rounded-lg [&_img]:size-5 [&>svg]:size-4"
    />
  )
  const reads = (
    <p className="truncate text-hint leading-5 text-muted-foreground">
      reads {ENGINE_READS[engine.id]}
    </p>
  )
  const body = (
    <div className="flex min-w-0 items-center justify-between gap-3 px-3.5 pt-3 pb-3.5">
      <EngineFigure engine={engine} />
      {absent && (
        <Button
          size="xs"
          variant="outline"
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
  if (engine.kind === "closed")
    return (
      <div className="flex h-full min-w-0 flex-col rounded-xl border">
        <div className="flex min-w-0 items-start gap-3 px-3.5 pt-3.5">
          {mark}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-title leading-5 font-semibold">{engine.name}</span>
              <span className="flex-1" />
              <Status tone={engine.tone} label={engine.word} className="shrink-0 text-xs" />
            </div>
            {reads}
          </div>
        </div>
        {body}
      </div>
    )
  return (
    <OpenCard
      index={index}
      onOpen={onOpen}
      title={engine.name}
      arrow={false}
      mark={mark}
      aside={<Status tone={engine.tone} label={engine.word} className="shrink-0 text-xs" />}
      subtitle={reads}
    >
      {body}
    </OpenCard>
  )
}

/**
 * What an engine holds, its figure at the figure's size; a word where there is
 * none. Every form is one 32px line, so a card waiting on its read stands as
 * tall as it lands.
 */
function EngineFigure({ engine }: { engine: EngineStanding }) {
  if (engine.kind === "unknown") return <Bone className="h-8 w-28" />
  if (engine.figure)
    return (
      <p className="flex h-8 min-w-0 items-baseline gap-2">
        <span
          data-slot="engine-figure"
          className={cn(
            "numeric text-2xl leading-8 font-semibold tracking-tight",
            engine.kind === "stopped" && "text-muted-foreground",
          )}
        >
          {grouped(engine.figure.value)}
          {engine.figure.atLeast && "+"}
        </span>{" "}
        <span className="truncate text-body text-muted-foreground">
          {engine.figure.unit}
          {engine.figure.more && <span className="text-faint"> · {engine.figure.more}</span>}
        </span>
      </p>
    )
  return (
    <p className="truncate text-body leading-8 text-muted-foreground">
      {engine.kind === "absent"
        ? "not on this server"
        : engine.kind === "closed"
          ? "administrators only"
          : (engine.count ?? "—")}
    </p>
  )
}
