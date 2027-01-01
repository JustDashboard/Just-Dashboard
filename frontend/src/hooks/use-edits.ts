"use client"

import { useState } from "react"
import { edited, rebased, since, typed, unsaved, type Edits } from "@/lib/edits"
import { nextStep } from "@/lib/shared-reads"

type Held<T> = {
  edits: Edits<T>
  /** What was saved last, and when it was. */
  sent?: { edits: Edits<T>; step: number }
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
  const edits = unsaved(held.edits, base)
  if (edits !== held.edits || sent !== held.sent) setHeld({ edits, sent })
  return {
    /** What is saved, as far as is known. */
    saved: base,
    edits,
    /** What the fields say. */
    draft: { ...base, ...typed(edits) },
    changes: Object.keys(edits).length,
    set: (patch: Partial<T>) =>
      setHeld((now) => ({ ...now, edits: edited(now.edits, base, patch) })),
    /** What was typed stays, as an edit of what is `now`: whoever typed it has been told. */
    rebase: (now: Partial<T>) => setHeld((was) => ({ ...was, edits: rebased(was.edits, now) })),
    discard: () => setHeld((now) => ({ ...now, edits: {} })),
    /** These were saved. What was typed since is still to be. */
    settle: () =>
      setHeld((now) => ({
        edits: since(now.edits, edits),
        sent: asked === undefined ? undefined : { edits, step: nextStep() },
      })),
  }
}
