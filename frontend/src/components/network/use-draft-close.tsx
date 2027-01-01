"use client"

import { useConfirm } from "@/components/confirm-dialog"

/** Close, Escape and phone Back must all leave the same unsaved network draft intact. */
export function useDraftClose({
  name,
  dirty,
  busy,
  close,
}: {
  name: string
  dirty: boolean
  busy: boolean
  close: () => void
}) {
  const { confirm, dialog } = useConfirm()
  const dismiss = () => {
    if (busy) return
    if (!dirty) return close()
    confirm({
      title: "Discard changes?",
      description: <p>Lose the unsaved changes to {name}?</p>,
      confirmLabel: "Discard",
      sendsNothing: true,
      action: async () => "reported",
      onDone: close,
    })
  }
  return { dismiss, dialog }
}
