"use client"

import { useEffectEvent, useLayoutEffect, useRef } from "react"
import { useRouter } from "next/navigation"
import { useConfirm } from "@/components/confirm-dialog"
import { useUnloadGuard } from "@/hooks/use-route-guard"
import { guardOverlayLinks, holdNavigation } from "@/lib/link-guard"

/** Close, Escape, phone Back and leaving a draft sheet share one question. */
export function useDraftClose({
  name,
  dirty,
  busy,
  guardNavigation = false,
  close,
}: {
  name: string
  dirty: boolean
  busy: boolean
  guardNavigation?: boolean
  close: () => void
}) {
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const unregister = useRef<() => void>(undefined)
  const releaseNavigation = () => unregister.current?.()
  const ask = (destination?: string) => {
    if (busy) return
    if (!dirty) return close()
    confirm({
      title: "Discard changes?",
      description: <p>Lose the unsaved changes to {name}?</p>,
      confirmLabel: "Discard",
      sendsNothing: true,
      action: async () => "reported",
      onDone: () => {
        releaseNavigation()
        close()
        // Settings underneath may have a separate unsaved draft.
        if (destination && !holdNavigation(destination)) router.push(destination)
      },
    })
  }
  const active = guardNavigation && (dirty || busy)
  useUnloadGuard(active)
  const onLeave = useEffectEvent((destination?: string) => {
    // A command has no page to continue to. Leave the sheet intact.
    if (destination) ask(destination)
  })
  useLayoutEffect(() => {
    if (!active) return
    const release = guardOverlayLinks((destination) => onLeave(destination))
    unregister.current = release
    return () => {
      release()
      unregister.current = undefined
    }
  }, [active])
  return { dismiss: () => ask(), dialog, releaseNavigation }
}
