"use client"

import { useEffect, useRef, useState } from "react"
import { edited, left, rebased, since, standing, typed, unsaved, type Edits } from "@/lib/edits"
import { isTypingTarget } from "@/lib/keys"
import { nextStep } from "@/lib/shared-reads"

type Held<T> = {
  edits: Edits<T>
  /** What was saved last, and when it was. */
  sent?: { edits: Edits<T>; step: number }
}

/** Whether what is set just now is being typed, rather than chosen or ticked. */
export const typingNow = () =>
  typeof document !== "undefined" && isTypingTarget(document.activeElement)

/** Calls `drop` as soon as a field is left, for as long as something is `held` only because one is not. */
export function useWhenLeft(held: boolean, drop: () => void) {
  const latest = useRef(drop)
  useEffect(() => {
    latest.current = drop
  })
  useEffect(() => {
    if (!held) return
    const leave = () => latest.current()
    document.addEventListener("focusout", leave)
    return () => document.removeEventListener("focusout", leave)
  }, [held])
}

/**
 * The fields of a form that is filled from a read: what is `saved`, with what was typed over it.
 *
 * It is not keyed on the values. What another administrator saves meanwhile shows in the fields
 * nobody touched, and what was typed stays. Pass the poll's `asked` where the form stays open after
 * its save: what was sent then stands until a round that was asked after it has answered, or the
 * fields would go back to the old values for that moment.
 */
export function useEdits<T extends object>(saved: T, asked?: number) {
  const [held, setHeld] = useState<Held<T>>({ edits: {} })
  const sent = held.sent && (asked ?? 0) < held.sent.step ? held.sent : undefined
  const base = sent ? { ...saved, ...typed(sent.edits) } : saved
  const stands = standing(held.edits, base)
  if (stands !== held.edits || sent !== held.sent) setHeld({ edits: stands, sent })
  const edits = unsaved(stands, base)
  const draft = { ...base, ...typed(stands) }
  useWhenLeft(edits !== stands, () => setHeld((now) => ({ ...now, edits: left(now.edits) })))
  const shown = useRef(draft)
  useEffect(() => {
    shown.current = draft
  })
  return {
    /** What is saved, as far as is known. */
    saved: base,
    edits,
    /** What the fields say. */
    draft,
    /**
     * What is saved once the edits are: what a form counts and sends that works from all of its
     * fields. It is not `draft` while a field that was put back is still being typed in.
     */
    next: { ...base, ...typed(edits) },
    changes: Object.keys(edits).length,
    set: (patch: Partial<T>) => {
      const typing = typingNow()
      setHeld((now) => ({ ...now, edits: edited(now.edits, base, patch, typing) }))
    },
    /** What was typed stays, as an edit of what is `now`: whoever typed it has been told. */
    rebase: (now: Partial<T>) => setHeld((was) => ({ ...was, edits: rebased(was.edits, now) })),
    discard: () => setHeld((now) => ({ ...now, edits: {} })),
    /** These were saved. What was typed since is still to be. */
    settle: () => {
      const says = shown.current
      setHeld((now) => ({
        edits: since(now.edits, edits, says),
        sent:
          asked === undefined
            ? undefined
            : // One that was saved a moment ago may not have been read either.
              { edits: { ...now.sent?.edits, ...edits }, step: nextStep() },
      }))
    },
  }
}
