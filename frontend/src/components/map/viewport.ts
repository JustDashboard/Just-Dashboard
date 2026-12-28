import type { Rect } from "@/lib/map-room"

export const ZOOM = { min: 0.06, max: 2 }
export const clampZoom = (z: number) => Math.min(ZOOM.max, Math.max(ZOOM.min, z))

/** The least the system the canvas opens on by itself is drawn at. */
export const ARRIVE = 0.5

/**
 * A link or a remembered system should fit even on a short phone. For a
 * board's own starting point, keep names readable and pan from its head.
 * The pane bar is already outside the canvas. Only the notices sit over it.
 */
export function phoneViewport(
  rect: Rect,
  width: number,
  height: number,
  noticesBottom: number,
  home: boolean,
  centerHome = false,
) {
  const margin = 8
  const fit = Math.min(
    1,
    (width - 2 * margin) / rect.width,
    (height - noticesBottom - 2 * margin) / rect.height,
  )
  const zoom = clampZoom(home ? Math.max(fit, ARRIVE) : fit)
  const above = home && centerHome ? (height - noticesBottom - rect.height * zoom) / 2 : margin
  return {
    x: Math.max(margin, (width - rect.width * zoom) / 2) - rect.x * zoom,
    y: noticesBottom + Math.max(margin, above) - rect.y * zoom,
    zoom,
  }
}

/** The room fitView leaves around all the systems, as a share of the canvas. */
export const FIT_PADDING = 0.06

/** Prefer the whole board while its labels are legible. Otherwise align the
 * first column and head of its home system with the usable canvas. */
export function homeViewport(rects: Rect[], home: Rect, width: number, height: number) {
  const left = Math.min(...rects.map((r) => r.x))
  const top = Math.min(...rects.map((r) => r.y))
  const across = Math.max(...rects.map((r) => r.x + r.width)) - left
  const down = Math.max(...rects.map((r) => r.y + r.height)) - top
  const room = 1 - FIT_PADDING * 2
  if (
    !width ||
    !height ||
    across <= 0 ||
    down <= 0 ||
    Math.min((width * room) / across, (height * room) / down) >= 0.4
  )
    return
  const fit = Math.min(1, (width * room) / home.width, (height * room) / home.height)
  const zoom = clampZoom(Math.max(fit, ARRIVE))
  return {
    x: Math.max(16, (width - home.width * zoom) / 2) - home.x * zoom,
    y: Math.max(16, (height - home.height * zoom) / 2) - home.y * zoom,
    zoom,
  }
}
