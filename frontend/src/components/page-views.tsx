"use client"

import { createContext, useId, useLayoutEffect, useRef, useState } from "react"
import { useBreakpoint } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"

/** The width belongs to the views, after shell navigation and both page gutters. */
export function usePageViewLayout(
  mode: boolean | "focus" | "workbench" = true,
  choose?: (value: string) => void,
) {
  const workbench = mode === "workbench"
  const frame = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  const [focused, setFocused] = useState(false)
  const pickerId = useId()

  useLayoutEffect(() => {
    const node = frame.current
    if (!node || workbench) return
    const measure = () => setWide(node.clientWidth >= 1024)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [workbench])

  // Wait for the shell rail to take its place before allocating a second
  // column. Otherwise widening past xl takes those views away again.
  const desktop = useBreakpoint("xl")
  const compact = workbench || !desktop || !wide || focused
  return {
    frame,
    layout: {
      choose,
      compact,
      workbench,
      pickerId,
      focused,
      setFocused: mode === "focus" ? setFocused : undefined,
    },
    className: cn(
      "flex w-full min-w-0",
      workbench ? "flex-col gap-0" : compact ? "flex-col gap-4" : "flex-row gap-6",
    ),
  }
}

export const PageViewContext = createContext<ReturnType<typeof usePageViewLayout>["layout"] | null>(
  null,
)

/** Reserve the same width and top edge while a resource's available views are unknown. */
export function PageViewsWaiting({
  className,
  children,
}: {
  className?: string
  children?: React.ReactNode
}) {
  const { frame, layout, className: placement } = usePageViewLayout()
  return (
    <div
      ref={frame}
      data-slot="page-views-waiting"
      data-page-views="waiting"
      className={cn(className, placement)}
    >
      <div aria-hidden className={layout.compact ? "h-11 shrink-0" : "w-44 shrink-0"} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    </div>
  )
}
