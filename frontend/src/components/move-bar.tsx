"use client"

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import type { Direction } from "@/components/map/canvas-keys"
import { cn } from "@/lib/utils"

const MOVES: { direction: Direction; word: string; size: string; Glyph: typeof ArrowLeft }[] = [
  { direction: { x: -1, y: 0 }, word: "left", size: "narrower", Glyph: ArrowLeft },
  { direction: { x: 0, y: -1 }, word: "up", size: "shorter", Glyph: ArrowUp },
  { direction: { x: 0, y: 1 }, word: "down", size: "taller", Glyph: ArrowDown },
  { direction: { x: 1, y: 0 }, word: "right", size: "wider", Glyph: ArrowRight },
]

/**
 * Moving what is chosen on a canvas one press at a time, for a pointer that
 * cannot drag (WCAG 2.5.7): the arrow keys answer a keyboard (2.1.1), and
 * these four answer a single click or tap. Each press is the keys' longer
 * step, kept as a drag is. The maps and a database's Diagram have them in
 * their inspector's foot, and a drawing under its canvas, where the
 * selection is. Over a canvas the bar is one glass capsule. In an inspector's
 * foot it is `docked`, a plain line of the pane: glass is for what floats. The
 * caller says what is moved (`name`) and where the bar stands (`className`).
 *
 * `verb="Size"` is the same bar for a frame's size, from its far corner: an
 * arrow drags that corner, so left is narrower and down is taller. Both are
 * one component (`data-slot="move-bar"`), told apart by `data-verb`.
 *
 * `can` holds a button that would do nothing, a frame already as narrow as
 * what is in it: pressed, it still saved. Held, it is `aria-disabled` rather
 * than disabled, as a held verb in a menu is: a reader pressing it from the
 * keyboard keeps the keyboard on it, and its tip says why.
 *
 * Enter and Space press a Move button and do nothing else. Each canvas hears
 * its keys on something round the bar, and took them for its own: on the
 * map Enter opened the chosen box's page, and in a drawing Excalidraw took
 * Enter for the selected shape's text and Space for a held slide, so the
 * press moved nothing.
 */
export function MoveBar({
  name,
  onMove,
  verb = "Move",
  can,
  docked,
  className,
}: {
  name: string
  onMove: (direction: Direction) => void
  verb?: "Move" | "Size"
  /** Whether a press that way would change anything; every way can, unless it says not. */
  can?: (direction: Direction) => boolean
  /** It stands in a pane, not over a canvas. */
  docked?: boolean
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label={`${verb} ${name}`}
      data-slot="move-bar"
      data-verb={verb.toLowerCase()}
      className={cn("shrink-0", className)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation()
      }}
    >
      <div
        data-glass="solid"
        className={cn("flex items-center gap-1", !docked && "glass-bar rounded-full p-1 pl-4")}
      >
        <span aria-hidden className="mr-auto text-hint text-muted-foreground">
          {verb}
        </span>
        {MOVES.map(({ direction, word, size, Glyph }) => {
          const label = verb === "Size" ? `Make ${name} ${size}` : `Move ${name} ${word}`
          const held = can ? !can(direction) : false
          const why =
            verb === "Size" ? `It cannot get any ${size}` : `It cannot go any further ${word}`
          return (
            <IconAction
              key={word}
              label={label}
              tooltip={held ? why : undefined}
              aria-disabled={held || undefined}
              aria-description={held ? why : undefined}
              variant="outline"
              size="icon-sm"
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={() => {
                if (!held) onMove(direction)
              }}
            >
              <Glyph />
            </IconAction>
          )
        })}
      </div>
    </div>
  )
}
