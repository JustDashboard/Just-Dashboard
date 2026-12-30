"use client"

import { useEffectEvent, useLayoutEffect, useState } from "react"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { watchPhoneBack } from "@/hooks/use-phone-overlay"

/**
 * Give a local detail the same Back step as its visible return control.
 * A container query can hide that control on rotation without unmounting
 * the detail. An inactive tool can also keep a draft mounted off screen.
 */
export function usePhonePaneBack(onBack: () => void) {
  const phone = usePhoneScreen()
  const [node, setNode] = useState<HTMLElement | null>(null)
  const back = useEffectEvent(onBack)
  useLayoutEffect(() => {
    if (!phone || !node) return
    let release: (() => void) | undefined
    const sync = () => {
      if (node.getClientRects().length) {
        release ??= watchPhoneBack(() => back())
      } else {
        release?.()
        release = undefined
      }
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    return () => {
      observer.disconnect()
      release?.()
    }
  }, [phone, node])
  return setNode
}
