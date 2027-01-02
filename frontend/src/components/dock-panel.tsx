"use client"

import Link from "@/components/link"
import { usePathname } from "next/navigation"
import { createPortal } from "react-dom"
import { useId, useState, useSyncExternalStore } from "react"
import { AnimatePresence, MotionConfig, motion } from "@/lib/motion-library"
import {
  dockOffset,
  firstDock,
  readSessionHost,
  useBottomStack,
  useStackOccupant,
  watchSessionHost,
} from "@/components/dock"
import { Cross } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useBelow, useShortTouch } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"

/*
 * What a dock looks like, apart from where it stands (`dock.tsx`): every page has the bottom
 * stack and almost none has a dock in it, so the frame and the motion it rises with are fetched
 * with the first thing that needs one.
 */

const EASE = [0.16, 1, 0.3, 1] as const

/**
 * A dock: a small floating panel in the bottom-right corner that is the way
 * back to something going on behind the page — a remote session left
 * connected, a conversation with the assistant. It rises in when there is
 * something to go back to and sinks away when there is not, and it sits in
 * the bottom stack: above an open save bar, and above the docks of a lower
 * `order`, by their measured heights.
 *
 * The frame is one, so two docks are one kind of thing: a menu's glass, 22rem
 * wide and the window less its gutters on a phone.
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
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 focus-ring transition-colors hover:bg-fill active:bg-fill-active pointer-coarse:min-h-11"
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
  const { docks, occupied, nav, hasFloatingBar } = useBottomStack()
  const host = useSyncExternalStore(watchSessionHost, readSessionHost, () => null)
  const short = useShortTouch()
  const narrow = useBelow("xl")
  const pathname = usePathname()
  const compact = host && narrow && (short || hasFloatingBar)
  const id = useStackOccupant(element, "dock", { order, active: !compact })

  // A short display or a pending save needs the foot of the screen for the
  // current task. Keep the same links and controls behind one round button.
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
            data-glass={nav ? "solid" : undefined}
            className="@container/dock flex flex-col gap-1"
          >
            {children}
          </aside>
        </PopoverContent>
      </Popover>,
      host,
    )
  }
  // Even the first frame, before measurement, must clear any visible bars.
  const bottom = dockOffset(docks[id] ?? firstDock(occupied), occupied)
  return (
    <motion.aside
      ref={setElement}
      aria-label={label}
      data-slot={slot}
      data-glass={nav ? "solid" : undefined}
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
        "fixed right-[max(min(1.25rem,20px),var(--safe-right))] z-float flex w-inspector max-w-[calc(100vw-max(min(1.25rem,20px),var(--safe-left))-max(min(1.25rem,20px),var(--safe-right)))] flex-col gap-1 glass-menu p-2 transition-[bottom] duration-base ease-snappy",
        className,
      )}
    >
      {children}
    </motion.aside>
  )
}
