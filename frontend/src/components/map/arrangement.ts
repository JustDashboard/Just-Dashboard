"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useStoreApi, type Node, type NodeChange } from "@xyflow/react"
import { makeRoom, nearestFree, type Rect } from "@/lib/map-room"
import {
  withLook,
  withoutSizes,
  type MapDocument,
  type Point,
  type SectionLook,
} from "@/lib/server-map"
import {
  FRAME,
  SECTION_MIN,
  clearDrop,
  frameBox,
  settle,
  type Placed,
  type Settled,
  type System,
} from "@/lib/server-systems"
import { notify } from "@/lib/toast"
import { MOVE_STEP, moved, type Direction } from "@/components/map/canvas-keys"
import type { Edge as FrameEdge, SectionActions } from "@/components/map/frame"

/**
 * Where every system's frame and every box stands on the map's canvas, and
 * what the reader's hands change of it: a box dragged, a system carried by
 * its head, a frame sized by an edge, a step of the keys or of the
 * inspector's buttons, a frame's look from its head's menu, Tidy up.
 *
 * Nothing is drawn over anything (29 Nov 2026). A box let go of over another
 * stands at the nearest clear place (`clearDrop`); a frame stands where it
 * was put unless one with more say is there, and then at the nearest clear
 * place (`arrange`, `makeRoom`); a system carried is put down beside what it
 * was dropped on. What moved to make room is written down with the change
 * that moved it (`settleFrames`), so the next visit draws the same picture.
 *
 * Split from `canvas.tsx`, which draws what this arranges.
 */

export type Seat = { system: System; placed: Placed; origin: Point }

export const atlasCorner = (p: Placed): Point => ({ x: p.x, y: p.y })

/** Every system with the boxes the reader moved where they put them. */
function settleAll(placed: Placed[], positions: Record<string, Point>) {
  const out = new Map<string, Settled>()
  for (const p of placed) out.set(p.system.id, settle(p.system, positions))
  return out
}

/** Where a system stands and its frame against that corner. */
type Arranged = { corner: Point; box: Rect }

export const rectOf = ({ corner, box }: Arranged): Rect => ({
  x: corner.x + box.x,
  y: corner.y + box.y,
  width: box.width,
  height: box.height,
})

/**
 * Every system's frame where it stands, none over another: each where it
 * was carried or where the atlas puts it, unless a frame with more say is
 * there, and then at the nearest clear place (`makeRoom`). The system in the
 * reader's hands has the most say — the one a box is dragged in or whose
 * frame is being sized — then the rail's order. A system being carried is
 * left where the pointer has it, over the rest, until it is put down.
 */
function arrange(
  placed: Placed[],
  settled: Map<string, Settled>,
  corners: Record<string, Point>,
  looks: Record<string, SectionLook>,
  first?: string | null,
  carried?: { sid: string; at: Point } | null,
): Map<string, Arranged> {
  const items = placed
    .filter((p) => p.system.id !== carried?.sid)
    .map((p) => {
      const sid = p.system.id
      return {
        id: sid,
        corner: corners[sid] ?? atlasCorner(p),
        box: frameBox(p, settled.get(sid)!, looks[sid]),
      }
    })
  const at = first ? items.findIndex((item) => item.id === first) : -1
  if (at > 0) items.unshift(...items.splice(at, 1))
  const moved = makeRoom(
    items.map((item) => ({ id: item.id, rect: rectOf(item) })),
    FRAME.room,
  )
  const out = new Map<string, Arranged>()
  for (const item of items) {
    const d = moved.get(item.id)
    out.set(item.id, {
      corner: d ? { x: item.corner.x + d.x, y: item.corner.y + d.y } : item.corner,
      box: item.box,
    })
  }
  const p = carried && placed.find((q) => q.system.id === carried.sid)
  if (carried && p) {
    out.set(carried.sid, {
      corner: carried.at,
      box: frameBox(p, settled.get(carried.sid)!, looks[carried.sid]),
    })
  }
  return out
}

const sameRect = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/**
 * Where a point of the screen is on the canvas as the view is now: a pinch or
 * a slide in the middle of a carry or a size moves it, and the frame stays
 * under the pointer rather than drifting from it.
 */
function canvasPoint(store: ReturnType<typeof useStoreApi>, p: Point): Point {
  const { transform, domNode } = store.getState()
  const [tx, ty, zoom] = transform
  const r = domNode?.getBoundingClientRect()
  return { x: (p.x - (r?.left ?? 0) - tx) / zoom, y: (p.y - (r?.top ?? 0) - ty) / zoom }
}

/** `from` moved by whole pixels of the canvas, as far as the pointer went from `p0` to `p`. */
const delta = (from: Point, p0: Point, p: Point): Point => ({
  x: from.x + Math.round(p.x - p0.x),
  y: from.y + Math.round(p.y - p0.y),
})

/**
 * Where Reset puts a system: where the atlas puts it, its look and size
 * forgotten, or beside whatever the reader has put there since, which stays.
 */
function resetCorner(p: Placed, positions: Record<string, Point>, others: Rect[]): Point {
  const box = frameBox(p, settle(p.system, positions))
  const home = atlasCorner(p)
  const free = nearestFree({ ...box, x: home.x + box.x, y: home.y + box.y }, others, FRAME.room)
  return { x: free.x - box.x, y: free.y - box.y }
}

/** Every frame's look with the sizes `before` had given back, and nothing else of it. */
function withSizesOf(sections: Record<string, SectionLook>, before: Record<string, SectionLook>) {
  let out = sections
  for (const [sid, look] of Object.entries(before)) {
    if (look.rect) out = withLook(out, sid, { rect: look.rect })
  }
  return out
}

/** A frame's size taken from one of its edges, never under the least a frame is drawn at. */
function sized(from: Rect, edge: FrameEdge, dx: number, dy: number): Rect {
  let { x, y, width, height } = from
  if (edge.includes("e")) width = from.width + dx
  if (edge.includes("w")) width = from.width - dx
  if (edge.includes("s")) height = from.height + dy
  if (edge.includes("n")) height = from.height - dy
  width = Math.max(SECTION_MIN.width, width)
  height = Math.max(SECTION_MIN.height, height)
  if (edge.includes("w")) x = from.x + from.width - width
  if (edge.includes("n")) y = from.y + from.height - height
  return { x, y, width, height }
}

type Update = (next: Partial<MapDocument> | ((doc: MapDocument) => MapDocument)) => void

export function useArrangement({
  placed,
  doc,
  update,
  canvasRef,
  fixed = false,
}: {
  placed: Placed[]
  doc: MapDocument
  update: Update
  /** The canvas, which says while a system is carried so its cursor is the grab's. */
  canvasRef: RefObject<HTMLDivElement | null>
  /** Only looked at (a phone): nothing it does is written down. */
  fixed?: boolean
}) {
  const store = useStoreApi()
  // What is in the reader's hands, laid over the document while it is, so a
  // box, a frame or a frame's edge moves at the pointer's pace and is saved
  // once, when it is let go: the boxes being dragged, the system being
  // carried by its head, the frame being sized by an edge.
  const [dragging, setDragging] = useState<Record<string, Point> | null>(null)
  const draggingRef = useRef<Record<string, Point> | null>(null)
  const [carrying, setCarrying] = useState<{ sid: string; at: Point } | null>(null)
  const carryingRef = useRef<{ sid: string; at: Point } | null>(null)
  const [sizing, setSizing] = useState<{ sid: string; rect: Rect } | null>(null)
  const sizingRef = useRef<{ sid: string; rect: Rect } | null>(null)
  // Where every system stood when the reader took hold of one, and which:
  // the others make room for it from there, and are put back there as it
  // gives the room back, rather than from wherever they last made room.
  const [held, setHeld] = useState<{
    active: string | null
    corners: Record<string, Point>
  } | null>(null)
  const heldRef = useRef<{ active: string | null; corners: Record<string, Point> } | null>(null)
  // The systems a phone unfolded to show a box chosen in one: a phone writes
  // nothing, so the fold the desk keeps is lifted on it alone.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  // The systems as they are now, for what is let go of after a reading has
  // changed them: a carry or a size started before it ends after it.
  const placedRef = useRef(placed)
  useEffect(() => {
    placedRef.current = placed
  }, [placed])

  const positions = dragging ?? doc.positions
  const settled = useMemo(() => settleAll(placed, positions), [placed, positions])
  const looks = useMemo(() => {
    let out = sizing ? withLook(doc.sections, sizing.sid, { rect: sizing.rect }) : doc.sections
    if (fixed) for (const sid of opened) out = withLook(out, sid, { folded: false })
    return out
  }, [doc.sections, sizing, fixed, opened])
  const arranged = useMemo(
    () => arrange(placed, settled, held?.corners ?? doc.frames, looks, held?.active, carrying),
    [placed, settled, held, doc.frames, looks, carrying],
  )
  const arrangedRef = useRef(arranged)
  useEffect(() => {
    arrangedRef.current = arranged
  }, [arranged])

  const seats = useMemo(() => {
    const out = new Map<string, Seat>()
    for (const p of placed) {
      const at = arranged.get(p.system.id)!.corner
      const origin = { x: at.x + FRAME.pad, y: at.y + FRAME.head + FRAME.pad }
      for (const n of p.system.nodes) out.set(n.id, { system: p.system, placed: p, origin })
    }
    return out
  }, [placed, arranged])

  /** Where every system stands now: what an interaction starts from. */
  const standing = useCallback(() => {
    const out: Record<string, Point> = {}
    for (const [sid, a] of arrangedRef.current) out[sid] = a.corner
    return out
  }, [])
  /** Takes hold of a system: the rest stand where they are now and make room for it. */
  const hold = useCallback(
    (active: string | null) => {
      const next = { active, corners: standing() }
      heldRef.current = next
      setHeld(next)
    },
    [standing],
  )

  /**
   * The document's corners once a change has settled: every system laid out
   * from `corners` with `first` having the most say, and the corner of each
   * that now stands anywhere but where the document had it written down. So
   * what was moved to make room stays moved, and the next visit draws the
   * same picture with nothing over anything.
   */
  const settleFrames = useCallback(
    (d: MapDocument, corners: Record<string, Point>, first?: string | null) => {
      const placed = placedRef.current
      const now = arrange(placed, settleAll(placed, d.positions), corners, d.sections, first)
      const frames = { ...d.frames }
      for (const p of placed) {
        const sid = p.system.id
        const at = now.get(sid)?.corner
        const was = d.frames[sid] ?? atlasCorner(p)
        if (at && (at.x !== was.x || at.y !== was.y)) frames[sid] = at
      }
      return frames
    },
    [],
  )

  // Carrying a system: its head is pressed, and the whole diagram follows the
  // pointer once it has gone a few pixels — less is a click, which the frame
  // still answers. It goes over the rest while it is carried, and is put down
  // at the nearest place clear of them: dropped on another system, it lands
  // beside it rather than over it. Saved once, when it is put down.
  const carriedRef = useRef(false)
  const carry = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const target = e.target as HTMLElement
      if (e.button !== 0 || target.closest("button, input, a")) return false
      const grip = target.closest<HTMLElement>(".map-frame-grip")
      const frameId = grip?.closest<HTMLElement>(".react-flow__node")?.dataset.id
      if (!grip || !frameId) return false
      const sid = frameId.slice("frame:".length)
      const from = arrangedRef.current.get(sid)?.corner
      if (!from) return false
      carriedRef.current = false
      const pointer = e.pointerId
      const start = { x: e.clientX, y: e.clientY }
      const p0 = canvasPoint(store, start)
      grip.setPointerCapture(pointer)
      const move = (ev: PointerEvent) => {
        if (!carriedRef.current && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4)
          return
        if (!carriedRef.current) {
          carriedRef.current = true
          canvasRef.current?.setAttribute("data-carrying", "")
          hold(null)
        }
        const next = {
          sid,
          // Whole pixels of the canvas from where it stood, so one brought
          // back to where it stood is back exactly there.
          at: delta(from, p0, canvasPoint(store, { x: ev.clientX, y: ev.clientY })),
        }
        carryingRef.current = next
        setCarrying(next)
      }
      const end = () => {
        grip.removeEventListener("pointermove", move)
        grip.removeEventListener("pointerup", end)
        grip.removeEventListener("pointercancel", end)
        if (grip.hasPointerCapture(pointer)) grip.releasePointerCapture(pointer)
        canvasRef.current?.removeAttribute("data-carrying")
        const put = carryingRef.current
        const corners = heldRef.current?.corners
        const now = arrangedRef.current
        carryingRef.current = null
        heldRef.current = null
        setCarrying(null)
        setHeld(null)
        if (!put || !corners) return
        const box = now.get(sid)?.box
        if (!box) return
        const others = [...now].filter(([id]) => id !== sid).map(([, a]) => rectOf(a))
        const free = nearestFree(
          { x: put.at.x + box.x, y: put.at.y + box.y, width: box.width, height: box.height },
          others,
          FRAME.room,
        )
        const at = { x: free.x - box.x, y: free.y - box.y }
        // Put down where it was taken from: nothing moved, and nothing is kept.
        if (at.x === from.x && at.y === from.y) return
        update((d) => ({ ...d, frames: settleFrames(d, { ...corners, [sid]: at }, sid) }))
      }
      grip.addEventListener("pointermove", move)
      grip.addEventListener("pointerup", end)
      grip.addEventListener("pointercancel", end)
      return true
    },
    [store, update, hold, settleFrames, canvasRef],
  )

  // Sizing a system's frame by one of its edges or corners: the systems it
  // grows into make room as it grows, and go back as it shrinks. It is never
  // drawn smaller than what is in it (`frameBox`). Saved once, when it is let
  // go, with wherever the others were moved to.
  const resize = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return false
      const handle = (e.target as HTMLElement).closest<HTMLElement>(".map-frame-edge")
      const frameId = handle?.closest<HTMLElement>(".react-flow__node")?.dataset.id
      const edge = handle?.dataset.edge as FrameEdge | undefined
      if (!handle || !frameId || !edge) return false
      const sid = frameId.slice("frame:".length)
      const box = arrangedRef.current.get(sid)?.box
      if (!box) return false
      e.stopPropagation()
      const pointer = e.pointerId
      const start = { x: e.clientX, y: e.clientY }
      const p0 = canvasPoint(store, start)
      handle.setPointerCapture(pointer)
      hold(sid)
      let moved = false
      const move = (ev: PointerEvent) => {
        if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 2) return
        moved = true
        const d = delta({ x: 0, y: 0 }, p0, canvasPoint(store, { x: ev.clientX, y: ev.clientY }))
        const next = { sid, rect: sized(box, edge, d.x, d.y) }
        sizingRef.current = next
        setSizing(next)
      }
      const end = () => {
        handle.removeEventListener("pointermove", move)
        handle.removeEventListener("pointerup", end)
        handle.removeEventListener("pointercancel", end)
        if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer)
        const last = sizingRef.current
        const corners = heldRef.current?.corners
        sizingRef.current = null
        heldRef.current = null
        setSizing(null)
        setHeld(null)
        // Let go after a size, even one that ended where it began: not a click
        // on the frame.
        if (moved) carriedRef.current = true
        if (!moved || !last || !corners) return
        update((d) => {
          // What is saved is the size the last move asked for, grown round
          // what is in it now: worked out from the document rather than read
          // back from the drawing, which may not have caught up with that
          // move, or with a reading that landed during it.
          const p = placedRef.current.find((q) => q.system.id === sid)
          if (!p) return d
          const s = settle(p.system, d.positions)
          const drawn = frameBox(p, s, { ...d.sections[sid], rect: last.rect })
          // A size that ends where it began is no size of the reader's.
          if (sameRect(drawn, frameBox(p, s, d.sections[sid]))) return d
          const next = { ...d, sections: withLook(d.sections, sid, { rect: drawn }) }
          return { ...next, frames: settleFrames(next, corners, sid) }
        })
      }
      handle.addEventListener("pointermove", move)
      handle.addEventListener("pointerup", end)
      handle.addEventListener("pointercancel", end)
      return true
    },
    [store, update, hold, settleFrames],
  )

  /**
   * What the head's menu changes: a frame's colour, outline, fold or size, or
   * (`null`) everything the reader made of it and where it was carried. A
   * frame that grows by it — unfolded, given back its size — has the most
   * say, and what it grows into makes room. Reset is the other way about: the
   * frame goes back to where the atlas puts it, or beside whatever the reader
   * has put there since, which stays.
   */
  const sectionActions = useMemo<SectionActions>(
    () => ({
      look: (sid, change) => {
        const corners = standing()
        const others = [...arrangedRef.current]
          .filter(([id]) => id !== sid)
          .map(([, a]) => rectOf(a))
        update((d) => {
          const frames = { ...d.frames }
          const p = placedRef.current.find((q) => q.system.id === sid)
          if (change === null && p) {
            delete frames[sid]
            corners[sid] = resetCorner(p, d.positions, others)
          }
          const sections = withLook(d.sections, sid, change)
          // A colour, a shape or a fold it already has changes nothing.
          const same = JSON.stringify(sections[sid]) === JSON.stringify(d.sections[sid])
          if (change !== null && same) return d
          const next = { ...d, frames, sections }
          return { ...next, frames: settleFrames(next, corners, sid) }
        })
      },
    }),
    [standing, update, settleFrames],
  )

  /**
   * A folded system opened to show one of its boxes: written down on the
   * desk, as a fold from its head is; on a phone, which writes nothing,
   * opened there alone.
   */
  const unfold = useCallback(
    (sid: string) => {
      if (fixed) setOpened((was) => new Set(was).add(sid))
      else sectionActions.look(sid, { folded: false })
    },
    [fixed, sectionActions],
  )

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      let next: Record<string, Point> | null = null
      for (const c of changes) {
        if (c.type !== "position" || !c.position) continue
        const seat = seats.get(c.id)
        if (!seat) continue
        next ??= { ...(draggingRef.current ?? doc.positions) }
        // As the pointer has it while it is held; let go, it is moved by
        // whole pixels from where it stood (`onNodeDragStop`).
        next[c.id] = { x: c.position.x - seat.origin.x, y: c.position.y - seat.origin.y }
      }
      if (next) {
        draggingRef.current = next
        setDragging(next)
      }
    },
    [seats, doc.positions],
  )
  // Let go over another box, it stands at the nearest clear place instead.
  const onNodeDragStop = useCallback(
    (_: unknown, node: Node) => {
      const moved = draggingRef.current
      const corners = heldRef.current?.corners
      const seat = seats.get(node.id)
      draggingRef.current = null
      heldRef.current = null
      setDragging(null)
      setHeld(null)
      if (!moved) return
      update((d) => {
        const positions = { ...moved }
        if (seat) {
          const was = settle(seat.system, d.positions).nodes.find((n) => n.id === node.id)
          // Moved by whole pixels of the canvas from where it stood: the atlas
          // puts some boxes on a half pixel, and the pointer's way back to one
          // lands a hair off it, which was saved as a move.
          const put = positions[node.id]
          if (was && put) {
            positions[node.id] = {
              x: was.x + Math.round(put.x - was.x),
              y: was.y + Math.round(put.y - was.y),
            }
          }
          const at = clearDrop(settle(seat.system, positions), node.id, positions, {
            from: was && { x: was.x, y: was.y },
          })
          // Back where it stood, nothing moved, and nothing is kept.
          if (at && was && at.x === was.x && at.y === was.y) return d
          if (at) positions[node.id] = at
        }
        const next = { ...d, positions }
        return { ...next, frames: settleFrames(next, corners ?? standing(), seat?.system.id) }
      })
    },
    [seats, update, settleFrames, standing],
  )
  const dragStopRef = useRef(onNodeDragStop)
  useEffect(() => {
    dragStopRef.current = onNodeDragStop
  }, [onNodeDragStop])
  // A box taken hold of: its system has the most say while it is dragged, so a
  // frame it grows past makes the systems beside it move over.
  //
  // React Flow gives a drag up without saying it stopped when a second finger
  // touches or the box goes in a new reading, and what was in hand would stay
  // laid over the map, every later move drawn from it. The pointer's release
  // lets go of it then, a moment after a drag that did stop has let go itself;
  // letting go twice does nothing the second time.
  const onNodeDragStart = useCallback(
    (_: unknown, node: Node) => {
      const seat = seats.get(node.id)
      if (seat) hold(seat.system.id)
      const release = () => {
        window.removeEventListener("pointerup", release)
        window.removeEventListener("pointercancel", release)
        window.setTimeout(() => {
          if (draggingRef.current || heldRef.current) dragStopRef.current(null, node)
        }, 0)
      }
      window.addEventListener("pointerup", release)
      window.addEventListener("pointercancel", release)
    },
    [seats, hold],
  )

  const tidy = useCallback(() => {
    const before = { positions: doc.positions, frames: doc.frames, sections: doc.sections }
    update((d) => ({ ...d, positions: {}, frames: {}, sections: withoutSizes(d.sections) }))
    // Undo gives back what Tidy let go of — the places and the sizes — and
    // keeps a colour, an outline or a fold given since.
    const undo = () =>
      update((d) => {
        const sections = withSizesOf(d.sections, before.sections)
        // Laid out again round what was made since (a fold opened, a size
        // given), so nothing comes back over anything.
        const next = { ...d, positions: before.positions, frames: before.frames, sections }
        return { ...next, frames: settleFrames(next, next.frames) }
      })
    notify.success("Laid out again", {
      description: "Every system and every box is back where the map puts it.",
      action: { label: "Undo", onClick: undo },
    })
  }, [doc.positions, doc.frames, doc.sections, update, settleFrames])

  /** Whether a system is drawn as its head alone. */
  const isFolded = useCallback((sid: string) => Boolean(looks[sid]?.folded), [looks])

  /**
   * One step of a box (by its id) or a system's frame (`frame:<id>`), kept
   * as a drag keeps it. The arrow keys come here, and so do the inspector's
   * Move buttons, the way to place one with a single pointer and no drag
   * (WCAG 2.5.7).
   */
  const moveBy = (subject: string, direction: Direction, shift: boolean) => {
    // Moved a step, what it is moved into makes room, as a drag's would.
    const corners = standing()
    if (subject.startsWith("frame:")) {
      const sid = subject.slice("frame:".length)
      if (!corners[sid]) return
      corners[sid] = moved(corners[sid], direction, shift)
      update((d) => ({ ...d, frames: settleFrames(d, corners, sid) }))
      return
    }
    const seat = seats.get(subject)
    const n = seat && settled.get(seat.system.id)?.nodes.find((node) => node.id === subject)
    if (!seat || !n) return
    update((d) => {
      const from = d.positions[subject] ?? { x: n.x, y: n.y }
      const positions = { ...d.positions, [subject]: moved(from, direction, shift) }
      // Stepped into another, it goes up to it or on past it, as a drag would
      // be let go of; where neither will do, it stays, and nothing is kept.
      const at = clearDrop(settle(seat.system, positions), subject, positions, {
        from,
        toward: direction,
      })
      if (at && at.x === from.x && at.y === from.y) return d
      if (at) positions[subject] = at
      const next = { ...d, positions }
      return { ...next, frames: settleFrames(next, corners, seat.system.id) }
    })
  }

  /** The frame a step of the Size buttons would draw, or none where it would draw the same. */
  const sizedBy = (sid: string, direction: Direction, shift: boolean) => {
    const box = arranged.get(sid)?.box
    const p = placed.find((q) => q.system.id === sid)
    const s = settled.get(sid)
    if (!box || !p || !s || isFolded(sid)) return null
    const step = shift ? MOVE_STEP.large : MOVE_STEP.step
    const rect = sized(box, "se", direction.x * step, direction.y * step)
    // Saved as it is drawn: never smaller than what is in it.
    const drawn = frameBox(p, s, { ...looks[sid], rect })
    return sameRect(drawn, box) ? null : drawn
  }

  /**
   * A system's frame made a step wider or narrower, taller or shorter, from
   * its far corner: the inspector's Size buttons, the way to size one with a
   * single pointer and no drag (WCAG 2.5.7), as Move is for carrying it.
   */
  const sizeBy = (sid: string, direction: Direction, shift: boolean) => {
    const drawn = sizedBy(sid, direction, shift)
    // Already as small as what is in it: nothing to size, and nothing to keep.
    if (!drawn) return
    const corners = standing()
    update((d) => {
      const next = { ...d, sections: withLook(d.sections, sid, { rect: drawn }) }
      return { ...next, frames: settleFrames(next, corners, sid) }
    })
  }

  return {
    arranged,
    settled,
    looks,
    seats,
    held,
    carrying,
    sizing,
    carriedRef,
    isFolded,
    unfold,
    canSize: (sid: string, direction: Direction) => sizedBy(sid, direction, true) !== null,
    carry,
    resize,
    sectionActions,
    onNodesChange,
    onNodeDragStart,
    onNodeDragStop,
    tidy,
    moveBy,
    sizeBy,
  }
}
