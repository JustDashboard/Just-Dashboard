"use client"

import { useSyncExternalStore } from "react"
import { rootSwitch } from "@/components/shell/root-switch"
import { SIDEBAR_FLUSH, SIDEBAR_STORAGE_KEY } from "@/lib/themes"

/**
 * "Floating sidebar": whether the sidebar, and every panel that slides in from
 * a side, stands off the window or runs along its edge.
 *
 * Floating is how the product is drawn, so what is kept is the other answer:
 * `data-shell="flush"` on `<html>`, under which `--shell-inset` is zero
 * (globals.css). Everything that stands off the window measures from that.
 */
const flush = rootSwitch({
  attribute: "data-shell",
  value: SIDEBAR_FLUSH,
  storageKey: SIDEBAR_STORAGE_KEY,
})

if (typeof window !== "undefined") flush.follow()

const setFloating = (floating: boolean) => flush.set(!floating)

/** Whether the sidebar floats, and the switch for it. */
export function useFloatingSidebar(): [boolean, (floating: boolean) => void] {
  return [
    useSyncExternalStore(
      flush.subscribe,
      () => !flush.on(),
      () => true,
    ),
    setFloating,
  ]
}
