"use client"

import { useState } from "react"

/**
 * The host and proxy keep their own drafts inside the sheet. Remount the form
 * for each opening, even if a sheet transition is still finishing, and keep
 * the page (including its current readings and focus return) mounted.
 */
export function useRuleSheet<R extends { kind: string }>(onSaved: () => void) {
  type Selection = { rule?: R; kind?: R["kind"] }
  const [selection, setSelection] = useState<Selection>()
  const [session, setSession] = useState(0)
  const close = () => setSelection(undefined)

  return {
    edit: (next: Selection) => {
      setSession((n) => n + 1)
      setSelection(next)
    },
    sheet: { open: Boolean(selection), editing: Boolean(selection?.rule), onClose: close },
    session,
    form: selection && {
      ...selection,
      onCancel: close,
      onDone: () => {
        close()
        onSaved()
      },
    },
  }
}
