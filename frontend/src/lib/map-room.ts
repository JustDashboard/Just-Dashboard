/**
 * Room on a canvas: what keeps two things the reader arranged from being
 * drawn one over the other. The server map's systems were let fall wherever
 * they were put, and a frame that grew round a box dragged out of it grew
 * over the frame beside it, so two diagrams were read through each other
 * (29 Nov 2026). Everything here is pure, so `map-room.test.js` holds it.
 */

import type { Point } from "@/lib/server-map"

export type Rect = { x: number; y: number; width: number; height: number }

/**
 * What two edges may miss by and still touch: a place found by adding a gap
 * to one edge and taking it off again comes back a hair off where it was
 * worked out, and was then taken for over what it was put beside.
 */
const HAIR = 1e-6

/** Whether two rectangles come closer than `gap` to each other. Touching at `gap` is not. */
export function overlaps(a: Rect, b: Rect, gap = 0) {
  return (
    a.x < b.x + b.width + gap - HAIR &&
    b.x < a.x + a.width + gap - HAIR &&
    a.y < b.y + b.height + gap - HAIR &&
    b.y < a.y + a.height + gap - HAIR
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
 * The nearest of the moves `dxs` × `dys` that `clear` takes, or none: nearest
 * first, and the same answer for the same arrangement — a tie goes on the way
 * the atlas reads, to the right before under, and under before over, so a
 * frame pushed is pushed on rather than back.
 */
export function nearestMove(
  dxs: Iterable<number>,
  dys: Iterable<number>,
  clear: (dx: number, dy: number) => boolean,
): Point | null {
  const ys = [...new Set(dys)]
  const tries: { x: number; y: number; d: number }[] = []
  for (const x of new Set(dxs)) for (const y of ys) tries.push({ x, y, d: Math.hypot(x, y) })
  tries.sort((a, b) => a.d - b.d || b.x - a.x || b.y - a.y)
  for (const t of tries) if (clear(t.x, t.y)) return { x: t.x, y: t.y }
  return null
}

/** The moves that put an edge of `rect` `gap` away from an edge of `o`, on each axis. */
export function besideMoves(rect: Rect, o: Rect, gap: number) {
  return {
    dxs: [o.x + o.width + gap - rect.x, o.x - gap - rect.width - rect.x],
    dys: [o.y + o.height + gap - rect.y, o.y - gap - rect.height - rect.y],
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
  const clear = (dx: number, dy: number) =>
    !obstacles.some((o) => overlaps({ ...rect, x: rect.x + dx, y: rect.y + dy }, o, gap))
  if (clear(0, 0)) return { x: rect.x, y: rect.y }
  const dxs = [0]
  const dys = [0]
  for (const o of obstacles) {
    const beside = besideMoves(rect, o, gap)
    dxs.push(...beside.dxs)
    dys.push(...beside.dys)
  }
  const move = nearestMove(dxs, dys, clear)
  if (move) return { x: rect.x + move.x, y: rect.y + move.y }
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
