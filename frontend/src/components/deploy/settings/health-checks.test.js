import { expect, test } from "bun:test"
import { checkProblems, newCheck } from "./health-checks"

test("a new check has a name that no other has", () => {
  const names = []
  for (let n = 0; n < 3; n++) names.push(newCheck("readiness", names).name)
  expect(names).toEqual(["Readiness check", "Readiness check 2", "Readiness check 3"])
  expect(newCheck("smoke", names).name).toBe("Smoke check")
})

test("of two checks of one name the later one is told of it", () => {
  const named = (...names) => names.map((name) => ({ name }))
  expect(checkProblems(named("web", "up", " web "))).toEqual([
    undefined,
    undefined,
    "Another check has this name.",
  ])
  // The server tells small letters from others, and says itself that a name is missing.
  expect(checkProblems(named("web", "Web", "", "")).some(Boolean)).toBe(false)
})
