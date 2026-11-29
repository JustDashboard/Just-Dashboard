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
 * selection is. The caller says what is moved (`name`).
 *
 * `verb="Size"` is the same bar for a frame's size, from its far corner: an
 * arrow drags that corner, so left is narrower and down is taller.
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
  className,
}: {
  name: string
  onMove: (direction: Direction) => void
  verb?: "Move" | "Size"
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label={`${verb} ${name}`}
      data-slot={verb === "Size" ? "size-bar" : "move-bar"}
      className={cn("flex shrink-0 items-center gap-1", className)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation()
      }}
    >
      <span aria-hidden className="mr-auto text-hint text-muted-foreground">
        {verb}
      </span>
      {MOVES.map(({ direction, word, size, Glyph }) => (
        <IconAction
          key={word}
          label={verb === "Size" ? `Make ${name} ${size}` : `Move ${name} ${word}`}
          variant="outline"
          size="icon-sm"
          onClick={() => onMove(direction)}
        >
          <Glyph />
        </IconAction>
      ))}
    </div>
  )
}
