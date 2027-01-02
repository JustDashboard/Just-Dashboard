"use client"

import { useEffect, useRef, useState } from "react"
import { DiffView } from "@/components/diff-view"

/** A phone hides the scrollbar. Keep the line numbers and all the original whitespace. */
export function ConfigDiff({ body }: { body: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const code = host.current?.querySelector("pre")
    if (!code) return
    const measure = () => setWide(code.scrollWidth > code.clientWidth + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(code)
    measure()
    return () => observer.disconnect()
  }, [body])
  return (
    <div ref={host} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {wide && (
        <p className="shrink-0 px-3 py-1 text-hint text-muted-foreground">
          Scroll sideways for longer lines
        </p>
      )}
      <DiffView body={body} singleFile lineNumbers className="min-h-0 flex-1" />
    </div>
  )
}
