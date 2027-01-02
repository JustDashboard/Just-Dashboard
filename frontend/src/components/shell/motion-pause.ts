"use client"

import { useSyncExternalStore } from "react"
import { rootSwitch } from "@/components/shell/root-switch"
import { reducedMotion } from "@/lib/motion"
import { MOTION_PAUSED, MOTION_STORAGE_KEY } from "@/lib/themes"

/**
 * "Pause animations": the reduced-motion request, made in the product rather
 * than in the system's settings, for whoever wants the beams, breathing dots,
 * sweeps and shimmers still without asking every app on the machine to stop.
 *
 * The answer is one attribute, `data-motion="paused"` on `<html>`, and three
 * things read it:
 *
 * - the stylesheet, which collapses every animation and transition under it
 *   exactly as it does under `prefers-reduced-motion`, and whose
 *   `motion-reduce:` and `motion-safe:` variants answer to both (globals.css);
 * - script that decides its own motion. Components use `useReducedMotion`
 *   below to render differently when motion is reduced. The hook follows both
 *   answers while the component is on screen. The motion library's hook of
 *   the same name reads its answer once, when the component mounts, so a
 *   conversation open when the switch was turned kept easing after its
 *   newest line (ESLint refuses the library's);
 * - the motion library itself, which a page that moves something with it
 *   brings along and tells (`lib/motion-library.ts`).
 *
 * It is kept per browser, and a paused page never starts moving
 * (`root-switch.ts`).
 */

const REDUCED = "(prefers-reduced-motion: reduce)"

const pause = rootSwitch({
  attribute: "data-motion",
  value: MOTION_PAUSED,
  storageKey: MOTION_STORAGE_KEY,
})

/** Calls back each time the reader's answer or the system's changes. */
export function onReducedMotion(changed: () => void) {
  const query = window.matchMedia(REDUCED)
  const unsubscribe = pause.subscribe(changed)
  query.addEventListener("change", changed)
  return () => {
    unsubscribe()
    query.removeEventListener("change", changed)
  }
}

// Before the shell renders, so the first `useReducedMotion` under it already
// reads a paused page as one.
if (typeof window !== "undefined") {
  pause.follow()
}

/** Pause or resume the product's animations, here and on the next load. */
export const setMotionPaused = pause.set

/** Whether the reader has paused the product's animations, and the switch for it. */
export function useMotionPaused(): [boolean, (next: boolean) => void] {
  return [useSyncExternalStore(pause.subscribe, pause.on, () => false), setMotionPaused]
}

/**
 * Whether the reader asked for less motion, in the system or with Pause
 * animations, and again each time either changes. In place of the motion
 * library's `useReducedMotion`, which reads once when its component mounts.
 * A component that reads it keeps one element whichever the answer is, so
 * the switch changes how it moves and never what it holds.
 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(onReducedMotion, reducedMotion, () => false)
}
