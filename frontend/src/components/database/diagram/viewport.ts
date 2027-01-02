import type { Node, Viewport } from "@xyflow/react"
import type { DbGraphEdge } from "./types"

type Frame = { width: number; height: number }
type Box = Pick<Node, "id" | "position" | "width" | "height">

/** The focus and zoom controls occupy the top and foot even at full scale. */
const SIDE = 24
const END = 56
export const FIT_PADDING = {
  top: `${END}px`,
  right: `${SIDE}px`,
  bottom: `${END}px`,
  left: `${SIDE}px`,
} as const

function bounds(nodes: Box[]) {
  const left = Math.min(...nodes.map((n) => n.position.x))
  const top = Math.min(...nodes.map((n) => n.position.y))
  const right = Math.max(...nodes.map((n) => n.position.x + (n.width ?? 0)))
  const bottom = Math.max(...nodes.map((n) => n.position.y + (n.height ?? 0)))
  return { left, top, width: right - left, height: bottom - top }
}

function fit({ width, height }: Frame, box: Frame) {
  return Math.min(1.15, (width - 2 * SIDE) / box.width, (height - 2 * END) / box.height)
}

/** A table taller than the frame starts at its name. */
export function locate(frame: Frame, nodes: Box[], zoom: number): Viewport {
  const box = bounds(nodes)
  return {
    x: (frame.width - box.width * zoom) / 2 - box.left * zoom,
    y:
      Math.max(Math.min(END, frame.height / 4), (frame.height - box.height * zoom) / 2) -
      box.top * zoom,
    zoom,
  }
}

/**
 * A readable whole picture, then its connected part, then one neighbourhood.
 * If none fits, start at one complete header. Centring an oversized pair on
 * the space between the tables cuts both names off the screen.
 */
export function diagramArrival(
  frame: Frame,
  nodes: Box[],
  relations: DbGraphEdge[],
  selected?: string | null,
) {
  if (!nodes.length || !frame.width || !frame.height) return null
  const shown = new Set(nodes.map((n) => n.id))
  const links = relations.filter((e) => e.from !== e.to && shown.has(e.from) && shown.has(e.to))
  const degree = new Map<string, number>()
  for (const { from, to } of links) {
    degree.set(from, (degree.get(from) ?? 0) + 1)
    degree.set(to, (degree.get(to) ?? 0) + 1)
  }
  const hub =
    nodes.find((n) => n.id === selected) ??
    nodes.reduce((best, next) =>
      (degree.get(next.id) ?? 0) > (degree.get(best.id) ?? 0) ? next : best,
    )
  const near = new Set([hub.id])
  for (const e of links) {
    if (e.from === hub.id || e.to === hub.id) {
      near.add(e.from)
      near.add(e.to)
    }
  }
  const tiers = [nodes, nodes.filter((n) => degree.has(n.id)), nodes.filter((n) => near.has(n.id))]
  for (const tier of tiers) {
    if (!tier.length || !tier.includes(hub)) continue
    const zoom = fit(frame, bounds(tier))
    if (zoom >= (frame.width < 480 ? 0.95 : 0.7)) {
      return { entry: hub.id, viewport: locate(frame, tier, zoom) }
    }
  }
  // Even on a short screen the header should be legible. Tall tables pan.
  const zoom = Math.max(0.7, Math.min(1.15, (frame.width - 2 * SIDE) / (hub.width ?? 1)))
  return { entry: hub.id, viewport: locate(frame, [hub], zoom) }
}
