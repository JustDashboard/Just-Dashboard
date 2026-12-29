"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { createPortal } from "react-dom"
import { useBelow, useShortTouch } from "@/lib/breakpoints"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Cross } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { useEffect, useId, useState, useSyncExternalStore } from "react"
import { AnimatePresence, MotionConfig, motion } from "motion/react"
import { cn } from "@/lib/utils"
import { watchOccupant } from "@/lib/stack-occupant"

/**
 * The bottom stack: everything that floats at the foot of the window, and
 * where each piece of it sits so that none of them covers another.
 *
 * Two layers. A **bar** spans the foot — the settings save bar, a pane page's
 * bottom bar — and says how far up from the window's bottom edge it reaches.
 * A **dock** sits in the bottom-right corner above every bar — Remote
 * Desktop's held sessions, the assistant's conversations — and docks stack on
 * each other in `order`, each lifted by the height of the ones below it.
 * Before this, the assistant's dock guessed the held sessions' height in rem
 * and nothing knew about the save bar, so on a phone a dock sat on the save
 * bar's buttons and a focused field near the foot of a settings page sat
 * under the bar.
 *
 * What the bars occupy is published on the root as `--bottom-occupied`, and
 * the top of the whole stack, docks included, as `--bottom-stack`: the shell's
 * scroller, and from `xl` a detail page's own (`data-detail-scroll`), keep a
 * focused field above the first (`scroll-padding-bottom`), and toasts can rise
 * above the second.
 */

export type StackLayer = "bar" | "dock"

export type StackOccupant = {
  layer: StackLayer
  /**
   * Its place from the bottom among its layer: lower first. A bar of a
   * higher order floats over the ones under it (the save bar over a pane
   * page's bottom bar), and a dock over the docks under it.
   */
  order: number
  /** A bar: how far up from the window's bottom edge it reaches. A dock: its height. */
  extent: number
}

/** The window's edge to the first thing on it, and the gap between two things. */
export const STACK_EDGE = 16
export const STACK_GAP = 12

const firstDock = (occupied: number) => (occupied > 0 ? occupied + STACK_GAP : STACK_EDGE)

/**
 * Where everything in the stack sits: how much of the foot the bars occupy,
 * how far each bar is lifted over the bars of a lower order, and each dock's
 * distance from the bottom edge. Without a bar, the edge is the safe edge
 * (resolved in CSS by dockOffset).
 *
 * Bars share the foot, so two at once took the taller and the second was
 * drawn over the first: a save bar on a phone page with a bottom bar would
 * have covered its stops. A bar of a higher order is lifted by how far the
 * ones under it reach, so they stand one above the other; a bar's extent is
 * measured with its lift in it, so the stack's top is the upper one's.
 */
export function stackOffsets(occupants: ReadonlyMap<string, StackOccupant>) {
  let occupied = 0
  const docks: [string, StackOccupant][] = []
  const bars: [string, StackOccupant][] = []
  for (const [id, occupant] of occupants) {
    if (occupant.layer === "bar") {
      occupied = Math.max(occupied, occupant.extent)
      bars.push([id, occupant])
    } else docks.push([id, occupant])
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
function dockOffset(offset: number, occupied: number) {
  return occupied > 0 || offset === 0
    ? `${offset}px`
    : `calc(${offset}px + env(safe-area-inset-bottom, 0px))`
}

function publish() {
  snapshot = stackOffsets(occupants)
  if (typeof document !== "undefined") {
    const root = document.documentElement.style
    root.setProperty("--bottom-occupied", `${snapshot.occupied}px`)
    root.setProperty("--bottom-stack", dockOffset(snapshot.top, snapshot.occupied))
    // The shell's scroller and a detail page's read `--bottom-occupied` for
    // their scroll padding (globals.css), so a focused field stops short of
    // the bars.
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
  // An absolute bar inside a pane has a local bottom offset. The pane can
  // itself end above a phone's pane bar or the gutters of an embedding page.
  if (nested) return Math.max(0, window.innerHeight - top)
  const bottom = Number.parseFloat(getComputedStyle(element).bottom)
  return height + (Number.isFinite(bottom) ? bottom : 0)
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

const EASE = [0.16, 1, 0.3, 1] as const

/**
 * A dock: a small floating panel in the bottom-right corner that is the way
 * back to something going on behind the page — a remote session left
 * connected, a conversation with the assistant. It rises in when there is
 * something to go back to and sinks away when there is not, and it sits in
 * the bottom stack: above an open save bar, and above the docks of a lower
 * `order`, by their measured heights.
 *
 * The frame is one, so two docks are one kind of thing: a popover's surface
 * (§2), 22rem wide and the window less its gutters on a phone.
 */
export function Dock({
  open,
  label,
  slot,
  icon,
  order = 0,
  className,
  children,
}: {
  open: boolean
  /** The landmark's name: "Remote sessions". */
  label: string
  slot: string
  icon: React.ReactNode
  /** Its place from the bottom among the docks: lower first. */
  order?: number
  className?: string
  children: React.ReactNode
}) {
  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {open && (
          <DockFrame
            key={slot}
            label={label}
            slot={slot}
            icon={icon}
            order={order}
            className={className}
          >
            {children}
          </DockFrame>
        )}
      </AnimatePresence>
    </MotionConfig>
  )
}

/**
 * The subject and the current status both return to the work in progress.
 * Closing it is a separate action, outside the link and always reachable.
 */
export function DockRow({
  href,
  name,
  label,
  mark,
  status,
  close,
}: {
  href: string
  name: string
  label: string
  mark: React.ReactNode
  status: React.ReactNode
  close?: { label: string; run: () => void }
}) {
  const statusId = useId()
  return (
    <div
      data-slot="dock-row"
      className="flex min-w-0 items-center gap-2 p-1 @max-2xs/dock:compact-toolbar"
    >
      <Link
        data-slot="dock-link"
        href={href}
        aria-label={label}
        aria-describedby={statusId}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 focus-ring transition-colors hover:bg-row-hover active:bg-row-hover pointer-coarse:min-h-11"
      >
        <span className="inline-flex shrink-0 @max-3xs/dock:hidden">{mark}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 text-body font-semibold wrap-anywhere">{name}</span>
          <span id={statusId} className="min-w-0 text-hint wrap-anywhere text-muted-foreground">
            {status}
          </span>
        </span>
      </Link>
      {close && (
        <IconAction
          label={close.label}
          onClick={(event) => {
            // Removing the focused row must not send a keyboard user back to
            // the start of the document. Prefer the next row, then the last.
            const button = event.currentTarget
            if (button === document.activeElement) {
              const links = button
                .closest("aside")
                ?.querySelectorAll<HTMLAnchorElement>("[data-slot=dock-link]")
              const index = links
                ? Array.from(links).findIndex((link) => link.parentElement === button.parentElement)
                : -1
              if (links && index !== -1) {
                const next = links[index + 1] ?? links[index - 1]
                next?.focus()
              }
            }
            close.run()
          }}
        >
          <Cross />
        </IconAction>
      )}
    </div>
  )
}

// The strip is present for the lifetime of the dashboard shell. A portal
// moves only its return controls, leaving the running session mounted.
const stripHost = () => document.querySelector<HTMLElement>('[data-slot="session-actions"]')
const noStrip = () => null
const watchStrip = () => () => {}

function DockFrame({
  label,
  slot,
  icon,
  order,
  className,
  children,
}: {
  label: string
  slot: string
  icon: React.ReactNode
  order: number
  className?: string
  children: React.ReactNode
}) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const { docks, occupied, hasFloatingBar } = useBottomStack()
  const strip = useSyncExternalStore(watchStrip, stripHost, noStrip)
  const short = useShortTouch()
  const narrow = useBelow("xl")
  const pathname = usePathname()
  const compact = strip && narrow && (short || hasFloatingBar)
  const id = useStackOccupant(element, "dock", { order, active: !compact })

  // A short display or a pending save needs the foot of the screen for the
  // current task. Keep the same links and controls in the app strip.
  if (compact) {
    return createPortal(
      <Popover phoneTitle={label} key={pathname}>
        <PopoverTrigger asChild>
          <IconAction label={label} size="icon" className="size-11 text-brand">
            {icon}
          </IconAction>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label={label}
          className="max-h-[var(--radix-popover-content-available-height)] w-inspector max-w-[var(--radix-popover-content-available-width)] overflow-y-auto overscroll-contain p-2"
        >
          <aside
            aria-label={label}
            data-slot={slot}
            className="@container/dock flex flex-col gap-1"
          >
            {children}
          </aside>
        </PopoverContent>
      </Popover>,
      strip,
    )
  }
  // Even the first frame, before measurement, must clear any visible bars.
  const bottom = dockOffset(docks[id] ?? firstDock(occupied), occupied)
  return (
    <motion.aside
      ref={setElement}
      aria-label={label}
      data-slot={slot}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.22, ease: EASE }}
      style={{
        bottom,
        maxHeight: `min(30svh, calc(100svh - ${bottom} - env(safe-area-inset-top, 0px) - 8px))`,
      }}
      className={cn(
        // A growing list must scroll within its dock, leaving room for the
        // other dock and the page underneath even in landscape.
        "@container/dock overflow-y-auto overscroll-contain *:shrink-0",
        "fixed right-[calc(1rem+env(safe-area-inset-right,0px))] z-float flex w-inspector max-w-[calc(100vw-2rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))] flex-col gap-1 rounded-xl border border-border-strong bg-popover/95 p-2 text-popover-foreground shadow-lg backdrop-blur transition-[bottom] duration-base ease-arrive",
        className,
      )}
    >
      {children}
    </motion.aside>
  )
}
