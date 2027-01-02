"use client"

import { useSyncExternalStore } from "react"
import { rootSwitch } from "@/components/shell/root-switch"
import { GLASS_SOLID, GLASS_STORAGE_KEY } from "@/lib/themes"

/**
 * "Reduce transparency": every glass surface becomes an opaque one, for
 * whoever reads better without the page showing through a bar or a menu.
 *
 * It stands beside the system's own setting rather than under it, because
 * Safari does not tell a page about that one (WebKit 175497). The answer is
 * `data-glass="solid"` on `<html>`, which the `glass-solid:` variant reads
 * together with the media query (glass.css).
 */
const glass = rootSwitch({
  attribute: "data-glass",
  value: GLASS_SOLID,
  storageKey: GLASS_STORAGE_KEY,
})

if (typeof window !== "undefined") glass.follow()

/** Whether the reader asked for solid surfaces, and the switch for it. */
export function useSolidGlass(): [boolean, (next: boolean) => void] {
  return [useSyncExternalStore(glass.subscribe, glass.on, () => false), glass.set]
}
