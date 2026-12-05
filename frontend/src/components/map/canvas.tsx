"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ReactFlow, useReactFlow, type Edge, type Node, type Viewport } from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import {
  ArrowUpRight,
  Check,
  Fullscreen,
  FullscreenClose,
  Information,
  Layers,
  ServerMap,
  SidebarRightClose,
  SidebarRightOpen,
  Warning,
} from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { EmptyState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { useBelow } from "@/lib/breakpoints"
import { isArranged, type MapDocument } from "@/lib/server-map"
import {
  FRAME,
  layoutAtlas,
  lookOf,
  neighbours,
  systemTitle,
  type System,
  type SystemNode,
} from "@/lib/server-systems"
import { isTypingTarget, OWNER_SELECTOR } from "@/lib/keys"
import { motionMs } from "@/lib/motion"
import { cn } from "@/lib/utils"
import { CANVAS_MOVE, useCanvasPinch, zoomKey } from "@/components/canvas-move"
import { arrowOf, panned } from "@/components/map/canvas-keys"
import { CanvasZoom, CanvasZoomWord, FLOAT } from "@/components/canvas-zoom"
import { SERVER_BOARD, type MapBoard } from "@/components/map/board"
import { edgeTypes, type WireData } from "@/components/map/edges"
import { MapInspector, UnreadNotices } from "@/components/map/inspector"
import {
  nodeTypes,
  type FaceData,
  type NodeState,
  type Port,
  type StackData,
} from "@/components/map/nodes"
import { SectionActionsContext, type FrameData, type SectionActions } from "@/components/map/frame"
import type { SaveState } from "@/components/map/memory"
import { SystemRail } from "@/components/map/rail"
import { rectOf, useArrangement } from "@/components/map/arrangement"
import { PaneBar } from "@/components/phone-panes"
import { unreadNotices } from "@/components/map/unread"

/** A phone's panes: the systems, the canvas, and the inspector. */
type MapPane = "systems" | "map" | "about"

const ZOOM = { min: 0.06, max: 2 }
/**
 * Below this, a box's name is not read: where every system at once would be
 * drawn smaller, a board with a home opens on that system instead.
 */
const READABLE = 0.4
/** The least the system the canvas opens on by itself is drawn at. */
const ARRIVE = 0.5
/** The height a phone's canvas keeps clear for the line that says what went unread. */
const UNREAD_ROOM = 96
/** The room `fitView` leaves round what it fits, as a share of the canvas. */
const FIT_PADDING = 0.06
/** A system flown to fills the canvas, but a small one is not blown up past its own size. */
const FLY = { padding: 0.04, maxZoom: 1 }

/**
 * One system over another only while it is carried, but then all of it: each
 * system is a layer of its own — its frame, its stacks, its lines, its boxes,
 * four steps — so a frame carried over another hides that one's boxes and
 * lines rather than being read through. `top` is drawn over every other.
 */
const layers = (top: string | null, count: number) => (sid: string, index: number) =>
  10 + (sid === top ? count : index) * 4

/**
 * A system frame's own node takes no pointer: only what it draws does, so
 * beside a folder's tab is open canvas. React Flow sets a node's pointer
 * events inline, over any stylesheet's. The node is the `group` its head's
 * quiet buttons brighten with (`DimActions`), so the keyboard on the frame
 * itself, not only inside it, brightens them.
 */
const FRAME_NODE = { style: { pointerEvents: "none" }, className: "group" } as const

const clampZoom = (z: number) => Math.min(ZOOM.max, Math.max(ZOOM.min, z))

/**
 * A box's data, one object per box per state, so a click re-renders only the
 * boxes it lit or dimmed: React Flow redraws a node whose data changed. Keyed
 * by the laid-out node, so a new reading lets the old ones go.
 */
const faceCache = new WeakMap<SystemNode, Map<string, FaceData>>()
function faceData(node: SystemNode, state: NodeState, ports: Port[], sides: FaceData["sides"]) {
  const key = `${state ?? ""}|${sides.in ? 1 : 0}${sides.out ? 1 : 0}|${ports.map((p) => `${p.id}@${Math.round(p.left)}`).join(",")}`
  let per = faceCache.get(node)
  if (!per) {
    per = new Map()
    faceCache.set(node, per)
  }
  let data = per.get(key)
  if (!data) {
    data = { node, state, ports, sides }
    per.set(key, data)
  }
  return data
}

/** A reading the canvas could not draw from, said over it rather than drawn as empty. */
export type Unread = { key: string; label: string; reason?: string }

/**
 * The map's canvas: every system's diagram in its own frame, side by side,
 * with the rail of systems down its left and the inspector down its right, and
 * nothing over it but the few controls that float on it. On a phone it is the
 * canvas alone, unless the page asks for `panes`: then the rail and the
 * inspector are panes of their own over it, and a bar at the foot picks which
 * of the three is shown (`components/phone-panes.tsx`).
 *
 * The server map draws every system the server runs on it; the databases map
 * draws one diagram for each database on the same canvas, so both move,
 * arrange and are read the same way. What differs is the board (`board.ts`)
 * and what is kept of the arrangement (`memory.ts`).
 *
 * Choosing a box lights what it is wired to inside its system, draws those
 * lines in the brand's blue with how each is known written on them, and steps
 * the rest of the system back. A box can be dragged where the reader wants
 * it; the place is kept against the account, inside its system, so a
 * reading that adds a container lays that one out and moves nothing else.
 */
export function MapCanvas({
  systems,
  unread,
  board = SERVER_BOARD,
  empty = <EmptyMap />,
  doc,
  update,
  full,
  onFullscreen,
  initialSystem,
  panes,
  saved = null,
}: {
  /** Every system, laid out on its own (`detectSystems`, `detectDatabaseSystems`). */
  systems: System[]
  /**
   * What could not be read: each said over the canvas, or, on a board that
   * asks for it (`board.unread`), one line per cause in the inspector.
   */
  unread: Unread[]
  board?: MapBoard
  /** What the canvas says with no system to draw. */
  empty?: ReactNode
  doc: MapDocument
  update: (next: Partial<MapDocument> | ((doc: MapDocument) => MapDocument)) => void
  full: boolean
  onFullscreen: () => void
  /** A system asked for by the address (`?system=`), flown to on arrival. */
  initialSystem?: string
  /**
   * On a phone, the rail and the inspector as panes with a bar at the foot to
   * reach them. Without it a phone has the canvas alone. Both maps ask for it.
   */
  panes?: boolean
  /** Whether the reader's last change is kept (`useMapMemory`), said at the canvas's foot. */
  saved?: SaveState
}) {
  const flow = useReactFlow()
  const router = useRouter()
  const canvasRef = useRef<HTMLDivElement>(null)
  // Where the map is nothing but the map: below the width the rail and the
  // inspector fit beside a canvas, there is no chrome at all. A tap on a box or
  // a system's head offers one way on, to its page.
  const bare = useBelow("lg")

  const placed = useMemo(() => layoutAtlas(systems), [systems])
  const bySystem = useMemo(() => new Map(placed.map((p) => [p.system.id, p])), [placed])
  const {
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
    canSize,
    carry,
    resize,
    sectionActions,
    onNodesChange,
    onNodeDragStart,
    onNodeDragStop,
    tidy,
    moveBy,
    sizeBy,
  } = useArrangement({ placed, doc, update, canvasRef, fixed: bare })

  const [chosen, setChosen] = useState<string | null>(null)
  const [focus, setFocus] = useState<string | null>(initialSystem ?? doc.focus ?? null)
  // The kinds picked from the inspector's account of the whole canvas: every
  // box of them is lit, on every system, and the rest step back.
  const [kinds, setKinds] = useState<readonly string[] | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  // The system whose head was tapped on a phone, for the way on to its page.
  const [tapped, setTapped] = useState<string | null>(null)
  const [inspectorOpen, setInspectorOpen] = useState(true)
  const inspecting = inspectorOpen && !bare
  // Which of a phone's three panes is shown. The canvas stays drawn under the
  // other two, so it is where it was left when the reader comes back to it.
  const [pane, setPane] = useState<MapPane>("map")
  const stops = bare && Boolean(panes)

  // Held as a memo, so the boxes' memo below can trust it is not changed under it.
  const chosenSeat = useMemo(() => (chosen ? seats.get(chosen) : undefined), [chosen, seats])
  const chosenNode = chosenSeat?.system.nodes.find((n) => n.id === chosen)
  const focusSystem = focus ? bySystem.get(focus)?.system : undefined
  const lit = useMemo(
    () => (chosenSeat && chosen ? neighbours(chosenSeat.system, chosen) : null),
    [chosenSeat, chosen],
  )
  const frameRect = useCallback(
    (id: string) => {
      const a = arranged.get(id)
      return a ? rectOf(a) : null
    },
    [arranged],
  )

  const flyTo = useCallback(
    (id: string, duration = 450) => {
      void flow.fitView({ ...FLY, nodes: [{ id: `frame:${id}` }], duration: motionMs(duration) })
    },
    [flow],
  )
  const showAll = useCallback(() => {
    setFocus(null)
    setChosen(null)
    setKinds(null)
    update({ focus: undefined })
    void flow.fitView({ padding: 0.06, duration: motionMs(450) })
  }, [flow, update])
  const focusOn = useCallback(
    (id: string, fly = true) => {
      setFocus(id)
      setChosen(null)
      setKinds(null)
      update({ focus: id })
      if (fly) flyTo(id)
    },
    [flyTo, update],
  )

  const frameNode = useCallback(
    (id: string) => {
      const seat = seats.get(id)
      if (!seat) return
      const ids = [...neighbours(seat.system, id)]
      void flow.fitView({
        nodes: ids.map((n) => ({ id: n })),
        padding: 0.25,
        duration: motionMs(400),
        maxZoom: 1.1,
      })
    },
    [flow, seats],
  )

  // A whiteboard's keys, wherever the page has the keyboard: Ctrl or ⌘ with
  // + and − zooms, with 0 is the real size; Shift+1 fits everything, Shift+2
  // what is chosen.
  const chosenRef = useRef<{ chosen: string | null; focus: string | null }>({
    chosen: null,
    focus: null,
  })
  useEffect(() => {
    chosenRef.current = { chosen, focus }
  }, [chosen, focus])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (isTypingTarget(target) || target?.closest?.(OWNER_SELECTOR)) return
      const zoom = zoomKey(e)
      if (zoom) {
        e.preventDefault()
        if (zoom === "in") void flow.zoomIn({ duration: motionMs(150) })
        else if (zoom === "out") void flow.zoomOut({ duration: motionMs(150) })
        else void flow.zoomTo(1, { duration: motionMs(150) })
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.code === "Digit1") {
        e.preventDefault()
        void flow.fitView({ padding: 0.06, duration: motionMs(300) })
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.code === "Digit2") {
        e.preventDefault()
        const { chosen: id, focus: system } = chosenRef.current
        if (id) frameNode(id)
        else if (system) flyTo(system)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [flow, flyTo, frameNode])

  useCanvasPinch(canvasRef, ZOOM)

  // A board that says what went unread in its inspector: one line per cause.
  const notices = useMemo(
    () => (board.unread === "inspector" ? unreadNotices(unread) : null),
    [board, unread],
  )

  // The first view: the system the address or the last visit named, else
  // where the reader left the canvas, else every system at once. A phone opens
  // on a system whatever the desk left behind: every system at once is too
  // small there to read or to tap.
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current || placed.length === 0) return
    restored.current = true
    window.setTimeout(() => {
      const wanted = initialSystem ?? doc.focus
      const asked = wanted !== undefined && bySystem.has(wanted)
      const home = board.home?.(placed.map((p) => p.system))
      const width = canvasRef.current?.clientWidth
      const rect = bare
        ? frameRect(asked ? wanted : home && bySystem.has(home) ? home : placed[0].system.id)
        : null
      if (rect && width) {
        // Its width across the phone and its head at the top: a wide diagram
        // centred on a tall screen leaves half of it empty above. One nobody
        // asked for is read before it is seen whole, as on the desk: a
        // system five boxes wide across a phone is a fifth of its size.
        const fit = Math.min(1, (width - 16) / rect.width)
        const zoom = clampZoom(!asked && home ? Math.max(fit, ARRIVE) : fit)
        void flow.setViewport({
          x:
            rect.width * zoom <= width - 16
              ? (width - rect.width * zoom) / 2 - rect.x * zoom
              : 8 - rect.x * zoom,
          // Under the line that says what went unread, where there is one.
          y: (notices?.length ? UNREAD_ROOM : 8) - rect.y * zoom,
          zoom,
        })
      } else if (wanted && bySystem.has(wanted)) flyTo(wanted, 0)
      else if (doc.viewport) void flow.setViewport(doc.viewport)
      else {
        // Nothing asked for and nothing left behind. Every system at once is
        // the answer while their names can be read; past that it is a
        // scatter of boxes, and the board's own system is where to start.
        // Looked at, not chosen: it is not written down as the reader's.
        const height = canvasRef.current?.clientHeight
        const rects = placed.map((p) => frameRect(p.system.id)).filter((r) => r !== null)
        const left = Math.min(...rects.map((r) => r.x))
        const top = Math.min(...rects.map((r) => r.y))
        const all = {
          width: Math.max(...rects.map((r) => r.x + r.width)) - left,
          height: Math.max(...rects.map((r) => r.y + r.height)) - top,
        }
        const room = 1 - FIT_PADDING * 2
        const zoom =
          width && height && all.width > 0 && all.height > 0
            ? Math.min((width * room) / all.width, (height * room) / all.height)
            : 1
        const rect = home && zoom < READABLE ? frameRect(home) : null
        if (home && rect && width && height) {
          // Read first: a wide system is not shrunk to fit the canvas past
          // where its names are read. It starts at its head and its first
          // column, and Fit (F) shows the whole of it.
          const fit = Math.min(1, (width * room) / rect.width, (height * room) / rect.height)
          const at = clampZoom(Math.max(fit, ARRIVE))
          const margin = 16
          setFocus(home)
          void flow.setViewport({
            x:
              rect.width * at <= width - margin * 2
                ? (width - rect.width * at) / 2 - rect.x * at
                : margin - rect.x * at,
            y:
              rect.height * at <= height - margin * 2
                ? (height - rect.height * at) / 2 - rect.y * at
                : margin - rect.y * at,
            zoom: at,
          })
        } else void flow.fitView({ padding: FIT_PADDING })
      }
    }, 0)
  }, [
    placed,
    bare,
    board,
    notices,
    frameRect,
    initialSystem,
    doc.focus,
    doc.viewport,
    bySystem,
    flyTo,
    flow,
  ])

  // The one in hand, or else the one being read, is the top layer (`layers`).
  const top = carrying?.sid ?? sizing?.sid ?? held?.active ?? focus
  const layer = useMemo(() => layers(top, placed.length), [top, placed.length])

  const nodes = useMemo(() => {
    const out: Node[] = []
    placed.forEach((p, index) => {
      const sid = p.system.id
      const s = settled.get(sid)!
      const a = arranged.get(sid)!
      const rect = rectOf(a)
      const z = layer(sid, index)
      const origin = { x: a.corner.x + FRAME.pad, y: a.corner.y + FRAME.head + FRAME.pad }
      const look = looks[sid]
      const { tint, folded } = lookOf(p.system.kind, look)
      out.push({
        id: `frame:${sid}`,
        type: "systemFrame",
        ...FRAME_NODE,
        position: { x: rect.x, y: rect.y },
        width: rect.width,
        height: rect.height,
        measured: { width: rect.width, height: rect.height },
        draggable: false,
        selectable: false,
        zIndex: z,
        data: {
          kind: p.system.kind,
          title: systemTitle(p.system),
          anchor: p.system.anchor,
          anchorKind: p.system.anchorKind,
          census: board.census(p.system),
          chosen: focus === sid,
          fixed: bare,
          look,
          carried: Boolean(doc.frames[sid]),
        } satisfies FrameData,
      })
      // Folded, a system is its head: nothing in it is drawn.
      if (folded) return
      for (const f of s.frames) {
        out.push({
          id: f.id,
          type: "stackFrame",
          position: { x: origin.x + f.x, y: origin.y + f.y },
          width: f.width,
          height: f.height,
          measured: { width: f.width, height: f.height },
          draggable: false,
          selectable: false,
          zIndex: z + 1,
          data: {
            frame: f,
            tint,
            // Stepped back with the rest unless it, or one of its containers, is lit.
            dimmed: lit
              ? chosenSeat?.system.id === sid &&
                !lit.has(f.id) &&
                !s.nodes.some((n) => n.frame === f.itemId && lit.has(n.id))
              : kinds !== null &&
                !kinds.includes("stacks") &&
                !s.nodes.some((n) => n.frame === f.itemId && kinds.includes(n.kind)),
          } satisfies StackData,
        })
      }
      const sides = new Map<string, { in: boolean; out: boolean }>()
      for (const e of p.system.edges) {
        if (e.shape !== "flow") continue
        sides.set(e.source, { in: sides.get(e.source)?.in ?? false, out: true })
        sides.set(e.target, { in: true, out: sides.get(e.target)?.out ?? false })
      }
      const at = new Map(s.nodes.map((n) => [n.id, n]))
      for (const n of s.nodes) {
        const ports: Port[] = s.nodes
          .filter((sat) => sat.host === n.id)
          .map((sat) => ({
            id: sat.id,
            label: sat.port ?? "",
            left: Math.min(n.width - 14, Math.max(14, sat.x + sat.width / 2 - n.x)),
          }))
        let state: NodeState
        if (chosen === n.id) state = "chosen"
        else if (hovered === n.id) state = "hit"
        else if (lit && chosenSeat?.system.id === sid) state = lit.has(n.id) ? "lit" : "dim"
        else if (!lit && kinds) state = kinds.includes(n.kind) ? "lit" : "dim"
        out.push({
          id: n.id,
          type: n.face,
          position: { x: origin.x + n.x, y: origin.y + n.y },
          width: n.width,
          height: n.height,
          measured: { width: n.width, height: n.height },
          zIndex: z + 3,
          data: faceData(at.get(n.id)!, state, ports, sides.get(n.id) ?? { in: false, out: false }),
        })
      }
    })
    return out
  }, [
    placed,
    settled,
    arranged,
    layer,
    looks,
    doc.frames,
    board,
    bare,
    focus,
    lit,
    kinds,
    chosenSeat,
    chosen,
    hovered,
  ])

  const edges = useMemo(() => {
    const out: Edge[] = []
    placed.forEach((p, index) => {
      const sid = p.system.id
      if (lookOf(p.system.kind, looks[sid]).folded) return
      const z = layer(sid, index)
      const inSystem = chosenSeat?.system.id === sid
      const byId = new Map(p.system.nodes.map((n) => [n.id, n]))
      for (const e of p.system.edges) {
        const on = inSystem && chosen !== null && (e.source === chosen || e.target === chosen)
        const s = byId.get(e.source)
        const t = byId.get(e.target)
        out.push({
          id: e.id,
          source: e.source,
          target: e.target,
          type: "wire",
          sourceHandle: e.shape === "sub" ? `sub:${e.target}` : e.shape === "down" ? "down" : "out",
          targetHandle: e.shape === "flow" ? "in" : "up",
          zIndex: z + 2,
          selectable: false,
          data: {
            via: e.via,
            also: e.also,
            shape: e.shape,
            lit: on,
            dimmed: lit !== null ? inSystem && !on : kinds !== null,
            // A stack's frame stands in for its containers; it carries while they run.
            carries: (s?.item.tone ?? "ok") === "ok" && (t?.item.tone ?? "ok") === "ok",
            live: (e.sessions ?? 0) > 0,
            maybe: [e.via, ...e.also].every((via) => via === "stack" || via === "network"),
            tone: e.tone,
          } satisfies WireData,
        })
      }
    })
    return out
  }, [placed, looks, layer, chosenSeat, chosen, lit, kinds])

  const choose = useCallback(
    (id: string) => {
      const seat = seats.get(id)
      if (!seat) return
      // A box chosen from the inspector in a folded system: the system is
      // unfolded, since the box is what was asked for.
      if (isFolded(seat.system.id)) unfold(seat.system.id)
      setChosen(id)
      setTapped(null)
      setKinds(null)
      setFocus(seat.system.id)
    },
    [seats, isFolded, unfold],
  )
  const frameActions = useFrameActions(sectionActions, chosenSeat?.system.id, setChosen)

  // Every box of some kinds, wherever it is drawn: lit, and brought into
  // view together. A stack is its frame, which holds no box of its own kind.
  const selectKinds = useCallback(
    (next: string[] | null) => {
      setKinds(next)
      if (!next) return
      setChosen(null)
      setFocus(null)
      const ids: string[] = []
      for (const p of placed) {
        // A folded system draws nothing to light.
        if (isFolded(p.system.id)) continue
        for (const n of p.system.nodes) if (next.includes(n.kind)) ids.push(n.id)
        if (next.includes("stacks")) for (const f of p.system.frames) ids.push(f.id)
      }
      if (ids.length === 0) return
      void flow.fitView({
        nodes: ids.map((id) => ({ id })),
        padding: 0.12,
        duration: motionMs(400),
        maxZoom: 1,
      })
    },
    [placed, flow, isFolded],
  )

  /**
   * The system's frame Enter picked, which the arrows then move; a box is
   * picked into `chosen`, as a click picks it. The diagram's rule, so one
   * pattern is drawn one way (17 Nov): walking onto a box or a frame picks
   * nothing, and until Enter does the arrows slide the canvas. The keyboard
   * leaving the frame, a press of the pointer or Escape lets it go.
   */
  const framePickedRef = useRef<string | null>(null)
  const noteKeyed = (e: React.FocusEvent) => {
    const on = (e.target as HTMLElement).closest<HTMLElement>(".react-flow__node")
    if (on?.dataset.id !== framePickedRef.current) framePickedRef.current = null
  }

  /**
   * The arrows, while the keyboard is on the canvas (T10): what is picked
   * moves by a step, kept as a drag keeps it — the chosen box, or the frame
   * Enter picked — and with nothing picked the picture slides, as on the
   * diagram. A phone only looks, so there it always slides.
   */
  const arrowKey = (e: React.KeyboardEvent) => {
    const direction = arrowOf(e)
    const canvas = canvasRef.current
    const target = e.target as HTMLElement
    if (!direction || !canvas || !canvas.contains(target)) return false
    // The canvas itself or the picture on it: not the controls floating over it.
    if (target !== canvas && !target.closest(".react-flow")) return false
    e.preventDefault()
    const shift = e.shiftKey
    const subject = [framePickedRef.current, chosen].find(
      (id) => id && (seats.has(id) || (id.startsWith("frame:") && bySystem.has(id.slice(6)))),
    )
    if (!bare && subject) {
      moveBy(subject, direction, shift)
    } else {
      const all = flow.getNodes()
      const next = panned(
        flow.getViewport(),
        direction,
        shift,
        all.length > 0
          ? {
              bounds: flow.getNodesBounds(all),
              size: { width: canvas.clientWidth, height: canvas.clientHeight },
            }
          : undefined,
      )
      void flow.setViewport(next)
      // Where the reader left the canvas, as a slide by the pointer is kept.
      if (!bare && restored.current) update({ viewport: next })
    }
    return true
  }

  const onKey = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement
    // Answered inside (ArrowDown opened a menu); Escape still lets go.
    if (e.defaultPrevented && e.key !== "Escape") return
    // A key pressed in a menu a frame's head opened reaches here through the
    // portal, and is the menu's: Enter there chose an item, not the box.
    if (!e.currentTarget.contains(target)) return
    if (isTypingTarget(target) || target.closest(OWNER_SELECTOR)) return
    if (arrowKey(e)) return
    // A button or a link answers Enter and Space itself; letters still reach the canvas.
    if ((e.key === "Enter" || e.key === " ") && target.closest("button, a")) return
    const keyedBox = target.closest<HTMLElement>(".react-flow__node")?.dataset.id
    if (e.key === "f") {
      if (focus) flyTo(focus)
      else void flow.fitView({ padding: 0.06, duration: motionMs(300) })
    } else if (e.key === "i") {
      setInspectorOpen((open) => !open)
    } else if (e.key === "Enter" && keyedBox && keyedBox !== chosen && seats.has(keyedBox)) {
      // A box the keyboard is on is chosen by Enter, as a click chooses it;
      // Enter again opens it.
      choose(keyedBox)
    } else if (e.key === "Enter" && keyedBox?.startsWith("frame:") && !bare) {
      // A system's frame is picked for the arrows to carry.
      framePickedRef.current = keyedBox
    } else if (e.key === "Enter" && chosenNode) {
      router.push(chosenNode.item.href)
    } else if (e.key === "Escape") {
      // A choice is cleared first; with none, the press goes on to the full
      // screen, which leaves (`useFullscreen`).
      if (chosen || kinds || framePickedRef.current) e.preventDefault()
      framePickedRef.current = null
      setChosen(null)
      setKinds(null)
      // React Flow lets go of a box by blurring it, which sent the keyboard
      // to the page: it stays on the canvas, where the arrows still slide.
      if (target.closest(".react-flow__node")) {
        canvasRef.current?.querySelector<HTMLElement>(".react-flow")?.focus({ preventScroll: true })
      }
    }
  }

  // Picked from a phone's rail: shown on the canvas, and not kept as the
  // desk's place. A phone only looks.
  const look = (id: string) => {
    setChosen(null)
    setKinds(null)
    setFocus(id)
    setTapped(id)
    flyTo(id, 0)
    setPane("map")
  }

  const tappedSystem = tapped ? bySystem.get(tapped)?.system : undefined
  // What a phone's one button opens: nothing draws "Everything else" a page of its own.
  const wayOn = chosenNode
    ? { name: chosenNode.item.name, href: chosenNode.item.href }
    : tappedSystem && tappedSystem.kind !== "loose"
      ? { name: systemTitle(tappedSystem), href: tappedSystem.anchor.href }
      : null

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" onKeyDown={onKey}>
      <div
        className={cn(
          "relative grid min-h-0 flex-1",
          bare
            ? "grid-cols-1"
            : inspecting
              ? "grid-cols-[15rem_minmax(0,1fr)_20rem]"
              : "grid-cols-[15rem_minmax(0,1fr)]",
        )}
      >
        {!bare && <SystemRail board={board} systems={systems} focus={focus} onFocus={focusOn} />}
        <div
          ref={canvasRef}
          data-slot="server-map"
          onFocus={noteKeyed}
          onPointerDownCapture={() => {
            framePickedRef.current = null
            // A carry whose release brought no click must not swallow the next.
            carriedRef.current = false
          }}
          onPointerDown={bare ? undefined : (e) => void (resize(e) || carry(e))}
          className="group/map relative min-h-0 min-w-0"
        >
          {systems.length === 0 ? (
            empty
          ) : (
            <SectionActionsContext.Provider value={bare ? null : frameActions}>
              <ReactFlow
                nodes={nodes}
                edges={edges}
                onNodesChange={onNodesChange}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodeClick={(event, n) => {
                  if (!pressedOnIt(event, n)) return
                  if (n.type === "systemFrame") {
                    const sid = n.id.slice("frame:".length)
                    // A phone only looks: where it last was stays the desk's to remember.
                    if (bare) {
                      setChosen(null)
                      setFocus(sid)
                      setTapped(sid)
                    }
                    // Put down after a carry: not a click.
                    else if (carriedRef.current) carriedRef.current = false
                    else focusOn(sid, false)
                  } else if (n.type !== "stackFrame") choose(n.id)
                }}
                onNodeDoubleClick={(event, n) => {
                  const href = pressedOnIt(event, n, true) && hrefOf(n, bySystem)
                  if (href) router.push(href)
                }}
                onNodeDragStart={onNodeDragStart}
                onNodeDragStop={onNodeDragStop}
                onPaneClick={() => {
                  setChosen(null)
                  setTapped(null)
                  setKinds(null)
                }}
                onMoveEnd={(event, viewport: Viewport) => {
                  if (event && restored.current && !bare) update({ viewport })
                }}
                minZoom={ZOOM.min}
                maxZoom={ZOOM.max}
                {...CANVAS_MOVE}
                proOptions={{ hideAttribution: true }}
                nodesConnectable={false}
                nodesDraggable={!bare}
                elementsSelectable
                onlyRenderVisibleElements
                deleteKeyCode={null}
                selectionKeyCode={null}
                multiSelectionKeyCode={null}
                aria-label={board.label}
                // A stop of its own, so the arrows reach it: a click on open
                // ground puts the keyboard here, and Tab does.
                tabIndex={0}
                className="focus-ring-inset"
              />
            </SectionActionsContext.Provider>
          )}
          {systems.length > 0 && !bare && (
            <CanvasZoom
              onFit={() =>
                focus ? flyTo(focus) : void flow.fitView({ padding: 0.06, duration: motionMs(300) })
              }
              extra={<CanvasZoomWord onClick={showAll}>All</CanvasZoomWord>}
              onTidy={isArranged(doc) ? tidy : undefined}
              tidyLabel="Tidy up: put every system and every box back where the map puts it"
            />
          )}
          {!bare && <SaveWord state={saved} />}
          {!bare && (
            <div className={cn(FLOAT, "top-3 right-3")}>
              <IconAction
                label={inspecting ? "Hide the inspector (I)" : "Show the inspector (I)"}
                aria-pressed={inspecting}
                className="size-7"
                onClick={() => setInspectorOpen((open) => !open)}
              >
                {inspecting ? <SidebarRightClose /> : <SidebarRightOpen />}
              </IconAction>
              <IconAction
                label={full ? "Leave full screen" : "Full screen"}
                aria-pressed={full}
                className="size-7"
                onClick={onFullscreen}
              >
                {full ? <FullscreenClose /> : <Fullscreen />}
              </IconAction>
            </div>
          )}
          {bare && wayOn && (
            <div className="pointer-events-none absolute inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] flex justify-center px-4">
              <Button asChild className="pointer-events-auto max-w-full min-w-0">
                <Link href={wayOn.href}>
                  <span className="truncate">Open {wayOn.name}</span>
                  <ArrowUpRight />
                </Link>
              </Button>
            </div>
          )}
          {notices && notices.length > 0 && !inspecting && (
            // With no inspector to say it in (it is put away, or this is a
            // phone), the same lines float here: one per cause, never the
            // sources' own words.
            <div className="pointer-events-none absolute top-3 left-3 max-w-[min(26rem,calc(100%-1.5rem))]">
              <UnreadNotices
                notices={notices.map((notice) => ({ ...notice, raw: undefined }))}
                className="pointer-events-auto rounded-md border border-hairline bg-popover px-3 py-2"
              />
            </div>
          )}
          {!notices && unread.length > 0 && (
            <div className="pointer-events-none absolute top-3 left-3 max-w-[min(28rem,80%)] space-y-1">
              {unread.map((k) => (
                <p
                  key={k.key}
                  className="pointer-events-auto flex items-start gap-2 rounded-md border border-hairline bg-popover px-2.5 py-1.5 text-hint text-muted-foreground shadow-sm"
                >
                  <Warning className="mt-0.5 size-3.5 shrink-0 text-warning" />
                  <span>
                    <span className="text-foreground">{k.label}</span> not read
                    {k.reason ? `: ${k.reason}` : ""}
                  </span>
                </p>
              ))}
            </div>
          )}
        </div>

        {inspecting && (
          <MapInspector
            board={board}
            systems={systems}
            system={chosenSeat?.system ?? focusSystem}
            node={chosenNode}
            notices={notices ?? undefined}
            kinds={kinds}
            // What it shows is what its Move buttons carry: the chosen box,
            // or else the system it is reading, by its frame.
            onMove={(direction) => {
              const subject = chosenNode ? chosenNode.id : focusSystem && `frame:${focusSystem.id}`
              if (subject) moveBy(subject, direction, true)
            }}
            // A system with no box chosen is sized from here too; folded, it
            // is its head and has no size of its own.
            onSize={
              !chosenNode && focusSystem && !isFolded(focusSystem.id)
                ? (direction) => sizeBy(focusSystem.id, direction, true)
                : undefined
            }
            canSize={focusSystem && ((direction) => canSize(focusSystem.id, direction))}
            onKinds={selectKinds}
            onChoose={(id) => {
              choose(id)
              frameNode(id)
            }}
            onHover={setHovered}
            onFocus={focusOn}
            onFrame={frameNode}
          />
        )}
        {stops && pane === "systems" && (
          <div
            data-slot="map-pane"
            data-pane="systems"
            className="absolute inset-0 z-raised flex flex-col bg-background [&>nav]:flex-1 [&>nav]:border-r-0"
          >
            <SystemRail board={board} systems={systems} focus={focus} onFocus={look} />
          </div>
        )}
        {stops && pane === "about" && (
          <div
            data-slot="map-pane"
            data-pane="about"
            className="absolute inset-0 z-raised flex flex-col bg-background [&>aside]:flex-1 [&>aside]:border-l-0"
          >
            <MapInspector
              board={board}
              systems={systems}
              system={chosenSeat?.system ?? focusSystem}
              node={chosenNode}
              notices={notices ?? undefined}
              kinds={kinds}
              // What is picked here is shown on the canvas, so the canvas is
              // what the reader is taken to.
              onKinds={(next) => {
                selectKinds(next)
                if (next) setPane("map")
              }}
              onChoose={(id) => {
                choose(id)
                frameNode(id)
              }}
              onHover={setHovered}
              onFocus={look}
              onFrame={(id) => {
                frameNode(id)
                setPane("map")
              }}
            />
          </div>
        )}
      </div>
      {stops && (
        <PaneBar
          label="Map panes"
          stops={[
            { key: "systems", label: board.rail.label, icon: <Layers /> },
            { key: "map", label: "Map", icon: <ServerMap /> },
            { key: "about", label: "Inspector", icon: <Information /> },
          ]}
          active={pane}
          onPick={setPane}
        />
      )}
    </div>
  )
}

/**
 * Whether what the reader just moved, sized or coloured is kept: "Saving"
 * while it is on its way, "Saved" for a moment once it has landed, "Not
 * saved" when it did not. The arrangement was always kept against the
 * account, and nothing said so, so a reader could not tell (29 Nov 2026).
 * Bottom right, clear of the zoom bar, and gone when there is nothing to say.
 *
 * Only where it landed is said aloud, once each time, in a polite region that
 * is in the page from the first render: "Saving" on every pause of a drag was
 * noise. The drawn word is hidden from a screen reader while the region says
 * the same, so it is not read twice.
 */
function SaveWord({ state }: { state: SaveState }) {
  const landed = state === "saved" ? "Saved" : state === "failed" ? "Not saved" : ""
  return (
    <div className="pointer-events-none absolute right-3 bottom-3">
      {state && (
        <span
          data-slot="map-saved"
          data-state={state}
          aria-hidden={landed ? true : undefined}
          className={cn(
            FLOAT,
            "static gap-1.5 px-2 py-1 text-hint",
            state === "failed" ? "text-warning" : "text-muted-foreground",
          )}
        >
          {state === "saved" ? (
            <Check aria-hidden className="size-3.5" />
          ) : state === "failed" ? (
            <Warning aria-hidden className="size-3.5" />
          ) : null}
          {state === "saving" ? "Saving" : landed}
        </span>
      )}
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {landed}
      </span>
    </div>
  )
}

/**
 * What a frame's head changes, handed to it. A system folded with one of its
 * boxes chosen lets go of the box, which is no longer drawn: the arrows, Enter
 * and the inspector would otherwise act on a box nobody can see. The chosen
 * system is read through a ref, so the actions every frame is handed stay one
 * object while boxes are chosen.
 */
function useFrameActions(
  actions: SectionActions,
  chosenSystem: string | undefined,
  setChosen: (id: string | null) => void,
) {
  const chosenRef = useRef(chosenSystem)
  useEffect(() => {
    chosenRef.current = chosenSystem
  }, [chosenSystem])
  return useMemo<SectionActions>(
    () => ({
      look: (sid, change) => {
        if (change?.folded && chosenRef.current === sid) setChosen(null)
        actions.look(sid, change)
      },
    }),
    [actions, setChosen],
  )
}

/**
 * Whether a press on a node was on what it draws. A click in a menu a frame's
 * head opened reaches the frame through the portal, and so does one on its own
 * controls (and, pressed twice, on an edge it is sized by): those are theirs,
 * not a pick of the system nor a way to its page.
 */
function pressedOnIt(event: React.MouseEvent, n: Node, twice = false) {
  const on = event.target as HTMLElement
  if (!on.closest(".react-flow__node")) return false
  if (twice) return !on.closest("button, .map-frame-edge")
  return n.type !== "systemFrame" || !on.closest("button")
}

/** Where a node pressed twice goes: a box's page, a system's anchor's; nowhere for "Everything else". */
function hrefOf(n: Node, bySystem: Map<string, { system: System }>) {
  if (n.type === "systemFrame") {
    const s = bySystem.get(n.id.slice("frame:".length))?.system
    return s && s.kind !== "loose" ? s.anchor.href : undefined
  }
  return (n.data as Partial<FaceData>).node?.item.href
}

/** A server with nothing the map draws yet: the way to put the first thing on it. */
function EmptyMap() {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <EmptyState
        icon={ServerMap}
        title="Nothing to draw yet"
        description="A deployment, a Compose stack or a container shows up here as its own diagram, wired to its domains, databases, volumes and backups."
        action={
          <Button size="sm" asChild>
            <Link href="/deploy/new">Deploy a project</Link>
          </Button>
        }
        className="max-w-md"
      />
    </div>
  )
}
