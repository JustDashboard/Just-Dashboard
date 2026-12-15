import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// The operator's decision of 13 Dec 2026 (#721, *No illustrations* in
// docs/internal/frontend/standard.md): no diagram anywhere but these two. A
// line between two marks is `AnimatedBeam`, so a third file drawing one is a
// new diagram. The page specs' "no wire-flow" checks cannot catch it any more:
// `WireFlow` is gone, and a new picture would not carry its slot.
const KEPT = ["components/deploy/project-wiring.tsx", "components/onboarding/product-orbit.tsx"]

const src = join(import.meta.dir, "..", "src")
const beam = /from\s+["']@\/components\/ui\/animated-beam["']/

test("only the project Overview's chain and the sign-in art draw a line between marks", () => {
  const drawing = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(src)]
    .filter((file) => file !== "components/ui/animated-beam.tsx")
    .filter((file) => beam.test(readFileSync(join(src, file), "utf8")))
    .sort()
  expect(drawing).toEqual([...KEPT].sort())
})
