import { expect, test } from "bun:test"
import { GRACE_MS, createWait } from "./waiting-since"

test("the grace is the page's: a skeleton that follows another has only what is left of it", () => {
  let now = 1000
  const wait = createWait(() => now)
  expect(wait.left()).toBe(GRACE_MS)
  expect(wait.left()).toBe(GRACE_MS)
  const gone = wait.stand()
  now += 120
  // Drawn in the same commit that takes the first away.
  expect(wait.left()).toBe(GRACE_MS - 120)
  const next = wait.stand()
  gone()
  now += 500
  expect(wait.left()).toBe(0)
  next()
  // A list lands, and what is under it starts to wait an instant later.
  now += 50
  expect(wait.left()).toBe(0)
})

test("a page that has had no skeleton for a while starts a new wait", () => {
  let now = 1000
  const wait = createWait(() => now)
  wait.left()
  wait.stand()()
  now += 1000
  expect(wait.left()).toBe(GRACE_MS)
})
