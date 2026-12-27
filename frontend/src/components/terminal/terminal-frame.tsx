"use client"

import { useCallback } from "react"
import { cn } from "@/lib/utils"
import { watchWorkspaceViewport } from "@/lib/workspace-viewport"

/** Keep the whole terminal, including its control keys, in the visible area. */
export function TerminalViewport({
  children,
  className,
  onShortChange,
}: {
  children: React.ReactNode
  className: string
  onShortChange?: (short: boolean) => void
}) {
  const fit = useCallback(
    (frame: HTMLDivElement | null) => {
      if (!frame) return
      return watchWorkspaceViewport(frame, ({ height }) => {
        // Below 240px the header, keys, pane bar and grid inset leave fewer than four lines.
        onShortChange?.(height < 240)
      })
    },
    [onShortChange],
  )
  return (
    <div ref={fit} className={cn("flex min-h-0 min-w-0 flex-col", className)}>
      {children}
    </div>
  )
}

/** The shell normally clears the notch and the pane bar clears the home
 * indicator. Fullscreen takes the workspace out of both. */
export function TerminalFrame({
  ref,
  rail,
  tools,
  immersive,
  paneBar,
  onShortChange,
  children,
}: {
  ref: React.Ref<HTMLDivElement>
  rail: number
  tools: number
  immersive: boolean
  paneBar: boolean
  onShortChange: (short: boolean) => void
  children: React.ReactNode
}) {
  return (
    <div
      ref={ref}
      data-slot="terminal-workspace"
      style={{ "--jd-rail": `${rail}px`, "--jd-tools": `${tools}px` } as React.CSSProperties}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card",
        immersive && "fixed inset-0 z-immersive bg-background pt-safe px-safe",
        !paneBar && "pb-safe",
      )}
    >
      <TerminalViewport className="flex-1" onShortChange={onShortChange}>
        {children}
      </TerminalViewport>
    </div>
  )
}
