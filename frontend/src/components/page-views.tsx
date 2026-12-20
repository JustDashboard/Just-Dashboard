"use client"

import { createContext, useId, useLayoutEffect, useRef, useState } from "react"
import { cn } from "@/lib/utils"

/** The width belongs to the views, after shell navigation and both page gutters. */
export function usePageViewLayout(focusable: boolean) {
  const frame = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  const [focused, setFocused] = useState(false)
  const pickerId = useId()

  useLayoutEffect(() => {
    const node = frame.current
    if (!node) return
    const measure = () => setWide(node.clientWidth >= 1024)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const compact = !wide || focused
  return {
    frame,
    layout: { compact, pickerId, focused, setFocused: focusable ? setFocused : undefined },
    className: cn("flex w-full min-w-0", compact ? "flex-col gap-4" : "flex-row gap-6"),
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
  const { frame, layout, className: placement } = usePageViewLayout(false)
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
