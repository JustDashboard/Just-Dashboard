"use client"

import { useEffect, useId, useState, useSyncExternalStore } from "react"
import { cn } from "@/lib/utils"
import { watchOccupant } from "@/lib/stack-occupant"

/**
 * The bottom stack: everything that floats at the foot of the window, and
 * where each piece of it sits so that none of them covers another.
 *
 * Two layers. A **bar** spans the foot — a phone's tab bar, the settings save
 * bar — and says how far up from the window's bottom edge it reaches. A
 * **dock** sits in the bottom-right corner above every bar — Remote Desktop's
 * held sessions, the assistant's conversations — and docks stack on each other
 * in `order`, each lifted by the height of the ones below it. Nobody guesses
 * another's height: a dock on the save bar's buttons, or a focused field under
 * the bar, is what a guess in rem ends as.
 *
 * The root publishes three heights. `--bottom-nav` is the shell's own bar, the
 * phone's tabs: it is there on every page, so a page held to the window ends
 * above it (`Page`). `--bottom-occupied` is every bar, and `--bottom-stack` the
 * docks as well: a scrolling page, a focused field and a toast clear all of it.
 */

export type StackLayer = "bar" | "dock"

export type StackOccupant = {
  layer: StackLayer
  /**
   * Its place from the bottom among its layer: lower first. A bar of a
   * higher order floats over the ones under it (the save bar over a phone's
   * tabs), and a dock over the docks under it.
   */
  order: number
  /** A bar: how far up from the window's bottom edge it reaches. A dock: its height. */
  extent: number
}

/** The window's edge to the first thing on it, and the gap between two things. */
export const STACK_EDGE = 16
export const STACK_GAP = 12

/** The shell's own bar, under every other one. */
export const NAV_ORDER = -1

export const firstDock = (occupied: number) => (occupied > 0 ? occupied + STACK_GAP : STACK_EDGE)

/**
 * Where everything in the stack sits: how much of the foot the bars occupy,
 * how far each bar is lifted over the bars of a lower order, and each dock's
 * distance from the bottom edge. Without a bar, the edge is the safe edge
 * (resolved in CSS by dockOffset).
 *
 * Bars share the foot, so one of a higher order is lifted by how far the ones
 * under it reach and they stand one above the other. A bar's extent is
 * measured with its lift in it, so the stack's top is the upper one's.
 *
 * A dock of no height is a place kept for one, and takes no gap.
 */
export function stackOffsets(occupants: ReadonlyMap<string, StackOccupant>) {
  let occupied = 0
  let nav = 0
  const docks: [string, StackOccupant][] = []
  const bars: [string, StackOccupant][] = []
  for (const [id, occupant] of occupants) {
    if (occupant.layer === "bar") {
      occupied = Math.max(occupied, occupant.extent)
      if (occupant.order === NAV_ORDER) nav = Math.max(nav, occupant.extent)
      bars.push([id, occupant])
    } else if (occupant.extent > 0) docks.push([id, occupant])
  }
  const lifts: Record<string, number> = {}
  for (const [id, bar] of bars) {
    lifts[id] = bars.reduce(
      (under, [, other]) => (other.order < bar.order ? Math.max(under, other.extent) : under),
      0,
    )
  }
  // Docks in their order; two of one order keep the order they arrived in.
  docks.sort((a, b) => a[1].order - b[1].order)
  const bottoms: Record<string, number> = {}
  let next = firstDock(occupied)
  for (const [id, dock] of docks) {
    bottoms[id] = next
    next += dock.extent + STACK_GAP
  }
  return {
    nav,
    occupied,
    top: docks.length > 0 ? next - STACK_GAP : occupied,
    docks: bottoms,
    bars: lifts,
    hasFloatingBar: bars.some(([, bar]) => bar.order > 0 && bar.extent > 0),
  }
}

const occupants = new Map<string, StackOccupant>()
const listeners = new Set<() => void>()
let snapshot = stackOffsets(occupants)

// A measured bar already includes the home indicator. With only docks, count
// it once below the whole stack, including the top that toasts stand on.
export function dockOffset(offset: number, occupied: number) {
  return occupied > 0 || offset === 0
    ? `${offset}px`
    : `calc(${offset}px + env(safe-area-inset-bottom, 0px))`
}

function publish() {
  snapshot = stackOffsets(occupants)
  if (typeof document !== "undefined") {
    const root = document.documentElement.style
    root.setProperty("--bottom-nav", `${snapshot.nav}px`)
    root.setProperty("--bottom-occupied", `${snapshot.occupied}px`)
    root.setProperty("--bottom-stack", dockOffset(snapshot.top, snapshot.occupied))
  }
  for (const listener of listeners) listener()
}

function setOccupant(id: string, occupant: StackOccupant | null) {
  const held = occupants.get(id)
  if (occupant === null) {
    if (!held) return
    occupants.delete(id)
  } else {
    if (
      held &&
      held.layer === occupant.layer &&
      held.order === occupant.order &&
      Math.abs(held.extent - occupant.extent) < 0.5
    )
      return
    occupants.set(id, occupant)
  }
  publish()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const read = () => snapshot

/** Where everything in the stack sits now. */
export function useBottomStack() {
  return useSyncExternalStore(subscribe, read, read)
}

/** How far up from its bottom edge an element positioned at the foot reaches. */
function extentOf(element: HTMLElement, layer: StackLayer, nested: boolean) {
  const { height, top } = element.getBoundingClientRect()
  if (!height || layer === "dock") return height
  const style = getComputedStyle(element)
  const sticky = style.position === "sticky"
  // An absolute bar inside a pane has a local bottom offset. The pane can
  // itself end above a phone's tabs or the gutters of an embedding page.
  if (nested && !sticky) return Math.max(0, window.innerHeight - top)
  // A sticky bar under a short column stands where the column ends, with empty
  // room below it. Counted as the bar's, that room lengthens the page and lifts
  // the bar over what it stands under, so its reach is the one it has at rest.
  const bottom = Number.parseFloat(style.bottom)
  return height + (Number.isFinite(bottom) ? bottom : 0) + (sticky ? roomUnder(element) : 0)
}

/** How far above the window's edge the column a sticky bar holds to ends. */
function roomUnder(element: HTMLElement) {
  for (let box = element.parentElement; box; box = box.parentElement) {
    const { overflowY, borderBottomWidth } = getComputedStyle(box)
    if (overflowY !== "auto" && overflowY !== "scroll") continue
    const foot = box.getBoundingClientRect().bottom - Number.parseFloat(borderBottomWidth)
    return Math.max(0, window.innerHeight - foot)
  }
  return 0
}

/**
 * Puts an element in the stack while `active`: measured as it changes size or
 * is lifted, and taken out when it goes. A bar passes the element that is
 * positioned at the foot (the one with `bottom`); a dock passes itself.
 * Returns the stack's id for it, which a dock reads its place under and a bar
 * its lift.
 */
export function useStackOccupant(
  element: HTMLElement | null,
  layer: StackLayer,
  {
    order = 0,
    active = true,
    nested = false,
  }: { order?: number; active?: boolean; nested?: boolean } = {},
) {
  const id = useId()
  useEffect(() => {
    if (!element || !active) return
    const measure = () =>
      setOccupant(id, { layer, order, extent: extentOf(element, layer, nested) })
    measure()
    const stop = watchOccupant(element, layer, measure, nested)
    return () => {
      stop()
      setOccupant(id, null)
    }
  }, [element, layer, order, active, nested, id])
  return id
}

// Where a dock's way back goes when the foot of the screen has no room for the
// dock itself. A portal moves only its return controls, leaving the running
// session mounted. The place changes with the shell (a tablet's strip, a
// phone's capsule), so it says itself rather than being looked up once.
let sessionHost: HTMLElement | null = null
const hostListeners = new Set<() => void>()

function setSessionHost(element: HTMLElement | null) {
  sessionHost = element
  for (const listener of hostListeners) listener()
}

/** The place itself, for the dock that is drawn in it (`dock-panel.tsx`). */
export const readSessionHost = () => sessionHost
export const watchSessionHost = (listener: () => void) => {
  hostListeners.add(listener)
  return () => hostListeners.delete(listener)
}

/**
 * That place: a row of round controls in a bar, or, `floating`, a small glass
 * capsule of its own in the stack's corner, there only while it holds one.
 */
export function SessionActions({ floating = false }: { floating?: boolean }) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const { docks, occupied, nav } = useBottomStack()
  const id = useStackOccupant(element, "dock", { active: floating })
  useEffect(() => {
    if (!element) return
    setSessionHost(element)
    return () => {
      if (sessionHost === element) setSessionHost(null)
    }
  }, [element])
  return (
    <div
      ref={setElement}
      data-slot="session-actions"
      data-glass={nav ? "solid" : undefined}
      className={cn(
        "flex items-center",
        floating &&
          "glass-bar fixed right-[max(min(1.25rem,20px),var(--safe-right))] z-float rounded-full empty:hidden",
      )}
      style={
        floating ? { bottom: dockOffset(docks[id] ?? firstDock(occupied), occupied) } : undefined
      }
    />
  )
}
