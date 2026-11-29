/**
 * Room on a canvas: what keeps two things the reader arranged from being
 * drawn one over the other. The server map's systems were let fall wherever
 * they were put, and a frame that grew round a box dragged out of it grew
 * over the frame beside it, so two diagrams were read through each other
 * (29 Nov 2026). Everything here is pure, so `map-room.test.js` holds it.
 */

import type { Point } from "@/lib/server-map"

export type Rect = { x: number; y: number; width: number; height: number }

/** Whether two rectangles come closer than `gap` to each other. Touching at `gap` is not. */
export function overlaps(a: Rect, b: Rect, gap = 0) {
  return (
    a.x < b.x + b.width + gap &&
    b.x < a.x + a.width + gap &&
    a.y < b.y + b.height + gap &&
    b.y < a.y + a.height + gap
  )
}

/** The smallest rectangle holding both. */
export function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  }
}

/**
 * The place nearest to where `rect` stands at which it keeps `gap` clear of
 * every obstacle: where it is, when that is already clear.
 *
 * The places tried are the ones that put an edge of it `gap` away from an
 * edge of an obstacle, on either axis, nearest first; the first clear one
 * wins. The nearest clear place always has an edge against some obstacle's
 * (or is where it stands), so it is among them. Past every one, under the
 * lowest obstacle is clear.
 */
export function nearestFree(rect: Rect, obstacles: readonly Rect[], gap: number): Point {
  const hits = (x: number, y: number) =>
    obstacles.some((o) => overlaps({ x, y, width: rect.width, height: rect.height }, o, gap))
  if (!hits(rect.x, rect.y)) return { x: rect.x, y: rect.y }
  const xs = new Set([rect.x])
  const ys = new Set([rect.y])
  for (const o of obstacles) {
    xs.add(o.x + o.width + gap)
    xs.add(o.x - gap - rect.width)
    ys.add(o.y + o.height + gap)
    ys.add(o.y - gap - rect.height)
  }
  const tries: { x: number; y: number; d: number }[] = []
  for (const x of xs) {
    for (const y of ys) tries.push({ x, y, d: Math.hypot(x - rect.x, y - rect.y) })
  }
  // Nearest first, and the same answer for the same arrangement: a tie goes
  // on the way the atlas reads, to the right before under, and under before
  // over, so a frame pushed is pushed on rather than back.
  tries.sort((a, b) => a.d - b.d || b.x - a.x || b.y - a.y)
  for (const t of tries) if (!hits(t.x, t.y)) return { x: t.x, y: t.y }
  return { x: rect.x, y: Math.max(...obstacles.map((o) => o.y + o.height)) + gap }
}

/**
 * Every rectangle where it wants to stand, unless one placed before it is
 * there: then at the nearest place clear of all of those. The order is the
 * say each has — the one in the reader's hands first — so the same
 * arrangement settles the same way every time, and one already clear moves
 * nothing.
 *
 * Returns how far each was moved, by id; one that kept its place has none.
 */
export function makeRoom(
  rects: readonly { id: string; rect: Rect }[],
  gap: number,
): Map<string, Point> {
  const placed: Rect[] = []
  const moved = new Map<string, Point>()
  for (const { id, rect } of rects) {
    const at = nearestFree(rect, placed, gap)
    if (at.x !== rect.x || at.y !== rect.y) moved.set(id, { x: at.x - rect.x, y: at.y - rect.y })
    placed.push({ ...rect, x: at.x, y: at.y })
  }
  return moved
}
