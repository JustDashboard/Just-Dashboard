"use client"

import Link from "next/link"
import { ArrowUpRight, Copy, Crosshair, Layers, Logs, Warning } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { Keycaps } from "@/components/keycaps"
import { MoveBar } from "@/components/move-bar"
import { ARROW_CAPS, type Direction } from "@/components/map/canvas-keys"
import { Status } from "@/components/status-dot"
import { PaneSection } from "@/components/panel"
import { Detail, DetailList } from "@/components/detail-list"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import { copyText } from "@/lib/clipboard"
import { plural } from "@/lib/format"
import { SYSTEM_LABEL, systemTitle, type System, type SystemNode } from "@/lib/server-systems"
import { cn } from "@/lib/utils"
import type { MapBoard } from "@/components/map/board"
import { VIA_LABEL, wireLabel } from "@/components/map/edges"
import { ItemMark, KIND_GLYPH, TONE_DOT } from "@/components/map/marks"
import type { UnreadNotice } from "@/components/map/unread"
import { MissingLine } from "@/components/missing-thing"
import { Spinner } from "@/components/loading"
import { nodeKindLabel } from "@/components/map/nodes"

type Point = (id: string | null) => void

/**
 * What the chosen box says about itself. The canvas draws a link as a line;
 * the inspector names it and opens the other end.
 *
 * Every view has one shape: a head naming what kind of thing this is; the
 * thing itself — its mark, its name, its state — with what can be done to it
 * right under the name; then its sections, each a heading over a hairline. A
 * row in any of them is a way somewhere, and pointing at it rings its box on
 * the canvas. With a system and no box chosen it is that system's account —
 * what it holds, box by box — and with neither, the board's account of the
 * whole canvas.
 */
export function MapInspector({
  board,
  systems,
  system,
  node,
  notices = [],
  kinds,
  onKinds,
  onChoose,
  onHover,
  onFocus,
  onFrame,
  frameVerbs,
  onMove,
  onSize,
  canSize,
}: {
  board: MapBoard
  systems: System[]
  system: System | undefined
  node: SystemNode | undefined
  /** What could not be read, one line per cause, said above whatever is being read. */
  notices?: UnreadNotice[]
  /** The kinds selected on the canvas from the whole view's rows. */
  kinds?: readonly string[] | null
  /** Select every box of those kinds on the canvas, or let them go. */
  onKinds?: (kinds: string[] | null) => void
  /** Choose a box by its node id. */
  onChoose: (id: string) => void
  onHover: Point
  /** Fly to a system and keep it as the one being read. */
  onFocus: (id: string) => void
  /** Bring the chosen box into view with what it is wired to. */
  onFrame: (id: string) => void
  /** A full-size route to frame actions when the map is zoomed out. Read-only panes omit it. */
  frameVerbs?: (system: System) => VerbSpec[]
  /**
   * Move what is shown a step on the canvas: the box, or else the system's
   * frame. Left out where the canvas is only looked at (a phone).
   */
  onMove?: (direction: Direction) => void
  /**
   * Size the system's frame a step from its far corner, for a pointer that
   * cannot drag its edges. Only while a system and no box is shown.
   */
  onSize?: (direction: Direction) => void
  /** Whether a Size press that way would change the frame: not past what is in it. */
  canSize?: (direction: Direction) => boolean
}) {
  const HeadGlyph = node ? KIND_GLYPH[node.kind] : system ? Layers : undefined
  const moving = node ? node.item.name : system ? systemTitle(system) : undefined
  return (
    <aside
      aria-label="Inspector"
      className="flex min-h-0 min-w-0 flex-col border-l border-hairline"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-hairline px-4">
        {HeadGlyph && <HeadGlyph aria-hidden className="size-3.5 text-muted-foreground" />}
        <span className="eyebrow">
          {node
            ? nodeKindLabel(node)
            : system
              ? SYSTEM_LABEL[system.kind]
              : board.whole(systems).eyebrow}
        </span>
        {system && !node && frameVerbs && (
          <div className="-mr-2 ml-auto shrink-0 pointer-coarse:self-start pointer-coarse:[&>button]:size-11">
            <VerbMenu
              label={`Frame actions for ${systemTitle(system)}`}
              verbs={frameVerbs(system)}
            />
          </div>
        )}
      </div>

      {/* A phone scrolls the reports and the view together. An expanded
          report cannot push the view out of the pane. At a desk the
          reports stay in place as the reader moves between boxes. */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain lg:contents">
        {notices.length > 0 && <UnreadNotices notices={notices} />}
        <div
          key={node?.id ?? system?.id ?? "server"}
          className="min-h-0 flex-1 animate-rise lg:overflow-y-auto"
        >
          {node && system ? (
            <NodeView
              system={system}
              systems={systems}
              node={node}
              onChoose={onChoose}
              onHover={onHover}
              onFocus={onFocus}
              onFrame={onFrame}
            />
          ) : system ? (
            <SystemView board={board} system={system} onChoose={onChoose} onHover={onHover} />
          ) : (
            <WholeView board={board} systems={systems} kinds={kinds} onKinds={onKinds} />
          )}
        </div>
      </div>

      {/* In the foot, so it stays put while the inspector above it scrolls. */}
      {onMove && moving && (
        <MoveBar name={moving} onMove={onMove} className="border-t border-hairline px-4 py-2" />
      )}
      {onSize && moving && (
        <MoveBar
          name={moving}
          onMove={onSize}
          verb="Size"
          can={canSize}
          className="border-t border-hairline px-4 py-2"
        />
      )}

      {/* The canvas's keys. A key means nothing under a finger, so a touch
          screen is not shown them. */}
      <div
        data-slot="map-keys"
        className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-hairline px-4 py-2.5 text-hint text-muted-foreground pointer-coarse:hidden"
      >
        {/* The arrows slide the canvas until Enter picks a box or a frame,
            then move it, as on a database's diagram. Shift's longer step is
            said here, where a keyboard and a reader without a pointer see
            it; the legend wraps rather than hide it in a title. */}
        <Key cap="F">Fit</Key>
        <Key cap="I">Panel</Key>
        <Key cap="↵">Pick, open</Key>
        <Key cap="Esc">Let go</Key>
        <Key cap={ARROW_CAPS}>Slide, move</Key>
        <Key cap="Shift">Longer step</Key>
      </div>
    </aside>
  )
}

function Key({ cap, children }: { cap: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <Keycaps keys={cap} />
      {children}
    </span>
  )
}

function Identity({
  mark,
  title,
  line,
  actions,
}: {
  mark: React.ReactNode
  title: React.ReactNode
  line: React.ReactNode
  actions?: React.ReactNode
}) {
  return (
    <div className="space-y-4 border-b border-hairline p-4 last:border-b-0">
      <div className="flex min-w-0 items-start gap-3">
        {mark}
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 className="text-title leading-snug font-semibold break-words">{title}</h2>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-hint text-muted-foreground">
            {line}
          </div>
        </div>
      </div>
      {actions && <div className="flex items-center gap-1.5">{actions}</div>}
    </div>
  )
}

/** One group of the inspector: the pane's shared section, as Files' and a remote session's. */
const Section = PaneSection

function Facts({ facts }: { facts: { label: string; value: string }[] }) {
  return (
    <DetailList size="body" className="gap-y-2">
      {facts.map((fact) => (
        <Detail key={fact.label} label={fact.label} className="break-words">
          {fact.value}
        </Detail>
      ))}
    </DetailList>
  )
}

function Row({
  mark,
  title,
  line,
  trailing,
  onPress,
  onEnter,
  onLeave,
}: {
  mark: React.ReactNode
  title: React.ReactNode
  line?: React.ReactNode
  trailing?: React.ReactNode
  onPress: () => void
  onEnter?: () => void
  onLeave?: () => void
}) {
  return (
    <li>
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-3 rounded-lg px-2 py-1.5 text-left focus-ring transition-colors hover:bg-row-hover pointer-coarse:min-h-11"
        onClick={onPress}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onFocus={onEnter}
        onBlur={onLeave}
      >
        {mark}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium">{title}</span>
          {line && (
            <span className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
              {line}
            </span>
          )}
        </span>
        {trailing}
      </button>
    </li>
  )
}

function NodeView({
  system,
  systems,
  node,
  onChoose,
  onHover,
  onFocus,
  onFrame,
}: {
  system: System
  systems: System[]
  node: SystemNode
  onChoose: (id: string) => void
  onHover: Point
  onFocus: (id: string) => void
  onFrame: (id: string) => void
}) {
  const { item } = node
  const byId = new Map(system.nodes.map((n) => [n.id, n]))
  const wired = system.edges
    .filter((e) => e.source === node.id || e.target === node.id)
    .map((e) => ({ edge: e, other: byId.get(e.source === node.id ? e.target : e.source) }))
    .filter((w): w is { edge: (typeof w)["edge"]; other: SystemNode } => w.other !== undefined)
  const logs = system.nodes.find((n) => n.host === node.id && n.kind === "logs")
  const shared = node.shared
    .map((id) => systems.find((s) => s.id === id))
    .filter((s): s is System => s !== undefined)
  const facts = item.facts?.length
    ? item.facts
    : item.detail
      ? [{ label: "About", value: item.detail }]
      : []
  return (
    <>
      <Identity
        mark={<ItemMark item={item} kind={node.kind} className="size-11" />}
        title={item.name}
        line={
          <>
            <Status tone={TONE_DOT[item.tone]} label={item.state} />
            <span aria-hidden>·</span>
            <span>in {systemTitle(system)}</span>
          </>
        }
        actions={
          <>
            <Button size="sm" asChild className="min-w-0 flex-1">
              <Link href={item.href}>
                <span className="truncate">{node.kind === "logs" ? "Read the logs" : "Open"}</span>
                <ArrowUpRight />
              </Link>
            </Button>
            {logs && (
              <IconAction label="Read its logs" variant="outline" size="icon-sm" asChild>
                <Link href={logs.item.href}>
                  <Logs />
                </Link>
              </IconAction>
            )}
            <IconAction
              label="Show it on the map with what it is wired to"
              variant="outline"
              size="icon-sm"
              onClick={() => onFrame(node.id)}
            >
              <Crosshair />
            </IconAction>
            <IconAction
              label="Copy the name"
              variant="outline"
              size="icon-sm"
              onClick={() => void copyText(item.name, "Name copied")}
            >
              <Copy />
            </IconAction>
          </>
        }
      />
      {facts.length > 0 && (
        <Section title="Details">
          <Facts facts={facts} />
        </Section>
      )}
      {wired.length > 0 && (
        <Section title="Wired to" count={wired.length}>
          <ul className="-mx-2 space-y-0.5">
            {wired.map(({ edge, other }) => (
              <Row
                key={edge.id}
                mark={<ItemMark item={other.item} kind={other.kind} />}
                title={other.item.name}
                line={
                  <>
                    <Status tone={TONE_DOT[other.item.tone]} label={other.item.state} />
                    {edge.sessions ? (
                      <span className="numeric shrink-0">· {plural(edge.sessions, "session")}</span>
                    ) : null}
                  </>
                }
                trailing={
                  <Tag
                    tone={
                      edge.tone === "danger"
                        ? "danger"
                        : edge.tone === "warning"
                          ? "warning"
                          : "default"
                    }
                    title={
                      edge.also.length
                        ? `Also: ${edge.also.map((v) => VIA_LABEL[v] ?? v).join(", ")}`
                        : undefined
                    }
                    className="shrink-0"
                  >
                    {wireLabel(edge.via, edge.tone)}
                  </Tag>
                }
                onPress={() => onChoose(other.id)}
                onEnter={() => onHover(other.id)}
                onLeave={() => onHover(null)}
              />
            ))}
          </ul>
        </Section>
      )}
      {shared.length > 0 && (
        <Section title="Also drawn in" count={shared.length}>
          <ul className="-mx-2 space-y-0.5">
            {shared.map((s) => (
              <Row
                key={s.id}
                mark={<ItemMark item={s.anchor} kind={s.anchorKind} />}
                title={systemTitle(s)}
                line={SYSTEM_LABEL[s.kind]}
                onPress={() => onFocus(s.id)}
              />
            ))}
          </ul>
        </Section>
      )}
    </>
  )
}

const ORDER = [
  "dashboard",
  "projects",
  "stacks",
  "domains",
  "streams",
  "tunnels",
  "containers",
  "services",
  "pm2",
  "host",
  "remote",
  "databases",
  "volumes",
  "backups",
  "repositories",
  "certificates",
  "logs",
]

function SystemView({
  board,
  system,
  onChoose,
  onHover,
}: {
  board: MapBoard
  system: System
  onChoose: (id: string) => void
  onHover: Point
}) {
  const holds = board.holds(system)
  const nodes = [...system.nodes].sort(
    (a, b) =>
      ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.item.name.localeCompare(b.item.name),
  )
  const loose = system.kind === "loose"
  return (
    <>
      <Identity
        mark={
          loose ? (
            <span className="flex size-11 items-center justify-center rounded-lg border border-hairline bg-background">
              <Layers className="size-4 text-muted-foreground" />
            </span>
          ) : (
            <ItemMark item={system.anchor} kind={system.anchorKind} className="size-11" />
          )
        }
        title={systemTitle(system)}
        line={
          loose ? (
            <span>What no system above takes</span>
          ) : (
            <>
              <Status tone={TONE_DOT[system.anchor.tone]} label={system.anchor.state} />
              <span aria-hidden>·</span>
              <span>{SYSTEM_LABEL[system.kind]}</span>
            </>
          )
        }
        actions={
          !loose && (
            <Button size="sm" asChild className="min-w-0 flex-1">
              <Link href={system.anchor.href}>
                <span className="truncate">Open {systemTitle(system)}</span>
                <ArrowUpRight />
              </Link>
            </Button>
          )
        }
      />
      {holds.length > 0 && (
        <Section title="Holds">
          <Facts facts={holds} />
        </Section>
      )}
      <Section title="On it" count={nodes.length}>
        <ul className="-mx-2 space-y-0.5">
          {nodes.map((n) => (
            <Row
              key={n.id}
              mark={<ItemMark item={n.item} kind={n.kind} />}
              title={n.item.name}
              line={
                <>
                  <Status tone={TONE_DOT[n.item.tone]} label={n.item.state} />
                  <span aria-hidden>·</span>
                  <span className="truncate">{nodeKindLabel(n)}</span>
                </>
              }
              onPress={() => onChoose(n.id)}
              onEnter={() => onHover(n.id)}
              onLeave={() => onHover(null)}
            />
          ))}
        </ul>
      </Section>
    </>
  )
}

/**
 * What the map could not read, in the inspector rather than over the canvas
 * it could not draw: one line per cause, the cause drawn as itself, the page
 * that fixes it, and the source's own words one press away.
 */
export function UnreadNotices({
  notices,
  className,
}: {
  notices: UnreadNotice[]
  className?: string
}) {
  return (
    <ul
      aria-label="Not read"
      data-slot="map-unread"
      className={cn("shrink-0 space-y-2 border-b border-hairline px-4 py-3", className)}
    >
      {notices.map((notice) => (
        <li key={notice.key} className="min-w-0 space-y-1">
          <MissingLine
            className="pointer-coarse:[&_a]:min-h-11"
            thing={notice.thing}
            // A kind still being read for the first time is on its way, not missing.
            icon={notice.key === "filling" ? Spinner : Warning}
            href={notice.href}
            label={notice.label}
          >
            <span className={cn(notice.key !== "filling" && "text-foreground")}>
              {notice.sentence}
            </span>
          </MissingLine>
          {notice.raw && (
            <details className="min-w-0 text-hint">
              <summary className="cursor-pointer rounded-sm text-muted-foreground focus-ring hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:py-3">
                What the server said
              </summary>
              <pre className="mt-1 overflow-x-auto rounded-sm border border-hairline bg-surface-header/40 p-2 font-mono text-micro break-words whitespace-pre-wrap">
                {notice.raw}
              </pre>
            </details>
          )}
        </li>
      ))}
    </ul>
  )
}

function WholeView({
  board,
  systems,
  kinds,
  onKinds,
}: {
  board: MapBoard
  systems: System[]
  kinds?: readonly string[] | null
  onKinds?: (kinds: string[] | null) => void
}) {
  const whole = board.whole(systems)
  // A board that names what its figures count gets rows that select them;
  // one that does not keeps the figures.
  const selectable = onKinds !== undefined && whole.facts.every((fact) => fact.kinds?.length)
  return (
    <>
      <Identity
        mark={
          <span className="flex size-11 items-center justify-center rounded-lg border border-hairline bg-background">
            <Layers className="size-4 text-muted-foreground" />
          </span>
        }
        title={whole.title}
        line={<span>{whole.line}</span>}
      />
      {whole.facts.length > 0 && (
        <Section title={whole.heading}>
          {selectable ? (
            <ul className="-mx-2 space-y-0.5">
              {whole.facts.map((fact) => {
                const own = fact.kinds ?? []
                const Glyph = KIND_GLYPH[own[0]] ?? Layers
                const pressed = kinds != null && own.every((kind) => kinds.includes(kind))
                return (
                  <li key={fact.label}>
                    <button
                      type="button"
                      aria-pressed={pressed}
                      data-kind={own.join(" ")}
                      title={
                        pressed ? "Let them go" : `Show the ${fact.label.toLowerCase()} on the map`
                      }
                      onClick={() => onKinds?.(pressed ? null : own)}
                      className={cn(
                        "flex w-full min-w-0 items-center gap-3 rounded-lg px-2 py-1.5 text-left text-body focus-ring transition-colors hover:bg-row-hover pointer-coarse:min-h-11",
                        pressed && "bg-accent",
                      )}
                    >
                      <Glyph
                        aria-hidden
                        className={cn(
                          "size-4 shrink-0",
                          pressed ? "text-foreground" : "text-muted-foreground",
                        )}
                      />
                      <span className={cn("min-w-0 flex-1 truncate", pressed && "font-medium")}>
                        {fact.label}
                      </span>
                      <span className="numeric shrink-0 text-muted-foreground">{fact.value}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <Facts facts={whole.facts} />
          )}
        </Section>
      )}
    </>
  )
}

export function SystemMark({ system, className }: { system: System; className?: string }) {
  if (system.kind === "loose") {
    return (
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-background",
          className,
        )}
      >
        <Layers className="size-3.5 text-muted-foreground" />
      </span>
    )
  }
  return <ItemMark item={system.anchor} kind={system.anchorKind} size="sm" className={className} />
}
