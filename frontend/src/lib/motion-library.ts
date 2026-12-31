"use client"

import { hasReducedMotionListener, prefersReducedMotion } from "motion/react"
import { onReducedMotion } from "@/components/shell/motion-pause"
import { reducedMotion } from "@/lib/motion"

/**
 * The motion library, told whether the reader asked for less motion. Every
 * component that moves with it imports it from here, and one that does not
 * leaves its 35 KB out of the page: the shell follows the same switch
 * (`motion-pause.ts`) and draws nothing with the library, and used to bring it
 * to every page only to tell it the answer.
 *
 * Its elements read one module-level answer, which it takes from the media
 * query on its first use. The answer is written here instead: paused, or the
 * system's setting. Each element reads it when it mounts, so a layout or exit
 * glide of one already on screen keeps what it read. The library's own start
 * would overwrite it with the media query's alone, so it is told it has
 * started; the listener it would have added is the one below.
 */
function tellMotion() {
  hasReducedMotionListener.current = true
  prefersReducedMotion.current = reducedMotion()
}

if (typeof window !== "undefined") {
  tellMotion()
  onReducedMotion(tellMotion)
}

export {
  AnimatePresence,
  MotionConfig,
  motion,
  useInView,
  useIsPresent,
  useMotionValue,
  useSpring,
} from "motion/react"
