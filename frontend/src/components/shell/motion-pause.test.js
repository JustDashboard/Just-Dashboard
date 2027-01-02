import { expect, test } from "bun:test"
// eslint-disable-next-line no-restricted-imports -- what the library itself exports is what is tested
import { hasReducedMotionListener, prefersReducedMotion } from "motion/react"

// `motion-pause.ts` writes the library's one module-level answer, which is not
// in its documentation. An upgrade that renames either fails here rather than
// leaving a paused page with the library still moving.
test("the motion library still keeps its answer where the switch writes it", () => {
  expect(prefersReducedMotion).toHaveProperty("current")
  expect(hasReducedMotionListener).toHaveProperty("current")
})
