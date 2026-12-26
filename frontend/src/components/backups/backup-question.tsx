"use client"

import { useEffect, useRef } from "react"

/** Back and Continue change the question in place, sometimes a screen above the button. */
export function BackupQuestion({ children }: { children: string }) {
  const heading = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const node = heading.current
    node?.focus({ preventScroll: true })
    node?.closest("[data-workspace-shell-scroll]")?.scrollTo({ top: 0 })
  }, [children])
  return (
    <span ref={heading} tabIndex={-1} className="block wrap-anywhere outline-hidden">
      {children}
    </span>
  )
}
