"use client"

import { useId } from "react"
import { StatusDot } from "@/components/status-dot"
import { systemCensus, systemTitle, type System } from "@/lib/server-systems"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { MapBoard } from "@/components/map/board"
import { SystemMark } from "@/components/map/inspector"
import { TONE_DOT } from "@/components/map/marks"
import { rowChosen } from "@/components/row-list"
import { EmptyNote } from "@/components/state"

/**
 * What a system holds, in a few words: "3 containers · 1 database · 2 domains".
 * What nothing claims has no anchor to read from, so it leads with what
 * there is most of: eighteen checkouts before the one domain beside them.
 */
export function censusLine(system: System, most = 3) {
  const c = systemCensus(system)
  const parts: { n: number; words: string }[] = []
  const say = (n: number, one: string) => {
    if (n > 0) parts.push({ n, words: plural(n, one) })
  }
  say(c.containers, "container")
  say(c.databases, "database")
  say(c.domains, "domain")
  say(c.volumes, "volume")
  say(c.backups, "backup")
  say(c.checkouts, "checkout")
  if (parts.length === 0) return plural(system.nodes.length, "thing")
  if (system.kind === "loose") parts.sort((a, b) => b.n - a.n)
  return parts
    .slice(0, most)
    .map((p) => p.words)
    .join(" · ")
}

/**
 * Every system on the canvas, a row each, grouped the board's way — the
 * server map's by what anchors a system, the databases map's by engine: the
 * contents of the canvas in the order a reader looks for them. A row flies the
 * canvas to its system; the one being read is marked.
 *
 * A group's name is a label on its list, not a heading: the rail stands
 * before the page's own headings, so an h3 here opened the outline two levels
 * down on both maps (A11Y-12).
 */
export function SystemRail({
  board,
  systems,
  focus,
  onFocus,
}: {
  board: MapBoard
  systems: System[]
  focus: string | null
  onFocus: (id: string) => void
}) {
  const heads = useId()
  const head = board.rail.head
  return (
    <nav
      aria-label={board.rail.label}
      className="flex min-h-0 min-w-0 flex-col border-r border-hairline"
    >
      {head && (
        // The page's mark and name, level with the inspector's head across
        // the canvas. Words, not a heading: the rail stands before the page's
        // own outline (A11Y-12). A phone names the page over its panes.
        <div
          data-slot="map-rail-head"
          className="flex h-11 shrink-0 items-center gap-2 px-4 max-lg:hidden"
        >
          <head.icon aria-hidden className="size-4 text-muted-foreground" />
          <span className="text-body font-semibold text-foreground">{head.title}</span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 max-sm:px-3">
        {systems.length === 0 && <EmptyNote dense>{board.rail.empty}</EmptyNote>}
        {board.rail.group(systems).map((group, index) => {
          const here = group.systems
          if (here.length === 0) return null
          const head = `${heads}-${index}`
          return (
            <div key={group.label} className="mb-3">
              <div id={head} className="eyebrow px-2 pt-1 pb-1.5">
                {group.label}
              </div>
              <ul aria-labelledby={head} className="space-y-0.5">
                {here.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => onFocus(s.id)}
                      aria-current={focus === s.id ? "true" : undefined}
                      data-system={s.id}
                      className={cn(
                        "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left focus-ring transition-colors hover:bg-row-hover",
                        focus === s.id && rowChosen,
                      )}
                    >
                      <SystemMark system={s} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium text-foreground">
                          {systemTitle(s)}
                        </span>
                        <span className="block truncate text-hint text-muted-foreground">
                          {board.census(s, 2)}
                        </span>
                      </span>
                      {/* The row has no room for the state's word, so the dot
                          carries it: read out, and under the pointer. */}
                      {s.kind !== "loose" && (
                        <StatusDot
                          tone={TONE_DOT[s.anchor.tone]}
                          label={s.anchor.state}
                          title={s.anchor.state}
                        />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    </nav>
  )
}
