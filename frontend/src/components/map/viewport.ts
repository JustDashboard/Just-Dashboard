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
) {
  const margin = 8
  const fit = Math.min(
    1,
    (width - 2 * margin) / rect.width,
    (height - noticesBottom - 2 * margin) / rect.height,
  )
  const zoom = clampZoom(home ? Math.max(fit, ARRIVE) : fit)
  return {
    x: Math.max(margin, (width - rect.width * zoom) / 2) - rect.x * zoom,
    y: noticesBottom + margin - rect.y * zoom,
    zoom,
  }
}
