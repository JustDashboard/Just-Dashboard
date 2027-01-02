"use client"

import { useEffect, useRef } from "react"
import { Notice } from "@/components/state"

/** A failed sign-in can arrive while the command is a screen below the
 * fields. Bring the refusal into view without replacing the draft. */
export function ConnectionRefusal({ title, reason }: { title: string; reason: string }) {
  const notice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    notice.current?.focus()
  }, [reason])
  return (
    <Notice
      ref={notice}
      tabIndex={-1}
      live="alert"
      tone="danger"
      title={title}
      className="rounded-md focus-ring"
    >
      <span className="whitespace-pre-wrap">{reason}</span>
    </Notice>
  )
}
